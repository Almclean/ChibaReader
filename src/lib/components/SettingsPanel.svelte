<script lang="ts">
  // Settings: everything that isn't adjusted while reading. Type and theme live in their own
  // panels, close to the page.
  import { prefersReducedMotion, type Effects, type Motion } from "$lib/effects";
  import { breakOptions, hideOptions, type Comfort } from "$lib/comfort";
  import { presets } from "$lib/theme/palettes";
  import Icon from "./Icon.svelte";

  let {
    comfort,
    oncomfort,
    effects,
    oneffects,
    micaSupported = false,
    period = null,
    autoUpdate,
    onautoupdate,
    textIndex,
    ontextpause,
    onfullscreen,
    onclose,
  }: {
    comfort: Comfort;
    oncomfort: (patch: Partial<Comfort>) => void;
    effects: Effects;
    oneffects: (patch: Partial<Effects>) => void;
    micaSupported?: boolean;
    period?: "day" | "night" | null;
    /** Absent where updates come from an app store. */
    autoUpdate?: boolean;
    onautoupdate?: (on: boolean) => void;
    textIndex?: { indexed: number; total: number; paused: boolean } | null;
    ontextpause?: (paused: boolean) => void;
    onfullscreen?: () => void;
    onclose: () => void;
  } = $props();

  const reducedMotion = prefersReducedMotion();
  const motions: [Motion, string][] = [
    ["full", "Full"],
    ["subtle", "Subtle"],
    ["off", "Off"],
  ];
  const effectToggles: ["grain" | "grid" | "glow" | "tint", string][] = [
    ["grain", "Film grain"],
    ["grid", "Grid backdrop"],
    ["glow", "Edge glow and holo cards"],
    ["tint", "Glow tinted by the book's cover"],
  ];
  const comfortToggles: ["dim" | "ruler" | "sessionTimer", string, string][] = [
    ["dim", "Focus dimming", "focus-dim"],
    ["ruler", "Reading ruler", "focus-ruler"],
    ["sessionTimer", "Session timer", "session-timer"],
  ];
</script>

