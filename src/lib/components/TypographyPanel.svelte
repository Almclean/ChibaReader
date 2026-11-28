<script lang="ts">
  // Typography panel (#18): font, size, line height, line length, justification, hyphenation,
  // publisher styles and the two-page spread. Changes apply live.
  import { readingFonts } from "$lib/fonts";
  import { limits, type ReadingSettings } from "$lib/settings";
  import Icon from "./Icon.svelte";

  import type { Snippet } from "svelte";

  let {
    settings,
    fixedLayout = false,
    onchange,
    onclose,
    children,
  }: {
    settings: ReadingSettings;
    fixedLayout?: boolean;
    onchange: (patch: Partial<ReadingSettings>) => void;
    onclose: () => void;
    /** Extra controls at the foot of the panel. */
    children?: Snippet;
  } = $props();

  const step = (v: number, d: number, min: number, max: number) => Math.min(max, Math.max(min, +(v + d).toFixed(2)));
  const numericZoom = $derived(typeof settings.pdfZoom === "number" ? settings.pdfZoom : 1);
  const toggles: { key: "justify" | "hyphenate" | "publisherStyles" | "spread" | "scrolled"; label: string }[] = [
    { key: "justify", label: "Justify text" },
    { key: "hyphenate", label: "Hyphenation" },
    { key: "publisherStyles", label: "Use publisher styles" },
    { key: "scrolled", label: "Continuous scroll" },
    { key: "spread", label: "Two-page spread" },
  ];
  const pdfToggles: { key: "scrolled" | "spread" | "pdfOriginalColors"; label: string }[] = [
    { key: "scrolled", label: "Continuous scroll" },
    { key: "spread", label: "Two-page spread" },
    { key: "pdfOriginalColors", label: "Keep original PDF colours" },
  ];
</script>

