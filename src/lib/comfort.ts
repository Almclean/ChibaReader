// Comfort and focus settings (M5): zero-chrome (#48), focus dimming and the reading ruler (#49),
// break reminders and the session timer (#51). Breaks are off by default.
import { invoke } from "@tauri-apps/api/core";

export interface Comfort {
  /** Seconds of stillness before the interface fades while reading; 0 = never. */
  hideChromeAfter: number;
  dim: boolean;
  ruler: boolean;
  /** 20-20-20 style reminder every N minutes of reading; 0 = off. */
  breakEvery: number;
  sessionTimer: boolean;
}

export const defaultComfort: Comfort = {
  hideChromeAfter: 3,
  dim: false,
  ruler: false,
  breakEvery: 0,
  sessionTimer: false,
};

export const hideOptions = [0, 2, 3, 5, 8];
export const breakOptions = [0, 20, 30, 45, 60];

export async function loadComfort(): Promise<Comfort> {
  try {
    const raw = await invoke<string | null>("get_pref", { key: "comfort" });
    const saved = raw ? JSON.parse(raw) : {};
    return {
      hideChromeAfter: hideOptions.includes(saved.hideChromeAfter)
        ? saved.hideChromeAfter
        : defaultComfort.hideChromeAfter,
      dim: saved.dim === true,
      ruler: saved.ruler === true,
      breakEvery: breakOptions.includes(saved.breakEvery) ? saved.breakEvery : 0,
      sessionTimer: saved.sessionTimer === true,
    };
  } catch {
    return { ...defaultComfort };
  }
}

export const saveComfort = (c: Comfort) => invoke("set_pref", { key: "comfort", value: JSON.stringify(c) });

/** Reading session bookkeeping for break reminders: time spent reading, with breaks of five
 *  minutes or more starting a new session. Pure, for tests. */
export interface Session {
  startedAt: number;
  lastActive: number;
  /** When the last reminder was shown (or the session start). */
  lastBreak: number;
}

const AWAY_MS = 5 * 60_000;

export const touchSession = (s: Session | null, now: number): Session =>
  !s || now - s.lastActive > AWAY_MS ? { startedAt: now, lastActive: now, lastBreak: now } : { ...s, lastActive: now };

/** A reminder is due at a page turn once `every` minutes of reading have passed since the last. */
export const breakDue = (s: Session | null, everyMinutes: number, now: number) =>
  !!s && everyMinutes > 0 && now - s.lastBreak >= everyMinutes * 60_000;

export const sessionMinutes = (s: Session | null, now: number) => (s ? Math.floor((now - s.startedAt) / 60_000) : 0);
