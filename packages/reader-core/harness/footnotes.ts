// Footnote check for the corpus (#40): click a few note references in a book and record whether
// each opened in a popover, fell back to following the link (which keeps Back), or did nothing.
import type { Reader } from "../src/index";

export interface FootnoteCheck {
  /** Note references found in the inspected sections (EPUB 3 noterefs plus superscript links). */
  refs: number;
  /** Of those clicked: shown in a popover with text. */
  shown: number;
  /** Followed as a link instead (the fallback), with Back available. */
  navigated: number;
  /** Neither: nothing shown and nowhere to go. */
  failed: number;
  samples: string[];
}

const OPS = "http://www.idpf.org/2007/ops";
// In XHTML, epub:type is a namespaced attribute, which [epub\:type] selectors don't match.
const epubType = (a: Element) => a.getAttributeNS(OPS, "type") ?? a.getAttribute("epub:type") ?? "";
const isNoteRef = (a: Element) =>
  /(^|\s)noteref(\s|$)/.test(epubType(a)) || /(^|\s)doc-noteref(\s|$)/.test(a.getAttribute("role") ?? "");

// EPUB 2 conversions: an internal link that is, or sits in, a superscript.
const isSuperLink = (a: HTMLAnchorElement) =>
  (a.getAttribute("href") ?? "").includes("#") &&
  !/backlink/.test(epubType(a)) &&
  (a.closest("sup") !== null ||
    (a.children.length === 1 && a.children[0].localName === "sup") ||
    getComputedStyle(a).verticalAlign === "super");

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function noteRefs(doc: Document): HTMLAnchorElement[] {
  const links = [...doc.querySelectorAll<HTMLAnchorElement>("a[href]")];
  return [...links.filter(isNoteRef), ...links.filter((a) => !isNoteRef(a) && isSuperLink(a))];
}

/** Click up to `max` note references, one per section, spread through the sections that have
 *  them (`refs` maps section index to how many it has, counted during the inspection pass). */
export async function checkFootnotes(reader: Reader, refs: Map<number, number>, max = 5): Promise<FootnoteCheck> {
  const result: FootnoteCheck = { refs: 0, shown: 0, navigated: 0, failed: 0, samples: [] };
  const withRefs = [...refs.keys()].filter((i) => refs.get(i)! > 0);
  result.refs = [...refs.values()].reduce((n, c) => n + c, 0);
  const step = Math.max(1, withRefs.length / max);
  const picks = Array.from({ length: Math.min(max, withRefs.length) }, (_, i) => withRefs[Math.floor(i * step)]);
  for (const index of picks) {
    await reader.goTo(index);
    const doc = reader.contents().find((c) => c.sectionIndex === index)?.doc;
    const link = doc && noteRefs(doc)[0];
    if (!link) continue;
    const before = reader.location?.cfi;
    let noteText = "";
    const onNote = async (e: Event) => {
      const { view } = (e as CustomEvent<{ view: HTMLElement }>).detail;
      const r = view as unknown as { renderer?: { getContents(): { doc: Document }[] } };
      for (let i = 0; i < 40 && !noteText; i++) {
        noteText = r.renderer?.getContents()[0]?.doc?.body?.textContent?.trim() ?? "";
        if (!noteText) await wait(50);
      }
    };
    reader.addEventListener("footnote", onNote);
    link.click();
    for (let i = 0; i < 60 && !noteText && reader.location?.cfi === before; i++) await wait(50);
    // Give a popover that has started rendering a moment to fill in.
    for (let i = 0; i < 20 && !noteText && reader.location?.cfi === before; i++) await wait(50);
    reader.removeEventListener("footnote", onNote);
    if (noteText) result.shown++;
    else if (reader.location?.cfi !== before && reader.canGoBack) result.navigated++;
    else {
      result.failed++;
      if (result.samples.length < 3) result.samples.push(`s${index} ${link.getAttribute("href")}`);
    }
  }
  return result;
}
