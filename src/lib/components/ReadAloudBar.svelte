<script lang="ts">
  // Read-aloud controls (#52): play/pause, paragraph back and forward, speed and voice.
  import type { ReadAloudState } from "@chibareader/reader-core";
  import { RATES } from "$lib/speech";
  import Icon from "./Icon.svelte";

  let {
    state,
    rate,
    voice,
    voices,
    onplay,
    onskip,
    onrate,
    onvoice,
    onclose,
  }: {
    state: ReadAloudState;
    rate: number;
    voice: string | null;
    /** Voices for the book's language, best first. */
    voices: { id: string; name: string }[];
    onplay: () => void;
    onskip: (delta: 1 | -1) => void;
    onrate: (rate: number) => void;
    onvoice: (voice: string | null) => void;
    onclose: () => void;
  } = $props();
</script>

<div class="bar" role="toolbar" aria-label="Read aloud" data-testid="read-aloud-bar">
  <button
    class="tool"
    aria-label="Previous paragraph"
    title="Previous paragraph"
    disabled={state === "stopped"}
    onclick={() => onskip(-1)}><Icon name="rewind" size={18} /></button
  >
  <button
    class="tool play"
    aria-label={state === "playing" ? "Pause" : "Read aloud"}
    title={state === "playing" ? "Pause" : state === "paused" ? "Resume" : "Read aloud from this page"}
    data-testid="read-aloud-play"
    onclick={onplay}><Icon name={state === "playing" ? "pause" : "play"} size={18} /></button
  >
  <button
    class="tool"
    aria-label="Next paragraph"
    title="Next paragraph"
    disabled={state === "stopped"}
    onclick={() => onskip(1)}><Icon name="forward" size={18} /></button
  >
  <span class="sep" aria-hidden="true"></span>
  <label>
    <span class="sr">Speed</span>
    <select value={rate} onchange={(e) => onrate(Number(e.currentTarget.value))} data-testid="read-aloud-rate">
      {#each RATES as r (r)}
        <option value={r}>{r}×</option>
      {/each}
    </select>
  </label>
  <label>
    <span class="sr">Voice</span>
    <select
      value={voice ?? ""}
      onchange={(e) => onvoice(e.currentTarget.value || null)}
      disabled={!voices.length}
      data-testid="read-aloud-voice"
    >
      <option value="">{voices.length ? "Default voice" : "No voices for this language"}</option>
      {#each voices as v (v.id)}
        <option value={v.id}>{v.name}</option>
      {/each}
    </select>
  </label>
  <button class="tool" aria-label="Stop reading aloud" title="Stop" onclick={onclose}
    ><Icon name="close" size={16} /></button
  >
</div>

<style>
  .bar {
    position: fixed;
    left: 50%;
    bottom: 64px;
    transform: translateX(-50%);
    z-index: 24;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 8px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--raised);
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.4);
    max-width: calc(100vw - 32px);
  }
  :global(html[data-touch="on"]) .bar {
    bottom: calc(env(safe-area-inset-bottom) + 64px);
  }
  :global(html[data-touch="on"]) .tool {
    width: 44px;
    height: 44px;
  }
  :global(html[data-touch="on"]) select {
    height: 44px;
  }
  :global(html[data-compact]) .bar {
    left: 12px;
    right: 12px;
    bottom: calc(env(safe-area-inset-bottom) + 116px);
    transform: none;
    flex-wrap: wrap;
    justify-content: center;
    max-width: none;
  }
  :global(html[data-compact="short"]) .bar {
    left: 50%;
    right: auto;
    bottom: calc(env(safe-area-inset-bottom) + 60px);
    transform: translateX(-50%);
    flex-wrap: nowrap;
    width: max-content;
    max-width: calc(100vw - 24px);
  }
  /* Everything stays on one row: the voice list gives up its width first. */
  :global(html[data-compact="narrow"]) .bar {
    flex-wrap: nowrap;
  }
  :global(html[data-compact="narrow"]) .sep {
    display: none;
  }
  :global(html[data-compact="narrow"]) label:has(select[data-testid="read-aloud-voice"]) {
    flex: 1;
    min-width: 0;
    margin-left: 0;
  }
  :global(html[data-compact="narrow"]) select[data-testid="read-aloud-voice"] {
    width: 100%;
    max-width: none;
  }
  .tool {
    width: 32px;
    height: 32px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ui);
    cursor: pointer;
  }
  @media (hover: hover) {
    .tool:hover:not(:disabled) {
      background: var(--surface);
    }
  }
  .tool:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .play {
    color: var(--accent);
  }
  .sep {
    width: 1px;
    height: 20px;
    background: var(--line);
    margin: 0 4px;
  }
  select {
    height: 30px;
    padding: 0 6px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 13px;
    max-width: 220px;
  }
  label + label {
    margin-left: 4px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
</style>
