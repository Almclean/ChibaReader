// Page comfort check (#26). Body text should be clearly readable but not maximum glare:
// ink/page contrast inside the comfort band, and never a saturated (neon) ink colour.
// Pure functions: no DOM, no Tauri. Unit-tested in tests/unit/theme.test.ts.

export const COMFORT_MIN = 7;
export const COMFORT_MAX = 15;

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export const isHex = (s: unknown): s is string => typeof s === "string" && HEX.test(s);

/** #rgb or #rrggbb to [r, g, b] in 0..255. */
export const parseHex = (hex: string): [number, number, number] => {
  const h = hex.slice(1);
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
};

/** WCAG 2 relative luminance. */
export const luminance = (hex: string): number => {
  const [r, g, b] = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG 2 contrast ratio, 1..21. */
export const contrastRatio = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

export type ComfortVerdict = "too-low" | "comfortable" | "too-harsh";

export interface ComfortReport {
  ratio: number;
  verdict: ComfortVerdict;
  /** Ink is a saturated, mid-lightness colour: neon text tires the eyes (accents only). */
  saturatedInk: boolean;
  ok: boolean;
  message: string;
}

export const comfortCheck = (ink: string, page: string): ComfortReport => {
  const ratio = contrastRatio(ink, page);
  const verdict: ComfortVerdict = ratio < COMFORT_MIN ? "too-low" : ratio > COMFORT_MAX ? "too-harsh" : "comfortable";
  // Chroma (max − min channel), not HSL saturation: pale tinted inks such as Ion Amber's have
  // high HSL saturation but little colour; neon greens and magentas have a lot.
  const [r8, g8, b8] = parseHex(ink);
  const chroma = (Math.max(r8, g8, b8) - Math.min(r8, g8, b8)) / 255;
  const saturatedInk = chroma > 0.4;
  const ok = verdict === "comfortable" && !saturatedInk;
  const r = ratio.toFixed(1);
  const message = saturatedInk
    ? `Ink is a saturated colour (${r}:1). Keep neon for accents, not body text.`
    : verdict === "too-low"
      ? `Contrast ${r}:1 is below ${COMFORT_MIN}:1 and will be hard to read.`
      : verdict === "too-harsh"
        ? `Contrast ${r}:1 is above ${COMFORT_MAX}:1: glaring over long sessions.`
        : `Contrast ${r}:1, inside the ${COMFORT_MIN}–${COMFORT_MAX}:1 comfort band.`;
  return { ratio, verdict, saturatedInk, ok, message };
};
