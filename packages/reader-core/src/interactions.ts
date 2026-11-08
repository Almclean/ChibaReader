// Reader interactions (#40, #41, #44): footnotes, in-book search and image clicks, built on
// foliate-js (footnotes.js recognises EPUB 3 noterefs and EPUB 2 superscript links; view.search
// streams per-chapter results).

/** A search match: the text around it, split so the app can highlight it safely. */
export interface SearchMatch {
  cfi: string;
  pre: string;
  match: string;
  post: string;
}

export interface SearchGroup {
  /** Chapter label from the table of contents. */
  label: string;
  matches: SearchMatch[];
}

export interface SearchOptions {
  matchCase?: boolean;
  /** Treat "é" and "e" as different (off by default: diacritics are ignored). */
  matchDiacritics?: boolean;
  matchWholeWords?: boolean;
  /** Only these chapters (pre-filtered by the app as the ones that can match). */
  sections?: number[];
}

export type SearchUpdate = { progress: number } | { group: SearchGroup } | { done: true };

export type Excerpt = { pre?: string; match?: string; post?: string } | string | undefined;

export const toMatch = (cfi: string, excerpt: Excerpt): SearchMatch =>
  typeof excerpt === "object" && excerpt
    ? { cfi, pre: excerpt.pre ?? "", match: excerpt.match ?? "", post: excerpt.post ?? "" }
    : { cfi, pre: "", match: String(excerpt ?? ""), post: "" };

/** An image the reader clicked on, ready for a lightbox. */
export interface ImageDetail {
  src: string;
  alt: string;
  /** Natural size, when known. */
  width: number;
  height: number;
  /** The URL was made for this image (serialised SVG): revoke it when done. Book images are
   *  owned by the reader and must not be revoked. */
  temporary: boolean;
}

/** Turn a click inside a book document into an image to show, if it was on one (and not on a
 *  link, which wins). SVG is serialised to a blob URL so the lightbox can scale it crisply. */
export function imageFromClick(e: Pick<Event, "target">): ImageDetail | null {
  const target = e.target as Element | null;
  if (!target || target.closest("a[href]")) return null;
  const img = target.closest("img") as HTMLImageElement | null;
  if (img?.src)
    return { src: img.src, alt: img.alt ?? "", width: img.naturalWidth, height: img.naturalHeight, temporary: false };
  const svg = target.closest("svg") as SVGSVGElement | null;
  if (svg) {
    // An <image> inside an SVG wrapper (common for cover pages) is just a picture.
    const inner = svg.querySelector("image");
    const href = inner?.getAttribute("href") ?? inner?.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (inner && href) {
      const base = svg.ownerDocument.baseURI;
      return { src: new URL(href, base).href, alt: "", width: 0, height: 0, temporary: false };
    }
    const markup = new XMLSerializer().serializeToString(svg);
    const box = svg.getBoundingClientRect();
    const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
    return {
      src: url,
      alt: svg.getAttribute("aria-label") ?? "",
      width: box.width,
      height: box.height,
      temporary: true,
    };
  }
  return null;
}
