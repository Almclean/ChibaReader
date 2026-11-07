<script lang="ts">
  // Temporary M0 shell: proves reader-core renders inside the Tauri WebView.
  // Real open flow (#13), library (#35) and theming (#24) replace this.
  import { onMount } from "svelte";
  import { Reader, type BookInfo, type ReaderLocation } from "@chibareader/reader-core";

  let container: HTMLDivElement;
  let reader: Reader | null = null;
  let info = $state<BookInfo | null>(null);
  let location = $state<ReaderLocation | null>(null);
  let error = $state<string | null>(null);

  onMount(() => {
    reader = new Reader(container);
    reader.addEventListener("relocate", (e) => (location = (e as CustomEvent<ReaderLocation>).detail));
    return () => reader?.close();
  });

  async function openFile(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file || !reader) return;
    error = null;
    try {
      info = await reader.open(file);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function onKey(event: KeyboardEvent) {
    if (event.key === "ArrowRight" || event.key === "PageDown") reader?.right();
    if (event.key === "ArrowLeft" || event.key === "PageUp") reader?.left();
  }
</script>

<svelte:window onkeydown={onKey} />

<main>
  <header>
    <span class="brand">ChibaReader</span>
    <label class="open">
      Open EPUB
      <input type="file" accept=".epub,application/epub+zip" onchange={openFile} />
    </label>
    {#if info}<span class="title">{info.title}</span>{/if}
    {#if location}<span class="hud">{Math.round(location.fraction * 100)}%</span>{/if}
  </header>
  {#if error}<p class="error">{error}</p>{/if}
  <div class="reader" bind:this={container}></div>
</main>

<style>
  :global(html, body) {
    margin: 0;
    height: 100%;
    background: #0b1020;
    color: #e6dfcc;
    font-family: "Segoe UI", system-ui, sans-serif;
  }
  main {
    display: grid;
    grid-template-rows: auto auto 1fr;
    height: 100vh;
  }
  header {
    display: flex;
    gap: 16px;
    align-items: center;
    padding: 8px 16px;
    border-bottom: 1px solid #5ce1e633;
  }
  .brand {
    color: #5ce1e6;
    letter-spacing: 0.2em;
    text-transform: uppercase;
    font-size: 12px;
  }
  .open {
    cursor: pointer;
    padding: 4px 10px;
    border: 1px solid #5ce1e6;
    border-radius: 4px;
    font-size: 13px;
  }
  .open input {
    display: none;
  }
  .title {
    opacity: 0.8;
  }
  .hud {
    margin-left: auto;
    font-family: "Cascadia Mono", ui-monospace, monospace;
    color: #5ce1e6;
  }
  .error {
    color: #ff2e88;
    padding: 0 16px;
  }
  .reader {
    min-height: 0;
  }
</style>