<div class="panel" role="dialog" aria-label={fixedLayout ? "Page & Zoom" : "Typography"} data-testid="typography-panel">
  <header>
    <span class="kicker">{fixedLayout ? "PDF VIEW" : "TYPOGRAPHY"}</span>
    <button class="icon" aria-label="Close typography" onclick={onclose}><Icon name="close" size={16} /></button>
  </header>

  {#if fixedLayout}
    <div class="row">
      <span>Fit</span>
      <div class="segmented" role="radiogroup" aria-label="Page fit">
        <button
          role="radio"
          aria-checked={settings.pdfZoom === "fit-page"}
          onclick={() => onchange({ pdfZoom: "fit-page" })}>Fit page</button
        >
        <button
          role="radio"
          aria-checked={settings.pdfZoom === "fit-width"}
          onclick={() => onchange({ pdfZoom: "fit-width" })}>Fit width</button
        >
      </div>
    </div>
    <div class="row">
      <span>Zoom</span>
      <div class="stepper">
        <button aria-label="Zoom out" onclick={() => onchange({ pdfZoom: step(numericZoom, -0.25, 0.5, 3) })}>−</button>
        <output data-testid="pdf-zoom"
          >{typeof settings.pdfZoom === "number" ? `${Math.round(numericZoom * 100)}%` : "Auto"}</output
        >
        <button aria-label="Zoom in" onclick={() => onchange({ pdfZoom: step(numericZoom, 0.25, 0.5, 3) })}>+</button>
      </div>
    </div>
    <div class="toggles">
      {#each pdfToggles as t (t.key)}
        <button
          class="toggle"
          aria-pressed={settings[t.key]}
          disabled={t.key === "spread" && settings.scrolled}
          data-testid="toggle-{t.key}"
          onclick={() => onchange({ [t.key]: !settings[t.key] })}
        >
          {t.label}<span class="switch" aria-hidden="true"><span></span></span>
        </button>
      {/each}
    </div>
  {:else}
    <div class="fonts" role="radiogroup" aria-label="Font">
      {#each readingFonts as f (f.id)}
        <button
          role="radio"
          aria-checked={settings.fontId === f.id}
          class:selected={settings.fontId === f.id}
          style="font-family: {f.stack}"
          onclick={() => onchange({ fontId: f.id })}
          >{f.label}{#if f.note}<span class="note">{f.note}</span>{/if}</button
        >
      {/each}
    </div>

    <div class="row">
      <span>Size</span>
      <div class="stepper">
        <button
          aria-label="Smaller text"
          onclick={() => onchange({ fontSize: step(settings.fontSize, -1, limits.fontSize.min, limits.fontSize.max) })}
          >−</button
        >
        <output data-testid="font-size">{settings.fontSize}px</output>
        <button
          aria-label="Larger text"
          onclick={() => onchange({ fontSize: step(settings.fontSize, 1, limits.fontSize.min, limits.fontSize.max) })}
          >+</button
        >
      </div>
    </div>
    <div class="row">
      <span>Line height</span>
      <div class="stepper">
        <button
          aria-label="Tighter lines"
          onclick={() =>
            onchange({
              lineHeight: step(
                settings.lineHeight,
                -limits.lineHeight.step,
                limits.lineHeight.min,
                limits.lineHeight.max,
              ),
            })}>−</button
        >
        <output>{settings.lineHeight.toFixed(2)}</output>
        <button
          aria-label="Looser lines"
          onclick={() =>
            onchange({
              lineHeight: step(
                settings.lineHeight,
                limits.lineHeight.step,
                limits.lineHeight.min,
                limits.lineHeight.max,
              ),
            })}>+</button
        >
      </div>
    </div>
    <div class="row">
      <span>Line length</span>
      <div class="segmented" role="radiogroup" aria-label="Line length">
        {#each limits.measures as m (m)}
          <button role="radio" aria-checked={settings.measure === m} onclick={() => onchange({ measure: m })}
            >{m ? `${m}ch` : "Wide"}</button
          >
        {/each}
      </div>
    </div>

    <div class="toggles">
      {#each toggles as t (t.key)}
        <button
          class="toggle"
          aria-pressed={settings[t.key]}
          disabled={t.key === "spread" && settings.scrolled}
          data-testid="toggle-{t.key}"
          onclick={() => onchange({ [t.key]: !settings[t.key] })}
        >
          {t.label}<span class="switch" aria-hidden="true"><span></span></span>
        </button>
      {/each}
    </div>
  {/if}

  {@render children?.()}
</div>

<style>
  .panel {
    width: 360px;
    max-width: calc(100vw - 32px);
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
  .kicker {
    font:
      500 12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--accent);
  }
  .fonts {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .fonts button {
    min-height: 40px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font-size: 16px;
    cursor: pointer;
  }
  .fonts button.selected {
    border-color: var(--accent);
    background: var(--surface);
  }
  .note {
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 14px;
  }
  .stepper {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .stepper button {
    width: 40px;
    height: 34px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font-size: 18px;
    cursor: pointer;
  }
  output {
    min-width: 48px;
    text-align: center;
    font:
      13px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
  }
  .segmented {
    display: flex;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
  }
  .segmented button {
    height: 34px;
    padding: 0 10px;
    border: 0;
    background: transparent;
    color: var(--ui);
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    cursor: pointer;
  }
  .segmented button[aria-checked="true"] {
    background: var(--accent);
    color: var(--surface);
  }
  .toggles {
    display: flex;
    flex-direction: column;
    border-top: 1px solid var(--line);
    padding-top: 8px;
  }
  .toggle {
    min-height: 40px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    border: 0;
    background: transparent;
    color: var(--ui);
    font: inherit;
    font-size: 14px;
    cursor: pointer;
    padding: 0;
  }
  .switch {
    width: 36px;
    height: 20px;
    border-radius: 10px;
    background: var(--line);
    position: relative;
    transition: background-color 0.15s;
  }
  .switch span {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 14px;
    height: 14px;
    border-radius: 7px;
    background: var(--muted);
    transition: transform 0.15s;
  }
  .toggle[aria-pressed="true"] .switch {
    background: var(--accent);
  }
  .toggle[aria-pressed="true"] .switch span {
    transform: translateX(16px);
    background: var(--surface);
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
  button:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
