<script lang="ts">
  // MVP reading shell (#13, #14, #16, #17, #18): open, paginate, resume, navigate and style
  // books. Layout and look follow the approved mockups (#22); The Stacks (#35) comes later.
  import { onMount, tick, untrack } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import {
    Reader,
    type BookInfo,
    type ImageDetail,
    type Selection,
    type ReaderLocation,
    type ReadAloudState,
    type SpeechEngine,
    type Typography,
  } from "@chibareader/reader-core";
  import {
    initialBookPath,
    pickBookPath,
    pickBooksToImport,
    importBooks,
    importDropped,
    deleteBook,
    removeBook as removeFromLibrary,
    removedCount,
    restoreRemoved,
    usesImport,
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
  import { getPlatformInfo, setSystemBars } from "$lib/platform";
  import { scanRefresher } from "$lib/library";
  import { createProgressSaver } from "$lib/progress-saver";
  import { getProStatus, onProStatusChanged, presentPaywall, restorePurchases, type ProStatus } from "$lib/pro";
  import { fontById, fontFaceCss } from "$lib/fonts";
  import {
    applyTheme,
    defaultSettings,
    loadPrefs,
    saveCustomPages,
    saveSettings,
    saveTheme,
    settingsForBook,
    limits,
    type ReadingSettings,
  } from "$lib/settings";
  import {
    defaultChoice,
    pagePalettes,
    presets,
    resolveTheme,
    type PagePalette,
    type ThemeChoice,
  } from "$lib/theme/palettes";
  import { warm } from "$lib/theme/warmth";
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
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import {
    breakDue,
    defaultComfort,
    loadComfort,
    saveComfort,
    scheduledPeriod,
    sessionMinutes,
    touchSession,
    type Comfort,
    type Session,
  } from "$lib/comfort";
  import {
    addSample,
    initialSpeed,
    parseSpeed,
    personalMinutes,
    trusted,
    wordsPerMinute,
    type Speed,
  } from "$lib/reading-speed";
  import SettingsScreen from "$lib/components/SettingsScreen.svelte";
  import ThemePanel from "$lib/components/ThemePanel.svelte";
  import TocDrawer from "$lib/components/TocDrawer.svelte";
  import TypographyPanel from "$lib/components/TypographyPanel.svelte";
  import SearchPanel from "$lib/components/SearchPanel.svelte";
  import Lightbox from "$lib/components/Lightbox.svelte";
  import SelectionToolbar from "$lib/components/SelectionToolbar.svelte";
  import AnnotationsPanel from "$lib/components/AnnotationsPanel.svelte";
  import QuoteCard from "$lib/components/QuoteCard.svelte";
  import LookupPopover from "$lib/components/LookupPopover.svelte";
  import { fileSafe, toMarkdown, toReadwiseCsv, type Annotation } from "$lib/annotations";
  import type { CardContent } from "$lib/quote-card";
  import { annotationDelete, annotationSave, annotationsList, saveExport } from "$lib/books";
  import ReadAloudBar from "$lib/components/ReadAloudBar.svelte";
  import UpdateNotice from "$lib/components/UpdateNotice.svelte";
  import { getVersion } from "@tauri-apps/api/app";
  import type { Update } from "@tauri-apps/plugin-updater";
  import {
    checkDue,
    findUpdate,
    installUpdate,
    loadUpdatePrefs,
    updatesSupported,
    saveUpdatePrefs,
    type UpdatePrefs,
  } from "$lib/updates";
  import {
    listNativeVoices,
    listVoices,
    loadSpeechPrefs,
    nativeQueueSupported,
    nativeSpeechAvailable,
    NativeSpeechEngine,
    saveSpeechPrefs,
    setNowPlaying,
    speechAvailable,
    voicesFor,
    WebSpeechEngine,
    type SpeechPrefs,
    type Voice,
  } from "$lib/speech";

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
  let library = $state.raw<LibraryBook[]>([]);
  let folders = $state.raw<LibraryFolder[]>([]);
  /** Mobile: books are imported instead of read from folders. */
  let importMode = $state(false);
  let platformOs = $state("unknown");
  let webviewNotice = $state(false);
  let androidFontScale: number | null = null;
  let textZoom = $state(1);
  let nativeInsetsKeyboard = false;
  let syncEditingHook: (() => void) | null = null;
  /** Mobile builds are touch-first. Desktop never turns this on, even on a touchscreen. */
  const touch = $derived(importMode);
  /**
   * Phone-sized space on a mobile build: "narrow" in portrait, "short" in landscape. It follows the
   * space available, not the device, so a folding phone and iPad Split View get the right layout.
   */
  let compact = $state<"narrow" | "short" | undefined>();
  /** Space above and below the text, where the desktop page has a 48px margin. On a phone it sits inside the safe area. */
  const pageMargin = $derived(compact ? 16 : 40);
  const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const modifier = isMac ? "⌘" : "Ctrl+";
  const comma = isMac ? "," : "comma";
  let scan = $state<ScanProgress | null>(null);
  let shelves = $state.raw<ShelfDef[]>([]);
  let textIndex = $state<TextIndexStatus | null>(null);

  /** Open a book at a full-text match (#38): the chapter, then the first match in it. */
  async function openMatch(path: string, section: number, query: string) {
    await openPath(path);
    await reader?.goToMatch(section, query).catch(() => null);
  }
  let panel = $state<"none" | "typography" | "theme" | "search">("none");
  // The full-window settings screen (#119). The page behind it is inert while it's open.
  let settingsOpen = $state(false);
  let settingsButton: HTMLButtonElement;

  function openSettings() {
    panel = "none";
    settingsOpen = true;
    if (!importMode) removedCount().then((n) => (removed = n));
  }

  async function closeSettings() {
    settingsOpen = false;
    await tick();
    settingsButton.focus();
  }
  // Reader interactions (#40, #44): an open footnote (its href), link history, a lightbox image.
  let footnote = $state<string | null>(null);
  let canGoBack = $state(false);
  let image = $state<ImageDetail | null>(null);

  // Annotations (#42, #46, #47) ----------------------------------------------------------------
  let annotations = $state.raw<Annotation[]>([]);
  /** Selected text, or a clicked highlight (then `annotation` is set). */
  let selection = $state<(Selection & { annotation?: Annotation }) | null>(null);
  let notesOpen = $state(false);
  let card = $state<CardContent | null>(null);
  /** A word being looked up (#45), with where to show it. */
  let lookup = $state<{ term: string; rect: Selection["rect"] } | null>(null);
  const bookmarks = $derived(annotations.filter((a) => a.kind === "bookmark"));

  // Auto-update (#61) -----------------------------------------------------------------------------
  let appVersion = $state("");
  let updatePrefs = $state<UpdatePrefs | null>(null);
  let update = $state.raw<Update | null>(null);

  async function checkForUpdates() {
    if (!updatePrefs) return;
    updatePrefs = { ...updatePrefs, lastCheck: Date.now() };
    saveUpdatePrefs(updatePrefs);
    update = await findUpdate();
  }

  function setAutoUpdate(auto: boolean) {
    if (!updatePrefs) return;
    updatePrefs = { ...updatePrefs, auto };
    saveUpdatePrefs(updatePrefs);
  }

  // Read aloud with the system voices (#52) ------------------------------------------------------
  // AVSpeechSynthesizer on iOS/macOS, Web Speech on Windows, speech-dispatcher on Linux (#98).
  let canSpeak = $state(speechAvailable());
  let nativeSpeech = $state(false);
  let nativeQueue = $state(false);
  let useNative = false;
  let speech = $state<SpeechPrefs>(loadSpeechPrefs());
  let readAloud = $state<ReadAloudState>("stopped");
  let playerOpen = $state(false);
  let allVoices = $state.raw<Voice[]>([]);
  const bookVoices = $derived(voicesFor(allVoices, info?.language).map((v) => ({ id: v.voiceURI, name: v.name })));
  let engine: SpeechEngine | null = null;
  /** E2E builds swap in a silent engine (CI machines may have no voices). */
  let makeEngine = (): SpeechEngine =>
    useNative
      ? new NativeSpeechEngine(speech, allVoices, nativeQueue)
      : new WebSpeechEngine(speech, allVoices as SpeechSynthesisVoice[]);

  async function openPlayer() {
    playerOpen = true;
    if (allVoices.length) return;
    if (nativeQueue && nativeSpeech) {
      useNative = true;
      allVoices = await listNativeVoices();
      return;
    }
    const web = await listVoices();
    useNative = !web.length && nativeSpeech;
    allVoices = useNative ? await listNativeVoices() : web;
  }

  async function playPause() {
    if (!reader) return;
    if (readAloud === "playing") reader.pauseReading();
    else if (readAloud === "paused") reader.resumeReading();
    else {
      await openPlayer();
      engine = makeEngine();
      reader.readAloudColor = theme.page.highlights[2];
      await reader.readAloud(engine);
    }
  }

  function setSpeech(next: Partial<SpeechPrefs>) {
    speech = { ...speech, ...next };
    saveSpeechPrefs(speech);
    // Takes effect from the next sentence.
    if (engine instanceof WebSpeechEngine || engine instanceof NativeSpeechEngine) engine.prefs = speech;
  }

  function closePlayer() {
    reader?.stopReading();
    playerOpen = false;
  }

  // Keep iOS Lock Screen / Control Center Now Playing in sync with read aloud.
  $effect(() => {
    if (!importMode || !nativeSpeech) return;
    if (info && (playerOpen || readAloud !== "stopped")) {
      const title = location?.tocLabel ? `${info.title} — ${location.tocLabel}` : info.title;
      setNowPlaying({
        title,
        author: info.authors.join(", "),
        key: bookKey,
        playing: readAloud === "playing",
        rate: speech.rate,
      });
    } else {
      setNowPlaying(null);
    }
  });
  const bookmarkHere = $derived(
    location && reader ? (reader.bookmarksOnPage(bookmarks.map((b) => b.cfi))[0] ?? null) : null,
  );

  // Highlights take the page palette's colours, so they recolour with the theme.
  $effect(() => {
    const inks = theme.page.highlights;
    reader?.setHighlights(
      annotations.filter((a) => a.kind === "highlight").map((a) => ({ cfi: a.cfi, color: inks[a.color] ?? inks[0] })),
    );
  });

  const blank = (kind: Annotation["kind"], cfi: string, text: string | null): Annotation => ({
    id: crypto.randomUUID(),
    key: bookKey!,
    kind,
    cfi,
    color: 0,
    note: null,
    text,
    chapter: location?.tocLabel ?? null,
    fraction: location?.fraction ?? null,
    createdAt: 0,
    updatedAt: 0,
  });

  async function saveAnnotation(a: Annotation) {
    try {
      const saved = await annotationSave(a);
      annotations = [...annotations.filter((x) => x.id !== saved.id), saved];
    } catch (e) {
      error = friendly(e);
    }
  }

  function endSelection() {
    reader?.clearSelection();
    selection = null;
  }
  // iPad: the selection toolbar floats above everything, so a panel opening dismisses it.
  $effect(() => {
    if (touch && (settingsOpen || panel !== "none" || tocOpen || notesOpen)) untrack(() => selection && endSelection());
  });

  async function highlight(color: number) {
    if (!selection || !bookKey) return;
    const base = selection.annotation ?? blank("highlight", selection.cfi, selection.text);
    await saveAnnotation({ ...base, color });
    endSelection();
  }

  async function addNote(note: string) {
    if (!selection || !bookKey) return;
    const base = selection.annotation ?? blank("highlight", selection.cfi, selection.text);
    await saveAnnotation({ ...base, note });
    endSelection();
  }

  async function removeAnnotation(id: string) {
    await annotationDelete(id).catch(() => {});
    annotations = annotations.filter((a) => a.id !== id);
    if (selection?.annotation?.id === id) selection = null;
  }

  async function toggleBookmark() {
    if (!location || !bookKey) return;
    const here = bookmarks.find((b) => b.cfi === bookmarkHere);
    if (here) await removeAnnotation(here.id);
    else {
      // The bookmark marks this page's start: keep that in view when a panel or resize re-lays it out.
      reader?.holdPage();
      await saveAnnotation(blank("bookmark", location.cfi, location.tocLabel ?? null));
    }
  }

  function openCard() {
    const text = selection?.annotation?.text ?? selection?.text;
    if (text && info) card = { text, title: info.title, author: info.authors.join(" & ") || null };
    endSelection();
  }

  async function exportNotes(format: "md" | "csv") {
    if (!info || !bookKey) return;
    const meta = { key: bookKey, title: info.title, author: info.authors.join(" & ") || null };
    try {
      if (format === "md") await saveExport(`${fileSafe(info.title)} - notes.md`, "md", toMarkdown(meta, annotations));
      else
        await saveExport(
          `${fileSafe(info.title)} - highlights.csv`,
          "csv",
          toReadwiseCsv(new Map([[bookKey, meta]]), annotations),
        );
    } catch (e) {
      error = friendly(e);
    }
  }
  let noteHost: HTMLDivElement;
  let tocOpen = $state(false);
  let themeChoice = $state<ThemeChoice>({ ...defaultChoice });
  let customPages = $state<PagePalette[]>([]);
  let effects = $state<Effects>({ ...defaultEffects });
  let retrieving = $state(false);
  let micaSupported = $state(false);

  // Title bar colour and Mica follow the interface palette and the effects setting.
  $effect(() => {
    if (platformOs === "android") return;
    applyBackdrop(effects.mica && micaSupported, comfort.schedule.mode === "system" ? null : !theme.chrome.light);
  });
  // Keep Android status and navigation bars aligned with chrome theme and auto-hidden reading mode.
  $effect(() => {
    if (platformOs === "android") {
      void setSystemBars(
        comfort.schedule.mode === "system" ? null : !theme.chrome.light,
        Boolean(info && chromeHidden),
      );
    }
  });
  let defaults = $state<ReadingSettings>({ ...defaultSettings });
  let settings = $state<ReadingSettings>({ ...defaultSettings });
  let stageWidth = $state(0);

  /** Comfort and focus settings (M5). */
  let comfort = $state<Comfort>({ ...defaultComfort });

  // Time-of-day themes and warmth (#50): a schedule picks the day or night preset; warmth is
  // applied to whichever page palette is showing, within the comfort band.
  let systemDark = $state(matchMedia("(prefers-color-scheme: dark)").matches);
  let clock = $state(Date.now());
  const period = $derived(scheduledPeriod(comfort.schedule, new Date(clock), systemDark));
  const effectiveChoice = $derived<ThemeChoice>(
    period ? { chrome: comfort.schedule[period], page: comfort.schedule[period] } : themeChoice,
  );
  const theme = $derived.by(() => {
    const t = resolveTheme(effectiveChoice, customPages);
    return { chrome: t.chrome, page: warm(t.page, comfort.warmth / 100) };
  });

  // Apply the theme whenever it changes; scheduled switches cross-fade.
  let appliedPeriod: "day" | "night" | null | undefined;
  $effect(() => {
    const t = theme;
    const apply = () => {
      applyTheme(t.chrome, t.page);
      untrack(() => {
        if (reader) reader.searchColor = t.page.highlights[0];
        reader?.setTypography(typography(settings));
      });
    };
    const switched = appliedPeriod != null && period != null && period !== appliedPeriod;
    appliedPeriod = period;
    const vt = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
    if (!touch && switched && vt && document.documentElement.dataset.motion !== "off") vt.call(document, apply);
    else apply();
  });
  const typography = (s: ReadingSettings): Partial<Typography> => ({
    fontFamily: fontById(s.fontId).stack,
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    measure: s.measure,
    justify: s.justify && !narrowColumn,
    hyphenate: s.hyphenate,
    overridePublisher: !s.publisherStyles,
    ink: theme.page.ink,
    page: theme.page.page,
    selection: theme.page.selection,
    link: theme.page.ink,
  });
  const pdfFilter = $derived.by(() => {
    if (settings.pdfOriginalColors) return "none";
    const warmth = Math.min(1, Math.max(0, comfort.warmth / 100));
    const warmPreset = theme.page.id === "sepia" || theme.page.id === "vellum" ? 0.28 : 0;
    const sepia = Math.max(warmth * 0.38, warmPreset);
    if (!theme.page.light) {
      return sepia > 0
        ? `invert(0.92) hue-rotate(180deg) contrast(0.95) sepia(${sepia.toFixed(2)})`
        : "invert(0.92) hue-rotate(180deg) contrast(0.95)";
    }
    return sepia > 0 ? `sepia(${sepia.toFixed(2)})` : "none";
  });
  let columnCount = $state(1);
  /** Justified text opens wide word gaps once a line holds fewer than about 45 characters. */
  const narrowColumn = $derived(stageWidth > 0 && (stageWidth * 0.9) / columnCount / (settings.fontSize * 0.5) < 45);
  $effect(() => {
    void narrowColumn;
    untrack(() => reader?.setTypography(typography(settings)));
  });
  $effect(() => {
    const opts = {
      zoom: settings.pdfZoom,
      flow: settings.scrolled ? ("scrolled" as const) : ("paginated" as const),
      spread: settings.spread,
      filter: pdfFilter,
    };
    if (info?.fixedLayout) reader?.setPdfOptions(opts);
  });
  // Folding or unfolding a phone can change the page margin while a book is open.
  $effect(() => {
    const margin = pageMargin;
    untrack(() => {
      if (touch) reader?.setLayout({ margin });
    });
  });
  // A resize changes the column count without necessarily moving the reading position.
  $effect(() => {
    if (!stageWidth) return;
    const timer = setTimeout(() => (columnCount = reader?.columnCount ?? 1), 250);
    return () => clearTimeout(timer);
  });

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
    settingsOpen = false;
    try {
      const { book, url } = await registerBook(path);
      await progressSaver.flush();
      closeBook();
      bookKey = book.key;
      bookPath = path;
      settings = settingsForBook(defaults, book.saved?.settings);
      reader = new Reader(
        container,
        {
          animated: true,
          maxColumnCount: settings.spread ? 2 : 1,
          flow: settings.scrolled ? "scrolled" : "paginated",
          ...(touch ? { margin: pageMargin } : {}),
        },
        typography(settings),
        { extraCss: fontFaceCss(), footnoteHost: noteHost, touch },
      );
      reader.searchColor = theme.page.highlights[0];
      if (import.meta.env.VITE_E2E === "true") {
        e2eLog.length = 0;
        e2eLog.push({ t: Math.round(performance.now()), open: book.saved?.cfi ?? null });
        reader.view.addEventListener("relocate", (e) => {
          const d = (e as CustomEvent<{ reason?: string; cfi?: string }>).detail;
          e2eLog.push({ t: Math.round(performance.now()), reason: d.reason, cfi: d.cfi });
        });
      }
      reader.addEventListener("relocate", (e) => onRelocate((e as CustomEvent<ReaderLocation>).detail));
      reader.addEventListener("footnote", (e) => (footnote = (e as CustomEvent<{ href: string }>).detail.href));
      reader.addEventListener(
        "history",
        (e) => (canGoBack = (e as CustomEvent<{ canGoBack: boolean }>).detail.canGoBack),
      );
      reader.addEventListener("image", (e) => (image = (e as CustomEvent<ImageDetail>).detail));
      reader.addEventListener("ruler", (e) => (ruler = (e as CustomEvent<Selection["rect"] | null>).detail));
      reader.addEventListener("activity", pointerActivity);
      reader.addEventListener("tap", (e) => tapAt((e as CustomEvent<{ x: number }>).detail.x));
      reader.addEventListener(
        "readaloud",
        (e) => (readAloud = (e as CustomEvent<{ state: ReadAloudState }>).detail.state),
      );
      reader.addEventListener("selection", (e) => {
        const s = (e as CustomEvent<Selection | null>).detail;
        // Clearing the book's selection doesn't close the toolbar while a note is being typed.
        if (s) selection = s;
        else if (!selection?.annotation) selection = null;
      });
      reader.addEventListener("annotation", (e) => {
        const { cfi, rect } = (e as CustomEvent<{ cfi: string; rect: Selection["rect"] }>).detail;
        const annotation = annotations.find((a) => a.cfi === cfi);
        if (annotation) selection = { cfi, text: annotation.text ?? "", rect, annotation };
      });
      reader.addEventListener("external-link", (e) => {
        const { href } = (e as CustomEvent<{ href: string }>).detail;
        if (/^https?:|^mailto:/i.test(href)) {
          e.preventDefault();
          openUrl(href).catch(() => {});
        }
      });
      reader.addEventListener("keydown", (e) => onKey((e as CustomEvent<KeyboardEvent>).detail));
      reader.addEventListener("wheel", (e) => onWheel((e as CustomEvent<WheelEvent>).detail));
      reader.setPdfOptions({
        zoom: settings.pdfZoom,
        flow: settings.scrolled ? "scrolled" : "paginated",
        spread: settings.spread,
        filter: pdfFilter,
      });
      info = await reader.open(url, book.saved?.cfi ?? undefined);
      if (info.fixedLayout) {
        reader.setPdfOptions({
          zoom: settings.pdfZoom,
          flow: settings.scrolled ? "scrolled" : "paginated",
          spread: settings.spread,
          filter: pdfFilter,
        });
      }
      retrieving = true;
      annotations = await annotationsList(book.key).catch(() => []);
      reader.setFocusMode({ dim: comfort.dim, ruler: comfort.ruler });
      activity();
      markers = reader.tocMarkers();
      // Awaited so the first saved position always has a library row to land in.
      await bookOpened(book.key, path, info.title, info.authors.join(" & ")).catch(() => {});
      progressSaver.markReady(book.key);
      applyTint(book.key, effects.tint);
    } catch (e) {
      closeBook();
      error = friendly(e);
    } finally {
      loading = false;
    }
  }

  function closeBook() {
    void progressSaver.flush();
    progressSaver.clearReady();
    applyTint(null, false);
    reader?.close();
    reader?.view.remove();
    reader = null;
    readAloud = "stopped";
    playerOpen = false;
    engine = null;
    bookKey = undefined;
    info = null;
    location = null;
    markers = [];
    tocOpen = false;
    footnote = null;
    canGoBack = false;
    bookPath = undefined;
    annotations = [];
    selection = null;
    notesOpen = false;
    card = null;
    lookup = null;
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

  /** Commands from the macOS menu bar and iPad keyboard shortcuts. */
  function runCommand(id: string) {
    const toggle = (p: typeof panel) => (panel = panel === p ? "none" : p);
    const size = (d: number) =>
      changeSettings({
        fontSize: Math.min(limits.fontSize.max, Math.max(limits.fontSize.min, settings.fontSize + d)),
      });
    const commands: Record<string, () => unknown> = {
      open: chooseFile,
      library: () => info && backToLibrary(),
      settings: () => (settingsOpen ? closeSettings() : openSettings()),
      typography: () => toggle("typography"),
      theme: () => toggle("theme"),
      search: () => info && toggle("search"),
      contents: () => info && (tocOpen = !tocOpen),
      notes: () => info && (notesOpen = !notesOpen),
      bookmark: () => info && toggleBookmark(),
      bigger: () => size(1),
      smaller: () => size(-1),
      back: () => canGoBack && reader?.back(),
      next: () => reader?.next(),
      previous: () => reader?.prev(),
    };
    commands[id]?.();
  }

  function applyFontScale(scale: number) {
    if (!Number.isFinite(scale) || scale <= 0) return;
    androidFontScale = scale;
    const zoom = Math.min(1.4, Math.max(1, scale));
    textZoom = zoom;
    document.documentElement.style.setProperty("--text-zoom", zoom.toFixed(2));
  }

  /** Mobile: panels and drawers follow the system's text-size setting. */
  function fitTextSize() {
    if (platformOs === "android" || androidFontScale !== null) {
      if (androidFontScale !== null) applyFontScale(androidFontScale);
      return;
    }
    const probe = document.createElement("span");
    probe.style.font = "-apple-system-body";
    document.body.append(probe);
    const size = parseFloat(getComputedStyle(probe).fontSize);
    probe.remove();
    const zoom = Math.min(1.4, Math.max(1, (size || 17) / 17));
    textZoom = zoom;
    document.documentElement.style.setProperty("--text-zoom", zoom.toFixed(2));
  }

  async function importFromDrop(files: FileList | undefined) {
    const dropped = [...(files ?? [])].filter((f) => /\.(epub|pdf)$/i.test(f.name));
    if (!dropped.length) return;
    if (pro.supported && !pro.isPro && library.length >= pro.freeBookLimit) {
      await presentPaywall().catch(() => {});
      return;
    }
    try {
      let last: string | undefined;
      let hitLimit = false;
      for (const file of dropped) {
        const res = await importDropped(file);
        if (res.paths.length) last = res.paths.at(-1);
        if (res.limitReached) {
          hitLimit = true;
          break;
        }
      }
      await refreshRecent();
      if (hitLimit) {
        await presentPaywall().catch(() => {});
      } else if (dropped.length === 1 && last && !info) openPath(last);
    } catch (e) {
      error = friendly(e);
    }
  }

  /** iPad deletes its own copy; desktop removes from the library, or moves the file to the bin (#136). */
  async function removeBook(key: string, deleteFile: boolean) {
    try {
      await (importMode ? deleteBook(key) : removeFromLibrary(key, deleteFile));
    } catch (e) {
      error = friendly(e);
    }
    await refreshRecent();
  }

  /** Books removed from the library but not from disk, offered back in Settings. */
  let removed = $state(0);
  async function restoreRemovedBooks() {
    try {
      await restoreRemoved();
    } catch (e) {
      error = friendly(e);
    }
    removed = await removedCount();
    await refreshRecent();
  }

  // Scan progress: refresh the shelves as books arrive (at most twice a second) and at the end.
  // An unchanged rescan (every startup) adds nothing, so it only reloads once, when it finishes.
  const scanNeedsRefresh = scanRefresher(500);
  function onScan(p: ScanProgress) {
    scan = p;
    if (scanNeedsRefresh(p, performance.now())) refreshRecent();
  }

  async function backToLibrary() {
    await progressSaver.flush();
    closeBook();
    panel = "none";
    await refreshRecent();
  }

  // Comfort and focus (#48, #49, #51) ---------------------------------------------------------
  let ruler = $state<Selection["rect"] | null>(null);
  let chromeHidden = $state(false);
  let session = $state<Session | null>(null);
  let breakNudge = $state(false);
  let now = $state(Date.now());
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  function changeComfort(patch: Partial<Comfort>) {
    comfort = { ...comfort, ...patch };
    saveComfort(comfort).catch(() => {});
    if ("dim" in patch || "ruler" in patch) reader?.setFocusMode({ dim: comfort.dim, ruler: comfort.ruler });
    activity();
  }

  // Only while simply reading: never over panels, menus or notes.
  const canHideChrome = () =>
    info &&
    !settingsOpen &&
    panel === "none" &&
    !tocOpen &&
    !notesOpen &&
    !selection &&
    !footnote &&
    !lookup &&
    !breakNudge;

  /** Something happened: show the interface, and fade it again after the chosen stillness (#48). */
  function activity() {
    chromeHidden = false;
    startIdleTimer();
  }

  function startIdleTimer() {
    clearTimeout(idleTimer);
    if (comfort.hideChromeAfter > 0)
      idleTimer = setTimeout(() => {
        if (canHideChrome()) chromeHidden = true;
        // Touch has no pointer movement to start it again once a panel closes.
        else if (touch && info) startIdleTimer();
      }, comfort.hideChromeAfter * 1000);
  }

  /** On touch, the pointer events iOS synthesises say nothing: only a tap shows the toolbars. */
  function pointerActivity() {
    if (!touch) activity();
  }

  /** Touch: using a toolbar or panel counts as activity, so it doesn't fade while in use. */
  function touchActivity() {
    if (touch && !chromeHidden) startIdleTimer();
  }

  /** A tap on the page shows or hides the toolbars, which fade by themselves after the chosen time. */
  function toggleChrome() {
    if (chromeHidden) activity();
    else if (canHideChrome()) {
      clearTimeout(idleTimer);
      chromeHidden = true;
    }
  }

  /** A tap on the page. A phone has no side margins, so the outer quarters of the screen turn the page. */
  function tapAt(x: number) {
    if (compact && !settings.scrolled && (x < innerWidth * 0.25 || x > innerWidth * 0.75)) {
      if (x < innerWidth * 0.25) reader?.left();
      else reader?.right();
      if (canHideChrome()) chromeHidden = true;
    } else toggleChrome();
  }

  /** iPad: the side margins turn the page, along their whole height. */
  function onStageTap(event: MouseEvent) {
    if (!touch || !info || (event.target as Element).closest("button, a, input, .note")) return;
    const frame = container.parentElement!.getBoundingClientRect();
    if (event.clientX < frame.left) reader?.left();
    else if (event.clientX > frame.right) reader?.right();
    else tapAt(event.clientX);
  }

  async function toggleFullscreen() {
    const w = getCurrentWindow();
    await w.setFullscreen(!(await w.isFullscreen())).catch(() => {});
  }

  /** At a page turn (#51): count reading time, and nudge only between pages, never mid-page. */
  function onPageTurn() {
    const t = Date.now();
    session = touchSession(session, t);
    now = t;
    if (breakDue(session, comfort.breakEvery, t)) breakNudge = true;
  }

  function dismissBreak() {
    breakNudge = false;
    if (session) session = { ...session, lastBreak: Date.now() };
  }

  // Reading speed (#43): each forward page turn is a sample of the page just read.
  let speed = $state<Speed>(initialSpeed);
  let pageOpenedAt = performance.now();
  let speedSaveTimer: ReturnType<typeof setTimeout> | undefined;
  function sampleSpeed(prev: ReaderLocation | null, next: ReaderLocation) {
    const now = performance.now();
    const forward = prev && next.fraction > prev.fraction && (next.page?.current ?? 0) - (prev.page?.current ?? 0) <= 1;
    if (forward && prev?.pageChars) {
      const updated = addSample(speed, prev.pageChars, (now - pageOpenedAt) / 1000);
      if (updated !== speed) {
        speed = updated;
        clearTimeout(speedSaveTimer);
        speedSaveTimer = setTimeout(
          () => invoke("set_pref", { key: "readingSpeed", value: JSON.stringify(speed) }).catch(() => {}),
          2000,
        );
      }
    }
    pageOpenedAt = now;
  }

  function onRelocate(loc: ReaderLocation) {
    sampleSpeed(location, loc);
    onPageTurn();
    location = loc;
    columnCount = reader?.columnCount ?? 1;
    if (bookKey) progressSaver.schedule(bookKey, loc.cfi, loc.fraction);
  }
  /** E2E builds only: what the reader did, for diagnosing position and bookmark failures (#42). */
  const e2eLog: Record<string, unknown>[] = [];
  const progressSaver = createProgressSaver({
    persist: ({ key, cfi, fraction }) => saveProgress(key, cfi, fraction),
    delayMs: 400,
    onSave: ({ cfi }) => {
      if (import.meta.env.VITE_E2E === "true") e2eLog.push({ t: Math.round(performance.now()), save: cfi });
    },
  });

  const friendly = (e: unknown) => {
    // Rust registration errors (strings) are already written for people; pass them through.
    if (typeof e === "string") return e;
    const msg = e instanceof Error ? e.message : String(e);
    if (/central directory|zip/i.test(msg)) return "This file looks damaged: it is not a readable EPUB archive.";
    if (/not supported/i.test(msg)) return "This file type is not supported. ChibaReader opens DRM-free EPUB books.";
    return msg;
  };

  let pro = $state<ProStatus>({ isPro: true, supported: false, freeBookLimit: 10, activeBooks: 0 });

  async function importFiles() {
    if (pro.supported && !pro.isPro && library.length >= pro.freeBookLimit) {
      await presentPaywall().catch(() => {});
      return;
    }
    const picked = await pickBooksToImport(platformOs === "android");
    if (!picked.length) return;
    try {
      const { paths, errors, limitReached } = await importBooks(picked);
      await refreshRecent();
      if (limitReached) await presentPaywall().catch(() => {});
      if (errors.length) error = errors.join(" ");
      else if (!limitReached && paths.length === 1) await openPath(paths[0]);
    } catch (e) {
      error = friendly(e);
    }
  }

  async function chooseFile() {
    if (importMode) return importFiles();
    const path = await pickBookPath();
    if (path) await openPath(path);
  }

  function changeSettings(patch: Partial<ReadingSettings>) {
    settings = { ...settings, ...patch };
    defaults = { ...settings };
    reader?.setTypography(typography(settings));
    if ("spread" in patch) reader?.setLayout({ maxColumnCount: settings.spread ? 2 : 1 });
    if ("scrolled" in patch) reader?.setLayout({ flow: settings.scrolled ? "scrolled" : "paginated" });
    saveSettings(settings, bookKey).catch(() => {});
  }

  function pickTheme(choice: ThemeChoice) {
    // Manual theme selection saves the choice and disables any active day/night schedule so
    // macOS window-theme updates never fight the system appearance listener.
    themeChoice = choice;
    saveTheme(choice).catch(() => {});
    if (comfort.schedule.mode !== "off") {
      changeComfort({ schedule: { ...comfort.schedule, mode: "off" } });
    }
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
    activity();
    if (event.key === "F11") {
      event.preventDefault();
      toggleFullscreen();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === ",") {
      event.preventDefault();
      if (settingsOpen) closeSettings();
      else openSettings();
      return;
    }
    // The settings screen owns the keyboard: nothing reaches the book behind it.
    if (settingsOpen) {
      if (event.key === "Escape") closeSettings();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, [role='slider']")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
      event.preventDefault();
      chooseFile();
      return;
    }
    if (isMac && event.ctrlKey && event.metaKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      toggleFullscreen();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && info) {
      event.preventDefault();
      panel = "search";
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      const size = (d: number) =>
        changeSettings({
          fontSize: Math.min(limits.fontSize.max, Math.max(limits.fontSize.min, settings.fontSize + d)),
        });
      const shortcuts: Record<string, () => unknown> = {
        "=": () => size(1),
        "+": () => size(1),
        "-": () => size(-1),
        b: () => info && toggleBookmark(),
      };
      const shortcut = shortcuts[event.key.toLowerCase()];
      if (shortcut) {
        event.preventDefault();
        shortcut();
        return;
      }
    }
    if (isMac && event.metaKey && event.key === "[" && canGoBack) {
      event.preventDefault();
      reader?.back();
      return;
    }
    if (event.key === "Escape") {
      if (lookup) lookup = null;
      else if (selection) endSelection();
      else if (footnote) footnote = null;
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
    // Focus dimming and the ruler (#49): up and down move by line or paragraph.
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && (comfort.dim || comfort.ruler)) {
      event.preventDefault();
      reader.moveFocus(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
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
    // Continuous scroll (#15): the wheel scrolls natively.
    if (!reader || settings.scrolled) return;
    const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(delta) < 4 || performance.now() < wheelLock) return;
    wheelLock = performance.now() + 350;
    // On iPad a two-finger trackpad swipe arrives with the opposite sign to a desktop touchpad.
    const forward = touch && isMac ? delta < 0 : delta > 0;
    if (forward) reader.next();
    else reader.prev();
  }

  onMount(() => {
    let destroyed = false;
    const win = window as unknown as {
      __chibaBack?: () => boolean;
      __chibaSetInsets?: (insets: {
        top?: number;
        bottom?: number;
        left?: number;
        right?: number;
        keyboard?: number;
      }) => void;
      __chibaSetFontScale?: (scale: number) => void;
      __chibaCommand?: typeof runCommand;
    };
    win.__chibaSetInsets = ({ top, bottom, left, right, keyboard }) => {
      const style = document.documentElement.style;
      if (typeof top === "number" && Number.isFinite(top)) {
        style.setProperty("--safe-top", `max(env(safe-area-inset-top, 0px), ${Math.max(0, Math.round(top))}px)`);
      }
      if (typeof bottom === "number" && Number.isFinite(bottom)) {
        style.setProperty(
          "--safe-bottom",
          `max(env(safe-area-inset-bottom, 0px), ${Math.max(0, Math.round(bottom))}px)`,
        );
      }
      if (typeof left === "number" && Number.isFinite(left)) {
        style.setProperty("--safe-left", `max(env(safe-area-inset-left, 0px), ${Math.max(0, Math.round(left))}px)`);
      }
      if (typeof right === "number" && Number.isFinite(right)) {
        style.setProperty("--safe-right", `max(env(safe-area-inset-right, 0px), ${Math.max(0, Math.round(right))}px)`);
      }
      if (typeof keyboard === "number" && Number.isFinite(keyboard)) {
        nativeInsetsKeyboard = true;
        style.setProperty("--keyboard", `${Math.max(0, Math.round(keyboard))}px`);
      }
    };
    win.__chibaSetFontScale = applyFontScale;
    const handleBack = (): boolean => {
      if (image) {
        image = null;
        return true;
      }
      if (lookup) {
        lookup = null;
        return true;
      }
      if (card) {
        card = null;
        return true;
      }
      if (selection) {
        endSelection();
        return true;
      }
      if (footnote) {
        footnote = null;
        return true;
      }
      if (panel !== "none") {
        panel = "none";
        return true;
      }
      if (tocOpen) {
        tocOpen = false;
        return true;
      }
      if (notesOpen) {
        notesOpen = false;
        return true;
      }
      if (settingsOpen) {
        void closeSettings();
        return true;
      }
      if (info) {
        void backToLibrary();
        return true;
      }
      return false;
    };
    win.__chibaBack = (): boolean => {
      const handled = handleBack();
      if (handled) setTimeout(() => syncEditingHook?.(), 0);
      return handled;
    };
    getPlatformInfo().then((p) => {
      if (destroyed) return;
      platformOs = p.os;
      document.documentElement.dataset.platform = p.os;
      if (p.os === "android" && p.webviewChromiumMajor != null && p.webviewChromiumMajor < 111) {
        webviewNotice = true;
      }
      if (p.os === "android" && p.fontScale != null) {
        applyFontScale(p.fontScale);
      }
    });
    const unlisten = getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "enter" || p.type === "over") dragging = true;
      else if (p.type === "leave") dragging = false;
      else if (p.type === "drop") {
        dragging = false;
        const book = p.paths.find((path) => /\.(epub|pdf)$/i.test(path));
        if (book) openPath(book);
        else if (p.paths.length) error = "Drop an .epub or .pdf file to open it.";
      }
    });
    // macOS: the OS asks a running app to open a double-clicked .epub (see lib.rs).
    const unlistenOpen = listen<string>("open-file", (event) => openPath(event.payload));
    const unlistenMenu = listen<string>("menu", (event) => runCommand(event.payload));
    const unlistenRemoteTts = listen<string>("tts-remote", (event) => {
      if (!reader || !info) return;
      if (event.payload === "play") {
        if (readAloud === "paused") reader.resumeReading();
        else if (readAloud === "stopped") void playPause();
      } else if (event.payload === "pause") {
        if (readAloud === "playing") reader.pauseReading();
      } else if (event.payload === "toggle") {
        void playPause();
      } else if (event.payload === "next") {
        reader.skipReading(1);
      } else if (event.payload === "prev") {
        reader.skipReading(-1);
      } else if (event.payload === "stop") {
        closePlayer();
      }
    });
    const unlistenScan = onScanProgress(onScan);
    const unlistenText = onFulltextProgress((s) => (textIndex = s));
    const unlistenPro = onProStatusChanged(({ isPro }) => {
      pro = { ...pro, isPro };
    });
    getProStatus()
      .then((s) => (pro = s))
      .catch(() => {});
    const touchCleanups: (() => void)[] = [];
    usesImport().then((v) => {
      importMode = v;
      if (!v || destroyed) return;
      document.documentElement.dataset.touch = "on";
      // Panels stop above the on-screen keyboard, which covers the page without resizing it.
      const viewport = window.visualViewport;
      const fitKeyboard = () => {
        if (!viewport || platformOs === "android" || nativeInsetsKeyboard) return;
        const covered = document.documentElement.clientHeight - viewport.height - viewport.offsetTop;
        document.documentElement.style.setProperty("--keyboard", `${Math.max(0, Math.round(covered))}px`);
      };
      viewport?.addEventListener("resize", fitKeyboard);
      viewport?.addEventListener("scroll", fitKeyboard);
      touchCleanups.push(() => {
        viewport?.removeEventListener("resize", fitKeyboard);
        viewport?.removeEventListener("scroll", fitKeyboard);
      });
      const fitSpace = () => {
        compact = innerWidth < 600 ? "narrow" : innerHeight < 500 ? "short" : undefined;
        if (compact) document.documentElement.dataset.compact = compact;
        else delete document.documentElement.dataset.compact;
      };
      window.addEventListener("resize", fitSpace);
      touchCleanups.push(() => window.removeEventListener("resize", fitSpace));
      fitSpace();
      fitTextSize();
      document.addEventListener("visibilitychange", fitTextSize);
      touchCleanups.push(() => document.removeEventListener("visibilitychange", fitTextSize));
      win.__chibaCommand = runCommand;
      // EPUBs dragged in from Files or another app.
      const onDragOver = (e: DragEvent) => e.preventDefault();
      const onDrop = (e: DragEvent) => {
        e.preventDefault();
        void importFromDrop(e.dataTransfer?.files);
      };
      window.addEventListener("dragover", onDragOver);
      window.addEventListener("drop", onDrop);
      touchCleanups.push(() => {
        window.removeEventListener("dragover", onDragOver);
        window.removeEventListener("drop", onDrop);
      });
      // Keep the native edit menu (Copy/Paste) active while editing fields with a hardware keyboard.
      const isEditable = (el: EventTarget | null) =>
        el instanceof HTMLElement && el.matches("input, textarea, [contenteditable=''], [contenteditable='true']");
      let editingActive = false;
      const sendEditing = (editing: boolean) => {
        if (editing === editingActive) return;
        editingActive = editing;
        const w = window as unknown as {
          webkit?: { messageHandlers?: { chibaEditing?: { postMessage(b: boolean): void } } };
          ChibaAndroid?: { setEditing?(b: boolean): void };
        };
        w.webkit?.messageHandlers?.chibaEditing?.postMessage(editing);
        w.ChibaAndroid?.setEditing?.(editing);
      };
      const syncEditing = () => {
        if (editingActive && !isEditable(document.activeElement)) sendEditing(false);
      };
      const onFocusIn = (e: FocusEvent) => {
        if (isEditable(e.target)) sendEditing(true);
      };
      const onFocusOut = (e: FocusEvent) => {
        if (!isEditable(e.relatedTarget)) sendEditing(false);
      };
      const onDomAction = () => setTimeout(syncEditing, 0);
      document.addEventListener("focusin", onFocusIn, true);
      document.addEventListener("focusout", onFocusOut, true);
      document.addEventListener("click", onDomAction, true);
      document.addEventListener("submit", onDomAction, true);
      syncEditingHook = syncEditing;
      touchCleanups.push(() => {
        syncEditingHook = null;
        document.removeEventListener("focusin", onFocusIn, true);
        document.removeEventListener("focusout", onFocusOut, true);
        document.removeEventListener("click", onDomAction, true);
        document.removeEventListener("submit", onDomAction, true);
      });
    });
    fulltextStatus()
      .then((s) => (textIndex = s))
      .catch(() => {});
    const ro = new ResizeObserver(([entry]) => (stageWidth = entry.contentRect.width));
    ro.observe(container);

    applyEffects(effects);
    backdropSupported().then((s) => (micaSupported = s));
    loadComfort()
      .then((c) => (comfort = c))
      .catch(() => {});
    loadEffects()
      .then((e) => {
        effects = e;
        applyEffects(e);
      })
      .catch(() => {});
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const onReduced = () => applyEffects(effects);
    reduced.addEventListener("change", onReduced);

    // Reading speed (#43): saved figure, and time away from the window never counts as reading.
    invoke<string | null>("get_pref", { key: "readingSpeed" })
      .then((s) => (speed = parseSpeed(s)))
      .catch(() => {});
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        pageOpenedAt = performance.now();
        void reader?.syncReading();
      } else if (document.visibilityState === "hidden") {
        void progressSaver.flush();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    const onPageHide = () => {
      void progressSaver.flush();
    };
    window.addEventListener("pagehide", onPageHide);
    let closing = false;
    let unlistenClose: Promise<() => void> = Promise.resolve(() => {});
    try {
      const winHandle = getCurrentWindow();
      unlistenClose = winHandle
        .onCloseRequested(async (event) => {
          if (closing || !progressSaver.hasPendingOrInFlight()) return;
          event.preventDefault();
          closing = true;
          try {
            await Promise.race([progressSaver.flush(), new Promise((r) => setTimeout(r, 1500))]);
          } finally {
            await winHandle.destroy();
          }
        })
        .catch(() => () => {});
    } catch {
      // Non-Tauri or platform without close-requested event.
    }
    // Schedules (#50): the clock ticks each minute; the system's dark mode is followed live.
    const tick = setInterval(() => (clock = Date.now()), 60_000);
    const darkQuery = matchMedia("(prefers-color-scheme: dark)");
    const onDark = () => (systemDark = darkQuery.matches);
    darkQuery.addEventListener("change", onDark);

    nativeSpeechAvailable().then((available) => {
      nativeSpeech = available;
      if (available) canSpeak = true;
    });
    nativeQueueSupported().then((supported) => {
      nativeQueue = supported;
    });
    getVersion()
      .then((v) => (appVersion = v))
      .catch(() => {});
    // A while after launch, so it never competes with opening a book. Not in E2E builds.
    let updateTimer: ReturnType<typeof setTimeout> | undefined;
    updatesSupported().then(async (supported) => {
      if (!supported) return;
      const prefs = await loadUpdatePrefs();
      updatePrefs = prefs;
      if (import.meta.env.VITE_E2E !== "true" && checkDue(prefs, Date.now()))
        updateTimer = setTimeout(checkForUpdates, 8000);
    });

    loadPrefs()
      .then((prefs) => {
        themeChoice = prefs.theme;
        customPages = prefs.customPages;
        defaults = prefs.settings;
        settings = { ...prefs.settings };
      })
      .catch(() => {})
      .finally(() => {
        refreshRecent();
        initialBookPath().then((path) => {
          if (path) openPath(path);
        });
      });

    // E2E builds only (vite --mode e2e): tauri-driver cannot pass app arguments, so tests
    // open books through the same registration path the dialog and drop handlers use.
    const spokenLog: string[] = [];
    if (import.meta.env.VITE_E2E === "true")
      Object.assign(window, {
        __chibaTest: {
          openPath,
          backToLibrary,
          flushProgress: () => progressSaver.flush(),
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
          // Select the first `chars` characters of an element's text in the book, as a reader would.
          selectInBook: (selector: string, chars: number) => {
            for (const { doc } of reader?.contents() ?? []) {
              // The first text node long enough, inside the first matching element that has one.
              let text: Text | null = null;
              for (const el of doc.querySelectorAll(selector)) {
                const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                while (walker.nextNode() && !text)
                  if ((walker.currentNode as Text).data.length > chars) text = walker.currentNode as Text;
                if (text) break;
              }
              if (!text) continue;
              const range = doc.createRange();
              range.setStart(text, 0);
              range.setEnd(text, chars);
              doc.getSelection()?.removeAllRanges();
              doc.getSelection()?.addRange(range);
              doc.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
              return true;
            }
            return false;
          },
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
          // Read aloud (#52) with a silent engine that records what it would say.
          silentSpeech: () => {
            canSpeak = true; // The silent engine needs no voices (CI machines have none).
            let cancel: (() => void) | null = null;
            makeEngine = () => ({
              speak: (text: string) =>
                new Promise<void>((resolve) => {
                  spokenLog.push(text);
                  const t = setTimeout(resolve, 20);
                  cancel = () => {
                    clearTimeout(t);
                    resolve();
                  };
                }),
              stop: () => cancel?.(),
            });
          },
          spoken: () => spokenLog,
          readAloudState: () => readAloud,
          bookFlow: () => reader?.view.renderer?.getAttribute("flow") ?? null,
          // Where the reader is and what it thinks is bookmarked there (#42), for failure reports.
          readerState: () => {
            const r = reader?.view.renderer as unknown as
              (Element & { page?: number; pages?: number; size?: number; start?: number }) | undefined;
            const box = (el: Element | null | undefined) => {
              const b = el?.getBoundingClientRect();
              return b ? [b.x, b.y, b.width, b.height].map((n) => Math.round(n * 100) / 100) : null;
            };
            return {
              location: reader?.location ?? null,
              annotationsLoaded: annotations.length,
              bookmarks: bookmarks.map((b) => b.cfi),
              bookmarkHere,
              onPage: reader ? reader.bookmarksOnPage(bookmarks.map((b) => b.cfi)) : [],
              renderer: r ? { page: r.page, pages: r.pages, size: r.size, start: r.start, box: box(r) } : null,
              frame: box(container),
              window: [innerWidth, innerHeight, devicePixelRatio],
              notesOpen,
              log: e2eLog.slice(-40),
            };
          },
        },
      });

    return () => {
      destroyed = true;
      const win = window as unknown as {
        __chibaBack?: () => boolean;
        __chibaSetInsets?: unknown;
        __chibaSetFontScale?: unknown;
        __chibaCommand?: unknown;
      };
      delete win.__chibaBack;
      delete win.__chibaSetInsets;
      delete win.__chibaSetFontScale;
      delete win.__chibaCommand;
      for (const cleanup of touchCleanups) cleanup();
      unlisten.then((fn) => fn());
      unlistenOpen.then((fn) => fn());
      unlistenMenu.then((fn) => fn());
      unlistenRemoteTts.then((fn) => fn());
      unlistenScan.then((fn) => fn());
      unlistenText.then((fn) => fn());
      unlistenPro.then((fn) => fn());
      unlistenClose.then((fn) => fn()).catch(() => {});
      ro.disconnect();
      reduced.removeEventListener("change", onReduced);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      clearInterval(tick);
      clearTimeout(updateTimer);
      darkQuery.removeEventListener("change", onDark);
      void progressSaver.flush();
      closeBook();
    };
  });
