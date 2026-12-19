// Library view logic (#36): search, filters and sorting over the indexed books. Pure functions
// (no Tauri imports): unit-tested in tests/unit/library.test.ts and fast enough for 10k books.

export interface ShelfBook {
  key: string;
  path: string;
  title: string | null;
  author: string | null;
  series: string | null;
  seriesIndex: number | null;
  tags?: string | null;
  fraction: number;
  openedAt: number;
  addedAt: number;
  exists: boolean;
}

export type Filter = "all" | "reading" | "unread" | "finished" | "missing";
export type Sort = "recent" | "title" | "author" | "series" | "progress" | "added";

/** Reading this far counts as finished (the last pages are often notes and acknowledgements). */
export const FINISHED = 0.98;

export const filters: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "reading", label: "Reading" },
  { id: "unread", label: "Unread" },
  { id: "finished", label: "Finished" },
  { id: "missing", label: "Missing" },
];

export const sorts: { id: Sort; label: string }[] = [
  { id: "recent", label: "Recently read" },
  { id: "title", label: "Title" },
  { id: "author", label: "Author" },
  { id: "series", label: "Series" },
  { id: "progress", label: "Progress" },
  { id: "added", label: "Recently added" },
];

const fileName = (p: string) => (p.split(/[\\/]/).pop() ?? p).replace(/\.(epub|pdf)$/i, "");

export const isPdfPath = (p: string) => /\.pdf$/i.test(p);

export const displayTitle = (b: Pick<ShelfBook, "title" | "path">) => b.title?.trim() || fileName(b.path);

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** Leading articles do not count when sorting by title. */
const titleKey = (b: ShelfBook) => fold(displayTitle(b)).replace(/^(the|a|an)\s+/, "");

/** "Ursula K. Le Guin, X" sorts under the first author's surname. */
const authorKey = (b: ShelfBook) => {
  const first = (b.author ?? "").split(/,| & | and /)[0].trim();
  if (!first) return "￿";
  const parts = first.split(/\s+/);
  return fold(parts.length > 1 ? `${parts.at(-1)} ${parts.slice(0, -1).join(" ")}` : first);
};

export const matchesFilter = (b: ShelfBook, f: Filter): boolean => {
  switch (f) {
    case "all":
      return true;
    case "reading":
      return b.exists && b.openedAt > 0 && b.fraction < FINISHED;
    case "unread":
      return b.exists && b.openedAt === 0 && b.fraction === 0;
    case "finished":
      return b.fraction >= FINISHED;
    case "missing":
      return !b.exists;
  }
};

// Folding (NFKD + regexes) is the expensive part of searching and sorting, so each book's folded
// keys are cached. Books are replaced, not edited, when the library reloads; the source fields are
// still checked so a mutated object can never serve stale keys.
interface Keys {
  title: string | null;
  author: string | null;
  series: string | null;
  tags: string | null | undefined;
  path: string;
  titleKey?: string;
  authorKey?: string;
  seriesKey?: string;
  hay?: string;
}
const keyCache = new WeakMap<ShelfBook, Keys>();
const keysOf = (b: ShelfBook): Keys => {
  const k = keyCache.get(b);
  if (
    k &&
    k.title === b.title &&
    k.author === b.author &&
    k.series === b.series &&
    k.tags === b.tags &&
    k.path === b.path
  )
    return k;
  const fresh: Keys = { title: b.title, author: b.author, series: b.series, tags: b.tags, path: b.path };
  keyCache.set(b, fresh);
  return fresh;
};

// The same query is matched against every book, so its words are folded once, not per book.
let lastQuery: string | undefined;
let lastWords: string[] = [];
const queryWords = (query: string): string[] => {
  if (query !== lastQuery) {
    lastQuery = query;
    lastWords = fold(query).split(/\s+/).filter(Boolean);
  }
  return lastWords;
};

const matchesWords = (b: ShelfBook, words: string[]): boolean => {
  if (!words.length) return true;
  const k = keysOf(b);
  const hay = (k.hay ??= fold(`${displayTitle(b)} ${b.author ?? ""} ${b.series ?? ""} ${b.tags ?? ""}`));
  return words.every((w) => hay.includes(w));
};

/** Every word of the query must appear in the title, author, series or tags (accents ignored). */
export const matchesQuery = (b: ShelfBook, query: string): boolean => matchesWords(b, queryWords(query));

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A book with its cache entry, so comparisons don't look the keys up again. */
interface Entry {
  b: ShelfBook;
  k: Keys;
}
const tk = (e: Entry) => (e.k.titleKey ??= titleKey(e.b));
const ak = (e: Entry) => (e.k.authorKey ??= authorKey(e.b));
const sk = (e: Entry) => (e.k.seriesKey ??= e.b.series ? fold(e.b.series) : "￿");

const comparators: Record<Sort, (a: Entry, b: Entry) => number> = {
  recent: (a, b) => b.b.openedAt - a.b.openedAt || b.b.addedAt - a.b.addedAt || compare(tk(a), tk(b)),
  title: (a, b) => compare(tk(a), tk(b)),
  author: (a, b) => compare(ak(a), ak(b)) || compare(tk(a), tk(b)),
  series: (a, b) =>
    compare(sk(a), sk(b)) || (a.b.seriesIndex ?? Infinity) - (b.b.seriesIndex ?? Infinity) || compare(tk(a), tk(b)),
  progress: (a, b) => b.b.fraction - a.b.fraction || b.b.openedAt - a.b.openedAt,
  added: (a, b) => b.b.addedAt - a.b.addedAt || compare(tk(a), tk(b)),
};

