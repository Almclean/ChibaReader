// Annotations in the reader (#42): text selection, highlights drawn through foliate's overlayer
// (re-added whenever a chapter is laid out again, so they survive re-pagination and typography
// changes), and bookmark checks against the visible page.
import { collapse, compare } from "../vendor/foliate-js/epubcfi.js";

export interface Selection {
  cfi: string;
  text: string;
  /** Where the selection is on screen, in the app window's coordinates. */
  rect: { x: number; y: number; width: number; height: number };
}

/** Is a point (or the start of a range) CFI inside the visible page's range CFI? */
export const onPage = (pageCfi: string, cfi: string): boolean => {
  try {
    const point = collapse(cfi);
    return compare(collapse(pageCfi), point) <= 0 && compare(point, collapse(pageCfi, true)) <= 0;
  } catch {
    return false;
  }
};

/** A range's box in app-window coordinates (the book is an iframe: offset by its frame). */
export function rangeRect(range: Range): Selection["rect"] {
  const r = range.getBoundingClientRect();
  const frame = range.startContainer.ownerDocument?.defaultView?.frameElement?.getBoundingClientRect();
  return { x: r.left + (frame?.left ?? 0), y: r.top + (frame?.top ?? 0), width: r.width, height: r.height };
}

/** The selection in a book document as app-window coordinates, or null when empty. */
export function readSelection(doc: Document): { range: Range; text: string; rect: Selection["rect"] } | null {
  const sel = doc.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString().replace(/\s+/g, " ").trim();
  if (!text) return null;
  const range = sel.getRangeAt(0);
  return { range, text, rect: rangeRect(range) };
}
