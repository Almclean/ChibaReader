// Warmth filter (#50): pull the page and its ink toward amber to cut blue light, without ever
// leaving the comfort band (#26). Pure, unit-tested over every palette at every strength.
import { comfortCheck, parseHex } from "./contrast.ts";
import { mix, type PagePalette } from "./palettes.ts";

/** Amber targets: dark pages warm toward deep amber, light pages toward warm paper. */
const DARK = { page: "#2a1a08", ink: "#ffd2a0" };
const LIGHT = { page: "#ffe0b0", ink: "#4a2a0c" };

const warmAt = (p: PagePalette, t: number): PagePalette => {
  const target = p.light ? LIGHT : DARK;
  return {
    ...p,
    page: mix(p.page, target.page, t * (p.light ? 0.55 : 0.45)),
    ink: mix(p.ink, target.ink, t * (p.light ? 0.3 : 0.35)),
    mutedInk: mix(p.mutedInk, target.ink, t * 0.25),
  };
};

/**
 * A page palette warmed by `amount` (0 = unchanged, 1 = warmest). If full strength would break
 * the comfort check, the strongest strength that keeps it is used instead.
 */
export function warm(p: PagePalette, amount: number): PagePalette {
  const a = Math.min(1, Math.max(0, amount));
  if (a === 0) return p;
  const ok = (t: number) => comfortCheck(warmAt(p, t).ink, warmAt(p, t).page).ok;
  if (ok(a)) return warmAt(p, a);
  // Largest strength in [0, a] that keeps the comfort check (bisection).
  let lo = 0;
  let hi = a;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return warmAt(p, lo);
}

/** Blue share of a colour, for tests. */
export const blueness = (hex: string) => {
  const [r, g, b] = parseHex(hex);
  return b / Math.max(1, r + g + b);
};
