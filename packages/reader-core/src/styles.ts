// CSS injected into book documents. Kept deliberately small for M0; the full
// typography panel (#18) and theme tokens (#24) build on this.

import { legibilityCss } from "./legibility";

export interface Typography {
  /** Reading font stack. Empty = keep the book's own fonts. */
  fontFamily: string;
  /** Root font size in px. */
  fontSize: number;
  lineHeight: number;
  /** Target line length in characters (55–75 is comfortable). 0 = use the layout's max width. */
  measure: number;
  justify: boolean;
  hyphenate: boolean;
  /** Override publisher font/colour choices. */
  overridePublisher: boolean;
  ink: string;
  page: string;
  /** Selected-text background (theme page palette). */
  selection: string;
  /** Link colour. The browser's default blue is unreadable on dark pages. */
  link: string;
}

export const defaultTypography: Typography = {
  fontFamily: "Georgia, 'Times New Roman', serif",
  fontSize: 18,
  lineHeight: 1.5,
  measure: 0,
  justify: true,
  hyphenate: true,
  overridePublisher: false,
  ink: "#1a1a1a",
  page: "#fbf8f1",
  selection: "rgba(0,0,0,0.14)",
  link: "#1a1a1a",
};

/** Average Latin character width in em for book serifs; good enough to size columns by ch. */
const CHAR_EM = 0.5;

/** Column width in px for the typography's measure, or the fallback when no measure is set. */
export const columnWidth = (t: Typography, fallback: number): number =>
  t.measure > 0 ? Math.round(t.measure * t.fontSize * CHAR_EM) : fallback;

/** Text that keeps its own font when the reader picks one: code needs monospace, and maths and
 *  SVG text are laid out for their fonts. */
const KEEP_FONT = "code, kbd, samp, pre, tt, var, math, svg, code *, pre *, math *, svg *";

/** A chosen reading font must reach every element: books set fonts on p, div and generated
 *  classes, and an element's own font-family beats one inherited from body, even !important. */
const fontRule = (family: string): string =>
  family ? `body, body *:not(${KEEP_FONT}) { font-family: ${family} !important; }` : "";

export const buildBookCss = (t: Typography): string => {
  const important = t.overridePublisher ? " !important" : "";
  return `
@namespace epub "http://www.idpf.org/2007/ops";
html {
  color-scheme: light dark;
  font-size: ${t.fontSize}px;
  color: ${t.ink};
  background: ${t.page};
}
body {
  line-height: ${t.lineHeight}${important};
}
::selection { background: ${t.selection}; }
a:any-link { color: ${t.link}${important}; text-decoration-thickness: 0.06em; text-underline-offset: 0.15em; }
${fontRule(t.fontFamily)}
p, li, blockquote, dd {
  text-align: ${t.justify ? "justify" : "start"}${important};
  /* none (not manual) when off: it also ignores the soft hyphens inserted for engines without
     hyphenation dictionaries (#20), so switching stays live. */
  -webkit-hyphens: ${t.hyphenate ? "auto" : "none"};
  hyphens: ${t.hyphenate ? "auto" : "none"};
  widows: 2;
  orphans: 2;
}
img, svg, video { max-width: 100%; height: auto; }
pre { white-space: pre-wrap !important; }
/* Keep tables and rules inside the column (#68). Kindle conversions often pin tables to
   6in/576px or wider, with fixed column and cell widths; let them size to their content. */
table {
  width: auto !important;
  max-width: 100% !important;
  table-layout: auto !important;
}
col, colgroup, td, th { width: auto !important; }
td, th, caption { overflow-wrap: anywhere; }
/* Conversions also mark every cell nowrap, so a table can't be narrower than its longest line. */
:is(td, th), :is(td, th) :not(pre, pre *) { white-space: normal !important; }
/* Lists stay blocks: some conversions make a whole list inline-block, which Chromium never
   splits across columns, so everything past the first page of it was cut off (#69). */
ol, ul { display: block !important; }
/* Boxes given width: 100% plus padding or borders overflow by the padding (#68). */
p, div, section, article, aside, header, footer, nav, figure, blockquote, ul, ol, dl, li,
h1, h2, h3, h4, h5, h6 {
  box-sizing: border-box;
  max-width: 100%;
}
hr { max-width: 100% !important; box-sizing: border-box; }
aside[epub|type~="footnote"], aside[epub|type~="endnote"] { display: none; }
${legibilityCss(t.ink, t.page)}`;
};
