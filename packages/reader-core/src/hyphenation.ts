// Hyphenation fallback (#20). WebView2 ships no hyphenation dictionaries, so `hyphens: auto`
// does nothing on Windows; WebKit's support depends on the platform. Where the engine cannot
// hyphenate a book's language, soft hyphens (U+00AD) from TeX patterns are inserted into the
// section markup before it is parsed. `hyphens: auto` honours them and `hyphens: none` ignores
// them, so the on/off setting stays pure CSS. CFIs count soft hyphens as zero-width (patched
// epubcfi.js), so positions are the same with hyphenation on or off.

type Hyphenate = (text: string, options?: { hyphenChar?: string; minWordLength?: number }) => string;
/** CommonJS modules: the export lands on `default` in Node and may be named under Vite. */
type PatternModule = { hyphenateSync?: Hyphenate; default?: { hyphenateSync: Hyphenate } };

export const SOFT_HYPHEN = "­";

/** Pattern sets bundled as lazy chunks: only the book's language is ever loaded. */
const patterns: Record<string, () => Promise<PatternModule>> = {
  "en-us": () => import("hyphen/en-us/index.js"),
  "en-gb": () => import("hyphen/en-gb/index.js"),
  de: () => import("hyphen/de/index.js"),
  fr: () => import("hyphen/fr/index.js"),
  es: () => import("hyphen/es/index.js"),
  it: () => import("hyphen/it/index.js"),
  nl: () => import("hyphen/nl/index.js"),
  pt: () => import("hyphen/pt/index.js"),
  ru: () => import("hyphen/ru/index.js"),
  uk: () => import("hyphen/uk/index.js"),
  pl: () => import("hyphen/pl/index.js"),
  cs: () => import("hyphen/cs/index.js"),
  hu: () => import("hyphen/hu/index.js"),
  sv: () => import("hyphen/sv/index.js"),
  da: () => import("hyphen/da/index.js"),
  nb: () => import("hyphen/nb/index.js"),
  fi: () => import("hyphen/fi/index.js"),
  ca: () => import("hyphen/ca/index.js"),
};

/** A long word per pattern set, for probing whether the engine hyphenates it natively. */
const probeWords: Record<string, string> = {
  "en-us": "hyphenation",
  "en-gb": "hyphenation",
  de: "Silbentrennung",
  fr: "anticonstitutionnellement",
  es: "electroencefalografista",
  it: "precipitevolissimevolmente",
  nl: "ontwikkelingssamenwerking",
  pt: "inconstitucionalissimamente",
  ru: "достопримечательность",
  uk: "переобладнання",
  pl: "konstantynopolitańczykowianeczka",
  cs: "nejneobhospodařovávatelnějšími",
  hu: "megszentségteleníthetetlenség",
  sv: "realisationsvinstbeskattning",
  da: "speciallægepraksisplanlægning",
  nb: "menneskerettighetsorganisasjon",
  fi: "lentokonesuihkuturbiinimoottoriapumekaanikkoaliupseerioppilas",
  ca: "anticonstitucionalment",
};

const BRITISH = new Set(["gb", "uk", "au", "nz", "ie", "za", "in"]);

/** The pattern set for a BCP 47 language tag, or null when none is bundled. */
export const patternKey = (lang: string | undefined): string | null => {
  if (!lang) return null;
  const [primary, region] = lang.toLowerCase().replace(/_/g, "-").split("-");
  if (primary === "en") return BRITISH.has(region ?? "") ? "en-gb" : "en-us";
  if (primary === "no" || primary === "nn") return "nb";
  return primary in patterns ? primary : null;
};

const nativeCache = new Map<string, boolean>();

/** Whether this engine hyphenates `lang` itself: a long word in a narrow box wraps onto more
 *  lines with `hyphens: auto` than with `manual`. Book iframes use the same engine. */
export const hyphenatesNatively = (key: string, lang: string): boolean => {
  const cached = nativeCache.get(key);
  if (cached !== undefined) return cached;
  const box = document.createElement("div");
  box.lang = lang;
  box.style.cssText =
    "position:absolute;visibility:hidden;inline-size:5ch;font:16px serif;line-height:20px;hyphens:manual;-webkit-hyphens:manual";
  box.textContent = probeWords[key] ?? "";
  document.body.append(box);
  const manual = box.offsetHeight;
  box.style.setProperty("hyphens", "auto");
  box.style.setProperty("-webkit-hyphens", "auto");
  const native = box.offsetHeight > manual;
  box.remove();
  nativeCache.set(key, native);
  return native;
};

const loaded = new Map<string, Promise<Hyphenate>>();
const hyphenator = (key: string): Promise<Hyphenate> => {
  let h = loaded.get(key);
  if (!h) {
    h = patterns[key]().then((m) => (m.hyphenateSync ?? m.default!.hyphenateSync) as Hyphenate);
    loaded.set(key, h);
  }
  return h;
};

/** Elements whose text is never hyphenated. */
const SKIP = new Set(["head", "script", "style", "pre", "code", "kbd", "samp", "tt", "var", "svg", "math", "textarea"]);
const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<(\/?)([A-Za-z][\w:.-]*)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
/** Words (letters and combining marks) and entities, which must stay intact. */
const WORD = /&[#\w]+;|[\p{L}\p{M}]{6,}/gu;

/** Insert soft hyphens into the text of XHTML/HTML markup. Tags, attributes, comments,
 *  entities and SKIP elements are left byte-for-byte unchanged; nothing is re-serialized. */
export const hyphenateMarkup = (markup: string, hyphenate: (word: string) => string): string => {
  let out = "";
  let last = 0;
  let skipDepth = 0;
  const text = (s: string) => (skipDepth ? s : s.replace(WORD, (w) => (w.startsWith("&") ? w : hyphenate(w))));
  for (const m of markup.matchAll(TOKEN)) {
    out += text(markup.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
    const [, closing, rawName, selfClosing] = m;
    if (!rawName) continue;
    const name = rawName.slice(rawName.indexOf(":") + 1).toLowerCase();
    if (!SKIP.has(name) || selfClosing) continue;
    skipDepth = closing ? Math.max(0, skipDepth - 1) : skipDepth + 1;
  }
  return out + text(markup.slice(last));
};

/** The document language from the root element's lang or xml:lang attribute. */
export const markupLanguage = (markup: string): string | undefined =>
  /<html\b[^>]*?\s(?:xml:)?lang\s*=\s*["']([^"']+)["']/i.exec(markup)?.[1];

export type HyphenationMode = "native" | "fallback" | "unsupported";

export interface HyphenationPlan {
  mode: HyphenationMode;
  key: string | null;
}

/** How a language will be hyphenated in this engine. `force` makes tests exercise the
 *  fallback in engines that hyphenate natively. */
export const planHyphenation = (lang: string | undefined, force = false): HyphenationPlan => {
  const key = patternKey(lang);
  if (!key) return { mode: "unsupported", key: null };
  if (!force && hyphenatesNatively(key, lang!)) return { mode: "native", key };
  return { mode: "fallback", key };
};

/** Soft-hyphenate section markup for a fallback plan. */
export const hyphenateSection = async (markup: string, key: string): Promise<string> => {
  const hyphenate = await hyphenator(key);
  return hyphenateMarkup(markup, (w) => hyphenate(w, { hyphenChar: SOFT_HYPHEN, minWordLength: 6 }));
};
