// Bridge to the Rust book registry (#13) and library store (#16). Book bytes are served by the
// `book://` protocol; the frontend never touches the filesystem itself.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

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

/** Ask the user for an EPUB. Resolves to null when cancelled. */
export async function pickBookPath(): Promise<string | null> {
  const picked = await open({ multiple: false, directory: false, filters: [{ name: "EPUB", extensions: ["epub"] }] });
  return typeof picked === "string" ? picked : null;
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

/** Cached cover thumbnail, served by the `book://` protocol. */
export const coverUrl = (key: string) => convertFileSrc(`cover/${key}`, "book");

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
