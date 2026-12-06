<script lang="ts">
  // Settings (#119): one full-window home for every preference, following the approved mockup
  // (#22). Each control changes the same state as the quick panels, so it applies at once.
  import { onMount } from "svelte";
  import { breakOptions, hideOptions, type Comfort } from "$lib/comfort";
  import type { Effects } from "$lib/effects";
  import type { LibraryFolder } from "$lib/books";
  import { readingFonts } from "$lib/fonts";
  import { limits, loadOnlineLookup, saveOnlineLookup, type ReadingSettings } from "$lib/settings";
  import type { ProStatus, RestoreResult } from "$lib/pro";
  import { RATES } from "$lib/speech";
  import { presets } from "$lib/theme/palettes";
  import Icon from "./Icon.svelte";

  let {
    backLabel,
    settings,
    onsettings,
    effects,
    oneffects,
    micaSupported,
    comfort,
    oncomfort,
    period,
    rate,
    onrate,
    canSpeak,
    nativeQueue = false,
    folders,
    scanning,
    error,
    onaddfolder,
    onremovefolder,
    onrescan,
    removed = 0,
    onrestoreremoved = () => {},
    autoUpdate,
    onautoupdate,
    importMode,
    platform = "unknown",
    textIndex,
    ontextpause,
    onfullscreen,
    version,
    pro,
    bookCount = 0,
    onupgrade,
    onrestore,
    onopentheme,
    onclose,
  }: {
    backLabel: string;
    settings: ReadingSettings;
    onsettings: (patch: Partial<ReadingSettings>) => void;
    effects: Effects;
    oneffects: (patch: Partial<Effects>) => void;
    micaSupported: boolean;
    comfort: Comfort;
    oncomfort: (patch: Partial<Comfort>) => void;
    period: "day" | "night" | null;
    rate: number;
    onrate: (rate: number) => void;
    canSpeak: boolean;
    nativeQueue?: boolean;
    folders: LibraryFolder[];
    scanning: boolean;
    error: string | null;
    onaddfolder: () => void;
    onremovefolder: (id: number) => void;
    onrescan: () => void;
    /** Books removed from the library whose files were kept (#136). */
    removed?: number;
    onrestoreremoved?: () => void;
    /** Null where the system updates the app (Linux packages, Flatpak, app stores). */
    autoUpdate: boolean | null;
    onautoupdate: (auto: boolean) => void;
    /** Mobile: books are imported into the app, so there are no folders to manage. */
    importMode: boolean;
    platform?: string;
    textIndex: { indexed: number; total: number; paused: boolean } | null;
    ontextpause: (paused: boolean) => void;
    /** Absent on touch, where the app is always full screen. */
    onfullscreen?: () => void;
    version: string;
    pro?: ProStatus;
    bookCount?: number;
    onupgrade?: () => void;
    onrestore?: () => Promise<RestoreResult>;
    onopentheme: () => void;
    onclose: () => void;
  } = $props();

  const sections = [
    { id: "appearance", label: "Appearance", intro: "Neon in the chrome, calm on the page." },
    {
      id: "reading",
      label: "Reading",
      intro: "Changes apply to the open book and become your default. Books you've already adjusted keep their own.",
    },
    { id: "comfort", label: "Comfort", intro: "For long sessions and late nights." },
    { id: "read-aloud", label: "Read aloud", intro: "Uses your system's voices, on this device." },
    { id: "library", label: "Library", intro: "Books stay where they are. Folders you add are watched for changes." },
    { id: "lookup", label: "Lookup and privacy", intro: "Nothing leaves this device unless you allow it." },
    { id: "about", label: "Updates and about", intro: "Local-first, DRM-free EPUB." },
  ] as const;

  let active = $state<(typeof sections)[number]["id"]>("appearance");
  const section = $derived(sections.find((s) => s.id === active)!);
  // Third-party licences (#155): a page inside Updates and about. The build writes the text into
  // the front end (scripts/licences.mjs), so it is there offline and on every platform.
  let licences = $state<{ open: boolean; text: string | null; failed: boolean }>({
    open: false,
    text: null,
    failed: false,
  });

  let root: HTMLDivElement;
  let scroller: HTMLDivElement;
  let online = $state(false);
  let restoring = $state(false);
  let restoreNotice = $state<{ text: string; bad: boolean } | null>(null);

  async function restorePurchases() {
    if (!onrestore || restoring) return;
    restoring = true;
    restoreNotice = null;
    try {
      const res = await onrestore();
      restoreNotice = { text: res.message, bad: res.status === "failed" };
    } catch (e) {
      restoreNotice = { text: e instanceof Error ? e.message : String(e), bad: true };
    } finally {
      restoring = false;
    }
  }

  onMount(() => {
    root.focus();
    loadOnlineLookup().then((allowed) => (online = allowed));
  });

  function show(id: typeof active) {
    active = id;
    licences.open = false;
    scroller.scrollTop = 0;
  }

  async function openLicences() {
    licences.open = true;
    scroller.scrollTop = 0;
    if (licences.text !== null) return;
    licences.failed = false;
    try {
      const res = await fetch("/third-party-licences.txt");
      if (!res.ok) throw new Error(String(res.status));
      licences.text = await res.text();
    } catch {
      licences.failed = true;
    }
  }

  type Option = { label: string; on: boolean; pick: () => void; font?: string };

  function options<T>(values: readonly T[], current: T, label: (v: T) => string, pick: (v: T) => void): Option[] {
    return values.map((v) => ({ label: label(v), on: v === current, pick: () => pick(v) }));
  }

  const effectToggles = $derived([
    { key: "grain", label: "Film grain" },
    { key: "grid", label: "Grid backdrop" },
    { key: "glow", label: "Edge glow and holo cards" },
    { key: "tint", label: "Glow tinted by the book's cover" },
  ] as const);

  const scheduleModes = [
    ["off", "Off"],
    ["system", "Follow system"],
    ["times", "Set times"],
  ] as const;
  const scheduleSlots = [
    { slot: "day", from: "dayFrom", label: "Day theme" },
    { slot: "night", from: "nightFrom", label: "Night theme" },
  ] as const;
  const inputValue = (e: Event) => (e.currentTarget as HTMLInputElement | HTMLSelectElement).value;
