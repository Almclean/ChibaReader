// Layout invariants (#8). Walks a book section by section in the current engine and
// measures things that make a book unreadable. Runs identically in Chromium and WebKit;
// the corpus runner compares the results between engines.
import { Reader, type HyphenationMode } from "../src/index";
import { measure as measurePerf, type PerfSample } from "./perf";
import { checkFootnotes, noteRefs, type FootnoteCheck } from "./footnotes";

export interface SectionReport {
  index: number;
  linear: boolean;
  loadMs: number;
  pages: number;
  /** Element fragments extending past the page box in the block direction (text cut off). */
  clipped: number;
  /** Element fragments wider than a column (overlap neighbouring columns or get cut). */
  tooWide: number;
  /** Images/SVG/video split across columns (WebKit fragments boxes Chromium would clip). */
  sliced: number;
  brokenImages: number;
  fontErrors: number;
  /** Script elements and inline on* handlers in the section. CSP blocks them all. */
  scripts: number;
  /** CFI of the first offending element, for jumping straight to it in triage. */
  offenderCfi?: string;
  /** Up to 5 short descriptions of offending elements (tag/id/class + size). No book text. */
  samples: string[];
  error?: string;
}

export interface CfiCheck {
  section: number;
  ok: boolean;
  expected: string;
  actual?: string;
  error?: string;
}

export interface BookReport {
  title: string;
  sectionCount: number;
  fixedLayout: boolean;
  dir: string;
  vertical: boolean;
  /** native, fallback (inserted soft hyphens) or unsupported (no patterns for the language). */
  hyphenation: HyphenationMode;
  openMs: number;
  totalPages: number;
  /** Sections actually inspected (books with very many sections are sampled). */
  sections: SectionReport[];
  sampled: boolean;
  cfi: CfiCheck[];
  /** Page turns and re-pagination in the longest chapter (#21); absent for fixed layout. */
  perf?: PerfSample;
  /** Note references clicked and whether each opened (#40); absent for fixed layout. */
  footnotes?: FootnoteCheck;
  errors: string[];
  durationMs: number;
}

export interface InspectOptions {
  /** Sample evenly when a book has more sections than this. */
  maxSections?: number;
  /** Per-section navigation/settle timeout. */
  sectionTimeoutMs?: number;
  /** How many CFI round-trips to try. */
  cfiChecks?: number;
}

const TOLERANCE = 2;

const timeout = <T>(p: Promise<T>, ms: number, label: string) =>
  Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);

const frames = (n = 2) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
    step(n);
  });

