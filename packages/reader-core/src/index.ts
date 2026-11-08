// Engine-agnostic reader core. Must not import any Tauri APIs: it runs inside the app
// and in the plain-browser harness used for Chromium/WebKit testing.
import "../vendor/foliate-js/view.js";
import type { FoliateRelocateDetail, FoliateTocItem, View } from "../vendor/foliate-js/view.js";
import {
  hyphenateSection,
  markupLanguage,
  planHyphenation,
  type HyphenationMode,
  type HyphenationPlan,
} from "./hyphenation";
import { openRangeFile, type RangeFile, type RangeStats } from "./range-file";
import { buildBookCss, columnWidth, defaultTypography, type Typography } from "./styles";

export { buildBookCss, columnWidth, defaultTypography, type Typography } from "./styles";
export { SOFT_HYPHEN, type HyphenationMode } from "./hyphenation";

export type BookSource = Blob | File | string;
export type Flow = "paginated" | "scrolled";

export interface LayoutOptions {
  flow: Flow;
  /** Maximum columns per screen (2 = two-page spread when wide enough). */
  maxColumnCount: number;
  /** Column width cap in px. Measure in characters is handled by typography. */
  maxInlineSize: number;
  /** Space between columns, as a percentage of page size. */
  gap: number;
  /** Header/footer height in px. */
  margin: number;
  animated: boolean;
}

export const defaultLayout: LayoutOptions = {
  flow: "paginated",
  maxColumnCount: 2,
  maxInlineSize: 720,
  gap: 6,
  margin: 48,
  animated: true,
};

export interface TocItem {
  label: string;
  href: string;
  children: TocItem[];
}

export interface ReaderLocation {
  cfi: string;
  /** Progress through the whole book, 0..1. */
  fraction: number;
  sectionIndex: number;
  sectionCount: number;
  tocLabel?: string;
  /** Screen within the current section (a spread counts as one), 1-based. Paginated only. */
  page?: { current: number; total: number };
  /** Rough minutes left in the section and the book at an average reading speed. A personal
   *  reading speed replaces this in #43. */
  minutesLeft?: { section: number; book: number };
}

export interface BookInfo {
  title: string;
  authors: string[];
  language?: string;
  dir: "ltr" | "rtl";
  fixedLayout: boolean;
  sectionCount: number;
  toc: TocItem[];
  /** How the book's language is hyphenated in this engine (#20): natively, by inserted soft
   *  hyphens, or not at all (no patterns for the language). */
  hyphenation: HyphenationMode;
}

export type ReaderEvents = {
  relocate: CustomEvent<ReaderLocation>;
  load: CustomEvent<{ sectionIndex: number; doc: Document }>;
  keydown: CustomEvent<KeyboardEvent>;
  wheel: CustomEvent<WheelEvent>;
};

const toToc = (items: FoliateTocItem[] | null | undefined): TocItem[] =>
  (items ?? []).map((i) => ({ label: i.label?.trim() ?? "", href: i.href, children: toToc(i.subitems) }));

const contributorNames = (value: unknown): string[] => {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.map(langString).filter(Boolean);
};

const langString = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if ("name" in v) return langString(v.name);
    const first = Object.values(v)[0];
    return typeof first === "string" ? first : "";
  }
  return "";
};

/** A single open book rendered into a container element. */
export class Reader extends EventTarget {
  readonly view: View;
  #layout: LayoutOptions;
  #typography: Typography;
  #location: ReaderLocation | null = null;
  #info: BookInfo | null = null;
  #extraCss: string;
  #forceHyphenationFallback: boolean;
  #rangeFile: RangeFile | null = null;

