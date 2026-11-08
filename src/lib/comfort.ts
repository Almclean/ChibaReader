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
  /** Warmth filter on the page, 0-100 (#50). */
  warmth: number;
  /** Switch themes by time of day (#50). */
  schedule: Schedule;
}

export interface Schedule {
  /** off, follow the system's light/dark setting, or switch at set times. */
  mode: "off" | "system" | "times";
  /** Preset ids for day and night. */
  day: string;
  night: string;
  /** "HH:MM" local times. */
  dayFrom: string;
  nightFrom: string;
}

export const defaultSchedule: Schedule = {
  mode: "off",
  day: "vellum",
  night: "archivist",
  dayFrom: "07:00",
  nightFrom: "20:00",
};

export const defaultComfort: Comfort = {
  hideChromeAfter: 3,
  dim: false,
  ruler: false,
  breakEvery: 0,
  sessionTimer: false,
  warmth: 0,
  schedule: defaultSchedule,
};

export const hideOptions = [0, 2, 3, 5, 8];
export const breakOptions = [0, 20, 30, 45, 60];

export async function loadComfort(): Promise<Comfort> {
  try {
    const raw = await invoke<string | null>("get_pref", { key: "comfort" });
    const saved = raw ? JSON.parse(raw) : {};
    const firstRun = !raw && !(await invoke<string | null>("get_pref", { key: "theme" }));
    return {
      hideChromeAfter: hideOptions.includes(saved.hideChromeAfter)
        ? saved.hideChromeAfter
        : defaultComfort.hideChromeAfter,
      dim: saved.dim === true,
      ruler: saved.ruler === true,
      breakEvery: breakOptions.includes(saved.breakEvery) ? saved.breakEvery : 0,
      sessionTimer: saved.sessionTimer === true,
      warmth: Number.isFinite(saved.warmth) ? Math.min(100, Math.max(0, saved.warmth)) : 0,
      schedule: firstRun ? { ...defaultSchedule, mode: "system" } : parseSchedule(saved.schedule),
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

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseSchedule(raw: unknown): Schedule {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);
  return {
    mode: r.mode === "system" || r.mode === "times" ? r.mode : "off",
    day: str(r.day, defaultSchedule.day),
    night: str(r.night, defaultSchedule.night),
    dayFrom: typeof r.dayFrom === "string" && TIME.test(r.dayFrom) ? r.dayFrom : defaultSchedule.dayFrom,
    nightFrom: typeof r.nightFrom === "string" && TIME.test(r.nightFrom) ? r.nightFrom : defaultSchedule.nightFrom,
  };
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Which scheduled theme applies now, or null when the schedule is off. */
export function scheduledPeriod(s: Schedule, now: Date, systemDark: boolean): "day" | "night" | null {
  if (s.mode === "off") return null;
  if (s.mode === "system") return systemDark ? "night" : "day";
  const t = now.getHours() * 60 + now.getMinutes();
  const day = minutes(s.dayFrom);
  const night = minutes(s.nightFrom);
  // Day runs from dayFrom to nightFrom, wrapping past midnight if needed.
  const isDay = day <= night ? t >= day && t < night : t >= day || t < night;
  return isDay ? "day" : "night";
}
