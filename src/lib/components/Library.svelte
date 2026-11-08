<script lang="ts">
  // The Stacks (#35, #36): the library as lit shelves of covers, or a dense list. Virtualised:
  // only rows near the viewport are in the DOM, so 10k books scroll as smoothly as 10.
  // Keyboard: arrows move between books, Home/End jump, Enter opens.
  import { onMount, tick } from "svelte";
  import { coverUrl, type LibraryBook, type LibraryFolder, type ScanProgress } from "$lib/books";
  import {
    displayTitle,
    filterCounts,
    filters,
    FINISHED,
    shelve,
    sorts,
    visibleRows,
    type Filter,
    type Sort,
  } from "$lib/library";
  import Icon from "./Icon.svelte";

  let {
    books,
    folders,
    scan,
    onopen,
    onopenfile,
    onaddfolder,
    onremovefolder,
    onrescan,
  }: {
    books: LibraryBook[];
    folders: LibraryFolder[];
    scan: ScanProgress | null;
    onopen: (path: string) => void;
    onopenfile: () => void;
    onaddfolder: () => void;
    onremovefolder: (id: number) => void;
    onrescan: () => void;
  } = $props();

  // View preferences are per-device conveniences.
  const stored = (k: string, fallback: string) => {
    try {
      return localStorage.getItem(`stacks.${k}`) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const remember = (k: string, v: string) => {
    try {
      localStorage.setItem(`stacks.${k}`, v);
    } catch {
      /* private mode: not remembered */
    }
  };

  let query = $state("");
  let filter = $state<Filter>("all");
  let sort = $state<Sort>(stored("sort", "recent") as Sort);
  let view = $state<"grid" | "list">(stored("view", "grid") as "grid" | "list");
  let showFolders = $state(false);

  const shelved = $derived(shelve(books, { filter, query, sort }));
  const counts = $derived(filterCounts(books));
  const continueReading = $derived(
    books
      .filter((b) => b.exists && b.openedAt > 0 && b.fraction < FINISHED)
      .sort((a, b) => b.openedAt - a.openedAt)
      .slice(0, 8),
  );
  const showContinue = $derived(filter === "all" && !query.trim() && continueReading.length > 0);

  // Virtualisation ---------------------------------------------------------------------------
  const CARD_W = 140;
  const GAP_X = 26;
  const GRID_ROW = 316;
  const LIST_ROW = 60;
  let scroller: HTMLDivElement;
  let scrollTop = $state(0);
  let viewport = $state(600);
  let width = $state(800);
  let stripHeight = $state(0);
  const columns = $derived(view === "grid" ? Math.max(1, Math.floor((width - 48 + GAP_X) / (CARD_W + GAP_X))) : 1);
  const rowHeight = $derived(view === "grid" ? GRID_ROW : LIST_ROW);
  const win = $derived(
    visibleRows({
      count: shelved.length,
      columns,
      rowHeight,
      scrollTop: Math.max(0, scrollTop - stripHeight),
      viewport,
    }),
  );
  const rows = $derived(
    Array.from({ length: Math.max(0, win.last - win.first + 1) }, (_, i) => {
      const r = win.first + i;
      return { r, items: shelved.slice(r * columns, r * columns + columns) };
    }),
  );

  onMount(() => {
    const ro = new ResizeObserver(([e]) => {
      width = e.contentRect.width;
      viewport = e.contentRect.height;
    });
    ro.observe(scroller);
    return () => ro.disconnect();
  });

  // Keyboard navigation (roving focus) --------------------------------------------------------
  let focusIndex = $state(0);
  $effect(() => {
    if (focusIndex >= shelved.length) focusIndex = Math.max(0, shelved.length - 1);
  });

  async function moveFocus(to: number) {
    focusIndex = Math.min(shelved.length - 1, Math.max(0, to));
    const row = Math.floor(focusIndex / columns);
    const top = stripHeight + row * rowHeight;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + rowHeight > scroller.scrollTop + viewport) scroller.scrollTop = top + rowHeight - viewport;
    await tick();
    scroller.querySelector<HTMLElement>(`[data-index="${focusIndex}"]`)?.focus();
  }

  function onGridKey(e: KeyboardEvent) {
    const perPage = columns * Math.max(1, Math.floor(viewport / rowHeight));
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: columns,
      ArrowUp: -columns,
      PageDown: perPage,
      PageUp: -perPage,
    };
    if (e.key in step) moveFocus(focusIndex + step[e.key]);
    else if (e.key === "Home") moveFocus(0);
    else if (e.key === "End") moveFocus(shelved.length - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const pct = (f: number) => Math.round(f * 100);
  const RING = 2 * Math.PI * 11;
  const scanning = $derived(!!scan && !scan.finished);
</script>

<section class="stacks" aria-label="Library" data-testid="library">
  <div class="toolbar">
    <h1 class="kicker">THE STACKS <span class="count">{books.length}</span></h1>
    <label class="search">
      <Icon name="search" size={16} />
      <input
        type="search"
        placeholder="Search title, author, series, tags"
        bind:value={query}
        aria-label="Search the library"
        data-testid="library-search"
      />
    </label>
    <select bind:value={sort} onchange={() => remember("sort", sort)} aria-label="Sort by" data-testid="library-sort">
      {#each sorts as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
    </select>
    <div class="views" role="radiogroup" aria-label="View">
      <button
        role="radio"
        aria-checked={view === "grid"}
        aria-label="Shelves"
        class="glow-hover"
        onclick={() => ((view = "grid"), remember("view", "grid"))}><Icon name="grid" size={16} /></button
      >
      <button
        role="radio"
        aria-checked={view === "list"}
        aria-label="List"
        class="glow-hover"
        data-testid="view-list"
        onclick={() => ((view = "list"), remember("view", "list"))}><Icon name="list" size={16} /></button
      >
    </div>
    <div class="folders-wrap">
      <button
        class="tool glow-hover"
        aria-expanded={showFolders}
        onclick={() => (showFolders = !showFolders)}
        data-testid="folders-button"><Icon name="folder" size={16} />Folders</button
      >
      {#if showFolders}
        <div class="folders" role="dialog" aria-label="Library folders">
          {#if folders.length}
            <ul>
              {#each folders as f (f.id)}
                <li>
                  <span class="fpath" title={f.path}>{f.path}</span>
                  {#if f.calibre}<span class="badge" title="Calibre library: its metadata and covers are used"
                      >Calibre</span
                    >{/if}
                  <button class="link" aria-label="Remove {f.path}" onclick={() => onremovefolder(f.id)}>Remove</button>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="muted">No folders yet.</p>
          {/if}
          <div class="factions">
            <button class="link" onclick={onaddfolder}>Add folder…</button>
            {#if folders.length}<button class="link" onclick={onrescan} disabled={scanning}>Rescan</button>{/if}
          </div>
          <p class="muted small">Removing a folder keeps reading progress; only unopened books leave.</p>
        </div>
      {/if}
    </div>
  </div>

  <div class="chips" role="radiogroup" aria-label="Show">
    {#each filters as f (f.id)}
      {#if f.id !== "missing" || counts.missing}
        <button role="radio" aria-checked={filter === f.id} data-testid="filter-{f.id}" onclick={() => (filter = f.id)}
          >{f.label} <span class="n">{counts[f.id]}</span></button
        >
      {/if}
    {/each}
    {#if scan}
      <span class="scan" role="status" data-testid="scan-status">
        {#if scanning}
          <span class="bar"><span style="width: {scan.total ? (scan.done / scan.total) * 100 : 0}%"></span></span>
          Indexing {scan.done} / {scan.total}
        {:else}
          Indexed {scan.total} {scan.total === 1 ? "book" : "books"}
        {/if}
      </span>
    {/if}
  </div>

  <div class="scroller" bind:this={scroller} onscroll={() => (scrollTop = scroller.scrollTop)}>
    <div bind:clientHeight={stripHeight}>
      {#if showContinue}
        <section class="continue" aria-label="Continue reading" data-testid="recent-books">
          <h2 class="kicker small">CONTINUE READING</h2>
          <div class="strip">
            {#each continueReading as b (b.key)}
              <button class="mini glow-hover" onclick={() => onopen(b.path)} title={displayTitle(b)}>
                <span class="mcover holo">
                  {#if b.hasCover}<img src={coverUrl(b.key)} alt="" loading="lazy" decoding="async" />{:else}<span
                      class="ph small">{displayTitle(b)}</span
                    >{/if}
                </span>
                <span class="mmeta">
                  <span class="t">{displayTitle(b)}</span>
                  <span class="a">{b.author ?? ""}</span>
                  <span class="mbar"><span style="width: {pct(b.fraction)}%"></span></span>
                  <span class="mpct">{pct(b.fraction)}%</span>
                </span>
              </button>
            {/each}
          </div>
        </section>
      {/if}
    </div>

    {#if !books.length}
      <div class="welcome">
        {#if scanning}
          <p class="muted">Retrieving your library from the archive…</p>
        {:else}
          <p class="kicker">BUILD YOUR LIBRARY</p>
          <p class="muted">Add a folder of DRM-free EPUBs. ChibaReader indexes it and keeps watching for new books.</p>
          <div class="cta">
            <button class="open glow-hover" onclick={onaddfolder} data-testid="add-folder"
              ><Icon name="library" />Add a folder…</button
            >
            <button class="tool glow-hover" onclick={onopenfile}><Icon name="book" size={18} />Open one EPUB</button>
          </div>
          <p class="keys">Or drop an EPUB anywhere · Ctrl + O</p>
        {/if}
      </div>
    {:else if !shelved.length}
      <p class="muted none">No books match.</p>
    {:else}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="rows {view}"
        style="height: {win.height}px"
        role="list"
        aria-label="{shelved.length} books"
        onkeydown={onGridKey}
      >
        {#each rows as row (row.r)}
          <div class="row" style="transform: translateY({row.r * rowHeight}px); height: {rowHeight}px" role="none">
            {#each row.items as b, j (b.key)}
              {@const i = row.r * columns + j}
              <div role="listitem" class="cell">
                <button
                  class="card glow-hover"
                  class:missing={!b.exists}
                  data-index={i}
                  data-testid="book-card"
                  tabindex={i === focusIndex ? 0 : -1}
                  disabled={!b.exists}
                  title={b.exists ? b.path : `Missing: ${b.path}`}
                  onfocus={() => (focusIndex = i)}
                  onclick={() => onopen(b.path)}
                >
                  <span class="cover" class:holo={view === "grid"}>
                    {#if b.hasCover}
                      <img src={coverUrl(b.key)} alt="" loading="lazy" decoding="async" />
                    {:else}
                      <span class="ph"
                        ><span class="pht">{displayTitle(b)}</span><span class="pha">{b.author ?? ""}</span></span
                      >
                    {/if}
                    {#if view === "grid" && b.fraction > 0}
                      <svg class="ring" viewBox="0 0 28 28" aria-hidden="true">
                        <circle cx="14" cy="14" r="11" class="track" />
                        <circle
                          cx="14"
                          cy="14"
                          r="11"
                          class="arc"
                          stroke-dasharray="{RING * b.fraction} {RING}"
                          transform="rotate(-90 14 14)"
                        />
                      </svg>
                    {/if}
                  </span>
                  <span class="meta">
                    <span class="t">{displayTitle(b)}</span>
                    <span class="a"
                      >{b.exists ? (b.author ?? "") : "File not found"}{#if b.series && view === "list"}
                        · {b.series}{b.seriesIndex ? ` ${b.seriesIndex}` : ""}{/if}</span
                    >
                  </span>
                  {#if view === "list"}<span class="lpct">{b.fraction > 0 ? `${pct(b.fraction)}%` : ""}</span>{/if}
                </button>
              </div>
            {/each}
            {#if view === "grid"}<span class="shelf" aria-hidden="true"></span>{/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
</section>

<style>
  .stacks {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 18px 24px 10px;
    flex-wrap: wrap;
  }
  .kicker {
    margin: 0;
    font:
      500 11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.3em;
    color: var(--accent);
  }
  .kicker.small {
    letter-spacing: 0.24em;
    margin-bottom: 10px;
  }
  .count {
    color: var(--muted);
    margin-left: 6px;
  }
  h1.kicker {
    margin-right: auto;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    height: 34px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--muted);
    width: min(320px, 40vw);
  }
  .search input {
    flex: 1;
    border: 0;
    background: transparent;
    color: var(--ui);
    font: inherit;
    font-size: 13px;
    outline: none;
    min-width: 0;
  }
  select {
    height: 34px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 13px;
  }
  .views {
    display: flex;
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow: hidden;
  }
  .views button {
    width: 34px;
    height: 32px;
    display: grid;
    place-items: center;
    border: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .views button[aria-checked="true"] {
    background: var(--raised);
    color: var(--accent);
  }
  .tool,
  .open {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 34px;
    padding: 0 12px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .open {
    border-color: var(--accent);
    color: var(--accent);
    height: 42px;
    padding: 0 18px;
    font-size: 15px;
  }
  .folders-wrap {
    position: relative;
  }
  .folders {
    position: absolute;
    right: 0;
    top: 40px;
    z-index: 5;
    width: 380px;
    padding: 14px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--raised);
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.35);
  }
  .folders ul {
    list-style: none;
    margin: 0 0 10px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .folders li {
    display: flex;
    gap: 10px;
    align-items: center;
    font-size: 12px;
  }
  .fpath {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
    text-align: left;
  }
  .badge {
    padding: 1px 6px;
    border: 1px solid var(--accentB);
    border-radius: 4px;
    color: var(--accentB);
    font:
      10px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
  }
  .factions {
    display: flex;
    gap: 16px;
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
  .link:disabled {
    opacity: 0.45;
  }
  .muted {
    color: var(--muted);
    margin: 0;
  }
  .small {
    font-size: 11px;
    margin-top: 10px;
  }
  .chips {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 24px 10px;
    flex-wrap: wrap;
  }
  .chips button {
    padding: 4px 10px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .chips button[aria-checked="true"] {
    border-color: var(--accent);
    color: var(--ui);
  }
  .n {
    font-family: "JetBrains Mono Variable", ui-monospace, monospace;
    font-size: 10px;
    color: var(--muted);
    margin-left: 4px;
  }
  .scan {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font:
      11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--muted);
  }
  .scan .bar {
    width: 120px;
    height: 3px;
    background: var(--line);
    border-radius: 2px;
    overflow: hidden;
  }
  .scan .bar span {
    display: block;
    height: 100%;
    background: var(--accent);
    box-shadow: 0 0 8px var(--glow, var(--accent));
  }
  .scroller {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0 24px 24px;
  }
  .continue {
    padding: 6px 0 18px;
  }
  .strip {
    display: flex;
    gap: 14px;
    overflow-x: auto;
    padding-bottom: 6px;
    scrollbar-width: thin;
    scrollbar-color: var(--line) transparent;
  }
  .mini {
    display: flex;
    gap: 12px;
    flex: none;
    width: 290px;
    padding: 10px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .mcover {
    width: 56px;
    height: 84px;
    flex: none;
    border-radius: 4px;
    overflow: hidden;
    background: var(--raised);
  }
  .mcover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .mmeta {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    flex: 1;
  }
  .mbar {
    margin-top: auto;
    height: 3px;
    border-radius: 2px;
    background: var(--line);
    overflow: hidden;
  }
  .mbar span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .mpct {
    font:
      10px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--accent);
  }
  .t {
    font:
      600 14px/1.25 "Literata Variable",
      Georgia,
      serif;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .a {
    font-size: 12px;
    color: var(--muted);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .welcome {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 12vh 24px;
    text-align: center;
  }
  .welcome .muted {
    max-width: 420px;
  }
  .cta {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .keys {
    margin: 0;
    font:
      11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--muted);
  }
  .none {
    padding: 40px 0;
    text-align: center;
  }
  .rows {
    position: relative;
  }
  .row {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    display: flex;
    gap: 26px;
    align-items: flex-start;
  }
  .rows.list .row {
    display: block;
  }
  .cell {
    flex: none;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 22px;
    width: 140px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .card:disabled {
    cursor: not-allowed;
    opacity: 0.5;
  }
  .cover {
    position: relative;
    width: 140px;
    height: 210px;
    border-radius: 4px 6px 6px 4px;
    overflow: hidden;
    background: var(--raised);
    box-shadow:
      0 14px 24px rgba(0, 0, 0, 0.35),
      inset 3px 0 0 color-mix(in srgb, #000 25%, transparent);
    transition: transform 0.18s ease;
  }
  :global(html[data-motion="full"]) .rows.grid .card:hover .cover,
  :global(html[data-motion="full"]) .rows.grid .card:focus-visible .cover {
    transform: translateY(-6px) perspective(600px) rotateY(-6deg);
  }
  .cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .ph {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 18px 12px 14px 16px;
    background: linear-gradient(160deg, var(--raised), var(--surface));
    border-left: 4px solid var(--accentB);
    box-sizing: border-box;
  }
  .ph.small {
    padding: 6px;
    border-left-width: 2px;
    font:
      600 9px/1.2 "Literata Variable",
      Georgia,
      serif;
    overflow: hidden;
  }
  .pht {
    font:
      600 15px/1.25 "Literata Variable",
      Georgia,
      serif;
    color: var(--ui);
    display: -webkit-box;
    -webkit-line-clamp: 5;
    line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .pha {
    font:
      10px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.08em;
    color: var(--accent);
    text-transform: uppercase;
  }
  .ring {
    position: absolute;
    right: 6px;
    bottom: 6px;
    width: 28px;
    height: 28px;
    filter: drop-shadow(0 0 4px rgba(0, 0, 0, 0.6));
  }
  .ring .track {
    fill: color-mix(in srgb, var(--bg) 70%, transparent);
    stroke: var(--line);
    stroke-width: 3;
  }
  .ring .arc {
    fill: none;
    stroke: var(--accent);
    stroke-width: 3;
    stroke-linecap: round;
  }
  .meta {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .shelf {
    position: absolute;
    left: -12px;
    right: -12px;
    top: 212px;
    height: 8px;
    border-radius: 2px;
    background: linear-gradient(var(--raised), var(--surface));
    box-shadow:
      0 1px 0 color-mix(in srgb, var(--accent) 35%, transparent),
      0 6px 16px color-mix(in srgb, var(--glow, var(--accent)) 14%, transparent);
    z-index: -1;
  }
  /* List view */
  .rows.list .card {
    flex-direction: row;
    align-items: center;
    width: 100%;
    height: 52px;
    gap: 14px;
    padding: 4px 8px;
    border-radius: 6px;
  }
  .rows.list .card:hover,
  .rows.list .card:focus-visible {
    background: var(--surface);
  }
  .rows.list .cover {
    width: 30px;
    height: 44px;
    flex: none;
    box-shadow: none;
  }
  .rows.list .ph {
    padding: 2px;
    border-left-width: 2px;
  }
  .rows.list .pht,
  .rows.list .pha {
    display: none;
  }
  .rows.list .meta {
    flex: 1;
  }
  .rows.list .t {
    -webkit-line-clamp: 1;
    line-clamp: 1;
    font-size: 14px;
  }
  .lpct {
    font:
      11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    color: var(--accent);
    width: 44px;
    text-align: right;
  }
  button:focus-visible,
  input:focus-visible,
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
