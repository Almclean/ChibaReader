// Signature effects (#28): film grain and a faint grid on chrome surfaces, accent edge glow on
// hover, and the "retrieve from archive" open animation. All CSS, driven by data attributes on
// <html> (see effects.css); never applied inside the reading page. Persisted as a preference.
import { invoke } from "@tauri-apps/api/core";

export type Motion = "full" | "subtle" | "off";

export interface Effects {
  motion: Motion;
  grain: boolean;
  grid: boolean;
  glow: boolean;
  /** Mica backdrop behind the interface (Windows 11 only, #29). */
  mica: boolean;
  /** Glow tinted by the open book's cover (#31). */
  tint: boolean;
}

export const defaultEffects: Effects = {
  motion: "full",
  grain: true,
  grid: false,
  glow: true,
  mica: false,
  tint: true,
};

export const prefersReducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The motion level actually used: the OS's reduced-motion setting always wins. */
export const effectiveMotion = (e: Effects): Motion => (prefersReducedMotion() ? "off" : e.motion);

export function applyEffects(e: Effects) {
  const d = document.documentElement.dataset;
  d.motion = effectiveMotion(e);
  d.grain = e.grain ? "on" : "off";
  d.grid = e.grid ? "on" : "off";
  d.glow = e.glow ? "on" : "off";
}

export async function loadEffects(): Promise<Effects> {
  const raw = await invoke<string | null>("get_pref", { key: "effects" });
  try {
    const saved = raw ? JSON.parse(raw) : {};
    const motion: Motion = ["full", "subtle", "off"].includes(saved.motion) ? saved.motion : defaultEffects.motion;
    const flag = (k: "grain" | "grid" | "glow" | "mica" | "tint") =>
      typeof saved[k] === "boolean" ? saved[k] : defaultEffects[k];
    return {
      motion,
      grain: flag("grain"),
      grid: flag("grid"),
      glow: flag("glow"),
      mica: flag("mica"),
      tint: flag("tint"),
    };
  } catch {
    return { ...defaultEffects };
  }
}

export const saveEffects = (e: Effects) => invoke("set_pref", { key: "effects", value: JSON.stringify(e) });

export const backdropSupported = () => invoke<boolean>("backdrop_supported").catch(() => false);

/** Match the window's title bar to the theme and apply or remove Mica. The translucent styles
 *  switch on only if the backdrop is really active, so the desktop never shows through. */
export async function applyBackdrop(mica: boolean, dark: boolean | null) {
  const active = await invoke<boolean>("set_backdrop", { mica, dark }).catch(() => false);
  if (active) document.documentElement.dataset.backdrop = "mica";
  else delete document.documentElement.dataset.backdrop;
  return active;
}

/** Tint the glow around the page from a book's cover (#31), or clear it (key null / tint off). */
export async function applyTint(key: string | null, on: boolean) {
  const root = document.documentElement;
  const color = key && on ? await invoke<string | null>("cover_tint", { key }).catch(() => null) : null;
  if (color) {
    root.style.setProperty("--tint", color);
    root.dataset.tint = "on";
  } else {
    root.style.removeProperty("--tint");
    delete root.dataset.tint;
  }
}
