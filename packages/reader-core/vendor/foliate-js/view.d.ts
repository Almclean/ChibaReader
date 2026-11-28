// Type surface for the parts of foliate-js view.js used by reader-core.
// Not part of upstream foliate-js; keeps the vendored JS out of type-checking.

export interface FoliateTocItem {
  label: string;
  href: string;
  subitems?: FoliateTocItem[];
}

export interface FoliateSection {
  id: unknown;
  size: number;
  linear?: string;
  cfi?: string;
}

export interface FoliateBook {
  sections: FoliateSection[];
  toc?: FoliateTocItem[];
  dir?: string;
  metadata?: Record<string, unknown>;
  /** Fires `data` with `{ data, type, name }` for each loaded resource; `data` may be replaced
   *  (with a value or a promise) to transform the markup before it is parsed. */
  transformTarget?: EventTarget;
  rendition?: { layout?: string; spread?: string };
  resolveHref?(href: string): { index: number } | undefined;
}

export interface FoliateRelocateDetail {
  fraction: number;
  section?: { current: number; total: number };
  location?: { current: number; next: number; total: number };
  /** Estimated minutes left, at foliate's default 1600 characters per minute. */
  time?: { section: number; total: number };
  tocItem?: { label?: string; href?: string };
  cfi: string;
  range: Range;
}

export interface FoliatePaginator extends HTMLElement {
  setStyles(styles: string | [string, string]): void;
  getContents(): { index: number; doc: Document; overlayer?: { hitTest(point: { x: number; y: number }): [string?, Range?] } }[];
  readonly page: number;
  readonly pages: number;
  readonly index?: number;
  render(): void;
  /** Bring a range, element or fraction into view (`select` marks it as a selection move). */
  scrollToAnchor(anchor: Range | Element | number, select?: boolean): Promise<void>;
  /** What later re-layouts keep in view, set without moving (ChibaReader patch, #42). Reflowable only. */
  anchorTo?(range: Range): void;
}

/** foliate's text-to-speech walker over one section's blocks (tts.js); each call returns SSML
 *  with a <mark> before each sentence (or word), or undefined past the end. */
export interface FoliateTTS {
  doc: Document;
  start(): string | undefined;
  resume(): string | undefined;
  prev(paused?: boolean): string | undefined;
  next(paused?: boolean): string | undefined;
  from(range: Range): string | undefined;
  setMark(mark: string): void;
}

export declare class View extends HTMLElement {
  book: FoliateBook;
  renderer: FoliatePaginator;
  lastLocation: FoliateRelocateDetail | null;
  isFixedLayout: boolean;
  /** Link-following history (Back after following an internal link). */
  history: EventTarget & { back(): void; forward(): void; readonly canGoBack: boolean };
  open(book: Blob | File | string | FoliateBook): Promise<void>;
  close(): void;
  init(opts: { lastLocation?: string | number; showTextStart?: boolean }): Promise<void>;
  goTo(target: string | number): Promise<unknown>;
  getCFI(index: number, range: Range): string;
  /** Search a section (`index`) or the whole book; matches are outlined until clearSearch(). */
  search(opts: {
    query: string;
    index?: number;
    /** Only these sections (ChibaReader patch, #41). */
    indexes?: number[];
    matchCase?: boolean;
    matchDiacritics?: boolean;
    matchWholeWords?: boolean;
  }): AsyncGenerator<
    | "done"
    | { progress: number }
    | { cfi: string; excerpt: unknown }
    | { label: string; subitems: { cfi: string; excerpt: unknown }[] }
  >;
  clearSearch(): void;
  tts: FoliateTTS | null;
  /** Set up `tts` for the section on screen (a no-op when it already is). */
  initTTS(granularity?: "word" | "sentence", highlight?: (range: Range) => void): Promise<void>;
  /** Show an annotation (a CFI); foliate then emits "draw-annotation" to draw it. */
  addAnnotation(annotation: { value: string }): Promise<unknown>;
  deleteAnnotation(annotation: { value: string }): Promise<unknown>;
  resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range | Element };
  getSectionFractions(): number[];
  goToFraction(fraction: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  next(distance?: number): Promise<void>;
  goLeft(): Promise<void>;
  goRight(): Promise<void>;
}

export declare const makeBook: (file: Blob | File | string) => Promise<FoliateBook>;
export declare class ResponseError extends Error {}
export declare class NotFoundError extends Error {}
export declare class UnsupportedTypeError extends Error {}
