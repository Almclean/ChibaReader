// Bridge to the Rust book registry (#13) and library store (#16). Book bytes are served by the
// `book://` protocol; the frontend never touches the filesystem itself.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { getPlatformInfo } from "./platform";

export { getPlatformInfo, setSystemBars, type PlatformInfo } from "./platform";

export interface SavedBook {
  cfi: string | null;
  fraction: number;
  settings: string | null;
}

export interface OpenedBook {
  id: string;
  name: string;
  size: number;
  protocolPath: string;
  /** Content fingerprint: the book's identity in the store. */
  key: string;
  saved: SavedBook | null;
}

export interface RecentBook {
  key: string;
  path: string;
  title: string | null;
  author: string | null;
  fraction: number;
  openedAt: number;
  exists: boolean;
}

/** Register a path with Rust and return the URL reader-core should load. */
export async function registerBook(path: string): Promise<{ book: OpenedBook; url: string }> {
  const book = await invoke<OpenedBook>("open_book", { path });
  return { book, url: convertFileSrc(book.protocolPath, "book") };
}

/** Ask the user for an EPUB or PDF. Resolves to null when cancelled. */
export async function pickBookPath(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "Books (EPUB, PDF)", extensions: ["epub", "pdf"] }],
  });
  return typeof picked === "string" ? picked : null;
}

/** Ask the user for EPUBs or PDFs to import (iPad/iPhone/Android). Resolves to an empty list when cancelled. */
export async function pickBooksToImport(android = false): Promise<string[]> {
  // Android's DialogPlugin calls MimeTypeMap.getMimeTypeFromExtension, which drops/greys out
  // .epub on many OEMs; Rust validates EPUB/PDF headers on import.
  const picked = await open(
    android
      ? { multiple: true, directory: false }
      : {
          multiple: true,
          directory: false,
          filters: [{ name: "Books (EPUB, PDF)", extensions: ["epub", "pdf"] }],
        },
  );
  return picked ?? [];
}

/** EPUB passed on the command line (file association, tests). */
export const initialBookPath = () => invoke<string | null>("initial_book");

export const recentBooks = (limit = 8) => invoke<RecentBook[]>("recent_books", { limit });

export const saveProgress = (key: string, cfi: string, fraction: number) =>
  invoke("save_progress", { key, cfi, fraction });

/** Record a successful open so the book joins the library (failed opens never do). */
export const bookOpened = (key: string, path: string, title: string, author: string) =>
  invoke("book_opened", { key, path, title, author });

// Library (#32–#36) --------------------------------------------------------------------------

export interface LibraryBook {
  key: string;
  path: string;
  title: string | null;
  author: string | null;
  series: string | null;
  seriesIndex: number | null;
  language: string | null;
  /** Comma-separated, from Calibre. */
  tags: string | null;
  hasCover: boolean;
  fraction: number;
  /** 0 when the book has never been opened. */
  openedAt: number;
  addedAt: number;
  size: number | null;
  exists: boolean;
  /** The user edited this book's details. */
  edited: boolean;
}

export interface LibraryFolder {
  id: number;
  path: string;
  /** A Calibre library: its metadata is used (#37). */
  calibre: boolean;
}

export interface ScanProgress {
  folderId: number;
  done: number;
  total: number;
  added: number;
  finished: boolean;
}

export const libraryBooks = () => invoke<LibraryBook[]>("library_books");
export const libraryFolders = () => invoke<LibraryFolder[]>("library_folders");
export const addLibraryFolder = (path: string) => invoke<LibraryFolder>("library_add_folder", { path });
export const removeLibraryFolder = (id: number) => invoke("library_remove_folder", { id });
export const rescanLibrary = () => invoke("library_rescan");

export interface ImportResult {
  /** The app's own copy of each imported book. */
  paths: string[];
  errors: string[];
  /** True when importing stopped at the free-tier library limit on iOS. */
  limitReached?: boolean;
}

/** iPad: books are imported into app storage, because there are no folders to read in place. */
export const usesImport = () => invoke<boolean>("library_uses_import").catch(() => false);
export const importBooks = (paths: string[]) => invoke<ImportResult>("library_import", { paths });
/** iPad: import a file dragged in from another app, which arrives as bytes rather than a path. */
export const importDropped = async (file: File) =>
  invoke<ImportResult>("library_import_data", await file.arrayBuffer());
/** iPad: delete an imported book and everything kept for it. */
export const deleteBook = (key: string) => invoke("library_delete_book", { key });
/** Desktop (#136): take a book off the shelves, keeping its file, or move the file to the system bin. */
export const removeBook = (key: string, deleteFile: boolean) => invoke("library_remove_book", { key, deleteFile });
export const removedCount = () => invoke<number>("library_removed_count").catch(() => 0);
/** Put every removed book back on the shelves. */
export const restoreRemoved = () => invoke<number>("library_restore_removed");

/** Cached cover thumbnail, served by the `book://` protocol. */
/** `version` changes when a cover is edited, so the webview does not show a cached image. */
export const coverUrl = (key: string, version = 0) =>
  convertFileSrc(version ? `cover/${key}?v=${version}` : `cover/${key}`, "book");

export const onScanProgress = (cb: (p: ScanProgress) => void) =>
  listen<ScanProgress>("library-progress", (e) => cb(e.payload));

/** Ask the user for a library folder. Resolves to null when cancelled. */
export async function pickFolder(): Promise<string | null> {
  const picked = await open({ multiple: false, directory: true });
  return typeof picked === "string" ? picked : null;
}

