<script lang="ts">
  // Quote card preview (#47): the highlight in the current palette; copy or save as PNG.
  import { onMount } from "svelte";
  import { saveExport } from "$lib/books";
  import { fileSafe } from "$lib/annotations";
  import { cardPng, drawCard, type CardContent } from "$lib/quote-card";
  import type { ChromePalette, PagePalette } from "$lib/theme/palettes";
  import Icon from "./Icon.svelte";

  let {
    content,
    chrome,
    page,
    onclose,
  }: { content: CardContent; chrome: ChromePalette; page: PagePalette; onclose: () => void } = $props();

  let canvas: HTMLCanvasElement;
  let drawn = $state(false);
  let status = $state("");

  onMount(async () => {
    await document.fonts.ready;
    drawCard(content, chrome, page, canvas);
    drawn = true;
  });

  async function copy() {
    if (!drawn) return;
    try {
      const blob = new Blob([new Uint8Array(await cardPng(canvas))], { type: "image/png" });
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      status = "Copied";
    } catch {
      status = "Couldn't copy: save it instead";
    }
  }

  async function save() {
    if (!drawn) return;
    if (await saveExport(`${fileSafe(content.title)} - quote.png`, "png", await cardPng(canvas))) status = "Saved";
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="scrim" onclick={onclose}></div>
<div
  class="dialog"
  role="dialog"
  aria-modal="true"
  aria-label="Quote card"
  tabindex="-1"
  data-testid="quote-dialog"
  onkeydown={(e) => e.key === "Escape" && onclose()}
>
  <canvas class="preview" bind:this={canvas} data-testid="quote-canvas"></canvas>
  <div class="actions">
    <span class="status" role="status">{status}</span>
    <button onclick={copy}><Icon name="copy" size={16} />Copy</button>
    <button class="primary" onclick={save}>Save PNG…</button>
    <button aria-label="Close" onclick={onclose}><Icon name="close" size={16} /></button>
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 30;
    background: rgba(0, 0, 0, 0.5);
  }
  .dialog {
    position: fixed;
    z-index: 31;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: min(640px, calc(100vw - 32px));
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--raised);
    box-shadow: 0 30px 80px rgba(0, 0, 0, 0.5);
  }
  .preview {
    width: 100%;
    height: auto;
    border-radius: 8px;
    display: block;
  }
  .actions {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: flex-end;
  }
  .status {
    margin-right: auto;
    font-size: 12px;
    color: var(--muted);
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .primary {
    border-color: var(--accent);
    color: var(--accent);
  }
</style>
