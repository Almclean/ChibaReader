// Read aloud with the system voices (#52), through the Web Speech API: WebView2 speaks with the
// Windows voices, WKWebView with the macOS ones. WebKitGTK usually has none, so on Linux the
// app speaks through speech-dispatcher instead (NativeSpeechEngine, #98). Neural voices are a Pro
// feature (PRD §6.1).
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { SpeechEngine, SpeechQueueCallbacks, SpeechQueueState } from "@chibareader/reader-core";

export interface SpeechPrefs {
  /** 0.5–2, 1 is the voice's normal speed. */
  rate: number;
  /** A voiceURI, or null for the system's choice for the book's language. */
  voice: string | null;
}

export const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const KEY = "chiba.speech";
const DEFAULTS: SpeechPrefs = { rate: 1, voice: null };

export function loadSpeechPrefs(): SpeechPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<SpeechPrefs>;
      return {
        rate: typeof p.rate === "number" && p.rate >= 0.5 && p.rate <= 2 ? p.rate : DEFAULTS.rate,
        voice: typeof p.voice === "string" ? p.voice : null,
      };
    }
  } catch {
    // Unreadable prefs: defaults.
  }
  return { ...DEFAULTS };
}

export function saveSpeechPrefs(prefs: SpeechPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Not saved; still used for this session.
  }
}

export const speechAvailable = (): boolean => typeof speechSynthesis !== "undefined";

