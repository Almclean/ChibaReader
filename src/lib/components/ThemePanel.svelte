<script lang="ts">
  // Theme mixer (#24, #25, #27): presets, free mixing of interface and page palettes, an accent
  // override, and custom page palettes with a live comfort check (#26). Neon stays in the chrome;
  // every page palette keeps body text calm.
  import { comfortCheck } from "$lib/theme/contrast";
  import {
    chromeById,
    chromePalettes,
    pagePalettes,
    presets,
    validatePagePalette,
    type PagePalette,
    type ThemeChoice,
  } from "$lib/theme/palettes";
  import { prefersReducedMotion, type Effects, type Motion } from "$lib/effects";
  import type { Comfort } from "$lib/comfort";
  import Icon from "./Icon.svelte";

  let {
    choice,
    customPages,
    effects,
    micaSupported = false,
    comfort,
    oncomfort,
    period = null,
    onpick,
    oneffects,
    onsave,
    ondelete,
    onclose,
  }: {
    choice: ThemeChoice;
    customPages: PagePalette[];
    effects: Effects;
    micaSupported?: boolean;
    /** Warmth and the time-of-day schedule (#50). */
    comfort?: Comfort;
    oncomfort?: (patch: Partial<Comfort>) => void;
    period?: "day" | "night" | null;
    onpick: (choice: ThemeChoice) => void;
    oneffects: (patch: Partial<Effects>) => void;
    onsave: (palette: PagePalette) => void;
    ondelete: (id: string) => void;
    onclose: () => void;
  } = $props();

  let tab = $state<"presets" | "mix" | "custom" | "effects">("presets");
  const reducedMotion = prefersReducedMotion();
  const motions: [Motion, string][] = [
    ["full", "Full"],
    ["subtle", "Subtle"],
    ["off", "Off"],
  ];
  const toggles: ["grain" | "grid" | "glow" | "tint", string][] = [
    ["grain", "Film grain"],
    ["grid", "Grid backdrop"],
    ["glow", "Edge glow and holo cards"],
    ["tint", "Glow tinted by the book's cover"],
  ];
  const allPages = $derived([...pagePalettes, ...customPages]);
  const ratio = (p: PagePalette) => comfortCheck(p.ink, p.page).ratio.toFixed(1);

  // Custom page editor, seeded from the current page palette.
  const current = $derived(allPages.find((p) => p.id === choice.page) ?? pagePalettes[0]);
  let draftName = $state("");
  let draftPage = $state("#141a2e");
  let draftInk = $state("#e2dccb");
  const draftCheck = $derived(comfortCheck(draftInk, draftPage));
  const draft = $derived(validatePagePalette({ name: draftName, page: draftPage, ink: draftInk }));
  let importText = $state("");
  let importError = $state<string | null>(null);
  let copied = $state(false);

  function startFrom(p: PagePalette) {
    draftName = p.custom ? p.name : `${p.name} (custom)`;
    draftPage = p.page;
    draftInk = p.ink;
  }

  function save() {
    if (draft.palette && !draft.errors.length) onsave(draft.palette);
  }

  async function exportPalette(p: PagePalette) {
    const { name, page, ink, mutedInk } = p;
    await navigator.clipboard.writeText(JSON.stringify({ name, page, ink, mutedInk }, null, 2));
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  function importPalette() {
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      importError = "That isn't valid JSON.";
      return;
    }
    const result = validatePagePalette(parsed);
    if (!result.palette || result.errors.length) {
      importError = result.errors.join(" ");
      return;
    }
    importError = null;
    importText = "";
    onsave(result.palette);
  }
</script>