/** Filters combine: status filter AND search query, then sort. */
export const shelve = <T extends ShelfBook>(books: T[], opts: { filter: Filter; query: string; sort: Sort }): T[] => {
  const words = queryWords(opts.query);
  return books
    .filter((b) => matchesFilter(b, opts.filter) && matchesWords(b, words))
    .map((b): Entry => ({ b, k: keysOf(b) }))
    .sort(comparators[opts.sort])
    .map((e) => e.b as T);
};

/** Counts per filter, for the chips. */
export const filterCounts = (books: ShelfBook[]): Record<Filter, number> => {
  const counts = Object.fromEntries(filters.map((f) => [f.id, 0])) as Record<Filter, number>;
  for (const b of books) for (const f of filters) if (matchesFilter(b, f.id)) counts[f.id]++;
  return counts;
};

/** The visible window of a virtualised grid: which rows to render for a scroll position. */
export const visibleRows = (opts: {
  count: number;
  columns: number;
  rowHeight: number;
  scrollTop: number;
  viewport: number;
  overscan?: number;
}) => {
  const { count, columns, rowHeight, scrollTop, viewport, overscan = 2 } = opts;
  const rows = Math.ceil(count / Math.max(1, columns));
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(rows - 1, Math.ceil((scrollTop + viewport) / rowHeight) + overscan);
  return { rows, first, last: Math.max(first - 1, last), height: rows * rowHeight };
};

export const CARD_W = 140;
export const GRID_ROW = 316;
export const LIST_ROW = 60;

/** Row height for the virtualised library, adding caption/row space as textZoom grows (clamped to 1..1.4). */
export const libraryRowHeight = ({
  view,
  cardW,
  textZoom = 1,
}: {
  view: "grid" | "list";
  cardW: number;
  textZoom?: number;
}): number => {
  const scale = Number.isFinite(textZoom) ? Math.min(1.4, Math.max(1, textZoom)) : 1;
  if (view === "list") return Math.round(LIST_ROW * scale);
  const coverDelta = (cardW - CARD_W) * 1.5;
  const extraCaption = Math.round((GRID_ROW - CARD_W * 1.5) * (scale - 1));
  return GRID_ROW + coverDelta + extraCaption;
};

/** Decides when scan progress should reload the library: when a folder has added books since the
 *  last reload (at most once per `interval` ms), and whenever a scan finishes (it may also have
 *  pruned or relabelled books). Several folders scan at once, each with its own counters, and a
 *  rescan restarts them, so what was seen is tracked per folder. */
export const scanRefresher = (interval = 500) => {
  const seen = new Map<number, number>();
  let last = -Infinity;
  return (p: { folderId: number; added: number; finished: boolean }, now: number): boolean => {
    if (p.finished) {
      seen.delete(p.folderId);
      last = now;
      return true;
    }
    const before = seen.get(p.folderId) ?? 0;
    // Fewer than before: the folder is being scanned again from the start.
    const base = p.added < before ? 0 : before;
    seen.set(p.folderId, base);
    if (p.added === base || now - last <= interval) return false;
    seen.set(p.folderId, p.added);
    last = now;
    return true;
  };
};

// Shelves (#36) --------------------------------------------------------------------------------

export interface ShelfRule {
  filter: Filter;
  query: string;
  /** Only books opened within this many days (smart "recently read" shelves). */
  openedWithinDays?: number;
}

export interface ShelfDef {
  id: number;
  name: string;
  /** JSON rule for smart shelves; null for manual collections. */
  rule: string | null;
  keys: string[];
}

export const parseRule = (json: string | null): ShelfRule | null => {
  if (!json) return null;
  try {
    const r = JSON.parse(json);
    const filter: Filter = filters.some((f) => f.id === r.filter) ? r.filter : "all";
    const days = Number(r.openedWithinDays);
    return {
      filter,
      query: typeof r.query === "string" ? r.query : "",
      ...(days > 0 ? { openedWithinDays: days } : {}),
    };
  } catch {
    return null;
  }
};

const DAY = 86_400_000;

/** Books on a shelf: a collection's members, or a smart shelf's rule evaluated now (live). */
export const onShelf = <T extends ShelfBook>(books: T[], shelf: ShelfDef, now = Date.now()): T[] => {
  const rule = parseRule(shelf.rule);
  if (!rule) {
    const keys = new Set(shelf.keys);
    return books.filter((b) => keys.has(b.key));
  }
  const words = queryWords(rule.query);
  return books.filter(
    (b) =>
      matchesFilter(b, rule.filter) &&
      matchesWords(b, words) &&
      (!rule.openedWithinDays || (b.openedAt > 0 && now - b.openedAt <= rule.openedWithinDays * DAY)),
  );
};

/** "Earthsea · 2" */
export const seriesLabel = (b: Pick<ShelfBook, "series" | "seriesIndex">) =>
  b.series ? `${b.series}${b.seriesIndex != null ? ` · ${Number(b.seriesIndex.toFixed(2))}` : ""}` : "";

/** Split a snippet into plain and matched parts, for highlighting query words safely
 *  (no HTML: the parts are rendered as text). */
export const highlight = (text: string, query: string): { text: string; match: boolean }[] => {
  const words = query
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter((w) => w.length > 1);
  if (!words.length) return [{ text, match: false }];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
  return text
    .split(re)
    .filter(Boolean)
    .map((part) => ({ text: part, match: words.some((w) => w.toLowerCase() === part.toLowerCase()) }));
};
