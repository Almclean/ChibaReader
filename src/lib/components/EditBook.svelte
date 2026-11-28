<script lang="ts">
  // Edit a book's details (#39). Edits live in ChibaReader's library, never in the EPUB, and
  // "Reset to original" removes them. Open Library lookup is opt-in: nothing is sent until the
  // user clicks "Look up".
  import {
    chooseCover,
    coverUrl,
    editBook,
    lookupOpenLibrary,
    resetBook,
    useOpenLibraryCover,
    type LibraryBook,
    type LookupResult,
  } from "$lib/books";
  import { displayTitle } from "$lib/library";
  import Icon from "./Icon.svelte";

  let {
    book,
    coverVersion = 0,
    onclose,
    onchanged,
  }: {
    book: LibraryBook;
    coverVersion?: number;
    onclose: () => void;
    onchanged: (coverChanged: boolean) => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  const initial = {
    title: displayTitle(book),
    author: book.author ?? "",
    series: book.series ?? "",
    index: book.seriesIndex,
  };
  let title = $state(initial.title);
  let author = $state(initial.author);
  let series = $state(initial.series);
  let seriesIndex = $state<number | null>(initial.index);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let results = $state<LookupResult[] | null>(null);
  let localVersion = $state(0);

  async function run(fn: () => Promise<unknown>) {
    busy = true;
    error = null;
    try {
      await fn();
    } catch (e) {
      error = typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  const save = () =>
    run(async () => {
      await editBook(book.key, { title, author, series, seriesIndex: series.trim() ? seriesIndex : null });
      onchanged(false);
      onclose();
    });

  const reset = () =>
    run(async () => {
      await resetBook(book.key);
      onchanged(true);
      onclose();
    });

  const pickCover = () =>
    run(async () => {
      if (await chooseCover(book.key)) {
        localVersion++;
        onchanged(true);
      }
    });

  const lookup = () => run(async () => (results = await lookupOpenLibrary(title, author)));

  const use = (r: LookupResult) =>
    run(async () => {
      title = r.title;
      if (r.author) author = r.author;
      if (r.series) series = r.series;
      if (r.coverId) {
        await useOpenLibraryCover(book.key, r.coverId);
        localVersion++;
        onchanged(true);
      }
      results = null;
    });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="scrim" onclick={onclose}></div>
<div
  class="dialog"
  role="dialog"
  aria-modal="true"
  aria-label="Edit book details"
  tabindex="-1"
  data-testid="edit-book"
  onkeydown={(e) => e.key === "Escape" && onclose()}
>
  <header>
    <span class="kicker">EDIT DETAILS</span>
    <button class="icon" aria-label="Close" onclick={onclose}><Icon name="close" size={16} /></button>
  </header>
  <div class="body">
    <div class="cover">
      {#if book.hasCover || localVersion}
        <img src={coverUrl(book.key, coverVersion + localVersion)} alt="" />
      {:else}
        <span class="ph">{title}</span>
      {/if}
      <button class="link" onclick={pickCover} disabled={busy}>Change cover…</button>
    </div>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label>Title <input bind:value={title} data-testid="edit-title" /></label>
      <label>Author <input bind:value={author} placeholder="Several: A & B" data-testid="edit-author" /></label>
      <div class="pair">
        <label class="grow">Series <input bind:value={series} data-testid="edit-series" /></label>
        <label class="num"
          >No. <input type="number" min="0" step="0.5" bind:value={seriesIndex} disabled={!series.trim()} /></label
        >
      </div>
      <p class="note">Changes stay in your library. The EPUB file is never modified.</p>
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="actions">
        <button type="button" class="link" onclick={lookup} disabled={busy || !title.trim()} data-testid="lookup"
          >Look up on Open Library</button
        >
        {#if book.edited}<button type="button" class="link" onclick={reset} disabled={busy}>Reset to original</button
          >{/if}
        <span class="spacer"></span>
        <button type="submit" class="primary" disabled={busy} data-testid="edit-save">Save</button>
      </div>
      <p class="note small">Look up sends only the title and author shown above to openlibrary.org.</p>
    </form>
  </div>
  {#if results}
    <section class="results" aria-label="Open Library results">
      {#each results as r, i (i)}
        <button class="result" onclick={() => use(r)} disabled={busy}>
          {#if r.preview}<img src={r.preview} alt="" />{:else}<span class="noimg"></span>{/if}
          <span class="rmeta">
            <span class="rt">{r.title}</span>
            <span class="ra">{[r.author, r.year, r.series].filter(Boolean).join(" · ")}</span>
          </span>
        </button>
      {:else}
        <p class="note">No matches on Open Library.</p>
      {/each}
    </section>
  {/if}
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 30;
    background: rgba(0, 0, 0, 0.45);
  }
  .dialog {
    box-sizing: border-box;
    position: fixed;
    z-index: 31;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: min(620px, calc(100vw - 32px));
    max-height: calc(100dvh - 32px - env(safe-area-inset-top) - env(safe-area-inset-bottom) - var(--keyboard, 0px));
    overflow-y: auto;
    padding: 18px 20px;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: var(--raised);
    color: var(--ui);
    box-shadow: 0 30px 80px rgba(0, 0, 0, 0.5);
  }
  :global(html[data-touch="on"]) .dialog {
    top: calc(50% - var(--keyboard, 0px) / 2);
  }
  :global(html[data-touch="on"]) input {
    min-height: 44px;
    font-size: 16px;
  }
  :global(html[data-touch="on"]) .primary {
    min-height: 44px;
    padding: 0 20px;
    font-size: 14px;
  }
  :global(html[data-touch="on"]) .link {
    min-height: 44px;
    padding: 0 8px;
    font-size: 14px;
  }
  :global(html[data-touch="on"]) .icon {
    width: 44px;
    height: 44px;
  }
  @media (max-width: 560px) {
    .body {
      flex-direction: column;
      gap: 14px;
    }
    .cover img,
    .ph {
      width: 96px;
      height: 144px;
    }
    .results {
      grid-template-columns: 1fr;
    }
  }
  :global(html[data-compact="narrow"]) .body {
    flex-direction: column;
    gap: 14px;
  }
  :global(html[data-compact="narrow"]) .cover img,
  :global(html[data-compact="narrow"]) .ph {
    width: 96px;
    height: 144px;
  }
  :global(html[data-compact="narrow"]) .results {
    grid-template-columns: 1fr;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 14px;
  }
  .kicker {
    font:
      500 12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--accent);
  }
  .body {
    display: flex;
    gap: 20px;
  }
  .cover {
    display: flex;
    flex-direction: column;
    gap: 8px;
    align-items: center;
    flex: none;
  }
  .cover img,
  .ph {
    width: 120px;
    height: 180px;
    border-radius: 4px;
    object-fit: cover;
    background: var(--surface);
  }
  .ph {
    display: block;
    padding: 12px;
    box-sizing: border-box;
    border-left: 4px solid var(--accentB);
    font:
      600 14px/1.3 "Literata Variable",
      Georgia,
      serif;
    overflow: hidden;
  }
  form {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
    color: var(--muted);
  }
  input {
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 14px;
  }
  .pair {
    display: flex;
    gap: 10px;
  }
  .grow {
    flex: 1;
  }
  .num input {
    width: 70px;
  }
  .note {
    margin: 0;
    font-size: 12px;
    color: var(--muted);
  }
  .small {
    font-size: 12px;
  }
  .error {
    margin: 0;
    font-size: 12px;
    color: var(--accentB);
  }
  .actions {
    display: flex;
    gap: 14px;
    align-items: center;
    flex-wrap: wrap;
  }
  .spacer {
    flex: 1;
  }
  .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .link:disabled,
  .primary:disabled {
    opacity: 0.5;
    cursor: wait;
  }
  .primary {
    padding: 7px 18px;
    border: 1px solid var(--accent);
    border-radius: 8px;
    background: transparent;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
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
  .results {
    margin-top: 16px;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .result {
    display: flex;
    gap: 10px;
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .result img,
  .noimg {
    width: 36px;
    height: 54px;
    object-fit: cover;
    border-radius: 3px;
    background: var(--raised);
    flex: none;
  }
  .rmeta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .rt {
    font-size: 13px;
    font-weight: 600;
  }
  .ra {
    font-size: 12px;
    color: var(--muted);
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