/** The installed voices (they load asynchronously on some platforms). */
export async function listVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!speechAvailable()) return [];
  const now = speechSynthesis.getVoices();
  if (now.length) return now;
  return new Promise((resolve) => {
    const done = () => resolve(speechSynthesis.getVoices());
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

const primary = (lang: string | undefined) => (lang ?? "").toLowerCase().split(/[-_]/)[0];

/** What the voice list needs from a voice, Web Speech or native (#98). */
export interface Voice {
  voiceURI: string;
  name: string;
  lang: string;
  default: boolean;
  /** Native voice tier when known: 2 = Premium, 1 = Enhanced, 0 = Default. */
  quality?: number;
}

/** Voices for a language, highest quality and system default first. */
export function voicesFor<V extends Voice>(all: V[], lang: string | undefined): V[] {
  const want = primary(lang);
  const match = want ? all.filter((v) => primary(v.lang) === want) : all;
  return [...match].sort(
    (a, b) =>
      (b.quality ?? 0) - (a.quality ?? 0) || Number(b.default) - Number(a.default) || a.name.localeCompare(b.name),
  );
}

/** The chosen voice if it is installed, else the best one for the language. */
export function pickVoice<V extends Voice>(
  all: V[],
  lang: string | undefined,
  preferred: string | null,
): V | undefined {
  return all.find((v) => v.voiceURI === preferred) ?? voicesFor(all, lang)[0];
}

export class WebSpeechEngine implements SpeechEngine {
  // Held so the utterance isn't collected mid-sentence (Chromium then never fires "end").
  #current: SpeechSynthesisUtterance | null = null;
  #finish: (() => void) | null = null;

  prefs: SpeechPrefs;
  private voices: SpeechSynthesisVoice[];

  constructor(prefs: SpeechPrefs, voices: SpeechSynthesisVoice[]) {
    this.prefs = prefs;
    this.voices = voices;
  }

  speak(text: string, lang?: string): Promise<void> {
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      const voice = pickVoice(this.voices, lang, this.prefs.voice);
      if (voice) {
        u.voice = voice;
        u.lang = voice.lang;
      } else if (lang) u.lang = lang;
      u.rate = this.prefs.rate;
      const done = () => {
        if (this.#current === u) this.#current = null;
        this.#finish = null;
        resolve();
      };
      u.onend = done;
      u.onerror = done;
      this.#current = u;
      this.#finish = done;
      speechSynthesis.speak(u);
    });
  }

  stop(): void {
    const finish = this.#finish;
    speechSynthesis.cancel();
    // Not every engine reports a cancelled utterance; settle it here either way.
    finish?.();
  }
}

// Native speech (#98): AVSpeechSynthesizer on iOS/macOS, and speech-dispatcher on Linux.

/** Whether the system speech service is there (iOS/macOS AVSpeechSynthesizer or Linux speech-dispatcher). */
export const nativeSpeechAvailable = () => invoke<boolean>("tts_available").catch(() => false);

/** Whether the native backend handles a full chapter queue natively (iOS and macOS). */
export const nativeQueueSupported = () => invoke<boolean>("tts_queue_supported").catch(() => false);

export async function listNativeVoices(): Promise<Voice[]> {
  const voices = await invoke<{ id: string; name: string; lang: string; quality?: number; default?: boolean }[]>(
    "tts_voices",
  ).catch(() => []);
  return voices.map((v) => ({
    voiceURI: v.id,
    name: v.name,
    lang: v.lang,
    default: v.default ?? false,
    quality: v.quality ?? 0,
  }));
}

export function setNowPlaying(
  meta: { title: string; author: string; key?: string; playing: boolean; rate: number } | null,
): void {
  invoke("tts_now_playing", {
    title: meta?.title ?? null,
    author: meta?.author ?? null,
    key: meta?.key ?? null,
    playing: meta?.playing ?? false,
    rate: meta?.rate ?? 1,
  }).catch(() => {});
}

let nextQueueId = 1;

export class NativeSpeechEngine implements SpeechEngine {
  private _prefs: SpeechPrefs;
  private voices: Voice[];
  private queueMode: boolean;
  private activeLang?: string;
  private activeQueueId = 0;

  speakQueue?: SpeechEngine["speakQueue"];
  pause?: SpeechEngine["pause"];
  resume?: SpeechEngine["resume"];
  seek?: SpeechEngine["seek"];
  sync?: SpeechEngine["sync"];

  constructor(prefs: SpeechPrefs, voices: Voice[], queueMode = false) {
    this._prefs = prefs;
    this.voices = voices;
    this.queueMode = queueMode;
    if (queueMode) {
      this.speakQueue = (texts, lang, cb) => this.#speakQueueImpl(texts, lang, cb);
      this.pause = () => {
        invoke("tts_pause").catch(() => {});
      };
      this.resume = () => {
        invoke("tts_resume").catch(() => {});
      };
      this.seek = (delta) => {
        invoke("tts_seek", { delta }).catch(() => {});
        return true;
      };
      this.sync = () => this.#syncImpl();
    }
  }

  get prefs(): SpeechPrefs {
    return this._prefs;
  }

  set prefs(next: SpeechPrefs) {
    this._prefs = next;
    if (this.queueMode) {
      const voice = pickVoice(this.voices, this.activeLang, next.voice);
      invoke("tts_set_prefs", {
        lang: voice?.lang ?? this.activeLang ?? null,
        rate: next.rate,
        voice: voice?.voiceURI ?? null,
      }).catch(() => {});
    }
  }

  async speak(text: string, lang?: string): Promise<void> {
    const voice = pickVoice(this.voices, lang, this._prefs.voice);
    await invoke("tts_speak", {
      text,
      lang: voice?.lang ?? lang ?? null,
      rate: this._prefs.rate,
      voice: voice?.voiceURI ?? null,
    }).catch(() => {});
  }

  stop(): void {
    this.activeQueueId = 0;
    invoke("tts_stop").catch(() => {});
  }

  async #speakQueueImpl(texts: string[], lang: string | undefined, cb: SpeechQueueCallbacks): Promise<void> {
    const qid = nextQueueId++;
    this.activeQueueId = qid;
    this.activeLang = lang;
    const voice = pickVoice(this.voices, lang, this._prefs.voice);
    const unlisten = await listen<{ queueId: number; index: number; paused: boolean }>("tts-progress", (e) => {
      if (e.payload.queueId !== qid || this.activeQueueId !== qid) return;
      if (e.payload.index >= 0) cb.onStart(e.payload.index);
      cb.onState?.(e.payload.paused);
    });
    try {
      await invoke("tts_speak_queue", {
        queueId: qid,
        items: texts,
        lang: voice?.lang ?? lang ?? null,
        rate: this._prefs.rate,
        voice: voice?.voiceURI ?? null,
      }).catch(() => {});
    } finally {
      unlisten();
      if (this.activeQueueId === qid) this.activeQueueId = 0;
    }
  }

  async #syncImpl(): Promise<SpeechQueueState | null> {
    const st = await invoke<{ queueId: number; index: number; paused: boolean; active: boolean }>("tts_state").catch(
      () => null,
    );
    if (!st || !st.active || st.queueId !== this.activeQueueId) return null;
    return { index: st.index, paused: st.paused, active: st.active };
  }
}
