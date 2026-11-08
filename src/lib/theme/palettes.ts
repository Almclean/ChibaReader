// Theme engine tokens and launch palettes (#24, #25). A theme is a chrome palette (app UI: may
// glow) mixed with an independent page palette (reading surface: always comfort-checked).
// Pure data and functions: no DOM, no Tauri.
import { comfortCheck, isHex, parseHex } from "./contrast.ts";

export interface ChromePalette {
  id: string;
  name: string;
  light: boolean;
  bg: string;
  surface: string;
  raised: string;
  /** Hairlines and dividers (may be translucent). */
  line: string;
  ui: string;
  muted: string;
  accent: string;
  accentB: string;
  /** Glow colour for HUD and focus effects (usually the accent). */
  glow: string;
}

export interface PagePalette {
  id: string;
  name: string;
  light: boolean;
  page: string;
  ink: string;
  /** Secondary text on the page: captions, page furniture. */
  mutedInk: string;
  selection: string;
  /** Highlight colours for annotations (#42): yellow, green, blue, pink equivalents. */
  highlights: [string, string, string, string];
  custom?: boolean;
}

export interface ThemeChoice {
  chrome: string;
  page: string;
  /** Optional accent override for the chrome palette. */
  accent?: string;
}

/** A preset pairs a chrome palette with its matching page palette. */
export interface Preset {
  id: string;
  name: string;
  chrome: string;
  page: string;
}

// Highlight inks are drawn at 30% opacity over the page (foliate overlayer): bright on dark
// pages, mid-saturated on light ones.
const DARK_HIGHLIGHTS: PagePalette["highlights"] = ["#ffd54a", "#5fe08a", "#5cb8ff", "#ff7ab8"];
const LIGHT_HIGHLIGHTS: PagePalette["highlights"] = ["#f2c200", "#3cbf6a", "#3d8cff", "#ff5fa2"];

export const chromePalettes: ChromePalette[] = [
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
    glow: "#5ce1e6",
  },
  {
    id: "noir",
    name: "Neon Noir",
    light: false,
    bg: "#0a0a0f",
    surface: "#0f0f16",
    raised: "#17171f",
    line: "rgba(255,46,136,0.22)",
    ui: "#e2e0ea",
    muted: "#9a97a8",
    accent: "#00f0ff",
    accentB: "#ff2e88",
    glow: "#ff2e88",
  },
  {
    id: "synth-dusk",
    name: "Synth Dusk",
    light: false,
    bg: "#1a1027",
    surface: "#20142f",
    raised: "#2a1b3c",
    line: "rgba(255,106,162,0.18)",
    ui: "#ece2f2",
    muted: "#a898b6",
    accent: "#ffb347",
    accentB: "#ff6aa2",
    glow: "#ff6aa2",
  },
  {
    id: "ion-amber",
    name: "Ion Amber",
    light: false,
    bg: "#121212",
    surface: "#171717",
    raised: "#1f1f1f",
    line: "rgba(255,176,0,0.16)",
    ui: "#efe4cc",
    muted: "#a2998a",
    accent: "#ffb000",
    accentB: "#ff7a1a",
    glow: "#ffb000",
  },
  {
    id: "phosphor",
    name: "Phosphor",
    light: false,
    bg: "#050806",
    surface: "#0a0f0c",
    raised: "#101814",
    line: "rgba(57,255,136,0.16)",
    ui: "#d6e6dc",
    muted: "#88a092",
    accent: "#39ff88",
    accentB: "#b6ff5c",
    glow: "#39ff88",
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
    glow: "#0e7c83",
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
    glow: "#b4532a",
  },
  {
    id: "crystal",
    name: "Crystal",
    light: true,
    bg: "#e3e9f2",
    surface: "#eef2f7",
    raised: "#f8fafd",
    line: "rgba(36,48,71,0.12)",
    ui: "#1c2740",
    muted: "#5a6680",
    accent: "#2f6bff",
    accentB: "#7a4dff",
    glow: "#2f6bff",
  },
];

const dark = (p: Omit<PagePalette, "light" | "highlights" | "selection"> & { selection?: string }): PagePalette => ({
  light: false,
  selection: "rgba(255,255,255,0.18)",
  highlights: DARK_HIGHLIGHTS,
  ...p,
});
const light = (p: Omit<PagePalette, "light" | "highlights" | "selection"> & { selection?: string }): PagePalette => ({
  light: true,
  selection: "rgba(0,0,0,0.14)",
  highlights: LIGHT_HIGHLIGHTS,
  ...p,
});