</script>

<svelte:window onkeydown={onKey} onmousemove={pointerActivity} onwheel={activity} onpointerdown={touchActivity} />

<main
  inert={settingsOpen}
  data-dragging={dragging}
  data-chrome={chromeHidden ? "hidden" : "shown"}
  data-touch={touch ? "on" : undefined}
  data-compact={compact}
  data-reading={info ? "true" : "false"}
  data-testid="main"
>
  <header class="chrome-grain">
    <div class="left">
      <button
        class="icon glow-hover"
        hidden={touch && !info}
        aria-label="Library"
        title="Library"
        onclick={backToLibrary}
        disabled={!info}
      >
        <Icon name="library" />
      </button>
      <button
        class="icon glow-hover"
        hidden={touch && !info}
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
        aria-label="Typography"
        aria-pressed={panel === "typography"}
        onclick={() => (panel = panel === "typography" ? "none" : "typography")}
        data-testid="typography-button"
        ><span class="aa" aria-hidden="true">Aa</span><span class="label">Typography</span></button
      >
      <button
        class="icon glow-hover"
        hidden={touch && !info}
        aria-label="Search in book"
        title="Search in book ({modifier}F)"
        aria-pressed={panel === "search"}
        disabled={!info}
        onclick={() => (panel = panel === "search" ? "none" : "search")}
        data-testid="search-button"><Icon name="search" size={18} /></button
      >
      <button
        class="icon glow-hover"
        class:marked={!!bookmarkHere}
        hidden={touch && !info}
        aria-label={bookmarkHere ? "Remove bookmark" : "Bookmark this page"}
        title={bookmarkHere ? "Remove bookmark" : "Bookmark this page"}
        aria-pressed={!!bookmarkHere}
        disabled={!info}
        onclick={toggleBookmark}
        data-testid="bookmark-button"><Icon name="bookmark" size={18} /></button
      >
      <button
        class="icon glow-hover"
        hidden={touch && !info}
        aria-label="Notes and highlights"
        title="Notes and highlights"
        aria-pressed={notesOpen}
        disabled={!info}
        onclick={() => (notesOpen = !notesOpen)}
        data-testid="notes-button"><Icon name="highlights" size={18} /></button
      >
      <button
        class="icon glow-hover"
        hidden={touch && !info}
        aria-label="Read aloud"
        title={canSpeak
          ? "Read aloud"
          : touch
            ? "Read aloud needs system voices"
            : "Read aloud needs system voices (on Linux, install speech-dispatcher)"}
        aria-pressed={playerOpen}
        disabled={!info || !canSpeak}
        onclick={() => (playerOpen ? closePlayer() : playPause())}
        data-testid="read-aloud-button"><Icon name="speak" size={18} /></button
      >
      <button
        class="tool glow-hover"
        hidden={touch}
        aria-pressed={panel === "theme"}
        onclick={() => (panel = panel === "theme" ? "none" : "theme")}
        data-testid="theme-button"><Icon name="theme" size={18} />Theme</button
      >
      <button
        class="icon glow-hover"
        aria-label="Settings"
        title="Settings ({modifier}{comma})"
        bind:this={settingsButton}
        onclick={openSettings}
        data-testid="settings-button"><Icon name="settings" size={18} /></button
      >
      <button class="open glow-hover" hidden={touch && !!info} onclick={chooseFile} data-testid="open-button"
        ><Icon name="folder" size={18} />{touch ? "Import…" : "Open book…"}</button
      >
    </div>
  </header>

  <div class="body" class:sheet={touch && (panel !== "none" || (!!compact && (tocOpen || notesOpen)))}>
    {#if touch && (tocOpen || notesOpen) && info}
      <button class="drawer-scrim" aria-label="Close panel" onclick={() => ((tocOpen = false), (notesOpen = false))}
      ></button>
    {/if}
    {#if tocOpen && info}
      <TocDrawer toc={info.toc} current={location?.tocLabel} onselect={goToHref} onclose={() => (tocOpen = false)} />
    {/if}

    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="stage chrome-grid chrome-grain" onclick={onStageTap}>
      <div class="frame" class:hidden={!info} class:retrieving onanimationend={() => (retrieving = false)}>
        <span class="corner tl" aria-hidden="true"></span>
        <span class="corner tr" aria-hidden="true"></span>
        <span class="corner bl" aria-hidden="true"></span>
        <span class="corner br" aria-hidden="true"></span>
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
        {#if !settings.scrolled}
          <button class="turn prev glow-hover" aria-label="Previous page" onclick={() => reader?.left()}
            ><Icon name="prev" size={28} /></button
          >
          <button class="turn next glow-hover" aria-label="Next page" onclick={() => reader?.right()}
            ><Icon name="next" size={28} /></button
          >
        {/if}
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
              onopenmatch={openMatch}
              onopen={openPath}
              onopenfile={chooseFile}
              onaddfolder={addFolder}
              {importMode}
              onimport={importFiles}
              onremovefolder={removeFolder}
              ondeletebook={removeBook}
              onrescan={() => rescanLibrary()}
              {textZoom}
            />
          {/if}
        </div>
      {/if}

      {#if panel !== "none"}
        {#if touch}
          <button class="scrim" aria-label="Close panel" onclick={() => (panel = "none")}></button>
        {/if}
        <div class="popover">
          {#if panel === "search" && reader}
            <SearchPanel {reader} path={bookPath} onclose={() => (panel = "none")} />
          {:else if panel === "typography"}
            <TypographyPanel
              {settings}
              fixedLayout={!!info?.fixedLayout}
              onchange={changeSettings}
              onclose={() => (panel = "none")}
            >
              {#if touch}
                <div class="aa-themes" role="radiogroup" aria-label="Theme">
                  {#each presets as p (p.id)}
                    {@const palette = pagePalettes.find((x) => x.id === p.page)!}
                    <button
                      role="radio"
                      aria-checked={theme.chrome.id === p.chrome && theme.page.id.startsWith(p.page)}
                      aria-label={p.name}
                      style="background: {palette.page}; color: {palette.ink}"
                      onclick={() => pickTheme({ chrome: p.chrome, page: p.page })}>Aa</button
                    >
                  {/each}
                  <button class="more" onclick={() => (panel = "theme")}>More…</button>
                </div>
              {/if}
            </TypographyPanel>
          {:else}
            <ThemePanel
              choice={effectiveChoice}
              {customPages}
              {comfort}
              oncomfort={changeComfort}
              onpick={pickTheme}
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
    {#if notesOpen && info}
      <AnnotationsPanel
        {annotations}
        colors={theme.page.highlights}
        onjump={(cfi) => {
          reader?.goTo(cfi);
          if (compact) notesOpen = false;
        }}
        ondelete={removeAnnotation}
        onexport={exportNotes}
        onclose={() => (notesOpen = false)}
      />
    {/if}
  </div>

  <footer class="chrome-grain">
    {#if info}
      <ProgressRail
        fraction={location?.fraction ?? 0}
        {markers}
        chapter={location?.tocLabel}
        page={location?.page}
        minutesLeft={location?.minutesLeft ? personalMinutes(location.minutesLeft.section, speed) : undefined}
        speedNote={trusted(speed)
          ? `In this chapter, at your reading speed (about ${wordsPerMinute(speed)} words a minute). Book: ${personalMinutes(location?.minutesLeft?.book ?? 0, speed)} min.`
          : "In this chapter, at an average reading speed. ChibaReader learns yours as you read."}
        onseek={(f) => reader?.goToFraction(f)}
        session={comfort.sessionTimer ? sessionMinutes(session, now) : undefined}
      />
    {:else}
      <span class="hud">Local-first · DRM-free EPUB{appVersion ? ` · v${appVersion}` : ""}</span>
    {/if}
  </footer>
</main>

{#if settingsOpen}
  <SettingsScreen
    backLabel={info ? "Back to reading" : "Back to library"}
    {settings}
    onsettings={changeSettings}
    {effects}
    oneffects={changeEffects}
    {micaSupported}
    {comfort}
    oncomfort={changeComfort}
    {period}
    rate={speech.rate}
    onrate={(rate) => setSpeech({ rate })}
    {canSpeak}
    {nativeQueue}
    {folders}
    scanning={!!scan && !scan.finished}
    {error}
    onaddfolder={addFolder}
    onremovefolder={removeFolder}
    onrescan={() => rescanLibrary()}
    {removed}
    onrestoreremoved={restoreRemovedBooks}
    autoUpdate={updatePrefs?.auto ?? null}
    onautoupdate={setAutoUpdate}
    {importMode}
    platform={platformOs}
    {textIndex}
    ontextpause={(p) => fulltextPause(p).then((s) => (textIndex = s))}
    onfullscreen={touch ? undefined : toggleFullscreen}
    version={appVersion}
    {pro}
    bookCount={library.length}
    onupgrade={() => presentPaywall().catch(() => {})}
    onrestore={restorePurchases}
    onopentheme={() => {
      settingsOpen = false;
      panel = "theme";
    }}
    onclose={closeSettings}
  />
{/if}
{#if image}
  <Lightbox {image} onclose={() => (image = null)} />
{/if}
{#if ruler && info}
  <!-- Reading ruler (#49): drawn over the page, so it never touches pagination. -->
  <div
    class="ruler"
    aria-hidden="true"
    data-testid="ruler"
    style="left: {ruler.x - 8}px; top: {ruler.y - 3}px; width: {ruler.width + 16}px; height: {ruler.height + 6}px"
  ></div>
{/if}
{#if update}
  <UpdateNotice
    version={update.version}
    notes={update.body}
    oninstall={(onProgress) => installUpdate(update!, onProgress)}
    onlater={() => (update = null)}
  />
{/if}
{#if webviewNotice}
  <div class="webview-notice" role="status" data-testid="webview-notice">
    <div class="notice-text">
      <strong>Update Android System WebView</strong>
      <span>For the best reading experience, update “Android System WebView” in Google Play.</span>
    </div>
    <button class="icon" aria-label="Dismiss" onclick={() => (webviewNotice = false)}
      ><Icon name="close" size={16} /></button
    >
  </div>
{/if}
{#if playerOpen && info}
  <ReadAloudBar
    state={readAloud}
    rate={speech.rate}
    voice={speech.voice}
    voices={bookVoices}
    onplay={playPause}
    onskip={(d) => reader?.skipReading(d)}
    onrate={(rate) => setSpeech({ rate })}
    onvoice={(voice) => setSpeech({ voice })}
    onclose={closePlayer}
  />
{/if}
{#if breakNudge}
  <div class="nudge" role="status" data-testid="break-nudge">
    <span>Time for a short break: look at something about 20 feet away for 20 seconds.</span>
    <button onclick={dismissBreak}>Done</button>
  </div>
{/if}
{#if selection}
  <SelectionToolbar
    rect={selection.rect}
    colors={theme.page.highlights}
    current={selection.annotation?.color ?? null}
    note={selection.annotation?.note ?? ""}
    onhighlight={highlight}
    onnote={addNote}
    oncopy={() => navigator.clipboard.writeText(selection?.text ?? "").catch(() => {})}
    onshare={touch && navigator.share
      ? () => navigator.share({ text: selection?.text ?? "" }).catch(() => {})
      : undefined}
    oncard={openCard}
    onlookup={selection.annotation
      ? undefined
      : () => {
          if (selection) lookup = { term: selection.text, rect: selection.rect };
          endSelection();
        }}
    ondelete={selection.annotation ? () => removeAnnotation(selection!.annotation!.id) : undefined}
    onclose={endSelection}
  />
{/if}
{#if card}
  <QuoteCard content={card} chrome={theme.chrome} page={theme.page} onclose={() => (card = null)} />
{/if}
{#if lookup}
  <LookupPopover term={lookup.term} language={info?.language} rect={lookup.rect} onclose={() => (lookup = null)} />
{/if}

<style>
  :global(:root) {
    --safe-top: env(safe-area-inset-top, 0px);
    --safe-bottom: env(safe-area-inset-bottom, 0px);
    --safe-left: env(safe-area-inset-left, 0px);
    --safe-right: env(safe-area-inset-right, 0px);
  }
  .webview-notice {
    position: fixed;
    top: calc(60px + var(--safe-top));
    left: 50%;
    transform: translateX(-50%);
    z-index: 24;
    display: flex;
    align-items: center;
    gap: 12px;
    width: max-content;
    max-width: calc(100vw - 24px - var(--safe-left) - var(--safe-right));
    box-sizing: border-box;
    padding: 10px 10px 10px 14px;
    border: 1px solid var(--accentB);
    border-radius: 12px;
    background: var(--raised);
    color: var(--ui);
    font-size: 13px;
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.4);
  }
  .webview-notice .notice-text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .webview-notice .notice-text span {
    color: var(--muted);
  }
  .webview-notice .icon {
    flex: none;
    width: 44px;
    height: 44px;
  }
  /* iPad: the page runs the full height of the screen and the toolbars float over it. */
  :global(html[data-touch="on"]) {
    -webkit-tap-highlight-color: transparent;
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
    touch-action: manipulation;
    overscroll-behavior: none;
    /* foliate only snaps a swiped page at exactly 1× zoom, and iOS zooms out to fit any overflow. */
    overflow: hidden;
    width: 100%;
  }
  :global(html[data-touch="on"] body) {
    overflow: hidden;
    width: 100%;
    margin: 0;
  }
  :global(html[data-touch="on"] :is(input, textarea)) {
    -webkit-user-select: text;
    user-select: text;
  }
  /* The same geometry with or without a book: a resize just after opening would misplace the page. */
  main[data-touch="on"] {
    height: 100dvh;
    grid-template-rows: 1fr;
  }
  main[data-touch="on"] > header,
  main[data-touch="on"] > footer {
    position: fixed;
    left: 0;
    right: 0;
    z-index: 10;
  }
  main[data-touch="on"] > header {
    box-sizing: border-box;
    top: 0;
    height: calc(52px + var(--safe-top));
    padding-top: var(--safe-top);
  }
  main[data-touch="on"] > footer {
    bottom: 0;
    height: calc(52px + var(--safe-bottom));
    padding-bottom: var(--safe-bottom);
  }
  main[data-touch="on"][data-reading="false"] > footer {
    display: none;
  }
  main[data-touch="on"] .stage {
    padding: 0 64px;
  }
  main[data-touch="on"] .reader {
    inset: var(--safe-top) 0 var(--safe-bottom);
  }
  /* The inner screen of a folding phone: too small to give up 128px to the margins. */
  @media (max-width: 999px) and (max-height: 999px) {
    main[data-touch="on"] .stage {
      padding: 0 48px;
    }
  }
  /* The drawers start and end clear of the floating toolbars. */
  main[data-touch="on"] .body > :global(aside.drawer) {
    padding-top: calc(52px + var(--safe-top));
    padding-bottom: calc(52px + var(--safe-bottom));
  }
  main[data-touch="on"] .empty {
    inset: calc(52px + var(--safe-top)) 0 0 0;
  }
  /* The wordmark names the app in the library. While reading, the book's title has the space. */
  main[data-touch="on"][data-reading="false"] .brand {
    display: inline;
  }
  main[data-touch="on"][data-reading="true"] .brand,
  main[data-touch="on"] .label {
    display: none;
  }
  main[data-touch="on"] > header :global([hidden]) {
    display: none;
  }
  /* The toolbar stays above an open panel, so the button that opened it can close it. */
  main[data-touch="on"]:has(.body.sheet) > header {
    z-index: 21;
  }
  main[data-touch="on"][data-reading="true"] .frame {
    border-radius: 0;
  }
  main[data-touch="on"] .corner {
    display: none;
  }
  /* The side margins are the page-turn controls, so their arrows stay while reading. */
  main[data-touch="on"][data-chrome="hidden"] .turn {
    opacity: 0.45;
    pointer-events: auto;
  }
  /* Controls inside panels and drawers meet the 44pt touch minimum. */
  main[data-touch="on"] :is(.popover, .body > aside) :global(:is(button, select):not(.swatch, .color)) {
    min-height: 44px;
  }
  main[data-touch="on"] :is(.popover :global(.panel), .body > :global(aside.drawer)) {
    zoom: var(--text-zoom, 1);
  }
  main[data-touch="on"] :is(.popover, .body > aside) :global(button.icon) {
    width: 44px;
    height: 44px;
  }
  main[data-touch="on"] :is(.popover, .body > aside) :global(label.toggle) {
    min-height: 44px;
  }
  main[data-touch="on"] > header :global(button) {
    min-height: 44px;
  }
  main[data-touch="on"] .back {
    top: calc(64px + var(--safe-top));
    left: max(14px, var(--safe-left));
    min-height: 44px;
    padding: 0 14px 0 10px;
    font-size: 14px;
  }
  main[data-touch="on"] .note {
    bottom: calc(64px + var(--safe-bottom));
  }
  main[data-touch="on"] .note .icon {
    width: 44px;
    height: 44px;
  }
  main[data-touch="on"] .note .link {
    min-height: 44px;
    padding: 0 10px;
    font-size: 14px;
  }
  main[data-touch="on"] .error {
    bottom: calc(64px + var(--safe-bottom));
  }
  :global(html[data-touch="on"]) .nudge {
    bottom: calc(64px + var(--safe-bottom));
  }
  :global(html[data-touch="on"]) .nudge button {
    min-height: 44px;
    padding: 0 14px;
    font-size: 14px;
  }
  /* Touch has room for this label, and Settings refers to the button by name. */
  main[data-touch="on"] .open {
    gap: 8px;
    font-size: 13px;
  }
  /* While a sheet is open, it and its scrim sit above the floating toolbars. */
  .body.sheet {
    position: relative;
    z-index: 20;
  }
  /* Panels hang from the toolbar, like an iPad popover, leaving the page beside them visible. They
     stop short of the bottom edge, and anything taller than the screen scrolls inside the panel. */
  main[data-touch="on"] .popover {
    position: fixed;
    top: calc(56px + var(--safe-top));
    left: 12px;
    right: 12px;
    bottom: calc(max(12px, var(--safe-bottom)) + var(--keyboard, 0px));
    z-index: 30;
    display: flex;
    justify-content: flex-end;
    align-items: flex-start;
    pointer-events: none;
  }
  main[data-touch="on"] .popover :global(.panel) {
    width: min(420px, 100%);
    max-width: 100%;
    max-height: 100%;
    overflow-y: auto;
    border-radius: 16px;
    padding-top: 0;
    pointer-events: auto;
  }
  /* The title and close button stay in view while the panel scrolls. */
  main[data-touch="on"] .popover :global(.panel > header) {
    position: sticky;
    top: 0;
    z-index: 2;
    flex: none;
    margin: 0 -18px;
    padding: 14px 18px 10px;
    background: var(--raised);
  }
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 29;
    border: 0;
    background: transparent;
  }
  /* Too little width for a drawer beside the page: it slides over instead, without repaginating. */
  .drawer-scrim {
    display: none;
  }
  @media (max-width: 1099px) {
    main[data-touch="on"] .body > :global(aside.drawer) {
      position: fixed;
      top: 0;
      bottom: 0;
      z-index: 8;
    }
    main[data-touch="on"] .body > :global(aside[data-testid="toc"]) {
      left: 0;
    }
    main[data-touch="on"] .body > :global(aside[data-testid="annotations-panel"]) {
      right: 0;
    }
    main[data-touch="on"] .drawer-scrim {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 7;
      border: 0;
      background: rgba(0, 0, 0, 0.35);
    }
  }
  /* Phones and other small spaces. The page fills the screen edge to edge and its text stays inside
     the safe area, so nothing shows behind the Dynamic Island and no band of another colour appears. */
  main[data-compact] .stage {
    padding: 0;
  }
  main[data-compact] .reader {
    inset: var(--safe-top) max(6px, var(--safe-right)) var(--safe-bottom) max(6px, var(--safe-left));
  }
  /* Taps on the page turn it here, so the arrows are for VoiceOver only. */
  main[data-compact] .turn,
  main[data-compact][data-touch="on"][data-chrome="hidden"] .turn {
    opacity: 0;
    pointer-events: none;
  }
  main[data-compact] > header {
    padding-left: max(8px, var(--safe-left));
    padding-right: max(8px, var(--safe-right));
  }
  main[data-compact] > footer {
    box-sizing: border-box;
    padding-left: max(16px, var(--safe-left));
    padding-right: max(16px, var(--safe-right));
  }
  main[data-compact] .empty {
    padding: 0 var(--safe-right) 0 var(--safe-left);
  }
  /* In portrait the reading tools move to the bottom of the screen, within reach of a thumb. */
  main[data-compact="narrow"][data-reading="true"] > header {
    z-index: 11;
  }
  main[data-compact="narrow"][data-reading="true"] .right {
    position: fixed;
    left: 0;
    right: 0;
    bottom: var(--safe-bottom);
    height: 52px;
    justify-content: space-around;
    padding: 0 8px;
  }
  main[data-compact="narrow"][data-reading="true"] > footer {
    height: calc(104px + var(--safe-bottom));
    padding-bottom: calc(52px + var(--safe-bottom));
  }
  main[data-compact="narrow"][data-reading="true"] .note {
    bottom: calc(116px + var(--safe-bottom));
  }
  /* Sheets and full-screen drawers cover the toolbars, and have their own close buttons. */
  main[data-compact]:has(.body.sheet) > header {
    z-index: 10;
  }
  main[data-compact="narrow"] .popover {
    top: calc(var(--safe-top) + 8px);
    left: 0;
    right: 0;
    bottom: var(--keyboard, 0px);
    justify-content: center;
    align-items: flex-end;
  }
  main[data-compact="narrow"] .popover :global(.panel) {
    width: 100%;
    border-width: 1px 0 0;
    border-radius: 16px 16px 0 0;
    padding-bottom: calc(18px + var(--safe-bottom));
  }
  main[data-compact="short"] .popover {
    top: max(8px, var(--safe-top));
    left: max(12px, var(--safe-left));
    right: max(12px, var(--safe-right));
    bottom: calc(max(8px, var(--safe-bottom)) + var(--keyboard, 0px));
  }
  main[data-compact] .body > :global(aside.drawer) {
    position: fixed;
    top: 0;
    bottom: 0;
    z-index: 8;
    box-sizing: border-box;
    max-width: none;
    padding-top: var(--safe-top);
    padding-bottom: var(--safe-bottom);
  }
  main[data-compact="narrow"] .body > :global(aside.drawer) {
    left: 0;
    right: 0;
    width: auto;
    border: 0;
  }
  main[data-compact="short"] .body > :global(aside[data-testid="toc"]) {
    left: 0;
    width: calc(340px + var(--safe-left));
    padding-left: var(--safe-left);
  }
  main[data-compact="short"] .body > :global(aside[data-testid="annotations-panel"]) {
    right: 0;
    width: calc(360px + var(--safe-right));
    padding-right: var(--safe-right);
  }
  main[data-compact] .drawer-scrim {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 7;
    border: 0;
    background: rgba(0, 0, 0, 0.35);
  }
  :global(html[data-compact]) .nudge {
    bottom: calc(var(--safe-bottom) + 116px);
    width: max-content;
    max-width: calc(100vw - 24px);
    box-sizing: border-box;
  }
  main[data-compact] .error {
    left: 12px;
    right: 12px;
    bottom: calc(var(--safe-bottom) + 116px);
    transform: none;
  }
  .aa-themes {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .aa-themes button {
    border: 1px solid var(--line);
    border-radius: 8px;
    font-size: 15px;
  }
  .aa-themes button[aria-checked="true"] {
    outline: 2px solid var(--accent);
  }
  .aa-themes .more {
    grid-column: 1 / -1;
    background: transparent;
    color: var(--ui);
  }

  /* Zero-chrome (#48): fade, never collapse, so nothing reflows. */
  main > header,
  main > footer,
  .turn,
  .back {
    transition: opacity 0.4s ease;
  }
  main[data-chrome="hidden"] > header,
  main[data-chrome="hidden"] > footer,
  main[data-chrome="hidden"] .turn,
  main[data-chrome="hidden"] .back {
    opacity: 0;
    pointer-events: none;
  }
  main[data-chrome="hidden"] {
    cursor: none;
  }
  .ruler {
    position: fixed;
    z-index: 4;
    pointer-events: none;
    border-radius: 4px;
    background: color-mix(in srgb, var(--accent) 9%, transparent);
    box-shadow:
      inset 0 -2px 0 color-mix(in srgb, var(--accent) 55%, transparent),
      0 0 18px color-mix(in srgb, var(--glow, var(--accent)) 12%, transparent);
    transition:
      top 0.12s ease,
      left 0.12s ease,
      width 0.12s ease;
  }
  :global(html[data-motion="off"]) .ruler {
    transition: none;
  }
  .nudge {
    position: fixed;
    z-index: 24;
    left: 50%;
    bottom: 70px;
    transform: translateX(-50%);
    display: flex;
    gap: 14px;
    align-items: center;
    padding: 10px 14px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--raised);
    color: var(--ui);
    font-size: 13px;
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.35);
  }
  .nudge button {
    padding: 4px 12px;
    border: 1px solid var(--accent);
    border-radius: 7px;
    background: transparent;
    color: var(--accent);
    font: inherit;
    cursor: pointer;
  }
  .icon.marked {
    color: var(--accentB);
  }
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
      500 12px "JetBrains Mono Variable",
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
    background: var(--bg, #0a0a0f);
    color: var(--ui, #eceaf4);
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
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-left: 8px;
    letter-spacing: 0.16em;
    font-size: 13px;
    font-weight: 700;
    white-space: nowrap;
  }
  .brand::before {
    content: "";
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 8px var(--glow, var(--accent));
    flex: none;
  }
  .b {
    color: var(--ui);
    font-weight: 700;
  }
  .c {
    color: var(--muted);
    font-weight: 500;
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
  @media (hover: hover) {
    .icon:hover:not(:disabled) {
      background: var(--raised);
      color: var(--accent);
    }
    .tool:hover {
      background: var(--raised);
    }
  }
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
    padding: 0 14px;
    border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent);
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent) 18%, var(--raised));
    color: var(--ui);
    font: inherit;
    font-size: 13px;
    font-weight: 600;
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
  main[data-chrome="hidden"] .corner {
    opacity: 0;
  }
  .corner {
    transition: opacity 0.4s ease;
    position: absolute;
    width: 16px;
    height: 16px;
    border: 0 solid var(--line);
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
  @media (hover: hover) {
    .turn:hover {
      opacity: 1;
      color: var(--accent);
    }
  }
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
      12px "JetBrains Mono Variable",
      ui-monospace,
      monospace;
    letter-spacing: 0.14em;
    color: var(--muted);
    text-transform: uppercase;
  }
  /* Icons only once the labels would push the toolbar past the window (an iPad in portrait). */
  @media (max-width: 900px) {
    .tool,
    .open {
      font-size: 0;
      gap: 0;
    }
  }
  @media (max-width: 520px) {
    .left,
    .right {
      gap: 0;
    }
    .open {
      margin-left: 0;
    }
  }
  @media (max-width: 720px) {
    .stage {
      padding: 12px 44px;
    }
    .brand {
      display: none;
    }
  }
</style>