// Shelves (#36)
export type { ShelfDef } from "./library.ts";
export const shelvesList = () => invoke<import("./library.ts").ShelfDef[]>("shelves_list");
export const shelfCreate = (name: string, rule: string | null) => invoke<number>("shelf_create", { name, rule });
export const shelfRename = (id: number, name: string) => invoke("shelf_rename", { id, name });
export const shelfDelete = (id: number) => invoke("shelf_delete", { id });
export const shelfSetBook = (id: number, key: string, on: boolean) =>
  invoke<boolean>("shelf_set_book", { id, key, on });

// Metadata editing and Open Library lookup (#39) -----------------------------------------------

export interface EditFields {
  /** Blank means "use the book's own value". */
  title: string;
  author: string;
  /** Blank removes the series. */
  series: string;
  seriesIndex: number | null;
}

export interface LookupResult {
  title: string;
  author: string | null;
  year: number | null;
  series: string | null;
  coverId: number | null;
  /** Small cover as a data: URL. */
  preview: string | null;
}

export const editBook = (key: string, fields: EditFields) => invoke("book_edit", { key, fields });
export const resetBook = (key: string) => invoke("book_edit_reset", { key });

export async function chooseCover(key: string): Promise<boolean> {
  const extensions =
    document.documentElement.dataset.touch === "on"
      ? ["jpg", "jpeg", "png", "webp", "gif", "heic", "heif"]
      : ["jpg", "jpeg", "png", "webp", "gif"];
  const path = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "Images", extensions }],
  });
  if (typeof path !== "string") return false;
  // Rust reads the file itself: the image never crosses the IPC bridge.
  await invoke("book_set_cover_file", { key, path });
  return true;
}

/** Only called when the user clicks "Look up": sends the title and author to Open Library. */
export const lookupOpenLibrary = (title: string, author: string) =>
  invoke<LookupResult[]>("openlibrary_search", { title, author: author || null });

export const useOpenLibraryCover = (key: string, coverId: number) => invoke("openlibrary_use_cover", { key, coverId });

// Full-text search (#38) -----------------------------------------------------------------------

export interface TextHit {
  key: string;
  /** Chapter (spine section) of the best match. */
  section: number;
  snippet: string;
  score: number;
}

export interface TextIndexStatus {
  indexed: number;
  total: number;
  running: boolean;
  paused: boolean;
}

export const fulltextSearch = (query: string) => invoke<TextHit[]>("fulltext_search", { query });
export const fulltextStatus = () => invoke<TextIndexStatus>("fulltext_status");
export const fulltextPause = (paused: boolean) => invoke<TextIndexStatus>("fulltext_pause", { paused });
export const onFulltextProgress = (cb: (s: TextIndexStatus) => void) =>
  listen<TextIndexStatus>("fulltext-progress", (e) => cb(e.payload));

/** Chapters of a book that contain `query` (folded like in-book search), so the reader only
 *  parses those (#41). */
export const bookSearchSections = (path: string, query: string, matchCase: boolean, matchDiacritics: boolean) =>
  invoke<number[]>("book_search_sections", { path, query, matchCase, matchDiacritics });

// Annotations (#42, #46, #47) -----------------------------------------------------------------

export type { Annotation } from "./annotations.ts";
type Ann = import("./annotations.ts").Annotation;

export const annotationsList = (key?: string) => invoke<Ann[]>("annotations_list", { key: key ?? null });
export const annotationSave = (annotation: Ann) => invoke<Ann>("annotation_save", { annotation });
export const annotationDelete = (id: string) => invoke("annotation_delete", { id });

/** Mobile: exports go through the system share sheet. Resolves to false when cancelled. */
async function shareExport(
  defaultName: string,
  ext: "md" | "csv" | "png",
  data: string | Uint8Array,
): Promise<boolean> {
  const platform = document.documentElement.dataset.platform ?? (await getPlatformInfo()).os;
  if (platform !== "android" && typeof navigator.share === "function") {
    const types = { md: "text/markdown", csv: "text/csv", png: "image/png" };
    const file = new File([data as BlobPart], defaultName, { type: types[ext] });
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return false;
      throw e;
    }
  }
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  // Raw body: as JSON the bytes would be an array of numbers. Header values must be ASCII.
  return invoke<boolean>("share_export", bytes, { headers: { name: encodeURIComponent(defaultName), ext } });
}

/** Ask where to save, then write. Resolves to false when cancelled. */
export async function saveExport(defaultName: string, ext: "md" | "csv" | "png", data: string | Uint8Array) {
  if (document.documentElement.dataset.touch === "on") return shareExport(defaultName, ext, data);
  const { save } = await import("@tauri-apps/plugin-dialog");
  const names = { md: "Markdown", csv: "CSV", png: "PNG image" };
  const path = await save({ defaultPath: defaultName, filters: [{ name: names[ext], extensions: [ext] }] });
  if (!path) return false;
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  // Raw body: as JSON the bytes would be an array of numbers. Header values must be ASCII.
  await invoke("write_export", bytes, { headers: { path: encodeURIComponent(path) } });
  return true;
}

// Lookup (#45): online, opt-in. Only the selected text is sent.
export interface Sense {
  partOfSpeech: string;
  definitions: string[];
}
export interface WikiSummary {
  title: string;
  extract: string;
  url: string;
}
export const lookupDefine = (word: string, language?: string) =>
  invoke<Sense[]>("lookup_define", { word, language: language ?? null });
/** Offline English definitions (#45): the bundled dictionary, no network. */
export const dictionaryDefine = (word: string) => invoke<Sense[]>("dictionary_define", { word });
export const lookupWikipedia = (term: string, language?: string) =>
  invoke<WikiSummary | null>("lookup_wikipedia", { term, language: language ?? null });
