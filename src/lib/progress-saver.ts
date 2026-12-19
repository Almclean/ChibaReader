// Debounced/throttled reading position saver with safe flush semantics (#158).

export interface ProgressEntry {
  key: string;
  cfi: string;
  fraction: number;
}

export interface ProgressSaverOptions {
  persist: (entry: ProgressEntry) => Promise<unknown>;
  delayMs?: number;
  onSave?: (entry: ProgressEntry) => void;
  now?: () => number;
}

export interface ProgressSaver {
  schedule: (key: string, cfi: string, fraction: number) => void;
  markReady: (key: string) => void;
  flush: () => Promise<void>;
  clearReady: () => void;
  hasPendingOrInFlight: () => boolean;
}

export function createProgressSaver({
  persist,
  delayMs = 400,
  onSave,
  now = Date.now,
}: ProgressSaverOptions): ProgressSaver {
  let readyKey: string | null = null;
  let pending: ProgressEntry | null = null;
  let lastSaved: ProgressEntry | null = null;
  let activeEntry: ProgressEntry | null = null;
  let queuedFlush: ProgressEntry | null = null;
  let lastWriteAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;

  const same = (a: ProgressEntry | null, b: ProgressEntry): boolean =>
    a !== null && a.key === b.key && a.cfi === b.cfi && a.fraction === b.fraction;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const runLoop = (first: ProgressEntry): Promise<void> => {
    let next: ProgressEntry | null = first;
    let current: Promise<void> | null = null;
    current = (async () => {
      try {
        while (next) {
          const entry = next;
          next = null;
          activeEntry = entry;
          lastWriteAt = now();
          try {
            await persist(entry);
            lastSaved = entry;
            onSave?.(entry);
          } catch {
            // Leave lastSaved unchanged so a subsequent save can retry.
          } finally {
            activeEntry = null;
          }
          if (queuedFlush) {
            if (pending && pending.key === queuedFlush.key && pending.key === readyKey) {
              next = pending;
              pending = null;
              clearTimer();
            } else {
              next = queuedFlush;
            }
            queuedFlush = null;
          } else if (timer === undefined && pending && pending.key === readyKey) {
            next = pending;
            pending = null;
          }
        }
      } finally {
        if (inFlight === current) inFlight = null;
      }
    })();
    inFlight = current;
    return current;
  };

  const triggerWrite = () => {
    clearTimer();
    if (!pending || pending.key !== readyKey || inFlight) return;
    const entry = pending;
    pending = null;
    void runLoop(entry);
  };

  const schedule = (key: string, cfi: string, fraction: number) => {
    const entry: ProgressEntry = { key, cfi, fraction };
    if (pending) {
      if (same(pending, entry)) return;
    } else if (inFlight) {
      if (same(activeEntry, entry) || same(queuedFlush, entry)) return;
    } else if (same(lastSaved, entry)) {
      return;
    }
    pending = entry;
    if (readyKey !== key) return;
    if (timer === undefined && now() - lastWriteAt >= delayMs) {
      triggerWrite();
    } else {
      clearTimer();
      timer = setTimeout(triggerWrite, delayMs);
    }
  };

  const markReady = (key: string) => {
    readyKey = key;
    if (pending && pending.key === key && timer === undefined) {
      timer = setTimeout(triggerWrite, delayMs);
    }
  };

  const flush = (): Promise<void> => {
    clearTimer();
    if (pending && pending.key === readyKey) {
      const entry = pending;
      pending = null;
      if (inFlight) {
        queuedFlush = entry;
        return inFlight;
      }
      return runLoop(entry);
    }
    return inFlight ?? Promise.resolve();
  };

  const clearReady = () => {
    clearTimer();
    readyKey = null;
  };

  const hasPendingOrInFlight = (): boolean => Boolean((pending && readyKey === pending.key) || queuedFlush || inFlight);

  return { schedule, markReady, flush, clearReady, hasPendingOrInFlight };
}