<div class="panel" role="dialog" aria-label="Theme" data-testid="theme-panel">
  <header>
    <span class="kicker">THEME</span>
    <button class="icon" aria-label="Close theme" onclick={onclose}><Icon name="close" size={16} /></button>
  </header>

  <div class="tabs" role="tablist" aria-label="Theme options">
    {#each [["presets", "Presets"], ["mix", "Mix"], ["custom", "Custom"], ["effects", "Effects"]] as [id, label] (id)}
      <button
        role="tab"
        aria-selected={tab === id}
        data-testid="theme-tab-{id}"
        onclick={() => (tab = id as typeof tab)}>{label}</button
      >
    {/each}
  </div>

  {#if tab === "presets"}
    <div class="grid" role="radiogroup" aria-label="Preset">
      {#each presets as t (t.id)}
        {@const c = chromeById(t.chrome)}
        {@const p = pagePalettes.find((x) => x.id === t.page)!}
        <button
          role="radio"
          aria-checked={choice.chrome === t.chrome && choice.page === t.page && !choice.accent}
          data-testid="preset-{t.id}"
          onclick={() => onpick({ chrome: t.chrome, page: t.page })}
        >
          <span class="swatch" aria-hidden="true" style="background: {c.bg}">
            <span class="rail" style="background: {c.surface}; border-color: {c.accentB}"></span>
            <span class="page" style="background: {p.page}; color: {p.ink}">Aa</span>
            <span class="glow" style="background: {c.accent}; box-shadow: 0 0 8px {c.glow}"></span>
          </span>
          <span class="name">{t.name}{c.light ? " · light" : ""}</span>
        </button>
      {/each}
    </div>
    {#if comfort && oncomfort}
      <section class="day-night">
        <h3>Warmth</h3>
        <div class="slider">
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            value={comfort.warmth}
            aria-label="Warmth"
            data-testid="warmth"
            oninput={(e) => oncomfort({ warmth: Number((e.target as HTMLInputElement).value) })}
          />
          <output>{comfort.warmth}%</output>
        </div>
        <h3>Switch by time of day</h3>
        <div class="segmented" role="radiogroup" aria-label="Switch by time of day">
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
                  onchange={(e) =>
                    oncomfort({
                      schedule: { ...comfort.schedule, [slot]: (e.target as HTMLSelectElement).value },
                    })}
                >
                  {#each presets as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
                </select>
                {#if comfort.schedule.mode === "times"}
                  from
                  <input
                    type="time"
                    value={comfort.schedule[from as "dayFrom" | "nightFrom"]}
                    onchange={(e) =>
                      oncomfort({
                        schedule: { ...comfort.schedule, [from]: (e.target as HTMLInputElement).value },
                      })}
                  />
                {/if}
              </label>
            {/each}
            {#if period}<p class="check">Showing the {period} theme now.</p>{/if}
          </div>
        {/if}
      </section>
    {/if}
  {:else if tab === "mix"}
    <section>
      <h3>Interface</h3>
      <div class="chips" role="radiogroup" aria-label="Interface palette">
        {#each chromePalettes as c (c.id)}
          <button
            role="radio"
            class="chip"
            aria-checked={choice.chrome === c.id}
            data-testid="chrome-{c.id}"
            onclick={() => onpick({ ...choice, chrome: c.id, accent: undefined })}
          >
            <span class="dot" style="background: {c.bg}; box-shadow: inset 0 0 0 3px {c.accent}"></span>{c.name}
          </button>
        {/each}
      </div>
    </section>
    <section>
      <h3>Page</h3>
      <div class="pages" role="radiogroup" aria-label="Page palette">
        {#each allPages as p (p.id)}
          <button
            role="radio"
            aria-checked={choice.page === p.id}
            data-testid="page-{p.id}"
            style="background: {p.page}; color: {p.ink}"
            onclick={() => onpick({ ...choice, page: p.id })}
          >
            <span class="aa">Aa</span>
            <span class="pname">{p.name}</span>
            <span class="ratio" style="color: {p.mutedInk}">{ratio(p)}:1</span>
          </button>
        {/each}
      </div>
    </section>
    <section class="row">
      <h3>Accent</h3>
      <div class="accent">
        <input
          type="color"
          aria-label="Accent colour"
          value={choice.accent ?? chromeById(choice.chrome).accent}
          oninput={(e) => onpick({ ...choice, accent: (e.target as HTMLInputElement).value })}
        />
        {#if choice.accent}
          <button class="link" onclick={() => onpick({ ...choice, accent: undefined })}>Reset</button>
        {/if}
      </div>
    </section>
  {:else if tab === "effects"}
    <section>
      <h3>Motion</h3>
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
    </section>
    <section class="toggles">
      {#each toggles as [key, label] (key)}
        <label class="toggle">
          <span>{label}</span>
          <input
            type="checkbox"
            role="switch"
            checked={effects[key]}
            data-testid="effect-{key}"
            onchange={(e) => oneffects({ [key]: (e.target as HTMLInputElement).checked })}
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
            onchange={(e) => oneffects({ mica: (e.target as HTMLInputElement).checked })}
          />
        </label>
      {/if}
      <p class="check">Effects only touch the interface. The reading page always stays plain.</p>
    </section>
  {:else}
    <section class="editor">
      <div class="sample" style="background: {draftPage}; color: {draftInk}" data-testid="custom-sample">
        <strong>The Archive</strong>
        <p>Long sessions need calm pages. Neon belongs in the frame, not in the text you read.</p>
      </div>
      <p class="check" class:bad={!draftCheck.ok} data-testid="comfort-check">{draftCheck.message}</p>
      <label>Name <input type="text" bind:value={draftName} placeholder="My page" maxlength="40" /></label>
      <div class="colors">
        <label>Page <input type="color" bind:value={draftPage} /></label>
        <label>Ink <input type="color" bind:value={draftInk} /></label>
        <button class="link" onclick={() => startFrom(current)}>Start from current</button>
      </div>
      <button
        class="primary"
        disabled={!!draft.errors.length}
        title={draft.errors.join(" ")}
        data-testid="save-custom"
        onclick={save}>Save page palette</button
      >
    </section>

    {#if customPages.length}
      <section>
        <h3>Your palettes</h3>
        <ul class="customs">
          {#each customPages as p (p.id)}
            <li>
              <span class="dot" style="background: {p.page}; box-shadow: inset 0 0 0 3px {p.ink}"></span>
              <span class="pname">{p.name}</span>
              <button class="link" onclick={() => exportPalette(p)}>{copied ? "Copied" : "Copy JSON"}</button>
              <button class="link" aria-label="Delete {p.name}" onclick={() => ondelete(p.id)}>Delete</button>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section>
      <h3>Import</h3>
      <textarea
        bind:value={importText}
        rows="3"
        placeholder={'{ "name": "…", "page": "#141a2e", "ink": "#e2dccb" }'}
        aria-label="Palette JSON"></textarea>
      {#if importError}<p class="check bad">{importError}</p>{/if}
      <button class="link" disabled={!importText.trim()} onclick={importPalette}>Import</button>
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
    font:
      500 11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--accent);
    margin: 0 0 8px;
    text-transform: uppercase;
  }
  h3 {
    color: var(--muted);
    letter-spacing: 0.16em;
  }
  .tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
  }
  .tabs button {
    padding: 7px 0;
    border: 0;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .tabs button[aria-selected="true"] {
    background: var(--surface);
    color: var(--ui);
    box-shadow: inset 0 -2px 0 var(--accent);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .grid button {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: transparent;
    color: var(--ui);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .grid button[aria-checked="true"],
  .chip[aria-checked="true"],
  .pages button[aria-checked="true"] {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }
  .swatch {
    height: 56px;
    border-radius: 6px;
    display: flex;
    overflow: hidden;
  }
  .rail {
    width: 12px;
    border-right: 1px solid;
  }
  .page {
    flex: 1;
    margin: 8px;
    border-radius: 3px;
    display: grid;
    place-items: center;
    font:
      600 18px "Literata Variable",
      Georgia,
      serif;
  }
  .glow {
    width: 3px;
    margin: 10px 6px 10px 0;
    border-radius: 2px;
  }
  .name {
    font-size: 13px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px 5px 6px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: transparent;
    color: var(--ui);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .dot {
    width: 14px;
    height: 14px;
    border-radius: 7px;
    flex: none;
  }
  .pages {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }
  .pages button {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    font: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .aa {
    font:
      600 15px "Literata Variable",
      Georgia,
      serif;
  }
  .pname {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .ratio {
    font:
      10px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
  }
  .row {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .row h3 {
    margin: 0;
  }
  .accent {
    display: flex;
    gap: 10px;
    align-items: center;
  }
  input[type="color"] {
    width: 36px;
    height: 26px;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: transparent;
    cursor: pointer;
  }
  .editor {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sample {
    padding: 14px 16px;
    border-radius: 8px;
    font:
      15px/1.55 "Literata Variable",
      Georgia,
      serif;
  }
  .sample p {
    margin: 4px 0 0;
  }
  .check {
    margin: 0;
    font-size: 12px;
    color: var(--muted);
  }
  .check.bad {
    color: var(--accentB);
  }
  label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    color: var(--muted);
  }
  input[type="text"],
  textarea {
    flex: 1;
    padding: 6px 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 13px;
  }
  textarea {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
    font-family: "JetBrains Mono Variable", ui-monospace, monospace;
    font-size: 11px;
  }
  .colors {
    display: flex;
    gap: 16px;
    align-items: center;
  }
  .primary {
    padding: 8px 12px;
    border: 1px solid var(--accent);
    border-radius: 8px;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .primary:disabled,
  .link:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .customs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .customs li {
    display: grid;
    grid-template-columns: auto 1fr auto auto;
    gap: 10px;
    align-items: center;
    font-size: 13px;
  }
  .day-night {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .day-night h3 {
    margin: 0;
  }
  .slider {
    display: flex;
    gap: 10px;
    align-items: center;
  }
  .slider input {
    flex: 1;
    accent-color: var(--accentB);
  }
  .slider output {
    width: 40px;
    text-align: right;
    font:
      11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--muted);
  }
  .sched {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sched select,
  .sched input[type="time"] {
    height: 28px;
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 12px;
  }
  .segmented {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }
  .segmented button {
    padding: 6px 0;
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
  .toggles {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .toggle {
    justify-content: space-between;
    color: var(--ui);
  }
  .toggle input {
    accent-color: var(--accent);
    width: 18px;
    height: 18px;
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
  button:focus-visible,
  input:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