</script>

{#snippet toggle(id: string, label: string, on: boolean, flip: () => void, hint?: string, disabled?: boolean)}
  <div class="row">
    <div class="text">
      <div class="label">{label}</div>
      {#if hint}<div class="hint">{hint}</div>{/if}
    </div>
    <div class="control">
      <button
        class="switch"
        role="switch"
        aria-checked={on}
        aria-label={label}
        {disabled}
        data-testid="setting-{id}"
        onclick={flip}
        ><span class="track" aria-hidden="true"></span><span class="knob" aria-hidden="true"></span></button
      >
    </div>
  </div>
{/snippet}

{#snippet segment(id: string, label: string, opts: Option[], hint?: string)}
  <div class="row">
    <div class="text">
      <div class="label">{label}</div>
      {#if hint}<div class="hint">{hint}</div>{/if}
    </div>
    <div class="control segments" role="group" aria-label={label} data-testid="setting-{id}">
      {#each opts as o (o.label)}
        <button
          class="segment"
          aria-pressed={o.on}
          style={o.font ? `font-family: ${o.font}` : undefined}
          onclick={o.pick}>{o.label}</button
        >
      {/each}
    </div>
  </div>
{/snippet}

{#snippet range(
  id: string,
  label: string,
  limit: { min: number; max: number; step: number },
  value: number,
  shown: string,
  change: (v: number) => void,
)}
  <div class="row">
    <div class="text"><div class="label">{label}</div></div>
    <div class="control">
      <input
        type="range"
        aria-label={label}
        min={limit.min}
        max={limit.max}
        step={limit.step}
        {value}
        data-testid="setting-{id}"
        oninput={(e) => change(Number(inputValue(e)))}
      />
      <output>{shown}</output>
    </div>
  </div>
{/snippet}

{#snippet info(label: string, value: string, hint?: string, id?: string)}
  <div class="row">
    <div class="text">
      <div class="label">{label}</div>
      {#if hint}<div class="hint">{hint}</div>{/if}
    </div>
    <div class="control"><span class="value" data-testid={id}>{value}</span></div>
  </div>
{/snippet}

<div
  bind:this={root}
  class="screen"
  role="dialog"
  aria-modal="true"
  aria-label="Settings"
  tabindex="-1"
  data-testid="settings-screen"
>
  <header class="chrome-grain">
    <span class="brand"><span class="b">CHIBA</span><span class="c">READER</span></span>
    <button class="back glow-hover" onclick={onclose} data-testid="settings-back"
      ><Icon name="prev" size={16} />{backLabel}</button
    >
  </header>

  <div class="scroller" bind:this={scroller}>
    <div class="layout">
      <nav aria-label="Settings sections">
        <div class="kicker">SETTINGS</div>
        {#each sections as s (s.id)}
          <button
            aria-current={s.id === active ? "true" : undefined}
            data-testid="settings-nav-{s.id}"
            onclick={() => show(s.id)}>{s.label}</button
          >
        {/each}
      </nav>

      <section aria-labelledby="settings-title">
        <h1 id="settings-title">{licences.open ? "Third-party licences" : section.label}</h1>
        <p class="intro">
          {licences.open
            ? "ChibaReader is built with this open-source software, under these terms."
            : importMode && active === "library"
              ? "Books you import are kept inside the app."
              : section.intro}
        </p>

        {#if licences.open}
          <button class="action" onclick={() => (licences.open = false)} data-testid="licences-back"
            >Back to {section.label}</button
          >
          {#if licences.failed}
            <p class="note bad" role="alert">The licence list couldn't be loaded.</p>
          {:else if licences.text === null}
            <p class="note">Loading…</p>
          {:else}
            <pre class="licences" data-testid="licences-text">{licences.text}</pre>
          {/if}
        {:else if active === "appearance"}
          <div class="row">
            <div class="text">
              <div class="label">Theme</div>
              <div class="hint">Any interface palette with any page palette.</div>
            </div>
            <div class="control">
              <button class="action accent" onclick={onopentheme} data-testid="settings-open-theme"
                >Open theme mixer</button
              >
            </div>
          </div>
          {@render segment(
            "motion",
            "Motion",
            options(
              ["full", "subtle", "off"] as const,
              effects.motion,
              (m) => m[0].toUpperCase() + m.slice(1),
              (motion) => oneffects({ motion }),
            ),
            "Animations stay off when your system asks for reduced motion.",
          )}
          {#each effectToggles as t (t.key)}
            {@render toggle(t.key, t.label, effects[t.key], () => oneffects({ [t.key]: !effects[t.key] }))}
          {/each}
          {#if micaSupported}
            {@render toggle(
              "mica",
              "Translucent window (Mica)",
              effects.mica,
              () => oneffects({ mica: !effects.mica }),
              "Windows 11 only.",
            )}
          {/if}
          {#if onfullscreen}
            <div class="row">
              <div class="text"><div class="label">Window</div></div>
              <div class="control"><button class="action" onclick={onfullscreen}>Full screen</button></div>
            </div>
          {/if}
          <p class="note">Effects only touch the interface. The reading page always stays plain.</p>
        {:else if active === "reading"}
          {@render segment(
            "font",
            "Font",
            readingFonts.map((f) => ({
              label: f.label,
              on: settings.fontId === f.id,
              font: f.stack || undefined,
              pick: () => onsettings({ fontId: f.id }),
            })),
          )}
          {@render range(
            "font-size",
            "Text size",
            { ...limits.fontSize, step: 1 },
            settings.fontSize,
            `${settings.fontSize}px`,
            (fontSize) => onsettings({ fontSize }),
          )}
          {@render range(
            "line-height",
            "Line spacing",
            limits.lineHeight,
            settings.lineHeight,
            settings.lineHeight.toFixed(2),
            (lineHeight) => onsettings({ lineHeight }),
          )}
          {@render segment(
            "measure",
            "Line length",
            options(
              limits.measures,
              settings.measure,
              (m) => (m ? String(m) : "Wide"),
              (measure) => onsettings({ measure }),
            ),
            "Characters per line.",
          )}
          {@render toggle("justify", "Justify text", settings.justify, () =>
            onsettings({ justify: !settings.justify }),
          )}
          {@render toggle("hyphenate", "Hyphenation", settings.hyphenate, () =>
            onsettings({ hyphenate: !settings.hyphenate }),
          )}
          {@render toggle(
            "publisher",
            "Publisher styles",
            settings.publisherStyles,
            () => onsettings({ publisherStyles: !settings.publisherStyles }),
            "Keep the look the book was designed with.",
          )}
          {@render toggle(
            "scrolled",
            "Continuous scroll",
            settings.scrolled,
            () => onsettings({ scrolled: !settings.scrolled }),
            "Scroll through chapters instead of turning pages.",
          )}
          {@render toggle(
            "spread",
            "Two-page spread",
            settings.spread,
            () => onsettings({ spread: !settings.spread }),
            "When the window is wide enough.",
            settings.scrolled,
          )}
        {:else if active === "comfort"}
          {@render range(
            "warmth",
            "Warmth",
            { min: 0, max: 100, step: 5 },
            comfort.warmth,
            `${comfort.warmth}%`,
            (warmth) => oncomfort({ warmth }),
          )}
          {@render segment(
            "schedule",
            "Switch theme by time of day",
            scheduleModes.map(([mode, label]) => ({
              label,
              on: comfort.schedule.mode === mode,
              pick: () => oncomfort({ schedule: { ...comfort.schedule, mode } }),
            })),
            period ? `Showing the ${period} theme now.` : undefined,
          )}
          {#if comfort.schedule.mode !== "off"}
            {#each scheduleSlots as s (s.slot)}
              <div class="row">
                <div class="text"><div class="label">{s.label}</div></div>
                <div class="control">
                  <select
                    aria-label={s.label}
                    value={comfort.schedule[s.slot]}
                    onchange={(e) => oncomfort({ schedule: { ...comfort.schedule, [s.slot]: inputValue(e) } })}
                  >
                    {#each presets as p (p.id)}<option value={p.id}>{p.name}</option>{/each}
                  </select>
                  {#if comfort.schedule.mode === "times"}
                    <input
                      type="time"
                      aria-label="{s.label} starts at"
                      value={comfort.schedule[s.from]}
                      onchange={(e) => oncomfort({ schedule: { ...comfort.schedule, [s.from]: inputValue(e) } })}
                    />
                  {/if}
                </div>
              </div>
            {/each}
          {/if}
          {@render segment(
            "hide-chrome",
            "Hide interface",
            options(
              hideOptions,
              comfort.hideChromeAfter,
              (s) => (s ? `${s} s` : "Never"),
              (hideChromeAfter) => oncomfort({ hideChromeAfter }),
            ),
            "While reading, fade everything but the page after this long.",
          )}
          {@render toggle(
            "dim",
            "Focus dimming",
            comfort.dim,
            () => oncomfort({ dim: !comfort.dim }),
            importMode
              ? "Fade every paragraph but the one you're reading. Move with ↑/↓ on a hardware keyboard."
              : "Fade every paragraph but the one you're reading. Up and down keys move it.",
          )}
          {@render toggle(
            "ruler",
            "Reading ruler",
            comfort.ruler,
            () => oncomfort({ ruler: !comfort.ruler }),
            importMode
              ? "A band on the line you're reading. Move with ↑/↓ on a hardware keyboard."
              : "A band on the line you're reading. Up and down keys move it.",
          )}
          {@render segment(
            "break",
            "Break reminder",
            options(
              breakOptions,
              comfort.breakEvery,
              (m) => (m ? `${m} min` : "Off"),
              (breakEvery) => oncomfort({ breakEvery }),
            ),
          )}
          {@render toggle("session-timer", "Session timer", comfort.sessionTimer, () =>
            oncomfort({ sessionTimer: !comfort.sessionTimer }),
          )}
        {:else if active === "read-aloud"}
          {@render info("Voice", "Matches the book's language", "Choose a voice from the player while reading.")}
          {@render segment(
            "rate",
            "Speed",
            options(RATES, rate, (r) => `${r}×`, onrate),
          )}
          {#if platform === "android"}
            <p class="note">
              For the most natural sound, install or choose a voice in Android Settings → Accessibility → Text-to-speech
              output.
            </p>
          {:else if importMode}
            <p class="note">
              For the most natural sound, download Enhanced or Premium voices in iOS Settings → Accessibility → Spoken
              Content → Voices.
            </p>
          {:else if nativeQueue}
            <p class="note">
              For higher-quality system voices, download Enhanced or Premium voices in System Settings → Accessibility →
              Spoken Content → System Voice.
            </p>
          {/if}
          {#if !canSpeak}
            <p class="note">
              Read aloud needs system voices.{importMode ? "" : " On Linux, install speech-dispatcher."}
            </p>
          {/if}
        {:else if active === "library"}
          {#if importMode}
            {#if pro?.supported}
              <div class="row" data-testid="pro-status-row">
                <div class="text">
                  <div class="label">{pro.isPro ? "ChibaReader Pro" : "Library plan"}</div>
                  <div class="hint">
                    {#if pro.isPro}
                      Unlimited books unlocked · {bookCount} {bookCount === 1 ? "book" : "books"} in library.
                    {:else}
                      Free tier · {bookCount} of {pro.freeBookLimit} books. Unlock unlimited books with a one-time upgrade.
                    {/if}
                  </div>
                </div>
                <div class="control">
                  {#if !pro.isPro && onupgrade}
                    <button class="action accent" data-testid="upgrade-pro" onclick={onupgrade}>Upgrade to Pro</button>
                  {/if}
                  {#if onrestore}
                    <button
                      class="action"
                      data-testid="restore-purchases"
                      disabled={restoring}
                      onclick={restorePurchases}
                    >
                      {restoring ? "Restoring…" : "Restore Purchases"}
                    </button>
                  {/if}
                </div>
              </div>
              {#if restoreNotice}
                <p class="note" class:bad={restoreNotice.bad} role="status">{restoreNotice.text}</p>
              {/if}
            {/if}
            <p class="note first">Use Import on the library screen to add EPUBs and PDFs.</p>
          {:else}
            {#each folders as f (f.id)}
              <div class="row">
                <div class="text">
                  <div class="label path" title={f.path}>{f.path}</div>
                  {#if f.calibre}<div class="hint">Calibre library: its metadata and covers are used.</div>{/if}
                </div>
                <div class="control">
                  <button class="action" aria-label="Remove {f.path}" onclick={() => onremovefolder(f.id)}
                    >Remove</button
                  >
                </div>
              </div>
            {:else}
              <p class="note first">No folders yet.</p>
            {/each}
            <div class="actions">
              <button class="action accent" onclick={onaddfolder}>Add folder…</button>
              {#if folders.length}
                <button class="action" disabled={scanning} onclick={onrescan}
                  >{scanning ? "Scanning…" : "Rescan"}</button
                >
              {/if}
            </div>
            {#if error}<p class="note bad" role="alert">{error}</p>{/if}
            <p class="note">
              Add a Calibre library's folder to use its metadata and covers. Removing a folder keeps reading progress;
              only unopened books leave.
            </p>
            {#if removed}
              <div class="row" data-testid="removed-books">
                <div class="text">
                  <div class="label">Removed books</div>
                  <div class="hint">
                    {removed === 1 ? "1 book was" : `${removed} books were`} removed from the library. The files are where
                    they were.
                  </div>
                </div>
                <div class="control">
                  <button class="action" data-testid="restore-removed" onclick={onrestoreremoved}>Restore</button>
                </div>
              </div>
            {/if}
          {/if}
          {#if textIndex && textIndex.total}
            <div class="row" data-testid="text-index-status">
              <div class="text">
                <div class="label">Text search index</div>
                <div class="hint">{textIndex.indexed} of {textIndex.total} books</div>
              </div>
              {#if textIndex.indexed < textIndex.total || textIndex.paused}
                <div class="control">
                  <button class="action" onclick={() => ontextpause(!textIndex.paused)}
                    >{textIndex.paused ? "Resume" : "Pause"}</button
                  >
                </div>
              {/if}
            </div>
          {/if}
        {:else if active === "lookup"}
          {@render info("Offline dictionary", "English, WordNet 3.1", "Always available, on this device.")}
          {@render toggle(
            "online-lookup",
            "Online lookup",
            online,
            () => {
              online = !online;
              saveOnlineLookup(online);
            },
            "Sends the selected text, and nothing else, to Wiktionary and Wikipedia.",
          )}
        {:else}
          {#if autoUpdate === null}
            {@render info(
              "Updates",
              "Handled by your system",
              importMode
                ? "Your device's app store keeps ChibaReader up to date."
                : "Your package manager keeps ChibaReader up to date.",
            )}
          {:else}
            {@render toggle(
              "auto-update",
              "Check for updates",
              autoUpdate,
              () => onautoupdate(!autoUpdate),
              "Once a day, ChibaReader asks GitHub whether a newer release exists.",
            )}
          {/if}
          {@render info("Version", version || "Unknown", undefined, "settings-version")}
          {@render info("Licence", "MIT")}
          <div class="row">
            <div class="text">
              <div class="label">Third-party licences</div>
              <div class="hint">The open-source software inside ChibaReader, and its terms.</div>
            </div>
            <div class="control">
              <button class="action" onclick={openLicences} data-testid="settings-licences">View</button>
            </div>
          </div>
        {/if}
      </section>
    </div>
  </div>
</div>

<style>
  .screen {
    position: fixed;
    inset: 0;
    z-index: 28;
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--ui);
    outline: none;
  }
  header {
    position: relative;
    flex: none;
    min-height: 56px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: calc(6px + var(--safe-top)) max(20px, var(--safe-right)) 6px max(20px, var(--safe-left));
    box-sizing: border-box;
    background: var(--surface);
    border-bottom: 1px solid var(--line);
  }
  .brand {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.16em;
  }
  .brand::before {
    content: "";
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 8px var(--glow, var(--accent));
    flex: none;
  }
  .b {
    color: var(--ui);
    font-weight: 700;
  }
  .c {
    color: var(--muted);
    font-weight: 500;
  }
  button {
    font: inherit;
    cursor: pointer;
  }
  button:disabled {
    cursor: default;
    opacity: 0.45;
  }
  .back {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 16px 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font-size: 14px;
  }
  .scroller {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
  }
  .layout {
    display: flex;
    flex-wrap: wrap;
    gap: 32px;
    max-width: 1120px;
    margin: 0 auto;
    padding: 32px max(24px, var(--safe-right)) calc(48px + var(--safe-bottom)) max(24px, var(--safe-left));
    box-sizing: border-box;
  }
  nav {
    flex: 1 1 220px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .kicker {
    padding: 0 12px 12px;
    font:
      500 11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.32em;
    color: var(--accent);
  }
  nav button {
    min-height: 44px;
    padding: 0 12px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font-size: 15px;
    text-align: left;
  }
  @media (hover: hover) {
    nav button:hover {
      background: var(--raised);
    }
  }
  nav button[aria-current] {
    background: var(--raised);
    color: var(--accent);
  }
  section {
    flex: 999 1 560px;
    min-width: 0;
  }
  h1 {
    margin: 0;
    font-size: 30px;
    font-weight: 500;
  }
  .intro {
    margin: 8px 0 20px;
    font-size: 15px;
    line-height: 1.5;
    color: var(--muted);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 32px;
    padding: 12px 0;
    border-bottom: 1px solid var(--line);
  }
  .text {
    flex: 1 1 260px;
    min-width: 0;
  }
  .label {
    font-size: 15px;
  }
  .path {
    overflow-wrap: anywhere;
  }
  .hint {
    margin-top: 3px;
    font-size: 13px;
    line-height: 1.45;
    color: var(--muted);
  }
  .control {
    flex: 0 1 auto;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .segments {
    gap: 4px;
  }
  .segment {
    min-width: 44px;
    min-height: 44px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font-size: 14px;
  }
  @media (hover: hover) {
    .segment:hover {
      background: var(--raised);
    }
  }
  .segment[aria-pressed="true"] {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--surface);
  }
  .switch {
    position: relative;
    width: 52px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: transparent;
  }
  .track {
    position: absolute;
    left: 4px;
    top: 11px;
    width: 44px;
    height: 22px;
    border-radius: 11px;
    background: var(--raised);
    box-shadow: inset 0 0 0 1px var(--line);
    transition: background-color 0.15s;
  }
  .knob {
    position: absolute;
    left: 7px;
    top: 14px;
    width: 16px;
    height: 16px;
    border-radius: 8px;
    background: var(--muted);
    transition: transform 0.15s;
  }
  .switch[aria-checked="true"] .track {
    background: var(--accent);
  }
  .switch[aria-checked="true"] .knob {
    transform: translateX(22px);
    background: var(--surface);
  }
  :global(html[data-motion="off"]) .track,
  :global(html[data-motion="off"]) .knob {
    transition: none;
  }
  input[type="range"] {
    width: 200px;
    max-width: 100%;
    height: 44px;
    margin: 0;
    accent-color: var(--accent);
  }
  output {
    min-width: 52px;
    font:
      13px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--accent);
  }
  .value {
    font-size: 14px;
    color: var(--muted);
  }
  select,
  input[type="time"] {
    min-height: 44px;
    padding: 0 10px;
    box-sizing: border-box;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 14px;
  }
  .action {
    min-height: 44px;
    padding: 0 16px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--raised);
    color: var(--ui);
    font-size: 14px;
  }
  .action.accent {
    border-color: var(--accent);
    background: transparent;
    color: var(--accent);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 16px;
  }
  .note {
    margin: 18px 0 0;
    font-size: 14px;
    line-height: 1.5;
    color: var(--muted);
  }
  .note.first {
    margin-top: 0;
  }
  .note.bad {
    color: var(--ui);
  }
  .licences {
    margin: 20px 0 0;
    padding: 16px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ui);
    font:
      12px/1.5 "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    -webkit-user-select: text;
  }
  @media (max-width: 840px) {
    .layout {
      gap: 16px;
      padding-top: 16px;
    }
    nav {
      flex: none;
      width: 100%;
      flex-direction: row;
      overflow-x: auto;
      gap: 6px;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--line);
      scrollbar-width: none;
    }
    nav::-webkit-scrollbar {
      display: none;
    }
    .kicker {
      display: none;
    }
    nav button {
      flex: none;
      white-space: nowrap;
      padding: 0 14px;
      border: 1px solid var(--line);
    }
    nav button[aria-current] {
      border-color: var(--accent);
    }
  }
  button:focus-visible,
  input:focus-visible,
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
