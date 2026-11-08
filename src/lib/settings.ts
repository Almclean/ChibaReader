// Reading settings and themes (#18, MVP slice of #24/#25). Settings are global defaults that
// each book can override; the theme is global. Persisted through the Rust store (#16).
import { invoke } from "@tauri-apps/api/core";

export interface Theme {
  id: string;
  name: string;
  light: boolean;
  /** Chrome (app UI) palette: may glow. */
  bg: string;
  surface: string;
  raised: string;
  line: string;
  ui: string;
  muted: string;
  accent: string;
  accentB: string;
  /** Page palette: calm, contrast inside the 7–15:1 comfort band. */
  page: string;
  ink: string;
}

export const themes: Theme[] = [
  {
    id: "archivist",
    name: "Archivist",
    light: false,
    bg: "#0b1020",
    surface: "#0e1426",
    raised: "#151c34",
    line: "rgba(92,225,230,0.14)",
    ui: "#d6dae6",
    muted: "#8f97ad",
    accent: "#5ce1e6",
    accentB: "#c9a227",
    page: "#11162a",
    ink: "#e6dfcc",
  },
  {
    id: "noir",
    name: "Neon Noir",
    light: false,
    bg: "#08080c",
    surface: "#0f0f16",
    raised: "#17171f",
    line: "rgba(255,46,136,0.22)",
    ui: "#e2e0ea",
    muted: "#9a97a8",
    accent: "#00f0ff",
    accentB: "#ff2e88",
    page: "#15151c",
    ink: "#dcdae6",
  },
  {
    id: "vellum",
    name: "Vellum",
    light: true,
    bg: "#e9e4d8",
    surface: "#f3efe5",
    raised: "#fbf9f3",
    line: "rgba(17,22,42,0.12)",
    ui: "#1b2236",
    muted: "#5b6172",
    accent: "#0e7c83",
    accentB: "#9a7412",
    page: "#fbf8f1",
    ink: "#2a2722",
  },
  {
    id: "paper",
    name: "Paper",
    light: true,
    bg: "#e7e3dc",
    surface: "#f1eee8",
    raised: "#faf8f4",
    line: "rgba(43,38,34,0.12)",
    ui: "#2b2622",
    muted: "#6a625a",
    accent: "#b4532a",
    accentB: "#2b2622",
    page: "#f6f1e7",
    ink: "#2b2622",
  },
];

export const themeById = (id: string) => themes.find((t) => t.id === id) ?? themes[0];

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

export async function loadPrefs(): Promise<{ themeId: string; settings: ReadingSettings }> {
  const [theme, reading] = await Promise.all([
    invoke<string | null>("get_pref", { key: "theme" }),
    invoke<string | null>("get_pref", { key: "reading" }),
  ]);
  return { themeId: theme ? JSON.parse(theme) : "archivist", settings: parse(reading, defaultSettings) };
}

/** Per-book settings layered over the global defaults. */
export const settingsForBook = (defaults: ReadingSettings, saved: string | null | undefined) => parse(saved, defaults);

export const saveTheme = (id: string) => invoke("set_pref", { key: "theme", value: JSON.stringify(id) });

/** Save settings as the new defaults and for the open book. */
export async function saveSettings(settings: ReadingSettings, bookKey?: string) {
  const value = JSON.stringify(settings);
  await invoke("set_pref", { key: "reading", value });
  if (bookKey) await invoke("save_book_settings", { key: bookKey, settings: value });
}

/** Apply the chrome palette as CSS custom properties on the app root. */
export function applyTheme(theme: Theme) {
  const s = document.documentElement.style;
  for (const k of ["bg", "surface", "raised", "line", "ui", "muted", "accent", "accentB", "page", "ink"] as const)
    s.setProperty(`--${k}`, theme[k]);
  document.documentElement.style.colorScheme = theme.light ? "light" : "dark";
}