  /**
   * @param options.extraCss CSS added to every book document, e.g. `@font-face` rules for
   *   fonts bundled with the app (absolute URLs: book documents are blob: URLs).
   * @param options.forceHyphenationFallback Use inserted soft hyphens even where the engine
   *   hyphenates natively (tests).
   */
  constructor(
    container: HTMLElement,
    layout: Partial<LayoutOptions> = {},
    typography: Partial<Typography> = {},
    options: { extraCss?: string; forceHyphenationFallback?: boolean } = {},
  ) {
    super();
    this.#layout = { ...defaultLayout, ...layout };
    this.#typography = { ...defaultTypography, ...typography };
    this.#extraCss = options.extraCss ?? "";
    this.#forceHyphenationFallback = options.forceHyphenationFallback ?? false;
    this.view = document.createElement("foliate-view") as View;
    this.view.style.display = "block";
    this.view.style.width = "100%";
    this.view.style.height = "100%";
    container.append(this.view);
    this.view.addEventListener("relocate", (e) => this.#onRelocate((e as CustomEvent<FoliateRelocateDetail>).detail));
    this.view.addEventListener("load", (e) => {
      const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail;
      // Book documents are iframes: key and wheel events inside them never reach the app's
      // window, so re-emit them from the reader.
      doc.addEventListener("keydown", (k) => this.dispatchEvent(new CustomEvent("keydown", { detail: k })));
      doc.addEventListener("wheel", (w) => this.dispatchEvent(new CustomEvent("wheel", { detail: w })), {
        passive: true,
      });
      this.dispatchEvent(new CustomEvent("load", { detail: { sectionIndex: index, doc } }));
    });
  }

  get location(): ReaderLocation | null {
    return this.#location;
  }

  /** Range reads made for a streamed book (#76), or null when it was loaded whole. */
  get streamStats(): RangeStats | null {
    return this.#rangeFile ? { ...this.#rangeFile.stats } : null;
  }

  get info(): BookInfo | null {
    return this.#info;
  }

  get layout(): LayoutOptions {
    return { ...this.#layout };
  }

  get typography(): Typography {
    return { ...this.#typography };
  }

  /** Open a book and display it at `startAt` (CFI, href or section index) or the start of the text. */
  async open(source: BookSource, startAt?: string | number): Promise<BookInfo> {
    // Stream from URLs that support range requests (#76); otherwise foliate fetches it whole.
    const streamed = typeof source === "string" ? await openRangeFile(source) : null;
    this.#rangeFile = streamed;
    await this.view.open((streamed ?? source) as BookSource);
    const { book } = this.view;
    const meta = book.metadata ?? {};
    const language = Array.isArray(meta.language) ? String(meta.language[0]) : (meta.language as string | undefined);
    const fixedLayout = this.view.isFixedLayout;
    const force = this.#forceHyphenationFallback;
    // Fixed-layout pages are positioned by the publisher; reflowing their text would break them.
    const plan: HyphenationPlan = fixedLayout ? { mode: "unsupported", key: null } : planHyphenation(language, force);
    if (!fixedLayout) {
      book.transformTarget?.addEventListener("data", (e) => {
        const detail = (e as CustomEvent<{ data: unknown; type: string }>).detail;
        if (!/^(application\/xhtml\+xml|text\/html)$/.test(detail.type)) return;
        detail.data = Promise.resolve(detail.data).then((markup) => {
          if (typeof markup !== "string") return markup;
          // A section's own language wins over the book's.
          const own = markupLanguage(markup);
          const p = own ? planHyphenation(own, force) : plan;
          return p.mode === "fallback" ? hyphenateSection(markup, p.key!) : markup;
        });
      });
    }
    this.#info = {
      title: langString(meta.title) || "Untitled",
      authors: contributorNames(meta.author),
      language,
      dir: book.dir === "rtl" ? "rtl" : "ltr",
      fixedLayout,
      sectionCount: book.sections.length,
      toc: toToc(book.toc),
      hyphenation: plan.mode,
    };
    this.#applyLayout();
    this.#applyTypography();
    await this.view.init({ lastLocation: startAt, showTextStart: startAt === undefined });
    return this.#info;
  }

  close(): void {
    this.view.close();
    this.#location = null;
    this.#info = null;
  }

  goTo(target: string | number): Promise<unknown> {
    return this.view.goTo(target);
  }

  /**
   * Go to the first match of `query` in section `index` and outline it (#38). Library search
   * matches all words but not as a phrase, so if the phrase isn't there, try its words, longest
   * first. Resolves to the CFI reached, or null when nothing matched.
   */
  async goToMatch(index: number, query: string): Promise<string | null> {
    const words = query.split(/\s+/).filter((w) => w.length > 1);
    const tries = [query.trim(), ...words.sort((a, b) => b.length - a.length)];
    for (const q of new Set(tries)) {
      if (!q) continue;
      for await (const r of this.view.search({ query: q, index })) {
        if (r === "done") break;
        if ("cfi" in r && r.cfi) {
          await this.view.goTo(r.cfi);
          return r.cfi;
        }
      }
    }
    return null;
  }

  clearSearch(): void {
    this.view.clearSearch();
  }

  goToFraction(fraction: number): Promise<void> {
    return this.view.goToFraction(fraction);
  }

  next(): Promise<void> {
    return this.view.next();
  }

  prev(): Promise<void> {
    return this.view.prev();
  }

  /** Page in the visual direction (respects RTL page progression). */
  left(): Promise<void> {
    return this.view.goLeft();
  }

  right(): Promise<void> {
    return this.view.goRight();
  }

  setLayout(layout: Partial<LayoutOptions>): void {
    this.#layout = { ...this.#layout, ...layout };
    this.#applyLayout();
  }

  setTypography(typography: Partial<Typography>): void {
    this.#typography = { ...this.#typography, ...typography };
    // Line length depends on font size and measure, so the column width may change too.
    this.#applyLayout();
    this.#applyTypography();
  }

  /** Top-level contents entries with their position in the book (0..1), for progress ticks. */
  tocMarkers(): { label: string; href: string; fraction: number }[] {
    const fractions = this.view.getSectionFractions?.() ?? [];
    return (this.#info?.toc ?? []).flatMap((item) => {
      const index = this.view.book.resolveHref?.(item.href)?.index;
      return index === undefined || fractions[index] === undefined
        ? []
        : [{ label: item.label, href: item.href, fraction: Math.min(1, fractions[index]) }];
    });
  }

  /** Documents of the currently rendered section(s); used by tests and annotations. */
  contents(): { sectionIndex: number; doc: Document }[] {
    return this.view.renderer?.getContents().map(({ index, doc }) => ({ sectionIndex: index, doc })) ?? [];
  }

  #applyLayout(): void {
    const r = this.view.renderer;
    if (!r || this.view.isFixedLayout) return;
    const l = this.#layout;
    r.setAttribute("flow", l.flow);
    r.setAttribute("max-column-count", String(l.maxColumnCount));
    r.setAttribute("max-inline-size", `${columnWidth(this.#typography, l.maxInlineSize)}px`);
    r.setAttribute("gap", `${l.gap}%`);
    r.setAttribute("margin", `${l.margin}px`);
    r.toggleAttribute("animated", l.animated);
  }

  #applyTypography(): void {
    if (this.view.isFixedLayout) return;
    this.view.renderer?.setStyles(this.#extraCss + buildBookCss(this.#typography));
  }

  /** foliate's paginator keeps a blank page before and after the text, so text pages are
   *  1..pages-2. */
  #sectionPage(): ReaderLocation["page"] {
    const r = this.view.renderer as unknown as { page?: number; pages?: number; scrolled?: boolean } | undefined;
    if (!r || r.scrolled || !r.pages || r.page === undefined) return undefined;
    const total = Math.max(1, r.pages - 2);
    return { current: Math.min(total, Math.max(1, r.page)), total };
  }

  #onRelocate(d: FoliateRelocateDetail): void {
    this.#location = {
      cfi: d.cfi,
      fraction: d.fraction,
      sectionIndex: d.section?.current ?? 0,
      sectionCount: d.section?.total ?? this.#info?.sectionCount ?? 0,
      tocLabel: d.tocItem?.label?.trim(),
      page: this.#sectionPage(),
      minutesLeft: d.time ? { section: Math.ceil(d.time.section), book: Math.ceil(d.time.total) } : undefined,
    };
    this.dispatchEvent(new CustomEvent("relocate", { detail: this.#location }));
  }
}
