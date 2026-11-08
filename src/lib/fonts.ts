// Bundled reading fonts (#19). Fontsource packages (SIL OFL 1.1) are bundled by Vite, so the
// fonts work offline. Book documents are blob: URLs, so @font-face rules for them need
// absolute URLs to the app's own assets (allowed by the CSP's font-src 'self').
import literataLatin from "@fontsource-variable/literata/files/literata-latin-wght-normal.woff2?url";
import literataLatinItalic from "@fontsource-variable/literata/files/literata-latin-wght-italic.woff2?url";
import literataExt from "@fontsource-variable/literata/files/literata-latin-ext-wght-normal.woff2?url";
import literataExtItalic from "@fontsource-variable/literata/files/literata-latin-ext-wght-italic.woff2?url";
import sourceSerifLatin from "@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2?url";
import sourceSerifLatinItalic from "@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-italic.woff2?url";
import sourceSerifExt from "@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-wght-normal.woff2?url";
import sourceSerifExtItalic from "@fontsource-variable/source-serif-4/files/source-serif-4-latin-ext-wght-italic.woff2?url";
import atkinson400 from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2?url";
import atkinson400Italic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-italic.woff2?url";
import atkinson700 from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2?url";
import atkinson700Italic from "@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-italic.woff2?url";

const LATIN =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT =
  "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

export interface ReadingFont {
  id: string;
  label: string;
  stack: string;
  note?: string;
}

/** Fonts offered in the typography panel, bundled ones first. */
export const readingFonts: ReadingFont[] = [
  { id: "literata", label: "Literata", stack: "'Chiba Literata', Georgia, serif", note: "Default" },
  { id: "source-serif", label: "Source Serif 4", stack: "'Chiba Source Serif', Georgia, serif" },
  {
    id: "atkinson",
    label: "Atkinson Hyperlegible",
    stack: "'Chiba Atkinson', system-ui, sans-serif",
    note: "Legible",
  },
  { id: "georgia", label: "Georgia", stack: "Georgia, 'Times New Roman', serif", note: "System" },
  { id: "system-sans", label: "System sans", stack: "system-ui, 'Segoe UI', sans-serif", note: "System" },
  // Empty stack: the reader leaves the publisher's fonts alone.
  { id: "publisher", label: "Book's font", stack: "", note: "Original" },
];

export const fontById = (id: string) => readingFonts.find((f) => f.id === id) ?? readingFonts[0];

const face = (family: string, url: string, range: string, style = "normal", weight = "200 900") =>
  `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};font-display:swap;` +
  `src:url(${new URL(url, location.href).href}) format('woff2');unicode-range:${range};}`;

/** @font-face rules for book documents (and the app). Names are prefixed to avoid clashing
 *  with fonts a publisher embeds. */
export const fontFaceCss = (): string =>
  [
    face("Chiba Literata", literataLatin, LATIN),
    face("Chiba Literata", literataExt, LATIN_EXT),
    face("Chiba Literata", literataLatinItalic, LATIN, "italic"),
    face("Chiba Literata", literataExtItalic, LATIN_EXT, "italic"),
    face("Chiba Source Serif", sourceSerifLatin, LATIN),
    face("Chiba Source Serif", sourceSerifExt, LATIN_EXT),
    face("Chiba Source Serif", sourceSerifLatinItalic, LATIN, "italic"),
    face("Chiba Source Serif", sourceSerifExtItalic, LATIN_EXT, "italic"),
    face("Chiba Atkinson", atkinson400, LATIN, "normal", "400"),
    face("Chiba Atkinson", atkinson400Italic, LATIN, "italic", "400"),
    face("Chiba Atkinson", atkinson700, LATIN, "normal", "700"),
    face("Chiba Atkinson", atkinson700Italic, LATIN, "italic", "700"),
  ].join("\n");
