// Focus dimming and the reading ruler (#49). Dimming only changes opacity and the ruler is an
// overlay drawn by the app, so neither can affect pagination. The focus position is a block
// (paragraph, heading, list item…) and a line within it, moved by keyboard or mouse.

export const BLOCKS = "p, li, blockquote, dd, dt, h1, h2, h3, h4, h5, h6, figcaption, pre, td, th";
const FOCUS = "chiba-focus";
export const DIM_CLASS = "chiba-dim";

/** Book CSS for dimming: everything readable dims except the focused block. */
export const focusCss = `
html.${DIM_CLASS} :is(${BLOCKS}) { opacity: 0.3; transition: opacity 0.2s ease; }
html.${DIM_CLASS} :is(${BLOCKS}).${FOCUS},
html.${DIM_CLASS} .${FOCUS} :is(${BLOCKS}) { opacity: 1; }
`;

/** Innermost text blocks that intersect a range (the visible page), in document order. */
export function blocksIn(range: Range): Element[] {
  const doc = range.startContainer.ownerDocument!;
  return [...doc.body.querySelectorAll(BLOCKS)].filter(
    (el) => !el.querySelector(BLOCKS) && (el.textContent ?? "").trim() && range.intersectsNode(el),
  );
}

/** The lines of a block as rects (in the block document's coordinates), top to bottom. Only
 *  lines inside `visible` count when given (a block may continue on the next page). */
export function lineRects(block: Element, visible?: Range): DOMRect[] {
  const r = block.ownerDocument.createRange();
  r.selectNodeContents(block);
  const rects = [...r.getClientRects()].filter((x) => x.width > 1 && x.height > 1);
  const bounds = visible ? [...visible.getClientRects()] : null;
  const lines: DOMRect[] = [];
  for (const rect of rects.sort((a, b) => a.left - b.left || a.top - b.top)) {
    if (bounds && !bounds.some((b) => rect.left >= b.left - 2 && rect.right <= b.right + 2)) continue;
    const line = lines.find(
      (l) => Math.abs(l.left - rect.left) < rect.width + l.width && Math.abs(l.top - rect.top) < rect.height / 2,
    );
    if (line) {
      const left = Math.min(line.left, rect.left);
      const right = Math.max(line.right, rect.right);
      lines[lines.indexOf(line)] = new DOMRect(
        left,
        Math.min(line.top, rect.top),
        right - left,
        Math.max(line.height, rect.height),
      );
    } else lines.push(DOMRect.fromRect(rect));
  }
  // Columns flow left to right, lines top to bottom within a column.
  return lines.sort((a, b) => (Math.abs(a.left - b.left) > a.width / 2 ? a.left - b.left : a.top - b.top));
}

export function markFocus(doc: Document, el: Element | null) {
  for (const old of doc.querySelectorAll(`.${FOCUS}`)) old.classList.remove(FOCUS);
  el?.classList.add(FOCUS);
}