<div class="panel" role="dialog" aria-label="Settings" data-testid="settings-panel">
  <header>
    <span class="kicker">SETTINGS</span>
    <button class="icon" aria-label="Close settings" onclick={onclose}><Icon name="close" size={16} /></button>
  </header>

  <section>
    <h3>Reading</h3>
    {#each comfortToggles as [key, label, id] (key)}
      <label class="toggle">
        <span>{label}</span>
        <input
          type="checkbox"
          role="switch"
          checked={comfort[key]}
          data-testid={id}
          onchange={(e) => oncomfort({ [key]: e.currentTarget.checked })}
        />
      </label>
    {/each}
    <label class="toggle">
      <span>Hide interface</span>
      <select
        value={comfort.hideChromeAfter}
        onchange={(e) => oncomfort({ hideChromeAfter: Number(e.currentTarget.value) })}
        data-testid="hide-chrome"
      >
        {#each hideOptions as s (s)}<option value={s}>{s ? `after ${s} s` : "never"}</option>{/each}
      </select>
    </label>
    <label class="toggle">
      <span>Break reminder</span>
      <select value={comfort.breakEvery} onchange={(e) => oncomfort({ breakEvery: Number(e.currentTarget.value) })}>
        {#each breakOptions as m (m)}<option value={m}>{m ? `every ${m} min` : "off"}</option>{/each}
      </select>
    </label>
  </section>

  <section>
    <h3>Switch theme by time of day</h3>
    <div class="segmented" role="radiogroup" aria-label="Switch theme by time of day">
      {#each [["off", "Off"], ["system", "Follow system"], ["times", "Set times"]] as [m, label] (m)}
        <button
          role="radio"
          aria-checked={comfort.schedule.mode === m}
          data-testid="schedule-{m}"
          onclick={() => oncomfort({ schedule: { ...comfort.schedule, mode: m as typeof comfort.schedule.mode } })}
          >{label}</button
        >
      {/each}
    </div>
    {#if comfort.schedule.mode !== "off"}
      <div class="sched">
        {#each [["day", "dayFrom", "Day"], ["night", "nightFrom", "Night"]] as [slot, from, label] (slot)}
          <label>
            {label}
            <select
              value={comfort.schedule[slot as "day" | "night"]}
              onchange={(e) => oncomfort({ schedule: { ...comfort.schedule, [slot]: e.currentTarget.value } })}
            >
              {#each presets as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
            </select>
            {#if comfort.schedule.mode === "times"}
              from
              <input
                type="time"
                value={comfort.schedule[from as "dayFrom" | "nightFrom"]}
                onchange={(e) => oncomfort({ schedule: { ...comfort.schedule, [from]: e.currentTarget.value } })}
              />
            {/if}
          </label>
        {/each}
        {#if period}<p class="check">Showing the {period} theme now.</p>{/if}
      </div>
    {/if}
  </section>

  <section>
    <h3>Motion and effects</h3>
    <div class="segmented" role="radiogroup" aria-label="Motion">
      {#each motions as [m, label] (m)}
        <button
          role="radio"
          aria-checked={effects.motion === m}
          data-testid="motion-{m}"
          onclick={() => oneffects({ motion: m })}>{label}</button
        >
      {/each}
    </div>
    {#if reducedMotion}
      <p class="check">Your system asks for reduced motion, so animations stay off.</p>
    {/if}
    {#each effectToggles as [key, label] (key)}
      <label class="toggle">
        <span>{label}</span>
        <input
          type="checkbox"
          role="switch"
          checked={effects[key]}
          data-testid="effect-{key}"
          onchange={(e) => oneffects({ [key]: e.currentTarget.checked })}
        />
      </label>
    {/each}
    {#if micaSupported}
      <label class="toggle">
        <span>Translucent window (Mica)</span>
        <input
          type="checkbox"
          role="switch"
          checked={effects.mica}
          data-testid="effect-mica"
          onchange={(e) => oneffects({ mica: e.currentTarget.checked })}
        />
      </label>
    {/if}
    <p class="check">Effects only touch the interface. The reading page always stays plain.</p>
  </section>

  {#if (textIndex && textIndex.total) || onautoupdate || onfullscreen}
    <section>
      <h3>App</h3>
      {#if textIndex && textIndex.total && ontextpause}
        <div class="toggle" data-testid="text-index-status">
          <span>Text search index: {textIndex.indexed} of {textIndex.total}</span>
          {#if textIndex.indexed < textIndex.total || textIndex.paused}
            <button class="plain" onclick={() => ontextpause(!textIndex.paused)}
              >{textIndex.paused ? "Resume" : "Pause"}</button
            >
          {/if}
        </div>
      {/if}
      {#if onautoupdate}
        <label class="toggle" title="Once a day, ChibaReader asks GitHub whether a newer release exists">
          <span>Check for updates</span>
          <input
            type="checkbox"
            role="switch"
            checked={autoUpdate}
            onchange={(e) => onautoupdate(e.currentTarget.checked)}
            data-testid="auto-update"
          />
        </label>
      {/if}
      {#if onfullscreen}
        <button class="plain" onclick={onfullscreen}>Full screen</button>
      {/if}
    </section>
  {/if}
</div>

<style>
  .panel {
    width: 400px;
    max-width: calc(100vw - 32px);
    max-height: calc(100vh - 120px);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 18px;
    box-sizing: border-box;
    background: var(--raised);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
    color: var(--ui);
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .kicker,
  h3 {
    margin: 0;
    font:
      500 12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--accent);
  }
  h3 {
    color: var(--muted);
    letter-spacing: 0.14em;
    text-transform: uppercase;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .icon {
    width: 32px;
    height: 32px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .toggle {
    min-height: 36px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    font-size: 14px;
    cursor: pointer;
  }
  .toggle input {
    appearance: none;
    position: relative;
    flex: none;
    width: 36px;
    height: 20px;
    margin: 0;
    border-radius: 10px;
    background: var(--line);
    cursor: pointer;
    transition: background-color 0.15s;
  }
  .toggle input::before {
    content: "";
    position: absolute;
    top: 3px;
    left: 3px;
    width: 14px;
    height: 14px;
    border-radius: 7px;
    background: var(--muted);
    transition: transform 0.15s;
  }
  .toggle input:checked {
    background: var(--accent);
  }
  .toggle input:checked::before {
    transform: translateX(16px);
    background: var(--surface);
  }
  select,
  input[type="time"] {
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 13px;
  }
  .segmented {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }
  .segmented button,
  .plain {
    min-height: 32px;
    padding: 6px 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .segmented button[aria-checked="true"] {
    border-color: var(--accent);
    color: var(--accent);
  }
  .sched {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sched label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  .check {
    margin: 0;
    font-size: 12px;
    color: var(--muted);
  }
</style>
