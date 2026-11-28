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
import { FootnoteHandler } from "../vendor/foliate-js/footnotes.js";
import { Overlayer } from "../vendor/foliate-js/overlayer.js";
import { onPage, rangeRect, readSelection, type Selection } from "./annotations";
import { BLOCKS, blocksIn, DIM_CLASS, focusCss, lineRects, markFocus } from "./focus";
import { segments, type ReadAloudState, type SpeechEngine } from "./read-aloud";
import { fitDeclarations, fitMarkup } from "./fit";

type DrawFn = (draw: (typeof Overlayer)["highlight"], opts: Record<string, unknown>) => void;
import {
  imageFromClick,
  toMatch,
  type Excerpt,
  type ImageDetail,
  type SearchOptions,
  type SearchUpdate,
} from "./interactions";
import { openRangeFile, type RangeFile, type RangeStats } from "./range-file";
import { buildBookCss, columnWidth, defaultTypography, type Typography } from "./styles";
import { adaptBookColours } from "./legibility";

export { buildBookCss, columnWidth, defaultTypography, type Typography } from "./styles";
export { SOFT_HYPHEN, type HyphenationMode } from "./hyphenation";
export type { ImageDetail, SearchGroup, SearchMatch, SearchOptions, SearchUpdate } from "./interactions";
export type { Selection } from "./annotations";
export {
  segments,
  type ReadAloudState,
  type SpeechEngine,
  type SpeechQueueCallbacks,
  type SpeechQueueState,
} from "./read-aloud";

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

export interface PdfOptions {
  zoom: "fit-page" | "fit-width" | number;
  flow: Flow;
  spread: boolean;
  /** CSS filter string applied to the fixed-layout page iframe (`none` or theme filter). */
  filter: string;
}

export const defaultPdfOptions: PdfOptions = {
  zoom: "fit-page",
  flow: "paginated",
  spread: true,
  filter: "none",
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
  /** Characters of text on the visible page, for measuring reading speed (#43). */
  pageChars?: number;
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
  /** A footnote to show in a popover (#40): `view` is a small rendered view of just the note. */
  footnote: CustomEvent<{ view: HTMLElement; href: string; type: string | null }>;
  /** Followed an internal link: `canGoBack` lights up a Back affordance (#40). */
  history: CustomEvent<{ canGoBack: boolean }>;
  /** Clicked an image (#44). */
  image: CustomEvent<ImageDetail>;
  /** Text selected in the book (or null when the selection is cleared) (#42). */
  selection: CustomEvent<Selection | null>;
  /** Where the reading ruler's line is on screen (#49), or null when hidden. */
  ruler: CustomEvent<Selection["rect"] | null>;
  /** Clicked an existing highlight (#42), with where it is on screen. */
  annotation: CustomEvent<{ cfi: string; rect: Selection["rect"] }>;
  /** Clicked an external link in the book (cancelable: call preventDefault() to handle yourself). */
  "external-link": CustomEvent<{ href: string }>;
  /** The mouse moved over the book (for showing hidden chrome, #48). */
  activity: Event;
  /** Read aloud started, paused or stopped (#52). */
  readaloud: CustomEvent<{ state: ReadAloudState }>;
};