const describe = (el: Element, w: number, h: number) => {
  const id = el.id ? `#${el.id}` : "";
  const cls = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/)[0]}` : "";
  return `${el.localName}${id}${cls} ${Math.round(w)}x${Math.round(h)}`;
};

/** Wait for fonts and images in a section document so measurements are stable. */
const settle = async (doc: Document) => {
  const images = [...doc.images].filter((img) => !img.complete);
  await timeout(
    Promise.all([
      doc.fonts?.ready,
      ...images.map((img) => new Promise((r) => img.addEventListener("load", r, { once: true }))),
    ]),
    3000,
    "assets",
  ).catch(() => {});
  await frames(3);
};

interface Measurement {
  clipped: number;
  tooWide: number;
  sliced: number;
  samples: string[];
  brokenImages: number;
  fontErrors: number;
  vertical: boolean;
  /** First offending element in document order, if any. */
  first?: Element;
}

const countScripts = (doc: Document) =>
  doc.querySelectorAll("script").length +
  [...doc.querySelectorAll("*")].filter((el) => [...el.attributes].some((a) => a.name.startsWith("on"))).length;

const cfiOf = (reader: Reader, index: number, el: Element) => {
  const range = el.ownerDocument.createRange();
  range.selectNode(el);
  return reader.view.getCFI(index, range);
};

const REPLACED = new Set(["img", "svg", "video", "canvas", "iframe", "object", "embed"]);

/**
 * Keep only the innermost offenders: a parent overflowing because its child does is one
 * problem, not two, and two oversized siblings stay two problems.
 */
const innermost = (els: Element[]) => {
  const hasOffendingDescendant = new Set<Element>();
  for (const el of els) for (let p = el.parentElement; p; p = p.parentElement) hasOffendingDescendant.add(p);
  return els.filter((el) => !hasOffendingDescendant.has(el));
};

/** Geometry checks for one paginated section document. */
const measure = (doc: Document): Measurement => {
  const html = doc.documentElement;
  const style = doc.defaultView!.getComputedStyle(html);
  const vertical = style.writingMode.startsWith("vertical") || style.writingMode.startsWith("tb");
  const columnWidth = parseFloat(style.columnWidth);
  // Page box in the block direction: fixed height (horizontal) or width (vertical).
  const blockSize = vertical ? html.clientWidth : html.clientHeight;

  const clippedEls: Element[] = [];
  const wideEls: Element[] = [];
  const slicedEls: Element[] = [];
  const size = new Map<Element, string>();
  // Measure SVG/MathML as one unit: their inner parts (tspans, <mi>…) report meaningless rects.
  const XHTML = "http://www.w3.org/1999/xhtml";
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) =>
      (n as Element).parentElement?.namespaceURI !== XHTML ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  let checked = 0;
  for (let node = walker.nextNode(); node && checked < 20000; node = walker.nextNode(), checked++) {
    const el = node as Element;
    const rects = [...el.getClientRects()].filter((r) => r.width && r.height);
    let clipped = false;
    let wide = false;
    // An inline element's rects are its font's content area, which can be taller than its line
    // (e.g. headings set solid, line-height = font-size). Half the difference hangs past the
    // line box on each side without anything being cut off (#69): allow that overhang.
    // Computed lazily: only needed once a rect crosses the page edge.
    // Above the text, the content area also includes the font's ascender space over the capitals
    // (about a quarter of an em, empty for unaccented text): a large first letter at the top of a
    // column overhangs by that much with its ink in full view (#69). Allowed at the top edge only.
    let lineHeight: number | undefined;
    let fontSize = NaN;
    const inlineLineHeight = () => {
      if (lineHeight === undefined) {
        const cs = doc.defaultView!.getComputedStyle(el);
        const inline = cs.display === "inline" && !REPLACED.has(el.localName);
        lineHeight = inline ? parseFloat(cs.lineHeight) : NaN;
        fontSize = inline ? parseFloat(cs.fontSize) : NaN;
      }
      return lineHeight;
    };
    for (const r of rects) {
      const blockStart = vertical ? r.left : r.top;
      const blockEnd = vertical ? r.right : r.bottom;
      const inline = vertical ? r.height : r.width;
      const crossesEdge = blockEnd > blockSize + TOLERANCE || blockStart < -TOLERANCE;
      if (crossesEdge) {
        const lh = inlineLineHeight();
        const contentArea = vertical ? r.width : r.height;
        const allowed = TOLERANCE + (lh > 0 ? Math.max(0, (contentArea - lh) / 2) : 0);
        const allowedAbove = Math.max(allowed, fontSize > 0 ? TOLERANCE + fontSize * 0.25 : 0);
        if (blockEnd > blockSize + allowed || blockStart < -allowedAbove) clipped = true;
      }
      if (columnWidth && inline > columnWidth + TOLERANCE) wide = true;
      if (clipped || wide) size.set(el, describe(el, r.width, r.height));
    }
    if (clipped) clippedEls.push(el);
    if (wide) wideEls.push(el);
    if (rects.length > 1 && REPLACED.has(el.localName)) {
      slicedEls.push(el);
      size.set(
        el,
        describe(
          el,
          rects[0].width,
          rects.reduce((h, r) => h + r.height, 0),
        ),
      );
    }
  }

  const clipped = innermost(clippedEls);
  const wide = innermost(wideEls);
  const samples = [
    ...clipped.map((el) => `clipped ${size.get(el)}`),
    ...wide.map((el) => `wide ${size.get(el)}`),
    ...slicedEls.map((el) => `sliced ${size.get(el)}`),
  ].slice(0, 5);
  const result: Measurement = {
    clipped: clipped.length,
    tooWide: wide.length,
    sliced: slicedEls.length,
    samples,
    brokenImages: 0,
    fontErrors: 0,
    vertical,
    first: [...clipped, ...wide, ...slicedEls].sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    )[0],
  };

  result.brokenImages = [...doc.images].filter((img) => img.complete && img.naturalWidth === 0).length;
  result.fontErrors = doc.fonts ? [...doc.fonts].filter((f) => f.status === "error").length : 0;
  return result;
};

/**
 * Jump an open reader to the first offending element in its current section, so triage
 * screenshots show the problem rather than the start of the section. Returns false when the
 * section has no layout offenders.
 */
export async function revealFirstOffender(reader: Reader): Promise<boolean> {
  const current = reader.contents()[0];
  if (!current || reader.view.isFixedLayout) return false;
  await settle(current.doc);
  const { first } = measure(current.doc);
  if (!first) return false;
  await reader.goTo(cfiOf(reader, current.sectionIndex, first));
  await frames(3);
  return true;
}

export async function inspectBook(
  container: HTMLElement,
  url: string,
  errors: string[],
  opts: InspectOptions = {},
): Promise<BookReport> {
  const { maxSections = 200, sectionTimeoutMs = 15000, cfiChecks = 3 } = opts;
  const started = performance.now();
  const errorsBefore = errors.length;

  container.replaceChildren();
  const reader = new Reader(container, { animated: false });

  const t0 = performance.now();
  const info = await reader.open(url);
  const openMs = performance.now() - t0;

  const linear = reader.view.book.sections.map((s) => s.linear !== "no");
  let indices = linear.map((_, i) => i);
  const sampled = indices.length > maxSections;
  if (sampled) {
    const step = indices.length / maxSections;
    indices = Array.from({ length: maxSections }, (_, i) => Math.floor(i * step));
  }

  const sections: SectionReport[] = [];
  const noteRefCounts = new Map<number, number>();
  let vertical = false;
  for (const index of indices) {
    const report: SectionReport = {
      index,
      linear: linear[index],
      loadMs: 0,
      pages: 0,
      clipped: 0,
      tooWide: 0,
      sliced: 0,
      brokenImages: 0,
      fontErrors: 0,
      scripts: 0,
      samples: [],
    };
    try {
      const s = performance.now();
      await timeout(reader.goTo(index), sectionTimeoutMs, `section ${index}`);
      // Fixed-layout spreads do not report a section index (foliate-js TODO); accept any page.
      const current = info.fixedLayout
        ? reader.contents().find((c) => c.doc?.body)
        : reader.contents().find((c) => c.sectionIndex === index);
      if (!current) throw new Error(`section ${index} did not render`);
      await settle(current.doc);
      report.loadMs = Math.round(performance.now() - s);
      report.scripts = countScripts(current.doc);
      if (report.linear && !info.fixedLayout) noteRefCounts.set(index, noteRefs(current.doc).length);
      if (info.fixedLayout) {
        report.pages = 1;
        report.brokenImages = [...current.doc.images].filter((img) => img.complete && img.naturalWidth === 0).length;
      } else {
        report.pages = reader.view.renderer.pages;
        const m = measure(current.doc);
        vertical ||= m.vertical;
        Object.assign(report, {
          clipped: m.clipped,
          tooWide: m.tooWide,
          sliced: m.sliced,
          samples: m.samples,
          brokenImages: m.brokenImages,
          fontErrors: m.fontErrors,
        });
        if (m.first) report.offenderCfi = cfiOf(reader, index, m.first);
      }
    } catch (e) {
      report.error = e instanceof Error ? e.message : String(e);
    }
    sections.push(report);
  }

  // Performance (#21): page turns and re-pagination in the longest chapter.
  let perf: PerfSample | undefined;
  const longest = sections.filter((s) => s.linear && !s.error && s.pages >= 4).sort((a, b) => b.pages - a.pages)[0];
  if (longest && !info.fixedLayout) {
    try {
      await timeout(reader.goTo(longest.index), sectionTimeoutMs, "perf goto");
      await frames();
      perf = await timeout(measurePerf(reader), sectionTimeoutMs, "perf");
    } catch {
      // A slow or stuck measurement is reported as missing, not as a book failure.
    }
  }

  // CFI round-trips: move a couple of pages into a multi-page section, remember the CFI,
  // navigate away, come back via the CFI and expect the same location.
  const cfi: CfiCheck[] = [];
  const candidates = sections.filter((s) => s.linear && s.pages >= 3 && !s.error);
  const picks = Array.from(
    new Set(
      Array.from({ length: Math.min(cfiChecks, candidates.length) }, (_, i) =>
        Math.floor(((i + 0.5) * candidates.length) / Math.min(cfiChecks, candidates.length)),
      ),
    ),
  ).map((i) => candidates[i]);
  for (const s of info.fixedLayout ? [] : picks) {
    const check: CfiCheck = { section: s.index, ok: false, expected: "" };
    try {
      await timeout(reader.goTo(s.index), sectionTimeoutMs, "cfi goto");
      await reader.next();
      await reader.next();
      await frames();
      check.expected = reader.location?.cfi ?? "";
      await timeout(reader.goTo(s.index === 0 ? info.sectionCount - 1 : 0), sectionTimeoutMs, "cfi away");
      await timeout(reader.goTo(check.expected), sectionTimeoutMs, "cfi return");
      await frames();
      check.actual = reader.location?.cfi;
      check.ok = check.actual === check.expected;
    } catch (e) {
      check.error = e instanceof Error ? e.message : String(e);
    }
    cfi.push(check);
  }

  // Footnotes (#40): a few note references, spread through the book.
  let footnotes: FootnoteCheck | undefined;
  if (!info.fixedLayout) {
    try {
      footnotes = await timeout(checkFootnotes(reader, noteRefCounts), sectionTimeoutMs * 4, "footnotes");
    } catch {
      // Reported as missing, not as a book failure.
    }
  }

  reader.close();
  return {
    title: info.title,
    sectionCount: info.sectionCount,
    fixedLayout: info.fixedLayout,
    dir: info.dir,
    vertical,
    hyphenation: info.hyphenation,
    openMs: Math.round(openMs),
    totalPages: sections.filter((s) => s.linear).reduce((n, s) => n + s.pages, 0),
    sections,
    sampled,
    cfi,
    perf,
    footnotes,
    errors: errors.slice(errorsBefore),
    durationMs: Math.round(performance.now() - started),
  };
}