export const pagePalettes: PagePalette[] = [
  dark({ id: "archivist", name: "Archivist", page: "#11162a", ink: "#e6dfcc", mutedInk: "#a7a291" }),
  dark({ id: "noir", name: "Neon Noir", page: "#16161d", ink: "#d8d4e4", mutedInk: "#9c98aa" }),
  dark({ id: "synth-dusk", name: "Synth Dusk", page: "#1f1628", ink: "#ecdccf", mutedInk: "#ab9c97" }),
  dark({ id: "ion-amber", name: "Ion Amber", page: "#151413", ink: "#efd9ab", mutedInk: "#a8977a" }),
  dark({ id: "phosphor", name: "Phosphor", page: "#0f1712", ink: "#d3e5d9", mutedInk: "#93a69a" }),
  light({ id: "vellum", name: "Vellum", page: "#fbf8f1", ink: "#2a2722", mutedInk: "#6c665c" }),
  light({ id: "paper", name: "Paper", page: "#f6f1e7", ink: "#2b2622", mutedInk: "#6d655c" }),
  light({ id: "crystal", name: "Crystal", page: "#f7f9fc", ink: "#243047", mutedInk: "#5e6a80" }),
  light({ id: "sepia", name: "Sepia", page: "#f1e5cc", ink: "#3d2f20", mutedInk: "#6e5a45" }),
  light({ id: "eink", name: "E-ink", page: "#ecebe6", ink: "#222222", mutedInk: "#666663" }),
];

export const presets: Preset[] = chromePalettes.map((c) => ({ id: c.id, name: c.name, chrome: c.id, page: c.id }));

export const defaultChoice: ThemeChoice = { chrome: "archivist", page: "archivist" };

export const chromeById = (id: string) => chromePalettes.find((c) => c.id === id) ?? chromePalettes[0];

/** Resolve a choice against built-in and custom page palettes; unknown ids fall back. */
export const resolveTheme = (choice: ThemeChoice, customPages: PagePalette[] = []) => {
  const base = chromeById(choice.chrome);
  const chrome: ChromePalette =
    choice.accent && isHex(choice.accent) ? { ...base, accent: choice.accent, glow: choice.accent } : base;
  const page =
    [...pagePalettes, ...customPages].find((p) => p.id === choice.page) ??
    pagePalettes.find((p) => p.id === base.id) ??
    pagePalettes[0];
  return { chrome, page };
};

/** Preferences saved by v0.1.0 stored a theme id string; read both shapes. */
export const parseChoice = (raw: unknown): ThemeChoice => {
  if (typeof raw === "string") return { chrome: raw, page: raw };
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (typeof r.chrome === "string" && typeof r.page === "string")
      return { chrome: r.chrome, page: r.page, ...(isHex(r.accent) ? { accent: r.accent } : {}) };
  }
  return defaultChoice;
};

/** Validate an imported or edited page palette. Returns errors; empty means usable. */
export const validatePagePalette = (raw: unknown): { palette?: PagePalette; errors: string[] } => {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object") return { errors: ["Not a theme object."] };
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 40) : "";
  if (!name) errors.push("Name is required.");
  for (const k of ["page", "ink"] as const) if (!isHex(r[k])) errors.push(`${k} must be a hex colour like #11162a.`);
  if (errors.length) return { errors };
  const page = r.page as string;
  const ink = r.ink as string;
  const comfort = comfortCheck(ink, page);
  if (!comfort.ok) errors.push(comfort.message);
  const lightPage = comfortCheck("#000000", page).ratio > comfortCheck("#ffffff", page).ratio;
  const base = lightPage ? pagePalettes.find((p) => p.id === "vellum")! : pagePalettes[0];
  const palette: PagePalette = {
    ...base,
    id: typeof r.id === "string" && /^custom-[\w-]{1,40}$/.test(r.id) ? r.id : `custom-${slug(name)}`,
    name,
    light: lightPage,
    page,
    ink,
    mutedInk: isHex(r.mutedInk) ? r.mutedInk : mix(ink, page, 0.35),
    custom: true,
  };
  return { palette, errors };
};

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32) || "theme";

/** Blend two hex colours: t = 0 gives a, 1 gives b. */
export const mix = (a: string, b: string, t: number): string => {
  const pa = parseHex(a);
  const pb = parseHex(b);
  return (
    "#" +
    pa
      .map((v, i) =>
        Math.round(v + (pb[i] - v) * t)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
};
