// Type surface for the vendored footnotes.js used by reader-core (#40).
export declare class FootnoteHandler extends EventTarget {
  detectFootnotes: boolean;
  /** Returns a promise when the link was a footnote (and the default navigation was prevented). */
  handle(book: unknown, e: CustomEvent): Promise<void> | undefined;
}
