<script lang="ts">
  // MVP reading shell (#13, #14, #16, #17, #18): open, paginate, resume, navigate and style
  // books. Layout and look follow the approved mockups (#22); The Stacks (#35) comes later.
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import {
    Reader,
    columnWidth,
    defaultLayout,
    type BookInfo,
    type ImageDetail,
    type ReaderLocation,
    type Typography,
  } from "@chibareader/reader-core";
  import {
    initialBookPath,
    pickBookPath,
    addLibraryFolder,
    libraryBooks,
    libraryFolders,
    onScanProgress,
    pickFolder,
    registerBook,
    removeLibraryFolder,
    rescanLibrary,
    shelfCreate,
    shelfDelete,
    shelfRename,
    shelfSetBook,
    shelvesList,
    fulltextPause,
    fulltextStatus,
    onFulltextProgress,
    type TextIndexStatus,
    type ShelfDef,
    type LibraryBook,
    type LibraryFolder,
    type ScanProgress,
    bookOpened,
    saveProgress,
  } from "$lib/books";
  import { fontById, fontFaceCss } from "$lib/fonts";
  import {
    applyTheme,
    defaultSettings,
    loadPrefs,
    saveCustomPages,
    saveSettings,
    saveTheme,
    settingsForBook,
    type ReadingSettings,
  } from "$lib/settings";
  import { defaultChoice, resolveTheme, type PagePalette, type ThemeChoice } from "$lib/theme/palettes";
  import {
    applyBackdrop,
    applyEffects,
    applyTint,
    backdropSupported,
    defaultEffects,
    loadEffects,
    saveEffects,
    type Effects,
  } from "$lib/effects";
  import Icon from "$lib/components/Icon.svelte";
  import ProgressRail from "$lib/components/ProgressRail.svelte";
  import Library from "$lib/components/Library.svelte";
  import ThemePanel from "$lib/components/ThemePanel.svelte";
  import TocDrawer from "$lib/components/TocDrawer.svelte";
  import TypographyPanel from "$lib/components/TypographyPanel.svelte";
  import SearchPanel from "$lib/components/SearchPanel.svelte";
  import Lightbox from "$lib/components/Lightbox.svelte";

  let container: HTMLDivElement;
  // Raw state: reactive for the template (search panel, Back) without proxying the Reader.
  let reader = $state.raw<Reader | null>(null);
  let bookKey: string | undefined;
  /** The open book's file, for Rust-side helpers such as search pre-filtering. */
  let bookPath = $state<string | undefined>();

  let info = $state<BookInfo | null>(null);
  let location = $state<ReaderLocation | null>(null);
  let markers = $state<{ label: string; fraction: number }[]>([]);
  let error = $state<string | null>(null);
  let loading = $state(false);
  let dragging = $state(false);
  let library = $state<LibraryBook[]>([]);
  let folders = $state<LibraryFolder[]>([]);
  let scan = $state<ScanProgress | null>(null);
  let shelves = $state<ShelfDef[]>([]);
  let textIndex = $state<TextIndexStatus | null>(null);

  /** Open a book at a full-text match (#38): the chapter, then the first match in it. */
  async function openMatch(path: string, section: number, query: string) {
    await openPath(path);
    await reader?.goToMatch(section, query).catch(() => null);
  }
  let panel = $state<"none" | "typography" | "theme" | "search">("none");
  // Reader interactions (#40, #44): an open footnote (its href), link history, a lightbox image.
  let footnote = $state<string | null>(null);
  let canGoBack = $state(false);
  let image = $state<ImageDetail | null>(null);
  let noteHost: HTMLDivElement;
  let tocOpen = $state(false);
  let themeChoice = $state<ThemeChoice>({ ...defaultChoice });
  let customPages = $state<PagePalette[]>([]);
  let effects = $state<Effects>({ ...defaultEffects });
  let retrieving = $state(false);
  let micaSupported = $state(false);

  // Title bar colour and Mica follow the interface palette and the effects setting.
  $effect(() => {
    applyBackdrop(effects.mica && micaSupported, !theme.chrome.light);
  });
  let defaults = $state<ReadingSettings>({ ...defaultSettings });
  let settings = $state<ReadingSettings>({ ...defaultSettings });
  let stageWidth = $state(0);

  const theme = $derived(resolveTheme(themeChoice, customPages));
  const typography = (s: ReadingSettings): Partial<Typography> => ({
    fontFamily: fontById(s.fontId).stack,
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    measure: s.measure,
    justify: s.justify,
    hyphenate: s.hyphenate,
    overridePublisher: !s.publisherStyles,
    ink: theme.page.ink,
    page: theme.page.page,
    selection: theme.page.selection,
    link: theme.page.ink,
  });
  // Two columns appear when the stage is wider than one column; show the lit spine then.
  const twoColumns = $derived(
    !!info &&
      !info.fixedLayout &&
      settings.spread &&
      stageWidth >
        columnWidth({ ...typography(settings), measure: settings.measure } as Typography, defaultLayout.maxInlineSize),
  );

  async function refreshRecent() {
    [library, folders, shelves] = await Promise.all([
      libraryBooks().catch(() => []),
      libraryFolders().catch(() => []),
      shelvesList().catch(() => []),
    ]);
  }

  async function openPath(path: string) {
    error = null;
    loading = true;
    panel = "none";
    try {
      const { book, url } = await registerBook(path);
      closeBook();
      bookKey = book.key;
      bookPath = path;
      settings = settingsForBook(defaults, book.saved?.settings);
      reader = new Reader(
        container,
        { animated: true, maxColumnCount: settings.spread ? 2 : 1 },
        typography(settings),
        { extraCss: fontFaceCss(), footnoteHost: noteHost },
      );
      reader.addEventListener("relocate", (e) => onRelocate((e as CustomEvent<ReaderLocation>).detail));
      reader.addEventListener("footnote", (e) => (footnote = (e as CustomEvent<{ href: string }>).detail.href));
      reader.addEventListener(
        "history",
        (e) => (canGoBack = (e as CustomEvent<{ canGoBack: boolean }>).detail.canGoBack),
      );
      reader.addEventListener("image", (e) => (image = (e as CustomEvent<ImageDetail>).detail));
      reader.addEventListener("keydown", (e) => onKey((e as CustomEvent<KeyboardEvent>).detail));
      reader.addEventListener("wheel", (e) => onWheel((e as CustomEvent<WheelEvent>).detail));
      info = await reader.open(url, book.saved?.cfi ?? undefined);
      retrieving = true;
      markers = reader.tocMarkers();
      // Awaited so the first saved position always has a library row to land in.
      await bookOpened(book.key, path, info.title, info.authors.join(" & ")).catch(() => {});
      applyTint(book.key, effects.tint);
    } catch (e) {
      closeBook();
      error = friendly(e);
    } finally {
      loading = false;
    }
  }

  function closeBook() {
    applyTint(null, false);
    reader?.close();
    reader?.view.remove();
    reader = null;
    bookKey = undefined;
    info = null;
    location = null;
    markers = [];
    tocOpen = false;
    footnote = null;
    canGoBack = false;
    bookPath = undefined;
    image = null;
    if (panel === "search") panel = "none";
  }

  async function addFolder() {
    const path = await pickFolder();
    if (!path) return;
    try {
      folders = [...folders.filter((f) => f.path !== path), await addLibraryFolder(path)];
    } catch (e) {
      error = friendly(e);
    }
  }

  // Shelves (#36): every change reloads the list, so collections and smart shelves stay exact.
  const reloadShelves = async () => (shelves = await shelvesList().catch(() => shelves));
  const shelfAction =
    <A extends unknown[]>(fn: (...args: A) => Promise<unknown>) =>
    (...args: A) =>
      fn(...args)
        .catch((e) => (error = friendly(e)))
        .then(reloadShelves);
  const createShelf = shelfAction(shelfCreate);
  const renameShelf = shelfAction(shelfRename);
  const deleteShelf = shelfAction(shelfDelete);
  const setOnShelf = shelfAction(shelfSetBook);

  async function removeFolder(id: number) {
    await removeLibraryFolder(id).catch(() => {});
    await refreshRecent();
  }

  // Scan progress: refresh the shelves as books arrive (at most twice a second) and at the end.
  let lastLibraryRefresh = 0;
  function onScan(p: ScanProgress) {
    scan = p;
    if (p.finished || performance.now() - lastLibraryRefresh > 500) {
      lastLibraryRefresh = performance.now();
      refreshRecent();
    }
  }

  async function backToLibrary() {
    closeBook();
    panel = "none";
    await refreshRecent();
  }

  // Save the reading position shortly after it settles (#16).
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  function onRelocate(loc: ReaderLocation) {
    location = loc;
    const key = bookKey;
    clearTimeout(saveTimer);
    if (key) saveTimer = setTimeout(() => saveProgress(key, loc.cfi, loc.fraction).catch(() => {}), 400);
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

  function changeSettings(patch: Partial<ReadingSettings>) {
    settings = { ...settings, ...patch };
    defaults = { ...settings };
    reader?.setTypography(typography(settings));
    if ("spread" in patch) reader?.setLayout({ maxColumnCount: settings.spread ? 2 : 1 });
    saveSettings(settings, bookKey).catch(() => {});
  }

  function pickTheme(choice: ThemeChoice) {
    themeChoice = choice;
    applyTheme(theme.chrome, theme.page);
    reader?.setTypography(typography(settings));
    saveTheme(choice).catch(() => {});
  }

  function saveCustomPage(palette: PagePalette) {
    customPages = [...customPages.filter((p) => p.id !== palette.id), palette];
    saveCustomPages(customPages).catch(() => {});
    pickTheme({ ...themeChoice, page: palette.id });
  }

  function changeEffects(patch: Partial<Effects>) {
    effects = { ...effects, ...patch };
    applyEffects(effects);
    saveEffects(effects).catch(() => {});
    if ("tint" in patch) applyTint(bookKey ?? null, effects.tint);
  }

  function deleteCustomPage(id: string) {
    customPages = customPages.filter((p) => p.id !== id);
    saveCustomPages(customPages).catch(() => {});
    if (themeChoice.page === id) pickTheme({ ...themeChoice, page: themeChoice.chrome });
  }

  function goToHref(href: string) {
    reader?.goTo(href);
    tocOpen = false;
  }

  // Keyboard (#17). Also receives keys pressed inside the book (forwarded by reader-core).
  function onKey(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, [role='slider']")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
      event.preventDefault();
      chooseFile();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && info) {
      event.preventDefault();
      panel = "search";
      return;
    }
    if (event.key === "Escape") {
      if (footnote) footnote = null;
      else if (panel !== "none") panel = "none";
      else tocOpen = false;
      return;
    }
    if (event.altKey && event.key === "ArrowLeft" && canGoBack) {
      event.preventDefault();
      reader?.back();
      return;
    }
    if (!reader || event.ctrlKey || event.metaKey || event.altKey) return;
    const actions: Record<string, () => unknown> = {
      ArrowRight: () => reader?.right(),
      ArrowLeft: () => reader?.left(),
      PageDown: () => reader?.next(),
      PageUp: () => reader?.prev(),
      " ": () => (event.shiftKey ? reader?.prev() : reader?.next()),
      Home: () => reader?.goToFraction(0),
      End: () => reader?.goToFraction(1),
    };
    const action = actions[event.key];
    if (action) {
      event.preventDefault();
      action();
    }
  }

  // Mouse wheel and touchpad: one page per gesture, ignoring the scroll momentum tail.
  let wheelLock = 0;
  function onWheel(event: WheelEvent) {
    if (!reader) return;
    const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(delta) < 4 || performance.now() < wheelLock) return;
    wheelLock = performance.now() + 350;
    if (delta > 0) reader.next();
    else reader.prev();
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
    // macOS: the OS asks a running app to open a double-clicked .epub (see lib.rs).
    const unlistenOpen = listen<string>("open-file", (event) => openPath(event.payload));
    const unlistenScan = onScanProgress(onScan);
    const unlistenText = onFulltextProgress((s) => (textIndex = s));
    fulltextStatus()
      .then((s) => (textIndex = s))
      .catch(() => {});
    const ro = new ResizeObserver(([entry]) => (stageWidth = entry.contentRect.width));
    ro.observe(container);

    applyEffects(effects);
    backdropSupported().then((s) => (micaSupported = s));
    loadEffects()
      .then((e) => {
        effects = e;
        applyEffects(e);
      })
      .catch(() => {});
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const onReduced = () => applyEffects(effects);
    reduced.addEventListener("change", onReduced);

    loadPrefs()
      .then((prefs) => {
        themeChoice = prefs.theme;
        customPages = prefs.customPages;
        defaults = prefs.settings;
        settings = { ...prefs.settings };
      })
      .catch(() => {})
      .finally(() => {
        applyTheme(theme.chrome, theme.page);
        refreshRecent();
        initialBookPath().then((path) => {
          if (path) openPath(path);
        });
      });

    // E2E builds only (vite --mode e2e): tauri-driver cannot pass app arguments, so tests
    // open books through the same registration path the dialog and drop handlers use.
    if (import.meta.env.VITE_E2E === "true")
      Object.assign(window, {
        __chibaTest: {
          openPath,
          backToLibrary,
          // Book documents live in foliate's shadow DOM; expose what tests need to assert.
          bookFontSize: () => {
            const doc = reader?.contents()[0]?.doc;
            return doc ? getComputedStyle(doc.documentElement).fontSize : null;
          },
          bookHyphenation: () => ({
            mode: reader?.info?.hyphenation ?? null,
            softHyphens: !!reader?.contents()[0]?.doc.body.textContent?.includes("­"),
          }),
          setTheme: (choice: ThemeChoice) => pickTheme(choice),
          streamStats: () => reader?.streamStats ?? null,
          // Click something inside the book's document (it lives in an iframe in a shadow root).
          clickInBook: (selector: string) => {
            for (const { doc } of reader?.contents() ?? []) {
              const el = doc.querySelector(selector);
              if (el) {
                el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
                return true;
              }
            }
            return false;
          },
          tint: () => document.documentElement.style.getPropertyValue("--tint") || null,
          // The folder dialog can't be driven by WebDriver; same command the dialog path uses.
          addFolder: async (path: string) => {
            folders = [...folders, await addLibraryFolder(path)];
          },
          goToFraction: (f: number) => reader?.goToFraction(f),
          bookColors: () => {
            const doc = reader?.contents()[0]?.doc;
            if (!doc) return null;
            const html = getComputedStyle(doc.documentElement);
            return { background: html.backgroundColor, ink: html.color };
          },
          bookParagraphFont: () => {
            const p = reader?.contents()[0]?.doc.querySelector("p");
            return p ? getComputedStyle(p).fontFamily : null;
          },
        },
      });

    return () => {
      unlisten.then((fn) => fn());
      unlistenOpen.then((fn) => fn());
      unlistenScan.then((fn) => fn());
      unlistenText.then((fn) => fn());
      ro.disconnect();
      reduced.removeEventListener("change", onReduced);
      closeBook();
    };
  });
