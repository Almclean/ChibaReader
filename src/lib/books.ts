// Bridge to the Rust book registry (#13) and library store (#16). Book bytes are served by the
// `book://` protocol; the frontend never touches the filesystem itself.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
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
