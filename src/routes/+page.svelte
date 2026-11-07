<script lang="ts">
  // M1 reading shell: real open flow (#13). Library (#35), theming (#24) and the full
  // chrome from the approved mockups (#22) build on this.
  import { onMount } from "svelte";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import { Reader, type BookInfo, type ReaderLocation } from "@chibareader/reader-core";
  import { initialBookPath, pickBookPath, registerBook } from "$lib/books";

  let container: HTMLDivElement;
  let reader: Reader | null = null;
  let info = $state<BookInfo | null>(null);
  let location = $state<ReaderLocation | null>(null);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let dragging = $state(false);

  // Archivist page palette (owner's favourite) until the theme engine lands.
  const page = { ink: "#e6dfcc", page: "#11162a", fontFamily: "'Literata', Georgia, serif" };

  async function openPath(path: string) {
    error = null;
    loading = true;
    try {
      const { url } = await registerBook(path);
      reader?.close();
      reader?.view.remove();
      reader = new Reader(container, { animated: true }, page);
      reader.addEventListener("relocate", (e) => (location = (e as CustomEvent<ReaderLocation>).detail));
      info = await reader.open(url);
    } catch (e) {
      info = null;
      location = null;
      error = friendly(e);
    } finally {
      loading = false;
    }
  }

  const friendly = (e: unknown) => {
    // Rust registration errors (strings) are already written for people; pass them through.
    if (typeof e === "string") return e;
    const msg = e instanceof Error ? e.message : String(e);
    if (/central directory|zip/i.test(msg)) return "This file looks damaged: it is not a readable EPUB archive.";
    if (/not supported/i.test(msg)) return "This file type is not supported. ChibaReader opens DRM-free EPUB books.";
    return msg;
  };

  async function chooseFile() {
    const path = await pickBookPath();
    if (path) await openPath(path);
  }

  onMount(() => {
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "enter" || p.type === "over") dragging = true;
      else if (p.type === "leave") dragging = false;
      else if (p.type === "drop") {
        dragging = false;
        const epub = p.paths.find((path) => path.toLowerCase().endsWith(".epub"));
        if (epub) openPath(epub);
        else if (p.paths.length) error = "Drop an .epub file to open it.";
      }
    });
    initialBookPath().then((path) => {
      if (path) openPath(path);
    });
    // E2E builds only (vite --mode e2e): tauri-driver cannot pass app arguments, so tests
    // open books through the same registration path the dialog and drop handlers use.
    if (import.meta.env.VITE_E2E === "true") Object.assign(window, { __chibaTest: { openPath } });
    return () => {
      unlisten.then((fn) => fn());
      reader?.close();
    };
  });

  function onKey(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
      event.preventDefault();
      chooseFile();
    }
    if (event.key === "ArrowRight" || event.key === "PageDown" || event.key === " ") reader?.right();
    if (event.key === "ArrowLeft" || event.key === "PageUp") reader?.left();
  }
</script>

<svelte:window onkeydown={onKey} />

<main data-dragging={dragging}>
  <header>
    <span class="brand"><span class="brass">CHIBA</span><span class="cyan">READER</span></span>
    <span class="title" data-testid="book-title">{info ? info.title : ""}</span>
    <button class="open" onclick={chooseFile} data-testid="open-button">Open EPUB…</button>
  </header>

  <div class="stage">
    <!-- Always laid out: foliate paginates against this element's size, even while opening. -->
    <div class="reader" bind:this={container}></div>
    {#if !info}
      <div class="empty">
        {#if loading}
          <p class="hint">Retrieving from the archive…</p>
        {:else}
          <p class="kicker">NO BOOK OPEN</p>
          <p class="hint">Drop an EPUB here, or</p>
          <button class="open big" onclick={chooseFile}>Open EPUB…</button>
          <p class="keys">Ctrl + O</p>
        {/if}
      </div>
    {/if}
    {#if error}<p class="error" role="alert" data-testid="error">{error}</p>{/if}
  </div>

  <footer>
    <span class="hud" data-testid="progress" data-fraction={location?.fraction ?? ""}>
      {location ? `${Math.round(location.fraction * 100)}%` : ""}
    </span>
    <span class="hud muted">{location?.tocLabel ?? ""}</span>
  </footer>
</main>

<style>
  :global(html, body) {
    margin: 0;
    height: 100%;
    background: #0b1020;
    color: #d6dae6;
    font-family: "Segoe UI", system-ui, sans-serif;
  }
  main {
    display: grid;
    grid-template-rows: 48px 1fr 36px;
    height: 100vh;
  }
  main[data-dragging="true"] .stage {
    outline: 2px dashed #5ce1e6;
    outline-offset: -12px;
  }
  header,
  footer {
    display: flex;
    gap: 16px;
    align-items: center;
    padding: 0 16px;
    background: #0e1426;
  }
  header {
    border-bottom: 1px solid #5ce1e624;
  }
  footer {
    border-top: 1px solid #5ce1e624;
  }
  .brand {
    letter-spacing: 0.32em;
    font-size: 12px;
    font-weight: 600;
  }
  .brass {
    color: #c9a227;
  }
  .cyan {
    color: #5ce1e6;
  }
  .title {
    flex: 1;
    text-align: center;
    color: #8f97ad;
    font-size: 13px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .open {
    height: 32px;
    padding: 0 12px;
    border: 1px solid #5ce1e6;
    border-radius: 6px;
    background: transparent;
    color: #5ce1e6;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .open.big {
    height: 44px;
    padding: 0 20px;
    font-size: 15px;
  }
  .stage {
    position: relative;
    min-height: 0;
    padding: 16px 24px;
  }
  .reader {
    height: 100%;
    background: #11162a;
    border-radius: 6px;
    box-shadow:
      0 24px 60px rgba(0, 0, 0, 0.45),
      0 0 0 1px rgba(201, 162, 39, 0.28);
  }
  .empty {
    position: absolute;
    inset: 0;
    background: #0b1020;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }
  .kicker {
    margin: 0;
    font-family: "Cascadia Mono", ui-monospace, monospace;
    font-size: 11px;
    letter-spacing: 0.3em;
    color: #5ce1e6;
  }
  .hint {
    margin: 0;
    color: #8f97ad;
  }
  .keys {
    margin: 4px 0 0;
    font-family: "Cascadia Mono", ui-monospace, monospace;
    font-size: 11px;
    color: #8f97ad;
  }
  .error {
    position: absolute;
    left: 50%;
    bottom: 24px;
    transform: translateX(-50%);
    margin: 0;
    padding: 10px 16px;
    border: 1px solid #ff6aa2;
    border-radius: 8px;
    background: #151c34;
    color: #ff9cc0;
  }
  .hud {
    font-family: "Cascadia Mono", ui-monospace, monospace;
    font-size: 12px;
    color: #5ce1e6;
  }
  .hud.muted {
    color: #8f97ad;
  }
</style>
