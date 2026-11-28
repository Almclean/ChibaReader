// Read aloud (#52): foliate's TTS splits each block into sentences (SSML with a <mark> per
// sentence); this speaks them one at a time through a SpeechEngine (the OS voices in the app, a
// fake in tests), highlights the current sentence, turns pages and chapters to follow it, and
// pauses and resumes on the same sentence. The visual reading position stays in sync because
// each sentence is scrolled into view as it is spoken.

export interface SpeechQueueCallbacks {
  onStart(index: number): void;
  onState?(paused: boolean): void;
}

export interface SpeechQueueState {
  index: number;
  paused: boolean;
  active: boolean;
}

export interface SpeechEngine {
  /** Speak and resolve when done (or when stopped). */
  speak(text: string, lang?: string): Promise<void>;
  /** Stop speaking now. */
  stop(): void;
  /** Speak an entire chapter queue natively; resolves when finished or stopped. */
  speakQueue?(texts: string[], lang: string | undefined, cb: SpeechQueueCallbacks): Promise<void>;
  /** Pause the active native queue without cancelling it. */
  pause?(): void;
  /** Resume the active native queue. */
  resume?(): void;
  /** Seek within the active native queue; returns true if handled natively. */
  seek?(delta: number): boolean;
  /** Read current native queue state (e.g. after returning from Lock Screen). */
  sync?(): Promise<SpeechQueueState | null>;
}

export interface Segment {
  mark: string | null;
  text: string;
}

const SSML = "http://www.w3.org/2001/10/synthesis";

/** Split foliate's SSML into the text between marks. */
export function segments(ssml: string): Segment[] {
  const doc = new DOMParser().parseFromString(ssml, "application/xml");
  const out: Segment[] = [];
  let current: Segment = { mark: null, text: "" };
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) current.text += child.nodeValue ?? "";
      else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element;
        if (el.localName === "mark" && (el.namespaceURI === SSML || !el.namespaceURI)) {
          if (current.text.trim()) out.push(current);
          current = { mark: el.getAttribute("name"), text: "" };
        } else walk(el);
      }
    }
  };
  walk(doc.documentElement);
  if (current.text.trim()) out.push(current);
  return out.map((s) => ({ ...s, text: s.text.replace(/\s+/g, " ").replaceAll("­", "").trim() }));
}

export type ReadAloudState = "stopped" | "playing" | "paused";
