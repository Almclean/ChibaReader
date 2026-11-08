// Engine-agnostic reader core. Must not import any Tauri APIs: it runs inside the app
// and in the plain-browser harness used for Chromium/WebKit testing.
import "../vendor/foliate-js/view.js";
import type { FoliateRelocateDetail, FoliateTocItem, View } from "../vendor/foliate-js/view.js";
import { buildBookCss, columnWidth, defaultTypography, type Typography } from "./styles";

export { buildBookCss, columnWidth, defaultTypography, type Typography } from "./styles";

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
}

export interface BookInfo {
  title: string;
  authors: string[];
  language?: string;
  dir: "ltr" | "rtl";
  fixedLayout: boolean;
  sectionCount: number;
  toc: TocItem[];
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

  /**
   * @param options.extraCss CSS added to every book document, e.g. `@font-face` rules for
   *   fonts bundled with the app (absolute URLs: book documents are blob: URLs).
   */
  constructor(
    container: HTMLElement,
    layout: Partial<LayoutOptions> = {},
    typography: Partial<Typography> = {},
    options: { extraCss?: string } = {},
  ) {
    super();
    this.#layout = { ...defaultLayout, ...layout };
    this.#typography = { ...defaultTypography, ...typography };
    this.#extraCss = options.extraCss ?? "";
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
    await this.view.open(source);
    const { book } = this.view;
    const meta = book.metadata ?? {};
    this.#info = {
      title: langString(meta.title) || "Untitled",
      authors: contributorNames(meta.author),
      language: Array.isArray(meta.language) ? String(meta.language[0]) : (meta.language as string | undefined),
      dir: book.dir === "rtl" ? "rtl" : "ltr",
      fixedLayout: this.view.isFixedLayout,
      sectionCount: book.sections.length,
      toc: toToc(book.toc),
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

  #onRelocate(d: FoliateRelocateDetail): void {
    this.#location = {
      cfi: d.cfi,
      fraction: d.fraction,
      sectionIndex: d.section?.current ?? 0,
      sectionCount: d.section?.total ?? this.#info?.sectionCount ?? 0,
      tocLabel: d.tocItem?.label?.trim(),
    };
    this.dispatchEvent(new CustomEvent("relocate", { detail: this.#location }));
  }
}
