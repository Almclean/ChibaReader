// Reading settings and theme preferences (#18, #24). Settings are global defaults that each book
// can override; the theme is global. Persisted through the Rust store (#16).
import { invoke } from "@tauri-apps/api/core";
import {
  defaultChoice,
  parseChoice,
  validatePagePalette,
  type ChromePalette,
  type PagePalette,
  type ThemeChoice,
} from "./theme/palettes.ts";

export interface ReadingSettings {
  fontId: string;
  fontSize: number;
  lineHeight: number;
  /** Line length in characters; 0 = widest. */
  measure: number;
  justify: boolean;
  hyphenate: boolean;
  publisherStyles: boolean;
  spread: boolean;
  /** Continuous vertical scrolling instead of pages (#15). */
  scrolled: boolean;
  /** Fixed-layout / PDF zoom mode ("fit-page", "fit-width", or explicit scale multiplier). */
  pdfZoom: "fit-page" | "fit-width" | number;
  /** Keep PDFs un-tinted / un-inverted even when a dark or warm theme is active. */
  pdfOriginalColors: boolean;
}

export const defaultSettings: ReadingSettings = {
  fontId: "literata",
  fontSize: 19,
  lineHeight: 1.6,
  measure: 65,
  justify: true,
  hyphenate: true,
  publisherStyles: true,
  spread: true,
  scrolled: false,
  pdfZoom: "fit-page",
  pdfOriginalColors: false,
};

export const limits = {
  fontSize: { min: 13, max: 32 },
  lineHeight: { min: 1.2, max: 2.2, step: 0.05 },
  measures: [55, 65, 75, 0],
};

const parse = <T>(json: string | null | undefined, fallback: T): T => {
  if (!json) return fallback;
  try {
    return { ...fallback, ...JSON.parse(json) };
  } catch {
    return fallback;
  }
};

const parseJson = (json: string | null | undefined): unknown => {
  try {
    return json ? JSON.parse(json) : undefined;
  } catch {
    return undefined;
  }
};

export interface Prefs {
  theme: ThemeChoice;
  customPages: PagePalette[];
  settings: ReadingSettings;
}

export async function loadPrefs(): Promise<Prefs> {
  const [theme, custom, reading] = await Promise.all(
    ["theme", "customPages", "reading"].map((key) => invoke<string | null>("get_pref", { key })),
  );
  const saved = parseJson(custom);
  // Re-validate stored custom palettes: anything unusable is dropped rather than applied.
  const customPages = (Array.isArray(saved) ? saved : [])
    .map((p) => validatePagePalette(p).palette)
    .filter((p): p is PagePalette => !!p);
  return {
    theme: theme ? parseChoice(parseJson(theme)) : defaultChoice,
    customPages,
    settings: parse(reading, defaultSettings),
  };
}

/** Per-book settings layered over the global defaults. */
export const settingsForBook = (defaults: ReadingSettings, saved: string | null | undefined) => parse(saved, defaults);

export const saveTheme = (choice: ThemeChoice) => invoke("set_pref", { key: "theme", value: JSON.stringify(choice) });

export const saveCustomPages = (pages: PagePalette[]) =>
  invoke("set_pref", { key: "customPages", value: JSON.stringify(pages) });

/** Save settings as the new defaults and for the open book. */
export async function saveSettings(settings: ReadingSettings, bookKey?: string) {
  const value = JSON.stringify(settings);
  await invoke("set_pref", { key: "reading", value });
  if (bookKey) await invoke("save_book_settings", { key: bookKey, settings: value });
}

/** Online lookup (#45) is opt-in: nothing is sent until this is on. */
export const loadOnlineLookup = () =>
  invoke<string | null>("get_pref", { key: "onlineLookup" }).then(
    (v) => v === "true",
    () => false,
  );

export const saveOnlineLookup = (on: boolean) =>
  invoke("set_pref", { key: "onlineLookup", value: String(on) }).catch(() => {});

const CHROME_VARS = ["bg", "surface", "raised", "line", "ui", "muted", "accent", "accentB", "glow"] as const;

/** Apply a theme as CSS custom properties on the app root. Instant: no reload. */
export function applyTheme(chrome: ChromePalette, page: PagePalette) {
  const s = document.documentElement.style;
  for (const k of CHROME_VARS) s.setProperty(`--${k}`, chrome[k]);
  s.setProperty("--page", page.page);
  s.setProperty("--ink", page.ink);
  s.setProperty("--muted-ink", page.mutedInk);
  s.setProperty("--selection", page.selection);
  document.documentElement.style.colorScheme = chrome.light ? "light" : "dark";
  // For CSS: the build rewrites light-dark() into a form that only follows color-scheme set in a
  // stylesheet, not this inline style, so components choose by this attribute instead.
  document.documentElement.dataset.scheme = chrome.light ? "light" : "dark";
  document.documentElement.dataset.theme = `${chrome.id}/${page.id}`;
}
