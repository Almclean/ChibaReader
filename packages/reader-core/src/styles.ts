// CSS injected into book documents. Kept deliberately small for M0; the full
// typography panel (#18) and theme tokens (#24) build on this.

export interface Typography {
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
};

/** Average Latin character width in em for book serifs; good enough to size columns by ch. */
const CHAR_EM = 0.5;

/** Column width in px for the typography's measure, or the fallback when no measure is set. */
export const columnWidth = (t: Typography, fallback: number): number =>
  t.measure > 0 ? Math.round(t.measure * t.fontSize * CHAR_EM) : fallback;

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
  font-family: ${t.fontFamily}${important};
}
p, li, blockquote, dd {
  text-align: ${t.justify ? "justify" : "start"}${important};
  -webkit-hyphens: ${t.hyphenate ? "auto" : "manual"};
  hyphens: ${t.hyphenate ? "auto" : "manual"};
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
hr { max-width: 100% !important; box-sizing: border-box; }
aside[epub|type~="footnote"], aside[epub|type~="endnote"] { display: none; }
`;
};