/** The typography that can change a book's computed colours, which {@link adaptBookColours} judges. */
const COLOUR_FIELDS = ["ink", "page", "link", "overridePublisher"] as const satisfies readonly (keyof Typography)[];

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
  #pdf: PdfOptions = { ...defaultPdfOptions };
  #filterStyle: HTMLStyleElement | null = null;
  #location: ReaderLocation | null = null;
  #info: BookInfo | null = null;
  #extraCss: string;
  #touch: boolean;
  #lastTouchImageAt = -Infinity;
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
    options: {
      extraCss?: string;
      forceHyphenationFallback?: boolean;
      footnoteHost?: HTMLElement;
      /** Touch devices (iPad): report taps, and selections as their handles move. */
      touch?: boolean;
    } = {},
  ) {
    super();
    this.#layout = { ...defaultLayout, ...layout };
    this.#typography = { ...defaultTypography, ...typography };
    this.#extraCss = options.extraCss ?? "";
    this.#touch = options.touch ?? false;
    this.#forceHyphenationFallback = options.forceHyphenationFallback ?? false;
    // A footnote's view must be in the DOM to render: the app's popover, or an off-screen box.
    this.footnoteHost =
      options.footnoteHost ??
      Object.assign(document.createElement("div"), {
        style: "position:absolute;left:-10000px;top:0;width:480px;height:320px;visibility:hidden",
      });
    if (!options.footnoteHost) container.append(this.footnoteHost);
    this.view = document.createElement("foliate-view") as View;
    this.view.style.display = "block";
    this.view.style.width = "100%";
    this.view.style.height = "100%";
    container.append(this.view);
    if (this.#touch) {
      let pinchDist = 0;
      let pinchBase = 1;
      const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
      this.view.addEventListener(
        "touchstart",
        (e) => {
          if (!this.view.isFixedLayout || e.touches.length !== 2) return;
          pinchDist = dist(e.touches);
          pinchBase = typeof this.#pdf.zoom === "number" ? this.#pdf.zoom : 1;
        },
        { passive: true },
      );
      this.view.addEventListener(
        "touchmove",
        (e) => {
          if (!this.view.isFixedLayout || !pinchDist || e.touches.length !== 2) return;
          const next = Math.min(3.5, Math.max(0.5, +(pinchBase * (dist(e.touches) / pinchDist)).toFixed(2)));
          this.setPdfOptions({ zoom: next });
        },
        { passive: true },
      );
      this.view.addEventListener(
        "touchend",
        () => {
          pinchDist = 0;
        },
        { passive: true },
      );
    }
    this.view.addEventListener("relocate", (e) => this.#onRelocate((e as CustomEvent<FoliateRelocateDetail>).detail));
    this.view.addEventListener("load", (e) => {
      const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail;
      // Book documents are iframes: key and wheel events inside them never reach the app's
      // window, so re-emit them from the reader.
      doc.addEventListener("keydown", (k) => this.dispatchEvent(new CustomEvent("keydown", { detail: k })));
      doc.addEventListener("wheel", (w) => this.dispatchEvent(new CustomEvent("wheel", { detail: w })), {
        passive: true,
      });
      doc.addEventListener("click", (c) => {
        // A click that ends a text selection is not a click on a picture.
        if (!doc.getSelection()?.isCollapsed) return;
        // Touch already handled the image tap in #watchTouch; avoid emitting twice on synthesized click.
        if (performance.now() - this.#lastTouchImageAt < 500) return;
        const image = imageFromClick(c);
        if (image) this.dispatchEvent(new CustomEvent("image", { detail: image }));
      });
      // Selections (#42): report when one is made or cleared.
      const reportSelection = () => {
        if (this.#isReadAloudSelection(doc)) return;
        const s = readSelection(doc);
        const detail: Selection | null = s
          ? { cfi: this.view.getCFI(index, s.range), text: s.text, rect: s.rect }
          : null;
        this.dispatchEvent(new CustomEvent("selection", { detail }));
      };
      doc.addEventListener("pointerup", () => setTimeout(reportSelection, 0));
      adaptBookColours(doc, this.#typography.ink, this.#typography.page);
      if (this.#touch) this.#watchTouch(doc, reportSelection);
      // Focus (#49): new chapters pick up dimming; the focus follows the mouse.
      doc.documentElement.classList.toggle(DIM_CLASS, this.#focus.dim);
      let lastMove = 0;
      doc.addEventListener("mousemove", (m) => {
        this.dispatchEvent(new CustomEvent("activity"));
        if (!(this.#focus.dim || this.#focus.ruler) || m.timeStamp - lastMove < 60) return;
        lastMove = m.timeStamp;
        const block = (m.target as Element | null)?.closest?.(BLOCKS);
        if (!block || block.querySelector(BLOCKS)) return;
        const lines = this.#lines(block);
        const line = Math.max(
          0,
          lines.findIndex(
            (l) => m.clientY >= l.top && m.clientY <= l.bottom && m.clientX >= l.left - 20 && m.clientX <= l.right + 20,
          ),
        );
        if (block !== this.#focusBlock || line !== this.#focusLine) this.#setFocus(block, line);
      });
      doc.addEventListener("keyup", (k) => k.shiftKey && reportSelection());
      this.dispatchEvent(new CustomEvent("load", { detail: { sectionIndex: index, doc } }));
    });
    // Footnotes (#40): noterefs (and EPUB 2 superscript links) open in a popover; other internal
    // links navigate, with history for Back.
    this.view.addEventListener("link", (e) => {
      const handled = this.#footnotes.handle(this.view.book, e as CustomEvent);
      handled?.catch(() => {
        // Couldn't render the note: follow the link instead.
        this.view.goTo((e as CustomEvent<{ href: string }>).detail.href);
      });
    });
    this.view.addEventListener("external-link", (e) => {
      const { href_ } = (e as CustomEvent<{ a: HTMLAnchorElement; href_: string }>).detail;
      const ev = new CustomEvent("external-link", { detail: { href: href_ }, cancelable: true });
      if (!this.dispatchEvent(ev)) e.preventDefault();
    });
    this.#footnotes.addEventListener("before-render", (e) => {
      const { view } = (e as CustomEvent<{ view: View }>).detail;
      view.style.cssText = "display:block;width:100%;height:100%";
      this.footnoteHost.replaceChildren(view);
      view.renderer.setAttribute("flow", "scrolled");
      view.renderer.setAttribute("margin", "0px");
      view.renderer.setAttribute("gap", "0%");
      view.renderer.setStyles?.(this.#extraCss + buildBookCss(this.#typography));
    });
    this.#footnotes.addEventListener("render", (e) => {
      const { view, href, type } = (e as CustomEvent<{ view: HTMLElement; href: string; type: string | null }>).detail;
      this.dispatchEvent(new CustomEvent("footnote", { detail: { view, href, type } }));
    });
    // Highlights (#42): foliate asks us to draw each annotation it shows, and creates a fresh
    // overlay whenever a chapter is laid out again; re-add that chapter's highlights then.
    this.view.addEventListener("draw-annotation", (e) => {
      const { draw, annotation } = (e as CustomEvent<{ draw: DrawFn; annotation: { value: string } }>).detail;
      if (annotation.value === this.#ttsCfi) {
        draw(Overlayer.highlight, { color: this.readAloudColor });
        return;
      }
      const color = this.#highlights.get(annotation.value);
      if (color) draw(Overlayer.highlight, { color });
    });
    this.view.addEventListener("create-overlay", (e) => {
      const { index } = (e as CustomEvent<{ index: number }>).detail;
      for (const cfi of this.#highlights.keys()) {
        if (this.#sectionOf(cfi) === index) this.view.addAnnotation({ value: cfi });
      }
    });
    this.view.addEventListener("show-annotation", (e) => {
      const { value, range } = (e as CustomEvent<{ value: string; range: Range }>).detail;
      this.dispatchEvent(new CustomEvent("annotation", { detail: { cfi: value, rect: rangeRect(range) } }));
    });
    this.view.history.addEventListener("index-change", () =>
      this.dispatchEvent(new CustomEvent("history", { detail: { canGoBack: this.view.history.canGoBack } })),
    );
  }

  #footnotes = new FootnoteHandler();
  /** Highlights to draw: CFI range -> colour (#42). */
  #highlights = new Map<string, string>();

  #sectionOf(cfi: string): number {
    try {
      return this.view.resolveCFI(cfi).index;
    } catch {
      return -1;
    }
  }

  /** Show exactly these highlights (CFI ranges with CSS colours), adding, recolouring and
   *  removing as needed. Survives re-pagination: chapters re-add them when laid out. */
  setHighlights(list: { cfi: string; color: string }[]): void {
    const next = new Map(list.map((h) => [h.cfi, h.color]));
    for (const cfi of this.#highlights.keys()) {
      if (!next.has(cfi)) this.view.deleteAnnotation({ value: cfi });
    }
    const changed = [...next].filter(([cfi, color]) => this.#highlights.get(cfi) !== color);
    this.#highlights = next;
    for (const [cfi] of changed) this.view.addAnnotation({ value: cfi });
  }

  // Focus dimming and reading ruler (#49) ------------------------------------------------------
  #focus = { dim: false, ruler: false };
  #focusBlock: Element | null = null;
  #focusLine = 0;
  #visibleRange: Range | null = null;

  get focusMode() {
    return { ...this.#focus };
  }

  /** Dim all but the current paragraph, and/or show a ruler on the current line. */
  setFocusMode(mode: { dim: boolean; ruler: boolean }): void {
    this.#focus = { ...mode };
    for (const { doc } of this.contents()) doc.documentElement.classList.toggle(DIM_CLASS, mode.dim);
    if ((mode.dim || mode.ruler) && !this.#focusBlockVisible()) this.#focusFirst();
    if (!mode.dim && !mode.ruler) this.#setFocus(null, 0);
    else this.#emitFocus();
  }

  /** Move the focus by a line (ruler on) or a paragraph, turning the page at the edges. */
  async moveFocus(delta: 1 | -1): Promise<void> {
    if (!this.#focus.dim && !this.#focus.ruler) return;
    const blocks = this.#blocks();
    let i = this.#focusBlock ? blocks.indexOf(this.#focusBlock) : -1;
    if (i < 0) return this.#focusFirst();
    if (this.#focus.ruler) {
      const lines = this.#lines(this.#focusBlock!);
      const line = this.#focusLine + delta;
      if (line >= 0 && line < lines.length) return this.#setFocus(this.#focusBlock, line);
    }
    i += delta;
    if (i >= 0 && i < blocks.length) {
      const lines = this.#focus.ruler ? this.#lines(blocks[i]) : [];
      return this.#setFocus(blocks[i], delta > 0 ? 0 : Math.max(0, lines.length - 1));
    }
    // Past the page: turn it, then focus its first (or last) line.
    await (delta > 0 ? this.next() : this.prev());
    this.#focusFirst(delta < 0);
  }

  /** A block's lines that are on screen. foliate's visible range can spill one column past the
   *  page in WebKit (sub-pixel scroll positions), so lines are also checked against the view. */
  #lines(block: Element): DOMRect[] {
    const [start, end] = this.#pageSpan();
    // By the line's centre: robust to WebKit's sub-pixel offsets either way.
    return lineRects(block, this.#visibleRange ?? undefined).filter((l) => {
      const centre = l.left + l.width / 2;
      return centre > start && centre < end;
    });
  }

  /** The visible page (or spread) as an x-range in the book document's own coordinates: the
   *  paginator scrolls a document laid out in columns, and start/end are its scroll window.
   *  Neighbouring columns are laid out too, just off screen. */
  #pageSpan(): [number, number] {
    const r = this.view.renderer as unknown as { start?: number; end?: number; size?: number; scrolled?: boolean };
    // As foliate's own visible-range query: the scroll window includes a leading blank page that
    // isn't part of the document, so shift by one page. Right-to-left books shift the other way.
    if (r.scrolled || typeof r.start !== "number" || typeof r.end !== "number" || !r.size) return [-Infinity, Infinity];
    const shift = this.#info?.dir === "rtl" ? -r.size : r.size;
    return [r.start - shift, r.end - shift];
  }

  /** Blocks with at least one line on screen, in reading order. Cheap bounding-box check first:
   *  the visible range can be far longer than the page. */
  #blocks(): Element[] {
    if (!this.#visibleRange) return [];
    const [start, end] = this.#pageSpan();
    return blocksIn(this.#visibleRange).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.right > start && r.left < end && this.#lines(b).length > 0;
    });
  }

  #focusBlockVisible(): boolean {
    return !!this.#focusBlock && this.#blocks().includes(this.#focusBlock);
  }

  #focusFirst(last = false): void {
    const blocks = this.#blocks();
    const block = last ? blocks.at(-1) : blocks[0];
    if (!block) return this.#setFocus(null, 0);
    const lines = this.#lines(block);
    this.#setFocus(block, last ? Math.max(0, lines.length - 1) : 0);
  }

  #setFocus(block: Element | null, line: number): void {
    for (const { doc } of this.contents()) markFocus(doc, doc.contains(block) ? block : null);
    this.#focusBlock = block;
    this.#focusLine = line;
    this.#emitFocus();
  }

  #emitFocus(): void {
    let rect: Selection["rect"] | null = null;
    if (this.#focus.ruler && this.#focusBlock) {
      const line = this.#lines(this.#focusBlock)[this.#focusLine];
      const frame = this.#focusBlock.ownerDocument.defaultView?.frameElement?.getBoundingClientRect();
      if (line)
        rect = {
          x: line.left + (frame?.left ?? 0),
          y: line.top + (frame?.top ?? 0),
          width: line.width,
          height: line.height,
        };
    }
    this.dispatchEvent(new CustomEvent("ruler", { detail: rect }));
  }

  // Read aloud (#52) ---------------------------------------------------------------------------
  #speech: { engine: SpeechEngine; lang?: string } | null = null;
  #speechRun = 0;
  #speechState: ReadAloudState = "stopped";
  #queueActive = false;
  #syncQueuePosition: ((index: number) => void) | null = null;
  #ttsCfi: string | null = null;
  /** The sentence being read, which foliate marks with a real text selection. */
  #ttsRange: Range | null = null;
  /** Colour for the sentence being read. */
  readAloudColor = "#5cb8ff";
  /** How search matches are marked on the page: a theme colour, drawn like a highlight. */
  searchColor = "#5cb8ff";

  get readAloudState(): ReadAloudState {
    return this.#speechState;
  }

  #setSpeechState(state: ReadAloudState) {
    this.#speechState = state;
    this.dispatchEvent(new CustomEvent("readaloud", { detail: { state } }));
  }

  /** Mark the sentence being read and bring it into view (a page turn when needed). */
  #highlightSentence = (range: Range) => {
    const index = this.contents().find(({ doc }) => doc === range.startContainer.ownerDocument)?.sectionIndex;
    // The reader went somewhere else (the contents, a link): stop rather than read off-screen.
    if (index === undefined) return this.stopReading();
    this.#ttsRange = range;
    void this.view.renderer.scrollToAnchor(range, true);
    if (this.#ttsCfi) this.view.deleteAnnotation({ value: this.#ttsCfi });
    this.#ttsCfi = this.view.getCFI(index, range);
    this.view.addAnnotation({ value: this.#ttsCfi });
  };

  async #initTts() {
    await this.view.initTTS("sentence", this.#highlightSentence);
  }

  /** Start reading aloud from the visible page. */
  async readAloud(engine: SpeechEngine): Promise<void> {
    this.stopReading();
    this.#speech = { engine, lang: this.#info?.language };
    await this.#initTts();
    const tts = this.view.tts!;
    let ssml: string | undefined;
    try {
      ssml = this.#visibleRange ? tts.from(this.#visibleRange) : tts.start();
    } catch {
      // Nothing to read at or after the visible range in this section.
      ssml = undefined;
    }
    void this.#speakFrom(ssml);
  }

  pauseReading(): void {
    if (this.#speechState !== "playing") return;
    if (this.#queueActive && this.#speech?.engine.pause) {
      this.#speech.engine.pause();
      this.#setSpeechState("paused");
      return;
    }
    this.#speechRun++;
    this.#speech?.engine.stop();
    this.#setSpeechState("paused");
  }

  /** Carry on from the sentence that was being read. */
  resumeReading(): void {
    if (this.#speechState !== "paused" || !this.view.tts) return;
    if (this.#queueActive && this.#speech?.engine.resume) {
      this.#speech.engine.resume();
      this.#setSpeechState("playing");
      return;
    }
    this.#speakFrom(this.view.tts.resume());
  }

  /** Skip to the next (or previous) paragraph, or sentence in native queue mode. */
  skipReading(delta: 1 | -1): void {
    if (this.#speechState === "stopped" || !this.view.tts) return;
    if (this.#queueActive && this.#speech?.engine.seek?.(delta)) return;
    this.#speech?.engine.stop();
    this.#speakFrom(delta > 0 ? this.view.tts.next() : this.view.tts.prev());
  }

  /** Re-sync highlight and playback state from a native queue (e.g. after returning from Lock Screen). */
  async syncReading(): Promise<void> {
    if (!this.#queueActive || !this.#speech?.engine.sync) return;
    const st = await this.#speech.engine.sync();
    if (!st || !this.#queueActive) return;
    if (st.active && st.index >= 0) {
      this.#syncQueuePosition?.(st.index);
      this.#setSpeechState(st.paused ? "paused" : "playing");
    }
  }

  stopReading(): void {
    this.#speechRun++;
    this.#queueActive = false;
    this.#syncQueuePosition = null;
    this.#speech?.engine.stop();
    if (this.#ttsCfi) this.view.deleteAnnotation({ value: this.#ttsCfi });
    this.#ttsCfi = null;
    if (this.#speechState !== "stopped") this.#setSpeechState("stopped");
    if (this.#touch && this.#ttsRange) this.clearSelection();
    this.#ttsRange = null;
  }

  /** On touch every selection change is reported, including read aloud marking its sentence. */
  #isReadAloudSelection(doc: Document): boolean {
    if (!this.#touch || !this.#ttsRange) return false;
    const selection = doc.getSelection();
    // A selection reports its rendered text and a range its source text: they differ in spacing.
    const text = (t: string) => t.replace(/[\s\u00ad]+/g, "");
    return !!selection && !selection.isCollapsed && text(selection.toString()) === text(this.#ttsRange.toString());
  }

  async #speakFrom(ssml: string | undefined): Promise<void> {
    const run = ++this.#speechRun;
    const speech = this.#speech;
    if (!speech) return;
    this.#setSpeechState("playing");
    while (run === this.#speechRun) {
      if (!ssml) {
        // End of the chapter: on to the next one with text (skipping image-only pages).
        const index = this.contents()[0]?.sectionIndex ?? this.#location?.sectionIndex ?? 0;
        const total = this.#info?.sectionCount ?? 0;
        for (let next = index + 1; next < total && !ssml; next++) {
          await this.view.goTo(next);
          if (run !== this.#speechRun) return;
          await this.#initTts();
          ssml = this.view.tts!.start();
        }
        if (!ssml) return this.stopReading();
        continue;
      }
      if (speech.engine.speakQueue) {
        const items: { blockOffset: number; mark: string | null; text: string }[] = [];
        const pushBlock = (blockSsml: string, blockOffset: number) => {
          for (const seg of segments(blockSsml)) {
            if (seg.text) items.push({ blockOffset, mark: seg.mark, text: seg.text });
          }
        };
        pushBlock(ssml, 0);
        let steps = 0;
        while (true) {
          const nextSsml = this.view.tts!.next();
          if (!nextSsml) break;
          steps++;
          pushBlock(nextSsml, steps);
        }
        for (let i = 0; i < steps; i++) this.view.tts!.prev();

        let curBlock = 0;
        const moveTo = (i: number) => {
          const item = items[i];
          if (!item || !this.view.tts) return;
          while (curBlock < item.blockOffset) {
            this.view.tts.next();
            curBlock++;
          }
          while (curBlock > item.blockOffset) {
            this.view.tts.prev();
            curBlock--;
          }
          if (item.mark) this.view.tts.setMark(item.mark);
        };

        this.#queueActive = true;
        this.#syncQueuePosition = moveTo;
        if (items.length > 0) moveTo(0);
        try {
          await speech.engine.speakQueue(
            items.map((x) => x.text),
            speech.lang,
            {
              onStart: (i) => {
                if (run === this.#speechRun) moveTo(i);
              },
              onState: (paused) => {
                if (run === this.#speechRun) this.#setSpeechState(paused ? "paused" : "playing");
              },
            },
          );
        } finally {
          if (run === this.#speechRun) {
            this.#queueActive = false;
            this.#syncQueuePosition = null;
          }
        }
        if (run !== this.#speechRun) return;
        ssml = undefined;
        continue;
      }
      for (const seg of segments(ssml)) {
        if (run !== this.#speechRun) return;
        if (seg.mark) this.view.tts!.setMark(seg.mark);
        if (seg.text) await speech.engine.speak(seg.text, speech.lang);
      }
      if (run !== this.#speechRun) return;
      ssml = this.view.tts!.next();
    }
  }

  #searchDraw() {
    return { draw: Overlayer.highlight, drawOptions: { color: this.searchColor } };
  }

  /** Clear the text selection in the book. */
  clearSelection(): void {
    for (const { doc } of this.contents()) doc.getSelection()?.removeAllRanges();
  }

  /** Which of these bookmark CFIs fall on the visible page. */
  bookmarksOnPage(cfis: string[]): string[] {
    const page = this.#location?.cfi;
    return page ? cfis.filter((c) => onPage(page, c)) : [];
  }

  /** Keep this page's start in view through re-layouts (a resize, a panel opening), as a bookmark
   *  of it expects. Otherwise, after opening at a saved position or following a link, re-layouts keep
   *  that point instead, and a narrower page can begin after the start the bookmark marks. */
  holdPage(): void {
    const r = this.view.renderer;
    if (this.#visibleRange && !this.view.isFixedLayout && r?.getAttribute("flow") !== "scrolled")
      r?.anchorTo?.(this.#visibleRange);
  }
  /** Where footnote views are mounted (#40). */
  readonly footnoteHost: HTMLElement;

  /** Back from a followed link (#40). */
  back(): void {
    this.view.history.back();
  }

  get canGoBack(): boolean {
    return this.view.history?.canGoBack ?? false;
  }

  /** Follow a footnote's link instead of showing it (from the popover's "Go to note"). */
  goToHref(href: string): Promise<unknown> {
    return this.view.goTo(href);
  }

  /**
   * Search the whole book (#41), streaming results chapter by chapter. Matches are outlined on
   * the page until clearSearch(). Diacritics and case are ignored unless asked for.
   */
  async *search(query: string, opts: SearchOptions = {}): AsyncGenerator<SearchUpdate> {
    if (!query.trim()) return;
    for await (const r of this.view.search({
      ...this.#searchDraw(),
      query,
      matchCase: opts.matchCase ?? false,
      matchDiacritics: opts.matchDiacritics ?? false,
      matchWholeWords: opts.matchWholeWords ?? false,
      ...(opts.sections ? { indexes: opts.sections } : {}),
    })) {
      if (r === "done") {
        yield { done: true };
        return;
      }
      if ("progress" in r) yield { progress: r.progress };
      else if ("subitems" in r)
        yield { group: { label: r.label, matches: r.subitems.map((s) => toMatch(s.cfi, s.excerpt as Excerpt)) } };
    }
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

  /** Columns foliate actually laid out (1 in scrolled flow, or when the view is too narrow). */
  get columnCount(): number {
    return (this.view.renderer as unknown as { heads?: unknown[] | null } | undefined)?.heads?.length ?? 1;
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
        // Stylesheets: side margins pulled below zero become 0, so blocks fit the column (#68).
        if (detail.type === "text/css") {
          detail.data = Promise.resolve(detail.data).then((css) =>
            typeof css === "string" ? fitDeclarations(css) : css,
          );
          return;
        }
        if (!/^(application\/xhtml\+xml|text\/html)$/.test(detail.type)) return;
        detail.data = Promise.resolve(detail.data).then((raw) => {
          if (typeof raw !== "string") return raw;
          const markup = fitMarkup(raw);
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
    this.stopReading();
    this.view.close();
    this.#filterStyle?.remove();
    this.#filterStyle = null;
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
      for await (const r of this.view.search({ query: q, index, ...this.#searchDraw() })) {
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

  setPdfOptions(opts: Partial<PdfOptions>): void {
    this.#pdf = { ...this.#pdf, ...opts };
    if (this.view.isFixedLayout) {
      this.#applyLayout();
      this.#applyTypography(false);
    }
  }

  setTypography(typography: Partial<Typography>): void {
    const before = this.#typography;
    this.#typography = { ...before, ...typography };
    // Line length depends on font size and measure, so the column width may change too.
    this.#applyLayout();
    // Re-judging the book's colours walks every element, so only when the colours could differ:
    // ink and page, the link colour, and publisher overrides (which make that colour !important).
    const recolour = COLOUR_FIELDS.some((k) => before[k] !== this.#typography[k]);
    this.#applyTypography(recolour);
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

  /** iOS sends no click for a tap on plain text, so taps are read from the touches themselves. */
  #watchTouch(doc: Document, reportSelection: () => void): void {
    // The app's selection toolbar replaces the system's menu over book text.
    doc.documentElement.style.setProperty("-webkit-touch-callout", "none");
    let start: { x: number; y: number; time: number } | null = null;
    doc.addEventListener(
      "touchstart",
      (e) => {
        const t = e.touches[0];
        // A tap that clears a selection is not a tap on the page.
        start =
          e.touches.length === 1 && doc.getSelection()?.isCollapsed !== false
            ? { x: t.clientX, y: t.clientY, time: e.timeStamp }
            : null;
      },
      { passive: true },
    );
    doc.addEventListener(
      "touchmove",
      (e) => {
        const t = e.touches[0];
        if (start && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) start = null;
      },
      { passive: true },
    );
    doc.addEventListener(
      "touchcancel",
      () => {
        start = null;
      },
      { passive: true },
    );
    doc.addEventListener("touchend", (e) => {
      const begun = start;
      start = null;
      if (!begun || e.timeStamp - begun.time > 400) return;
      const target = e.target as Element | null;
      if (target?.closest?.("a[href], audio, video, button, input, select, textarea")) return;
      const image = imageFromClick(e);
      if (image) {
        this.#lastTouchImageAt = performance.now();
        this.dispatchEvent(new CustomEvent("image", { detail: image }));
        return;
      }
      const touch = e.changedTouches[0];
      const entry = this.view.renderer?.getContents?.().find((c) => c.doc === doc);
      const hit = entry?.overlayer?.hitTest({ x: touch.clientX, y: touch.clientY });
      if (hit?.[0] && this.#highlights.has(hit[0]) && hit[1]) {
        this.dispatchEvent(new CustomEvent("annotation", { detail: { cfi: hit[0], rect: rangeRect(hit[1]) } }));
        return;
      }
      // In the host window's coordinates: a page's iframe may be scrolled well off to one side.
      const x = (doc.defaultView?.frameElement?.getBoundingClientRect().left ?? 0) + touch.clientX;
      // foliate settles the page on the frame after any touch, which would undo a turn begun before then.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => this.dispatchEvent(new CustomEvent("tap", { detail: { x } }))),
      );
    });
    let selectionTimer: ReturnType<typeof setTimeout> | undefined;
    doc.addEventListener("selectionchange", () => {
      clearTimeout(selectionTimer);
      selectionTimer = setTimeout(reportSelection, 200);
    });
  }

  #applyLayout(): void {
    const r = this.view.renderer;
    if (!r) return;
    if (this.view.isFixedLayout) {
      r.setAttribute("zoom", String(this.#pdf.zoom));
      r.setAttribute("flow", this.#pdf.flow);
      r.setAttribute("spread", this.#pdf.spread ? "auto" : "none");
      return;
    }
    const l = this.#layout;
    r.setAttribute("flow", l.flow);
    r.setAttribute("max-column-count", String(l.maxColumnCount));
    r.setAttribute("max-inline-size", `${columnWidth(this.#typography, l.maxInlineSize)}px`);
    r.setAttribute("gap", `${l.gap}%`);
    r.setAttribute("margin", `${l.margin}px`);
    r.toggleAttribute("animated", l.animated);
  }

  #applyTypography(recolour = true): void {
    if (this.view.isFixedLayout) {
      if (!this.#filterStyle) {
        this.#filterStyle = document.createElement("style");
        this.view.parentElement?.append(this.#filterStyle);
      }
      this.#filterStyle.textContent =
        this.#pdf.filter && this.#pdf.filter !== "none"
          ? `foliate-view::part(filter) { filter: ${this.#pdf.filter}; }`
          : "";
      return;
    }
    if (this.#filterStyle) this.#filterStyle.textContent = "";
    this.view.renderer?.setStyles(this.#extraCss + buildBookCss(this.#typography) + focusCss);
    if (!recolour) return;
    const { ink, page } = this.#typography;
    for (const { doc } of this.view.renderer?.getContents() ?? []) adaptBookColours(doc, ink, page);
  }

  /** foliate's paginator keeps a blank page before and after the text, so text pages are
   *  1..pages-2. Fixed-layout books (PDFs) report section index + 1 / sectionCount. */
  #sectionPage(d?: FoliateRelocateDetail): ReaderLocation["page"] {
    if (this.view.isFixedLayout) {
      const total = d?.section?.total ?? this.#info?.sectionCount ?? 1;
      const current = Math.min(total, Math.max(1, (d?.section?.current ?? 0) + 1));
      return { current, total };
    }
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
      page: this.#sectionPage(d),
      minutesLeft: d.time ? { section: Math.ceil(d.time.section), book: Math.ceil(d.time.total) } : undefined,
      pageChars: d.range ? d.range.toString().replace(/\s+/g, " ").replaceAll("­", "").length : undefined,
    };
    this.#visibleRange = d.range ?? null;
    // WebKit applies the page scroll a frame after foliate reports the move, so the page number
    // read above can be one behind: check again next frame and correct it.
    requestAnimationFrame(() => {
      const page = this.#sectionPage(d);
      const loc = this.#location;
      if (page && loc?.cfi === d.cfi && page.current !== loc.page?.current) {
        this.#location = { ...loc, page };
        this.dispatchEvent(new CustomEvent("relocate", { detail: this.#location }));
      }
    });
    // A new page: keep the focus on it (#49).
    if ((this.#focus.dim || this.#focus.ruler) && !this.#focusBlockVisible()) this.#focusFirst();
    else if (this.#focus.ruler) this.#emitFocus();
    this.dispatchEvent(new CustomEvent("relocate", { detail: this.#location }));
  }
}