</script>

<svelte:window onkeydown={onKey} />

<main data-dragging={dragging}>
  <header class="chrome-grain">
    <div class="left">
      <button class="icon glow-hover" aria-label="Library" title="Library" onclick={backToLibrary} disabled={!info}>
        <Icon name="library" />
      </button>
      <button
        class="icon glow-hover"
        aria-label="Contents"
        title="Contents"
        aria-pressed={tocOpen}
        disabled={!info}
        onclick={() => (tocOpen = !tocOpen)}
        data-testid="toc-button"><Icon name="contents" /></button
      >
      <span class="brand"><span class="b">CHIBA</span><span class="c">READER</span></span>
    </div>
    <span class="title" data-testid="book-title">{info ? info.title : ""}</span>
    <div class="right">
      <button
        class="tool glow-hover"
        aria-pressed={panel === "typography"}
        onclick={() => (panel = panel === "typography" ? "none" : "typography")}
        data-testid="typography-button"><span class="aa" aria-hidden="true">Aa</span>Typography</button
      >
      <button
        class="icon glow-hover"
        aria-label="Search in book"
        title="Search in book (Ctrl+F)"
        aria-pressed={panel === "search"}
        disabled={!info}
        onclick={() => (panel = panel === "search" ? "none" : "search")}
        data-testid="search-button"><Icon name="search" size={18} /></button
      >
      <button
        class="tool glow-hover"
        aria-pressed={panel === "theme"}
        onclick={() => (panel = panel === "theme" ? "none" : "theme")}
        data-testid="theme-button"><Icon name="theme" size={18} />{theme.chrome.name}</button
      >
      <button class="open glow-hover" onclick={chooseFile} data-testid="open-button"
        ><Icon name="folder" size={18} />Open EPUB…</button
      >
    </div>
  </header>

  <div class="body">
    {#if tocOpen && info}
      <TocDrawer toc={info.toc} current={location?.tocLabel} onselect={goToHref} onclose={() => (tocOpen = false)} />
    {/if}

    <div class="stage chrome-grid chrome-grain">
      <div class="frame" class:hidden={!info} class:retrieving onanimationend={() => (retrieving = false)}>
        <span class="corner tl" aria-hidden="true"></span>
        <span class="corner tr" aria-hidden="true"></span>
        <span class="corner bl" aria-hidden="true"></span>
        <span class="corner br" aria-hidden="true"></span>
        {#if twoColumns}<span class="spine" aria-hidden="true"></span>{/if}
        {#if canGoBack && info}
          <button class="back glow-hover" onclick={() => reader?.back()} title="Back (Alt+←)" data-testid="back"
            ><Icon name="prev" size={14} />Back</button
          >
        {/if}
        <!-- Footnotes (#40) render here, over the page; reader-core mounts the note's view. -->
        <div class="note" class:open={!!footnote} role="dialog" aria-label="Footnote" data-testid="footnote">
          <header>
            <span class="kicker">NOTE</span>
            <span class="spacer"></span>
            <button
              class="link"
              onclick={() => {
                if (footnote) reader?.goToHref(footnote);
                footnote = null;
              }}>Go to note</button
            >
            <button class="icon" aria-label="Close note" onclick={() => (footnote = null)}
              ><Icon name="close" size={14} /></button
            >
          </header>
          <div class="notehost" bind:this={noteHost}></div>
        </div>
        <!-- Always laid out: foliate paginates against this element's size, even while opening. -->
        <div class="reader" bind:this={container}></div>
      </div>

      {#if info}
        <button class="turn prev glow-hover" aria-label="Previous page" onclick={() => reader?.left()}
          ><Icon name="prev" size={28} /></button
        >
        <button class="turn next glow-hover" aria-label="Next page" onclick={() => reader?.right()}
          ><Icon name="next" size={28} /></button
        >
      {:else}
        <div class="empty chrome-grid chrome-grain">
          {#if loading}
            <p class="hint">Retrieving from the archive…</p>
          {:else}
            <Library
              books={library}
              {folders}
              {scan}
              {shelves}
              onshelfcreate={createShelf}
              onshelfrename={renameShelf}
              onshelfdelete={deleteShelf}
              onshelfset={setOnShelf}
              onedited={refreshRecent}
              {textIndex}
              ontextpause={(p) => fulltextPause(p).then((s) => (textIndex = s))}
              onopenmatch={openMatch}
              onopen={openPath}
              onopenfile={chooseFile}
              onaddfolder={addFolder}
              onremovefolder={removeFolder}
              onrescan={() => rescanLibrary()}
            />
          {/if}
        </div>
      {/if}

      {#if panel !== "none"}
        <div class="popover">
          {#if panel === "search" && reader}
            <SearchPanel {reader} path={bookPath} onclose={() => (panel = "none")} />
          {:else if panel === "typography"}
            <TypographyPanel {settings} onchange={changeSettings} onclose={() => (panel = "none")} />
          {:else}
            <ThemePanel
              choice={themeChoice}
              {customPages}
              {effects}
              {micaSupported}
              onpick={pickTheme}
              oneffects={changeEffects}
              onsave={saveCustomPage}
              ondelete={deleteCustomPage}
              onclose={() => (panel = "none")}
            />
          {/if}
        </div>
      {/if}

      {#if error}
        <div class="error" role="alert">
          <span data-testid="error">{error}</span>
          <button class="icon" aria-label="Dismiss" onclick={() => (error = null)}
            ><Icon name="close" size={16} /></button
          >
        </div>
      {/if}
    </div>
  </div>

  <footer class="chrome-grain">
    {#if info}
      <ProgressRail
        fraction={location?.fraction ?? 0}
        {markers}
        chapter={location?.tocLabel}
        page={location?.page}
        minutesLeft={location?.minutesLeft?.section}
        onseek={(f) => reader?.goToFraction(f)}
      />
    {:else}
      <span class="hud">Local-first · DRM-free EPUB</span>
    {/if}
  </footer>
</main>

{#if image}
  <Lightbox {image} onclose={() => (image = null)} />
{/if}

<style>
  .back {
    position: absolute;
    left: 14px;
    top: 14px;
    z-index: 2;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px 4px 6px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--raised);
    color: var(--ui);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .note {
    position: absolute;
    left: 50%;
    bottom: 18px;
    z-index: 3;
    width: min(600px, calc(100% - 48px));
    height: min(260px, 45%);
    transform: translate(-50%, 12px);
    display: flex;
    flex-direction: column;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--page);
    box-shadow:
      0 18px 50px rgba(0, 0, 0, 0.4),
      0 0 0 1px color-mix(in srgb, var(--accentB) 25%, transparent);
    opacity: 0;
    visibility: hidden;
    transition:
      opacity 0.15s ease,
      transform 0.15s ease;
  }
  .note.open {
    opacity: 1;
    visibility: visible;
    transform: translate(-50%, 0);
  }
  .note header {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 10px 4px 14px;
    background: transparent;
    border: 0;
  }
  .note .kicker {
    font:
      500 10px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.24em;
    color: var(--accentB);
  }
  .note .spacer {
    flex: 1;
  }
  .note .link {
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  .notehost {
    flex: 1;
    min-height: 0;
    padding: 0 18px 12px;
  }
  :global(html, body) {
    margin: 0;
    height: 100%;
    background: var(--bg, #0b1020);
    color: var(--ui, #d6dae6);
    font-family: "Space Grotesk Variable", "Segoe UI", system-ui, sans-serif;
  }
  :global(button:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  main {
    display: grid;
    grid-template-rows: 52px 1fr 52px;
    height: 100vh;
  }
  main[data-dragging="true"] .stage {
    outline: 2px dashed var(--accent);
    outline-offset: -12px;
  }
  header,
  footer {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 0 12px;
    background: var(--surface);
    min-width: 0;
    position: relative;
  }
  header {
    border-bottom: 1px solid var(--line);
  }
  footer {
    border-top: 1px solid var(--line);
    padding: 0 20px;
  }
  .left,
  .right {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .brand {
    margin-left: 8px;
    letter-spacing: 0.32em;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
  }
  .b {
    color: var(--accentB);
  }
  .c {
    color: var(--accent);
  }
  .title {
    flex: 1;
    min-width: 0;
    text-align: center;
    color: var(--muted);
    font-size: 13px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .icon {
    width: 40px;
    height: 40px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .icon:hover:not(:disabled),
  .icon[aria-pressed="true"] {
    background: var(--raised);
    color: var(--accent);
  }
  .icon:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .tool {
    height: 40px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--ui);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .tool:hover,
  .tool[aria-pressed="true"] {
    background: var(--raised);
  }
  .aa {
    font:
      600 16px "Literata Variable",
      Georgia,
      serif;
  }
  .open {
    height: 34px;
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: 6px;
    padding: 0 12px;
    border: 1px solid var(--accent);
    border-radius: 8px;
    background: transparent;
    color: var(--accent);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
    white-space: nowrap;
  }
  .body {
    display: flex;
    min-height: 0;
  }
  .stage {
    position: relative;
    flex: 1;
    min-width: 0;
    padding: 20px 64px;
    box-sizing: border-box;
  }
  .frame {
    position: relative;
    height: 100%;
    border-radius: 6px;
    background: var(--page);
    box-shadow:
      0 24px 60px rgba(0, 0, 0, 0.35),
      0 0 0 1px color-mix(in srgb, var(--accentB) 30%, transparent);
  }
  .frame.hidden {
    visibility: hidden;
  }
  .reader {
    position: absolute;
    inset: 0;
  }
  .corner {
    position: absolute;
    width: 16px;
    height: 16px;
    border: 0 solid var(--accentB);
    opacity: 0.7;
    pointer-events: none;
    z-index: 1;
  }
  .tl {
    left: 10px;
    top: 10px;
    border-top-width: 1.5px;
    border-left-width: 1.5px;
  }
  .tr {
    right: 10px;
    top: 10px;
    border-top-width: 1.5px;
    border-right-width: 1.5px;
  }
  .bl {
    left: 10px;
    bottom: 10px;
    border-bottom-width: 1.5px;
    border-left-width: 1.5px;
  }
  .br {
    right: 10px;
    bottom: 10px;
    border-bottom-width: 1.5px;
    border-right-width: 1.5px;
  }
  .spine {
    position: absolute;
    left: 50%;
    top: 44px;
    bottom: 44px;
    width: 1px;
    background: color-mix(in srgb, var(--accent) 35%, transparent);
    box-shadow: 0 0 16px 1px color-mix(in srgb, var(--accent) 25%, transparent);
    pointer-events: none;
    z-index: 1;
  }
  .turn {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 44px;
    height: 88px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--muted);
    opacity: 0.45;
    cursor: pointer;
    transition: opacity 0.15s;
  }
  .turn:hover,
  .turn:focus-visible {
    opacity: 1;
    color: var(--accent);
  }
  .turn.prev {
    left: 10px;
  }
  .turn.next {
    right: 10px;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 24px;
    overflow-y: auto;
    background: var(--bg);
  }
  .hint {
    margin: 0;
    color: var(--muted);
  }
  .popover {
    position: absolute;
    top: 12px;
    right: 16px;
    z-index: 5;
  }
  .error {
    position: absolute;
    left: 50%;
    bottom: 24px;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 6px 6px 16px;
    border: 1px solid #ff6aa2;
    border-radius: 8px;
    background: var(--raised);
    color: var(--ui);
    z-index: 6;
  }
  .hud {
    font:
      11px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.14em;
    color: var(--muted);
    text-transform: uppercase;
  }
  @media (max-width: 720px) {
    .stage {
      padding: 12px 44px;
    }
    .tool {
      font-size: 0;
      gap: 0;
    }
    .brand {
      display: none;
    }
  }
</style>
