// Personal reading speed (#43). Each page turn is a sample: the characters on the page just
// read and how long it was open. Flips (< 2 s) and idle pages (> 3 min) are ignored, so pausing
// to make tea doesn't drag the estimate down. A smoothed characters-per-minute figure replaces
// foliate's default (1600 chars/min) once there are enough samples.

export interface Speed {
  /** Smoothed characters per minute. */
  cpm: number;
  samples: number;
}

/** foliate's time-left estimates assume this speed. */
export const DEFAULT_CPM = 1600;
/** Samples before the personal figure is trusted. */
export const MIN_SAMPLES = 12;
const MIN_SECONDS = 2;
const MAX_SECONDS = 180;
/** Characters per word, for showing words per minute. */
const CHARS_PER_WORD = 5.7;

export const initialSpeed: Speed = { cpm: DEFAULT_CPM, samples: 0 };

/** Fold one page-turn sample in. Returns the same object when the sample is ignored. */
export function addSample(speed: Speed, chars: number, seconds: number): Speed {
  if (!(chars >= 200) || seconds < MIN_SECONDS || seconds > MAX_SECONDS) return speed;
  const cpm = (chars / seconds) * 60;
  // Implausible readings (a page flipped back and forth, a mostly blank page).
  if (cpm < 200 || cpm > 6000) return speed;
  // Early samples move the estimate a lot; later ones settle it.
  const alpha = Math.max(0.08, 1 / (speed.samples + 1));
  return { cpm: speed.cpm + alpha * (cpm - speed.cpm), samples: speed.samples + 1 };
}

export const trusted = (speed: Speed) => speed.samples >= MIN_SAMPLES;

/** Minutes left at this reader's speed, from foliate's default-speed estimate. */
export const personalMinutes = (foliateMinutes: number, speed: Speed) =>
  Math.max(0, Math.round((foliateMinutes * DEFAULT_CPM) / (trusted(speed) ? speed.cpm : DEFAULT_CPM)));

export const wordsPerMinute = (speed: Speed) => Math.round(speed.cpm / CHARS_PER_WORD);

export const parseSpeed = (json: string | null | undefined): Speed => {
  try {
    const s = json ? JSON.parse(json) : null;
    return s && s.cpm > 0 && s.samples >= 0 ? { cpm: Number(s.cpm), samples: Number(s.samples) } : initialSpeed;
  } catch {
    return initialSpeed;
  }
};
