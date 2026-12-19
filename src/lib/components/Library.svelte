<script lang="ts">
  // The Stacks (#35, #36): the library as lit shelves of covers, or a dense list. Virtualised:
  // only rows near the viewport are in the DOM, so 10k books scroll as smoothly as 10.
  // Keyboard: arrows move between books, Home/End jump, Enter opens.
  import { onMount, tick } from "svelte";
  import {
    coverUrl,
    fulltextSearch,
    type LibraryBook,
    type LibraryFolder,
    type ScanProgress,
    type TextHit,
  } from "$lib/books";
  import {
    CARD_W,
    displayTitle,
    filterCounts,
    filters,
    FINISHED,
    highlight,
    isPdfPath,
    libraryRowHeight,
    onShelf,
    parseRule,
    seriesLabel,
    shelve,
    sorts,
    visibleRows,
    type Filter,
    type ShelfDef,
    type Sort,
  } from "$lib/library";
  import EditBook from "./EditBook.svelte";
  import Icon from "./Icon.svelte";

  let {
    books,
    folders,
    scan,
    shelves = [],
    textZoom = 1,
    onopen,
    onopenfile,
    onaddfolder,
    importMode = false,
    onimport = () => {},
    onremovefolder,
    ondeletebook = () => {},
    onrescan,
    onshelfcreate = () => {},
    onshelfrename = () => {},
    onshelfdelete = () => {},
    onshelfset = () => {},
    onedited = () => {},
    onopenmatch = () => {},
  }: {
    books: LibraryBook[];
    folders: LibraryFolder[];
    scan: ScanProgress | null;
    shelves?: ShelfDef[];
    /** System text-size zoom factor (1..1.4) so virtualised row heights grow with larger text. */
    textZoom?: number;
    onopen: (path: string) => void;
    onopenfile: () => void;
    onaddfolder: () => void;
    /** iPad: books are imported, so folders and drag and drop are not offered. */
    importMode?: boolean;
    onimport?: () => void;
    onremovefolder: (id: number) => void;
    /** `deleteFile`: desktop only, also move the file to the system bin (#136). */
    ondeletebook?: (key: string, deleteFile: boolean) => void;
    onrescan: () => void;
    onshelfcreate?: (name: string, rule: string | null) => void;
    onshelfrename?: (id: number, name: string) => void;
    onshelfdelete?: (id: number) => void;
    onshelfset?: (id: number, key: string, on: boolean) => void;
    onedited?: () => void;
    onopenmatch?: (path: string, section: number, query: string) => void;
  } = $props();

  // Full-text search (#38): the same search box also searches inside books, debounced.
  let textHits = $state.raw<TextHit[]>([]);
  let textQuery = $state("");
  let textTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const q = query.trim();
    clearTimeout(textTimer);
    if (q.length < 3) {
      textHits = [];
      textQuery = "";
      return;
    }
    textTimer = setTimeout(async () => {
      const hits = await fulltextSearch(q).catch(() => []);
      if (query.trim() === q) {
        textHits = hits;
        textQuery = q;
      }
    }, 250);
  });
  const bookByKey = $derived(new Map(books.map((b) => [b.key, b])));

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

  // Shelves: collections and smart shelves (#36).
  let activeShelfId = $state<number | null>(null);
  const activeShelf = $derived(shelves.find((s) => s.id === activeShelfId) ?? null);
  const pool = $derived(activeShelf ? onShelf(books, activeShelf) : books);
  const collections = $derived(shelves.filter((s) => !s.rule));
  let creating = $state(false);
  let newName = $state("");
  let newSmart = $state(false);
  let newDays = $state(0);
  let renaming = $state(false);
  let renameTo = $state("");

  function createShelf() {
    if (!newName.trim()) return;
    const rule = newSmart
      ? JSON.stringify({ filter, query, ...(newDays > 0 ? { openedWithinDays: newDays } : {}) })
      : null;
    onshelfcreate(newName.trim(), rule);
    creating = false;
    newName = "";
    newSmart = false;
    newDays = 0;
  }

  function describeRule(s: ShelfDef) {
    const r = parseRule(s.rule);
    if (!r) return `${s.keys.length} ${s.keys.length === 1 ? "book" : "books"}`;
    const parts = [filters.find((f) => f.id === r.filter)?.label ?? "All"];
    if (r.query) parts.push(`“${r.query}”`);
    if (r.openedWithinDays) parts.push(`opened in the last ${r.openedWithinDays} days`);
    return `Smart shelf: ${parts.join(", ")}`;
  }

  // Editing details (#39); cover versions bust the image cache after a cover changes.
  let editing = $state<LibraryBook | null>(null);
  const coverVersions = $state<Record<string, number>>({});

  // Context menu: put a book on collections.
  let menu = $state<{ x: number; y: number; book: LibraryBook } | null>(null);
  /** The menu is asking whether to delete (iPad) or remove (desktop) its book. */
  let deleting = $state(false);
  const binName = navigator.userAgent.includes("Windows") ? "Recycle Bin" : "Trash";
  function placeMenu(x: number, y: number, book: LibraryBook) {
    deleting = false;
    menu = {
      x: Math.max(12, Math.min(x, innerWidth - 240)),
      y: Math.max(56, Math.min(y, innerHeight - (importMode ? 360 : 260))),
      book,
    };
  }
  function openMenu(e: MouseEvent, book: LibraryBook) {
    e.preventDefault();
    const target = e.currentTarget as HTMLElement;
    const r = target.getBoundingClientRect();
    // Keyboard (context menu key / Shift+F10) reports 0,0: anchor to the card instead.
    placeMenu(e.clientX || r.left + r.width / 2, e.clientY || r.top + 24, book);
  }

  /** The ⋯ button on a card (#136): the menu opens below it, right-aligned. */
  function openMenuFrom(button: HTMLElement, book: LibraryBook) {
    const r = button.getBoundingClientRect();
    placeMenu(Math.max(12, r.right - 230), r.bottom + 4, book);
  }

  // iPad has no right click: touching and holding a card opens the same menu.
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let held = false;
  function holdStart(e: TouchEvent, book: LibraryBook) {
    if (!importMode) return;
    held = false;
    const { clientX, clientY } = e.touches[0];
    holdTimer = setTimeout(() => {
      held = true;
      placeMenu(clientX, clientY, book);
    }, 500);
  }
  const holdEnd = () => clearTimeout(holdTimer);
  function openCard(book: LibraryBook) {
    if (held) held = false;
    else if (book.exists) onopen(book.path);
  }

  const shelved = $derived(shelve(pool, { filter, query, sort }));
  const counts = $derived(filterCounts(pool));
  const continueReading = $derived(
    books
      .filter((b) => b.exists && b.openedAt > 0 && b.fraction < FINISHED)
      .sort((a, b) => b.openedAt - a.openedAt)
      .slice(0, 8),
  );
  const showContinue = $derived(filter === "all" && !query.trim() && continueReading.length > 0);

  // Virtualisation ---------------------------------------------------------------------------
  const GAP_X = 26;
  let scroller: HTMLDivElement;
  let scrollTop = $state(0);
  let viewport = $state(600);
  let width = $state(800);
  let stripHeight = $state(0);
  // On touch the covers fill the row, so it uses the scroller's whole content width.
  const gridWidth = $derived(importMode ? width : width - 48);
  const columns = $derived(view === "grid" ? Math.max(1, Math.floor((gridWidth + GAP_X) / (CARD_W + GAP_X))) : 1);
  // iPad: covers grow to fill the row instead of leaving a strip of empty screen.
  const cardW = $derived(importMode && view === "grid" ? (gridWidth - (columns - 1) * GAP_X) / columns : CARD_W);
  const rowHeight = $derived(libraryRowHeight({ view, cardW, textZoom }));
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
    <span class="sort">
      <span class="sorticon"><Icon name="sort" size={20} /></span>
      <select bind:value={sort} onchange={() => remember("sort", sort)} aria-label="Sort by" data-testid="library-sort">
        {#each sorts as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
      </select>
    </span>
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
    {#if !importMode}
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
                    <button class="link" aria-label="Remove {f.path}" onclick={() => onremovefolder(f.id)}
                      >Remove</button
                    >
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
    {/if}
  </div>

  <div class="filters">
    <div class="shelves" role="radiogroup" aria-label="Shelves" data-testid="shelves">
      <button role="radio" aria-checked={activeShelfId === null} onclick={() => (activeShelfId = null)}
        >All books</button
      >
      {#each shelves as s (s.id)}
        <button
          role="radio"
          aria-checked={activeShelfId === s.id}
          title={describeRule(s)}
          data-testid="shelf-{s.name}"
          onclick={() => ((activeShelfId = s.id), (renaming = false))}
          >{#if s.rule}<span class="smart" aria-label="smart shelf">✦</span>{/if}{s.name}</button
        >
      {/each}
      {#if creating}
        <form
          class="newshelf"
          onsubmit={(e) => {
            e.preventDefault();
            createShelf();
          }}
        >
          <!-- svelte-ignore a11y_autofocus -->
          <input
            bind:value={newName}
            placeholder="Shelf name"
            aria-label="Shelf name"
            autofocus
            data-testid="shelf-name"
          />
          <label title="Use the current filter and search as a live rule"
            ><input type="checkbox" bind:checked={newSmart} data-testid="shelf-smart" /> Smart</label
          >
          {#if newSmart}
            <select bind:value={newDays} aria-label="Opened within">
              <option value={0}>any time</option>
              <option value={7}>opened in 7 days</option>
              <option value={30}>opened in 30 days</option>
              <option value={90}>opened in 90 days</option>
            </select>
          {/if}
          <button class="link" type="submit" disabled={!newName.trim()} data-testid="shelf-create">Create</button>
          <button class="link" type="button" onclick={() => (creating = false)}>Cancel</button>
        </form>
      {:else}
        <button class="add" onclick={() => (creating = true)} data-testid="new-shelf">+ Shelf</button>
      {/if}
      {#if activeShelf}
        <span class="shelfinfo">{describeRule(activeShelf)}</span>
        {#if renaming}
          <form
            class="newshelf"
            onsubmit={(e) => {
              e.preventDefault();
              if (renameTo.trim()) onshelfrename(activeShelf.id, renameTo.trim());
              renaming = false;
            }}
          >
            <input bind:value={renameTo} aria-label="New shelf name" />
            <button class="link" type="submit">Save</button>
          </form>
        {:else}
          <button class="link" onclick={() => ((renameTo = activeShelf.name), (renaming = true))}>Rename</button>
          <button
            class="link"
            onclick={() => {
              onshelfdelete(activeShelf.id);
              activeShelfId = null;
            }}>Delete shelf</button
          >
        {/if}
      {/if}
    </div>

    <div class="chips" role="radiogroup" aria-label="Show">
      {#each filters as f (f.id)}
        {#if f.id !== "missing" || counts.missing}
          <button
            role="radio"
            aria-checked={filter === f.id}
            data-testid="filter-{f.id}"
            onclick={() => (filter = f.id)}>{f.label} <span class="n">{counts[f.id]}</span></button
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
  </div>

  <div class="scroller" bind:this={scroller} onscroll={() => (scrollTop = scroller.scrollTop)}>
    <div bind:clientHeight={stripHeight}>
      {#if showContinue}
        <section class="continue" aria-label="Continue reading" data-testid="recent-books">
          <h2 class="kicker small">CONTINUE READING</h2>
          <div class="strip">
            {#each continueReading as b (b.key)}
              <button
                class="mini glow-hover"
                onclick={() => openCard(b)}
                oncontextmenu={(e) => openMenu(e, b)}
                ontouchstart={(e) => holdStart(e, b)}
                ontouchmove={holdEnd}
                ontouchend={holdEnd}
                ontouchcancel={holdEnd}
                aria-haspopup="menu"
                title={displayTitle(b)}
              >
                <span class="mcover holo">
                  {#if b.hasCover}<img
                      src={coverUrl(b.key, coverVersions[b.key] ?? 0)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                    />{:else}<span class="ph small">{displayTitle(b)}</span>{/if}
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
      {#if textQuery && textHits.length}
        <section class="intext" aria-label="Matches inside books" data-testid="text-hits">
          <h2 class="kicker small">IN THE TEXT <span class="count">{textHits.length}</span></h2>
          <ul>
            {#each textHits as h (h.key)}
              {@const b = bookByKey.get(h.key)}
              {#if b}
                <li>
                  <button class="hit glow-hover" onclick={() => onopenmatch(b.path, h.section, textQuery)}>
                    <span class="hcover">
                      {#if b.hasCover}<img
                          src={coverUrl(b.key, coverVersions[b.key] ?? 0)}
                          alt=""
                          loading="lazy"
                        />{:else}<span class="ph small">{displayTitle(b)}</span>{/if}
                    </span>
                    <span class="hmeta">
                      <span class="t">{displayTitle(b)}</span>
                      <span class="a">{b.author ?? ""}</span>
                      <span class="snip"
                        >{#each highlight(h.snippet, textQuery) as part, i (i)}{#if part.match}<mark>{part.text}</mark
                            >{:else}{part.text}{/if}{/each}</span
                      >
                    </span>
                  </button>
                </li>
              {/if}
            {/each}
          </ul>
        </section>
      {/if}
    </div>

    {#if !books.length}
      <div class="welcome">
        {#if scanning}
          <p class="muted">Retrieving your library from the archive…</p>
        {:else}
          <p class="kicker">BUILD YOUR LIBRARY</p>
          {#if importMode}
            <p class="muted">Import DRM-free EPUBs and PDFs. ChibaReader keeps its own copy of each book.</p>
            <div class="cta">
              <button class="open glow-hover" onclick={onimport} data-testid="import-first"
                ><Icon name="library" />Import books…</button
              >
            </div>
          {:else}
            <p class="muted">
              Add a folder of DRM-free EPUBs and PDFs. ChibaReader indexes it and keeps watching for new books.
            </p>
            <div class="cta">
              <button class="open glow-hover" onclick={onaddfolder} data-testid="add-folder"
                ><Icon name="library" />Add a folder…</button
              >
              <button class="tool glow-hover" onclick={onopenfile}><Icon name="book" size={18} />Open a book</button>
            </div>
            <p class="keys">
              Or drop an EPUB or PDF anywhere · {navigator.platform.startsWith("Mac") ? "⌘O" : "Ctrl + O"}
            </p>
          {/if}
        {/if}
      </div>
    {:else if !shelved.length}
      <p class="muted none">No books match.</p>
    {:else}
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <div
        class="rows {view}"
        style="height: {win.height}px{importMode ? `; --card-w: ${cardW}px; --card-h: ${cardW * 1.5}px` : ''}"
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
                  disabled={!b.exists && !importMode}
                  title={b.exists ? b.path : `Missing: ${b.path}`}
                  onfocus={() => (focusIndex = i)}
                  onclick={() => openCard(b)}
                  oncontextmenu={(e) => openMenu(e, b)}
                  ontouchstart={(e) => holdStart(e, b)}
                  ontouchmove={holdEnd}
                  ontouchend={holdEnd}
                  ontouchcancel={holdEnd}
                  aria-haspopup="menu"
                >
                  <span class="cover" class:holo={view === "grid"}>
                    {#if b.hasCover}
                      <img src={coverUrl(b.key, coverVersions[b.key] ?? 0)} alt="" loading="lazy" decoding="async" />
                    {:else}
                      <span class="ph"
                        ><span class="pht">{displayTitle(b)}</span><span class="pha">{b.author ?? ""}</span></span
                      >
                    {/if}
                    {#if view === "grid" && isPdfPath(b.path)}
                      <span class="pdfbadge" aria-label="PDF document">PDF</span>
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
                        · {seriesLabel(b)}{/if}</span
                    >
                    {#if b.series && view === "grid"}<span class="s">{seriesLabel(b)}</span>{/if}
                  </span>
                  {#if view === "list"}<span class="lpct">{b.fraction > 0 ? `${pct(b.fraction)}%` : ""}</span>{/if}
                </button>
                <!-- Right-click/long-press finds the same menu, but a visible trigger makes it discoverable;
                     on desktop a missing book's card is disabled and gets no right-click at all. -->
                <button
                  class="more"
                  tabindex="-1"
                  data-testid="book-more"
                  aria-label="More options for {displayTitle(b)}"
                  aria-haspopup="menu"
                  aria-expanded={menu?.book.key === b.key}
                  onclick={(e) => openMenuFrom(e.currentTarget, b)}><Icon name="more" size={16} /></button
                >
              </div>
            {/each}
            {#if view === "grid"}<span class="shelf" aria-hidden="true"></span>{/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>

  {#if menu}
    {@const book = menu.book}
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="scrim" onclick={() => (menu = null)} oncontextmenu={(e) => (e.preventDefault(), (menu = null))}></div>
    <div
      class="menu"
      role="menu"
      tabindex="-1"
      aria-label="Shelves for {displayTitle(book)}"
      style="left: {menu.x}px; top: {menu.y}px"
      data-testid="book-menu"
      onkeydown={(e) => e.key === "Escape" && (menu = null)}
    >
      <p class="mtitle">{displayTitle(book)}</p>
      {#if deleting && importMode}
        <p class="mconfirm">Delete this book and its highlights and notes from this device?</p>
        <button
          role="menuitem"
          class="danger"
          data-testid="menu-delete-confirm"
          onclick={() => {
            ondeletebook(book.key, true);
            menu = null;
          }}><span class="check"></span>Delete</button
        >
        <button role="menuitem" onclick={() => (deleting = false)}><span class="check"></span>Cancel</button>
      {:else if deleting}
        <p class="mconfirm">
          {#if book.exists}
            Removing from the library keeps the file. Moving it to the {binName} also deletes its highlights and notes.
          {:else}
            Its file is missing. Remove it from the library?
          {/if}
        </p>
        <button
          role="menuitem"
          data-testid="menu-remove-library"
          onclick={() => {
            ondeletebook(book.key, false);
            menu = null;
          }}><span class="check"></span>Remove from library</button
        >
        {#if book.exists}
          <button
            role="menuitem"
            class="danger"
            data-testid="menu-remove-file"
            onclick={() => {
              ondeletebook(book.key, true);
              menu = null;
            }}><span class="check"></span>Move file to {binName}</button
          >
        {/if}
        <button role="menuitem" onclick={() => (deleting = false)}><span class="check"></span>Cancel</button>
      {:else}
        <button role="menuitem" onclick={() => (onopen(book.path), (menu = null))}
          ><span class="check"></span>Open</button
        >
        <button
          role="menuitem"
          data-testid="menu-edit"
          onclick={() => {
            editing = book;
            menu = null;
          }}><span class="check"></span>Edit details…</button
        >
        {#each collections as s (s.id)}
          {@const on = s.keys.includes(book.key)}
          <button role="menuitemcheckbox" aria-checked={on} onclick={() => onshelfset(s.id, book.key, !on)}
            ><span class="check">{on ? "✓" : ""}</span>{s.name}</button
          >
        {:else}
          <p class="muted small">No shelves yet.</p>
        {/each}
        <button
          role="menuitem"
          onclick={() => {
            menu = null;
            creating = true;
          }}><span class="check">+</span>New shelf…</button
        >
        {#if importMode}
          <button role="menuitem" class="danger" data-testid="menu-delete" onclick={() => (deleting = true)}
            ><span class="check"></span>Delete Book…</button
          >
        {:else}
          <button role="menuitem" class="danger" data-testid="menu-remove" onclick={() => (deleting = true)}
            ><span class="check"></span>Remove…</button
          >
        {/if}
      {/if}
    </div>
  {/if}

  {#if editing}
    <EditBook
      book={editing}
      coverVersion={coverVersions[editing.key] ?? 0}
      onclose={() => (editing = null)}
      onchanged={(coverChanged) => {
        if (coverChanged && editing) coverVersions[editing.key] = (coverVersions[editing.key] ?? 0) + 1;
        onedited();
      }}
    />
  {/if}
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
  .filters {
    display: contents;
  }
  /* iPad: shelves and filters share a row, and the toolbar sits closer to the top. */
  :global(html[data-touch="on"]) .menu {
    max-height: calc(100dvh - 24px - var(--safe-top) - var(--safe-bottom));
    overflow-y: auto;
  }
  :global(html[data-touch="on"]) .more {
    opacity: 0.9;
    width: 32px;
    height: 32px;
  }
  :global(html[data-touch="on"]) .more::after {
    content: "";
    position: absolute;
    inset: -6px;
  }
  :global(html[data-touch="on"]) .menu button {
    min-height: 44px;
    font-size: 15px;
  }
  /* Pills and links keep their size and gain a 44pt touch area. */
  :global(html[data-touch="on"]) :is(.chips button, .shelves button, .link) {
    position: relative;
  }
  :global(html[data-touch="on"]) :is(.chips button, .shelves button, .link)::after {
    content: "";
    position: absolute;
    inset: -9px -3px;
  }
  :global(html[data-touch="on"]) .toolbar {
    padding: 10px 24px 8px;
  }
  :global(html[data-touch="on"]) .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 16px;
    padding: 0 24px 8px;
  }
  :global(html[data-touch="on"]) :is(.shelves, .chips) {
    padding: 0;
  }
  .sort {
    display: contents;
  }
  .sorticon {
    display: none;
  }
  /* Phones: one row of tools and one sideways row of filters, so the books come sooner. The wordmark
     above already says where you are, so the heading is for screen readers only. */
  :global(html[data-compact]) h1.kicker {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  :global(html[data-compact]) .toolbar {
    flex-wrap: nowrap;
    gap: 8px;
    padding: 10px 16px 0;
  }
  :global(html[data-compact]) .search {
    flex: 1;
    width: auto;
    min-width: 0;
    height: 44px;
    box-sizing: border-box;
  }
  :global(html[data-compact]) .search input {
    font-size: 15px;
    text-overflow: ellipsis;
  }
  :global(html[data-compact]) .sort {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    box-sizing: border-box;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--surface);
    color: var(--muted);
  }
  :global(html[data-compact]) .sorticon {
    display: grid;
  }
  /* The native list still opens: the control is only invisible, over its icon. */
  :global(html[data-compact]) .sort select {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
  }
  :global(html[data-compact]) .views {
    flex: none;
    box-sizing: border-box;
    height: 44px;
  }
  :global(html[data-compact]) .views button {
    width: 40px;
    height: 100%;
  }
  :global(html[data-compact]) .filters {
    flex-wrap: nowrap;
    gap: 12px;
    padding: 8px 16px;
    overflow: auto hidden;
    scrollbar-width: none;
  }
  :global(html[data-compact]) .filters::-webkit-scrollbar {
    display: none;
  }
  /* Naming a new shelf needs the room, so the row wraps while that form is open. */
  :global(html[data-compact]) .filters:has(.newshelf) {
    flex-wrap: wrap;
  }
  :global(html[data-compact]) :is(.shelves, .chips) {
    flex: none;
    flex-wrap: nowrap;
  }
  :global(html[data-compact]) .filters:has(.newshelf) .shelves {
    flex: 1 1 100%;
    flex-wrap: wrap;
  }
  :global(html[data-compact]) :is(.shelves > button, .chips button) {
    flex: none;
    white-space: nowrap;
  }
  :global(html[data-compact]) .scroller {
    padding: 0 16px 24px;
  }
  .kicker {
    margin: 0;
    font-size: calc(11px * var(--text-zoom, 1));
    font-weight: 600;
    letter-spacing: 0.14em;
    color: var(--muted);
  }
  .kicker.small {
    letter-spacing: 0.14em;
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
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent) 18%, var(--raised));
    color: var(--ui);
    font-weight: 600;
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
      12px "JetBrains Mono Variable",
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
    font-size: 12px;
    margin-top: 10px;
  }
  .shelves {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 24px 10px;
    flex-wrap: wrap;
  }
  .shelves > button,
  .menu button {
    font: inherit;
    cursor: pointer;
  }
  .shelves > button[role="radio"] {
    padding: 4px 12px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font-size: calc(13px * var(--text-zoom, 1));
  }
  .shelves > button[aria-checked="true"] {
    color: var(--ui);
    border-color: color-mix(in srgb, var(--accent) 42%, transparent);
    background: var(--raised);
    font-weight: 600;
  }
  .smart {
    color: var(--accentB);
    margin-right: 5px;
  }
  .add {
    padding: 4px 10px;
    border: 1px dashed var(--line);
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    font-size: calc(12px * var(--text-zoom, 1));
  }
  .newshelf {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--muted);
  }
  .newshelf input:not([type="checkbox"]) {
    height: 28px;
    padding: 0 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    font-size: 12px;
  }
  .newshelf select {
    height: 28px;
    font-size: 12px;
  }
  .shelfinfo {
    margin-left: 8px;
    font-size: calc(12px * var(--text-zoom, 1));
    color: var(--muted);
  }
  .s {
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    font-size: calc(12px * var(--text-zoom, 1));
    color: var(--accentB);
    letter-spacing: 0.04em;
  }
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 20;
  }
  .menu {
    position: fixed;
    z-index: 21;
    width: 230px;
    padding: 6px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--raised);
    box-shadow: 0 18px 50px rgba(0, 0, 0, 0.4);
    display: flex;
    flex-direction: column;
  }
  .mtitle {
    margin: 4px 8px 6px;
    font-size: 12px;
    color: var(--muted);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .menu button {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 6px 8px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ui);
    font-size: 13px;
    text-align: left;
  }
  @media (hover: hover) {
    .menu button:hover {
      background: var(--surface);
    }
  }
  .menu button:focus-visible {
    background: var(--surface);
  }
  .menu .danger {
    color: #ff8fa3;
  }
  :global(html[data-scheme="light"]) .menu .danger {
    color: #b3203f;
  }
  .mconfirm {
    margin: 0 8px 8px;
    font-size: 13px;
    line-height: 1.4;
    color: var(--ui);
  }
  .check {
    width: 14px;
    color: var(--accent);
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
    font-size: calc(12px * var(--text-zoom, 1));
    cursor: pointer;
  }
  .chips button[aria-checked="true"] {
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    color: var(--ui);
  }
  .n {
    font-family: "JetBrains Mono Variable", ui-monospace, monospace;
    font-size: calc(12px * var(--text-zoom, 1));
    color: var(--muted);
    margin-left: 4px;
  }
  .scan {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    font-size: calc(12px * var(--text-zoom, 1));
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
    border-radius: 12px;
    background: var(--surface);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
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
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    font-size: calc(12px * var(--text-zoom, 1));
    color: var(--accent);
  }
  .t {
    font:
      600 14px/1.25 "Literata Variable",
      Georgia,
      serif;
    font-size: calc(14px * var(--text-zoom, 1));
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .a {
    font-size: calc(12px * var(--text-zoom, 1));
    color: var(--muted);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .intext {
    padding: 6px 0 18px;
  }
  .intext ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(380px, 100%), 1fr));
    gap: 10px;
  }
  .hit {
    display: flex;
    gap: 12px;
    width: 100%;
    padding: 10px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--surface);
    color: var(--ui);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .hcover {
    width: 44px;
    height: 66px;
    flex: none;
    border-radius: 3px;
    overflow: hidden;
    background: var(--raised);
  }
  .hcover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .hmeta {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .snip {
    font:
      13px/1.45 "Literata Variable",
      Georgia,
      serif;
    font-size: calc(13px * var(--text-zoom, 1));
    color: var(--muted);
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  mark {
    background: color-mix(in srgb, var(--accent) 24%, transparent);
    color: var(--ui);
    border-radius: 2px;
    padding: 0 1px;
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
      12px "JetBrains Mono Variable",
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
    position: relative;
  }
  .more {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 1;
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: color-mix(in srgb, var(--raised) 88%, transparent);
    color: var(--ui);
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.12s ease;
  }
  @media (hover: hover) {
    .cell:hover .more {
      opacity: 1;
    }
    .more:hover {
      background: var(--surface);
    }
  }
  .cell:focus-within .more,
  .more[aria-expanded="true"],
  .card:disabled + .more {
    opacity: 1;
  }
  .more:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .rows.list .more {
    top: 50%;
    transform: translateY(-50%);
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 22px;
    width: var(--card-w, 140px);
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
    width: var(--card-w, 140px);
    height: var(--card-h, 210px);
    border-radius: 4px 6px 6px 4px;
    overflow: hidden;
    background: var(--raised);
    box-shadow:
      0 14px 24px rgba(0, 0, 0, 0.35),
      inset 3px 0 0 color-mix(in srgb, #000 25%, transparent);
    transition: transform 0.18s ease;
  }
  @media (hover: hover) {
    :global(html[data-motion="full"]) .rows.grid .card:hover .cover {
      transform: translateY(-6px) perspective(600px) rotateY(-6deg);
    }
  }
  :global(html[data-motion="full"]) .rows.grid .card:focus-visible .cover {
    transform: translateY(-6px) perspective(600px) rotateY(-6deg);
  }
  .cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .pdfbadge {
    position: absolute;
    left: 8px;
    bottom: 8px;
    padding: 2px 6px;
    border-radius: 5px;
    background: color-mix(in srgb, var(--surface) 84%, transparent);
    border: 1px solid var(--line);
    color: var(--accent);
    font:
      600 10px/1.2 "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.08em;
    pointer-events: none;
  }
  .ph {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    padding: 18px 12px 14px 16px;
    background: linear-gradient(155deg, color-mix(in srgb, var(--accentB) 22%, var(--raised)), var(--surface));
    border-top: 2px solid color-mix(in srgb, var(--accent) 70%, transparent);
    box-sizing: border-box;
  }
  .ph.small {
    padding: 6px;
    border-top-width: 2px;
    font:
      600 12px/1.2 "Literata Variable",
      Georgia,
      serif;
    font-size: calc(12px * var(--text-zoom, 1));
    overflow: hidden;
  }
  .pht {
    font:
      600 15px/1.25 "Literata Variable",
      Georgia,
      serif;
    font-size: calc(15px * var(--text-zoom, 1));
    color: var(--ui);
    display: -webkit-box;
    -webkit-line-clamp: 5;
    line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .pha {
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    font-size: calc(12px * var(--text-zoom, 1));
    letter-spacing: 0.08em;
    color: var(--muted);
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
    top: calc(var(--card-h, 210px) + 6px);
    height: 1px;
    border-radius: 1px;
    background: var(--line);
    box-shadow: none;
    z-index: -1;
  }
  /* List view */
  .rows.list .card {
    flex-direction: row;
    align-items: center;
    width: 100%;
    height: calc(52px * var(--text-zoom, 1));
    gap: 14px;
    padding: 4px 8px;
    border-radius: 6px;
  }
  :global(html[data-touch="on"]) .rows.list .card {
    padding-right: 48px;
  }
  @media (hover: hover) {
    .rows.list .card:hover {
      background: var(--surface);
    }
  }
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
    font-size: calc(14px * var(--text-zoom, 1));
  }
  .lpct {
    font:
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    font-size: calc(12px * var(--text-zoom, 1));
    color: var(--accent);
    width: calc(44px * var(--text-zoom, 1));
    flex: none;
    white-space: nowrap;
    text-align: right;
  }
  button:focus-visible,
  input:focus-visible,
  select:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
</style>
