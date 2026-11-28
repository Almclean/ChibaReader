<script lang="ts">
  // In-book search (#41): results stream in chapter by chapter with the words around each
  // match; matches are outlined on the page. Case and accents are ignored unless asked for.
  import type { Reader, SearchGroup, SearchOptions } from "@chibareader/reader-core";
  import { onDestroy } from "svelte";
  import { bookSearchSections } from "$lib/books";
  import Icon from "./Icon.svelte";

  let { reader, path, onclose }: { reader: Reader; path?: string; onclose: () => void } = $props();

  let query = $state("");
  let opts = $state<SearchOptions>({ matchCase: false, matchDiacritics: false, matchWholeWords: false });
  let groups = $state<SearchGroup[]>([]);
  let progress = $state(0);
  let searching = $state(false);
  let searched = $state("");
  let run = 0;
  const total = $derived(groups.reduce((n, g) => n + g.matches.length, 0));

  async function search() {
    const q = query.trim();
    const id = ++run;
    reader.clearSearch();
    groups = [];
    progress = 0;
    searched = q;
    if (!q) return;
    searching = true;
    try {
      // Only parse the chapters that can match: found in Rust in well under a second, where
      // parsing every chapter of a long book took tens of seconds. Falls back to all chapters.
      const sections = path
        ? await bookSearchSections(path, q, !!opts.matchCase, !!opts.matchDiacritics).catch(() => undefined)
        : undefined;
      if (id !== run) return;
      if (sections && !sections.length) {
        progress = 1;
        return;
      }
      for await (const u of reader.search(q, { ...opts, sections })) {
        if (id !== run) return; // a newer search started
        if ("progress" in u) progress = u.progress;
        else if ("group" in u) groups = [...groups, u.group];
      }
    } finally {
      if (id === run) searching = false;
    }
  }

  onDestroy(() => {
    run++;
    reader.clearSearch();
  });

  const toggles: { key: "matchCase" | "matchDiacritics" | "matchWholeWords"; label: string }[] = [
    { key: "matchCase", label: "Match case" },
    { key: "matchDiacritics", label: "Match accents" },
    { key: "matchWholeWords", label: "Whole words" },
  ];
</script>

<div class="panel" role="dialog" aria-label="Search in book" data-testid="search-panel">
  <header>
    <span class="kicker">SEARCH</span>
    <button class="icon" aria-label="Close search" onclick={onclose}><Icon name="close" size={16} /></button>
  </header>
  <form
    onsubmit={(e) => {
      e.preventDefault();
      search();
    }}
  >
    <!-- svelte-ignore a11y_autofocus -->
    <input
      type="search"
      bind:value={query}
      placeholder="Search this book"
      aria-label="Search this book"
      autofocus
      data-testid="book-search"
    />
    <button class="go" type="submit" aria-label="Search"><Icon name="search" size={16} /></button>
  </form>
  <div class="opts">
    {#each toggles as t (t.key)}
      <label><input type="checkbox" bind:checked={opts[t.key]} onchange={() => searched && search()} />{t.label}</label>
    {/each}
  </div>
  {#if searching || searched}
    <p class="status" role="status" data-testid="search-status">
      {#if searching}
        <span class="bar"><span style="width: {progress * 100}%"></span></span>
      {/if}
      {total}
      {total === 1 ? "match" : "matches"}{searching ? "…" : ""}
    </p>
  {/if}
  <div class="results">
    {#each groups as g, gi (gi)}
      <section>
        <h3>{g.label || "Untitled section"} <span class="n">{g.matches.length}</span></h3>
        {#each g.matches as m (m.cfi)}
          <button
            class="hit"
            onclick={() => {
              reader.goTo(m.cfi);
              if (document.documentElement.dataset.compact) onclose();
            }}>{m.pre}<mark>{m.match}</mark>{m.post}</button
          >
        {/each}
      </section>
    {/each}
  </div>
</div>

<style>
  .panel {
    width: 400px;
    max-width: calc(100vw - 32px);
    max-height: calc(100vh - 120px);
    display: flex;
    flex-direction: column;
    gap: 10px;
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
  form {
    display: flex;
    gap: 6px;
  }
  input[type="search"] {
    flex: 1;
    height: 34px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
  }
  .go,
  .icon {
    width: 34px;
    height: 34px;
    display: grid;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .icon {
    border: 0;
  }
  .opts {
    display: flex;
    gap: 14px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--muted);
  }
  .opts label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  :global(html[data-touch="on"]) input[type="search"] {
    height: 44px;
    font-size: 16px;
  }
  :global(html[data-touch="on"]) .go,
  :global(html[data-touch="on"]) .icon {
    width: 44px;
    height: 44px;
  }
  :global(html[data-touch="on"]) .opts label {
    min-height: 44px;
    font-size: 14px;
  }
  .opts input {
    accent-color: var(--accent);
  }
  .status {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--muted);
  }
  .bar {
    width: 100px;
    height: 3px;
    background: var(--line);
    border-radius: 2px;
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .results {
    overflow-y: auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  h3 {
    margin: 0 0 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
  }
  .n {
    font-family: "JetBrains Mono Variable", ui-monospace, monospace;
    font-weight: 400;
    margin-left: 4px;
  }
  .hit {
    display: block;
    width: 100%;
    padding: 6px 8px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ui);
    font:
      13px/1.45 "Literata Variable",
      Georgia,
      serif;
    text-align: left;
    cursor: pointer;
  }
  @media (hover: hover) {
    .hit:hover {
      background: var(--surface);
    }
  }
  .hit:focus-visible {
    background: var(--surface);
  }
  mark {
    background: color-mix(in srgb, var(--accent) 26%, transparent);
    color: var(--ui);
    border-radius: 2px;
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
