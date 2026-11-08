// Keeps book text readable on any page colour. Many books set their own text colour, often plain
// black, and some put text in white boxes. Those are fine on a light page and unreadable or glaring
// on a dark one. Colours that work are left alone, including a book's coloured headings.

type Rgb = [number, number, number];

const INK = "data-chiba-ink";
const BOX = "data-chiba-box";
const FLAT = "data-chiba-flat";

/** Below this WCAG ratio, text is treated as unreadable. Deliberately low: only real failures change. */
const MIN_CONTRAST = 3;
/** A page darker than this is a dark theme. */
const DARK_PAGE = 0.2;
/** On a dark page, a box lighter than this is too bright to leave alone. */
const LIGHT_BOX = 0.4;
/** How much of the ink is mixed into the page to draw a toned-down box. */
const BOX_TINT = 0.1;

/** Nothing here has a text colour worth judging. */
const SKIP = new Set(["img", "svg", "video", "audio", "canvas", "picture", "script", "style"]);

const channel = (v: number): number => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const luminance = ([r, g, b]: Rgb): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Reads the colour forms that computed styles and theme palettes use. */
export const parseColor = (value: string): { rgb: Rgb; alpha: number } | null => {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const n = parseInt(hex[1], 16);
    return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: 1 };
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/.exec(value.trim());
  if (rgb) return { rgb: [+rgb[1], +rgb[2], +rgb[3]], alpha: rgb[4] === undefined ? 1 : +rgb[4] };
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/.exec(value.trim());
  if (srgb)
    return { rgb: [+srgb[1] * 255, +srgb[2] * 255, +srgb[3] * 255], alpha: srgb[4] === undefined ? 1 : +srgb[4] };
  return null;
};

/** The styles behind the marks that {@link adaptBookColours} leaves on a document. */
export const legibilityCss = (ink: string, page: string): string => `
[${INK}] { color: ${ink} !important; }
[${BOX}] { background-color: color-mix(in srgb, ${ink} ${BOX_TINT * 100}%, ${page}) !important; }
[${FLAT}] { background-color: transparent !important; }
`;

/**
 * Marks the elements of a section whose colours don't work on this page. It measures the book's own
 * colours each time, so a change of theme puts back whatever the new page can show.
 */
export function adaptBookColours(doc: Document, ink: string, page: string): void {
  const inkColour = parseColor(ink)?.rgb;
  const pageColour = parseColor(page)?.rgb;
  const view = doc.defaultView;
  if (!inkColour || !pageColour || !view || !doc.body) return;

  for (const attr of [INK, BOX, FLAT]) for (const el of doc.querySelectorAll(`[${attr}]`)) el.removeAttribute(attr);

  const pageIsDark = luminance(pageColour) < DARK_PAGE;
  const tone = pageColour.map((c, i) => c + (inkColour[i] - c) * BOX_TINT) as Rgb;
  const marks: [Element, string][] = [];

  // Reads everything first and writes afterwards, so measuring never waits on a restyle.
  const walk = (el: Element, behind: Rgb): void => {
    if (SKIP.has(el.localName)) return;
    const style = view.getComputedStyle(el);
    // Text over a picture can't be judged from its colours.
    if (style.backgroundImage !== "none") return;
    let here = behind;
    const background = parseColor(style.backgroundColor);
    if (background && background.alpha > 0.5) {
      if (pageIsDark && luminance(background.rgb) > LIGHT_BOX) {
        marks.push([el, el === doc.body ? FLAT : BOX]);
        here = el === doc.body ? pageColour : tone;
      } else here = background.rgb;
    }
    const colour = parseColor(style.color)?.rgb;
    if (colour && contrast(colour, here) < MIN_CONTRAST && contrast(inkColour, here) > contrast(colour, here))
      marks.push([el, INK]);
    for (const child of el.children) walk(child, here);
  };
  walk(doc.body, pageColour);
  for (const [el, attr] of marks) el.setAttribute(attr, "");
}
