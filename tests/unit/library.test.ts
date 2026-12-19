// Library search, filters, sorting and grid virtualisation (#35, #36): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  displayTitle,
  filterCounts,
  highlight,
  libraryRowHeight,
  onShelf,
  parseRule,
  scanRefresher,
  seriesLabel,
  shelve,
  visibleRows,
  type ShelfBook,
} from "../../src/lib/library.ts";

const book = (over: Partial<ShelfBook>): ShelfBook => ({
  key: Math.random().toString(16).slice(2),
  path: "C:/books/x.epub",
  title: "Untitled",
  author: null,
  series: null,
  seriesIndex: null,
  fraction: 0,
  openedAt: 0,
  addedAt: 1,
  exists: true,
  ...over,
});

const books = [
  book({ title: "The Left Hand of Darkness", author: "Ursula K. Le Guin", openedAt: 50, fraction: 0.4, addedAt: 3 }),
  book({ title: "A Wizard of Earthsea", author: "Ursula K. Le Guin", series: "Earthsea", seriesIndex: 1 }),
  book({ title: "The Tombs of Atuan", author: "Ursula K. Le Guin", series: "Earthsea", seriesIndex: 2, addedAt: 9 }),
  book({ title: "Neuromancer", author: "William Gibson", openedAt: 90, fraction: 1 }),
  book({ title: "Élan vital", author: "Zoë Ångström", exists: false, openedAt: 10, fraction: 0.2 }),
  book({ title: null, path: "D:/inbox/Untitled Draft.epub", author: null }),
  book({ title: "Zero to One", author: "Thiel, Peter & Masters, Blake", tags: "Business, Startups" }),
];
const titles = (bs: ShelfBook[]) => bs.map(displayTitle);

test("search matches every word across title, author and series, ignoring accents", () => {
  assert.deepEqual(titles(shelve(books, { filter: "all", query: "le guin earthsea", sort: "title" })), [
    "The Tombs of Atuan",
    "A Wizard of Earthsea",
  ]);
  assert.deepEqual(titles(shelve(books, { filter: "all", query: "angstrom elan", sort: "title" })), ["Élan vital"]);
});

test("search covers Calibre tags", () => {
  assert.deepEqual(titles(shelve(books, { filter: "all", query: "startups", sort: "title" })), ["Zero to One"]);
});

test("filters combine with search", () => {
  assert.deepEqual(titles(shelve(books, { filter: "reading", query: "guin", sort: "recent" })), [
    "The Left Hand of Darkness",
  ]);
  assert.deepEqual(titles(shelve(books, { filter: "finished", query: "", sort: "recent" })), ["Neuromancer"]);
  assert.deepEqual(titles(shelve(books, { filter: "missing", query: "", sort: "recent" })), ["Élan vital"]);
  const counts = filterCounts(books);
  assert.deepEqual(counts, { all: 7, reading: 1, unread: 4, finished: 1, missing: 1 });
});

test("sorting: titles skip articles, authors by surname, series in order", () => {
  assert.deepEqual(titles(shelve(books, { filter: "all", query: "", sort: "title" })).slice(0, 3), [
    "Élan vital",
    "The Left Hand of Darkness",
    "Neuromancer",
  ]);
  const byAuthor = shelve(books, { filter: "all", query: "", sort: "author" }).map((b) => b.author);
  assert.deepEqual(byAuthor.slice(0, 3), ["Zoë Ångström", "William Gibson", "Ursula K. Le Guin"]);
  // Surname-first names (Kindle conversions) sort as written: Thiel after Le Guin (Guin).
  assert.equal(byAuthor.indexOf("Thiel, Peter & Masters, Blake"), byAuthor.length - 2);
  assert.equal(byAuthor.at(-1), null, "books without an author sort last");
  assert.deepEqual(titles(shelve(books, { filter: "all", query: "", sort: "series" })).slice(0, 2), [
    "A Wizard of Earthsea",
    "The Tombs of Atuan",
  ]);
  assert.equal(titles(shelve(books, { filter: "all", query: "", sort: "recent" }))[0], "Neuromancer");
});

test("books without a title show their file name", () => {
  assert.equal(displayTitle(books[5]), "Untitled Draft");
});

test("the virtualised grid renders only rows near the viewport", () => {
  const v = visibleRows({ count: 10_000, columns: 8, rowHeight: 300, scrollTop: 30_000, viewport: 900 });
  assert.equal(v.rows, 1250);
  assert.equal(v.height, 375_000);
  assert.deepEqual([v.first, v.last], [98, 105]);
  const empty = visibleRows({ count: 0, columns: 8, rowHeight: 300, scrollTop: 0, viewport: 900 });
  assert.equal(empty.rows, 0);
  assert.ok(empty.last < empty.first, "nothing to render");
});

test("collections hold chosen books; smart shelves evaluate their rule live", () => {
  const now = 100 * 86_400_000;
  const recent = book({ title: "Fresh", openedAt: now - 2 * 86_400_000, fraction: 0.5 });
  const stale = book({ title: "Stale", openedAt: now - 40 * 86_400_000, fraction: 0.5 });
  const all = [...books, recent, stale];
  const collection = { id: 1, name: "Earthsea", rule: null, keys: [books[1].key, books[2].key] };
  assert.deepEqual(titles(onShelf(all, collection)).sort(), ["A Wizard of Earthsea", "The Tombs of Atuan"]);
  const smart = {
    id: 2,
    name: "Unfinished, last 30 days",
    rule: JSON.stringify({ filter: "reading", query: "", openedWithinDays: 30 }),
    keys: [],
  };
  assert.deepEqual(titles(onShelf(all, smart, now)), ["Fresh"]);
  // Live: finishing a book moves it off the shelf with no edit to the shelf.
  recent.fraction = 1;
  assert.deepEqual(titles(onShelf(all, smart, now)), []);
});

test("bad shelf rules fall back safely", () => {
  assert.equal(parseRule(null), null);
  assert.equal(parseRule("{not json"), null);
  assert.deepEqual(parseRule(JSON.stringify({ filter: "nope", query: 5 })), { filter: "all", query: "" });
});

test("series labels", () => {
  assert.equal(seriesLabel({ series: "Earthsea", seriesIndex: 2 }), "Earthsea · 2");
  assert.equal(seriesLabel({ series: "Culture", seriesIndex: 1.5 }), "Culture · 1.5");
  assert.equal(seriesLabel({ series: null, seriesIndex: null }), "");
});

test("snippet highlighting marks query words as text, never HTML", () => {
  const parts = highlight("The <b>white</b> Whale & the sea", "whale SEA");
  assert.deepEqual(
    parts.filter((p) => p.match).map((p) => p.text),
    ["Whale", "sea"],
  );
  assert.equal(parts.map((p) => p.text).join(""), "The <b>white</b> Whale & the sea");
  assert.deepEqual(highlight("plain", ""), [{ text: "plain", match: false }]);
});

// The previous, uncached implementation: the cached one must sort and match identically.
const naive = (() => {
  const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const titleKey = (b: ShelfBook) => fold(displayTitle(b)).replace(/^(the|a|an)\s+/, "");
  const authorKey = (b: ShelfBook) => {
    const first = (b.author ?? "").split(/,| & | and /)[0].trim();
    if (!first) return "￿";
    const parts = first.split(/\s+/);
    return fold(parts.length > 1 ? `${parts.at(-1)} ${parts.slice(0, -1).join(" ")}` : first);
  };
  const matches = (b: ShelfBook, query: string) => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    const hay = fold(`${displayTitle(b)} ${b.author ?? ""} ${b.series ?? ""} ${b.tags ?? ""}`);
    return words.every((w) => hay.includes(w));
  };
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const sorts: Record<string, (a: ShelfBook, b: ShelfBook) => number> = {
    recent: (a, b) => b.openedAt - a.openedAt || b.addedAt - a.addedAt || compare(titleKey(a), titleKey(b)),
    title: (a, b) => compare(titleKey(a), titleKey(b)),
    author: (a, b) => compare(authorKey(a), authorKey(b)) || compare(titleKey(a), titleKey(b)),
    series: (a, b) =>
      compare(a.series ? fold(a.series) : "￿", b.series ? fold(b.series) : "￿") ||
      (a.seriesIndex ?? Infinity) - (b.seriesIndex ?? Infinity) ||
      compare(titleKey(a), titleKey(b)),
    progress: (a, b) => b.fraction - a.fraction || b.openedAt - a.openedAt,
    added: (a, b) => b.addedAt - a.addedAt || compare(titleKey(a), titleKey(b)),
  };
  return { matches, sorts };
})();

test("cached sort keys and search give the same results as computing them every time", () => {
  const mixed = [
    ...books,
    book({ title: "an Ending", author: "Ōe Kenzaburō", series: "Ōmen", seriesIndex: 3, openedAt: 50, addedAt: 3 }),
    book({ title: "The Ending", author: "Kenzaburo Oe", series: "omen", seriesIndex: 3, openedAt: 50, addedAt: 3 }),
    book({ title: "  ", path: "E:/x/Ångel.epub", author: "Single", fraction: 0.4, openedAt: 50 }),
    book({ title: "Ça", author: "A & B", series: "Earthsea", seriesIndex: null, tags: "Café, Noir" }),
    book({ title: "Zero to One", author: "Thiel, Peter & Masters, Blake", fraction: 0.98, openedAt: 7 }),
  ];
  for (const sort of ["recent", "title", "author", "series", "progress", "added"] as const) {
    for (const query of ["", "cafe", "ending OE", "earthsea", "zz"]) {
      const expected = mixed.filter((b) => naive.matches(b, query)).sort(naive.sorts[sort]);
      // Twice: the second run is served from the cache.
      for (let i = 0; i < 2; i++) assert.deepEqual(shelve(mixed, { filter: "all", query, sort }), expected);
    }
  }
});

test("an edited book is never matched or sorted with stale cached keys", () => {
  const b = book({ title: "Old Name", author: "Someone" });
  const other = book({ title: "Middle" });
  assert.deepEqual(shelve([b, other], { filter: "all", query: "old", sort: "title" }), [b]);
  b.title = "Zebra";
  assert.deepEqual(shelve([b, other], { filter: "all", query: "old", sort: "title" }), []);
  assert.deepEqual(titles(shelve([b, other], { filter: "all", query: "", sort: "title" })), ["Middle", "Zebra"]);
});

test("scan progress reloads the library only when books were added, throttled, and when a scan ends", () => {
  const needs = scanRefresher(500);
  const p = (folderId: number, added: number, finished = false) => ({ folderId, added, finished });
  // An unchanged rescan adds nothing: no reloads until it finishes.
  assert.equal(needs(p(1, 0), 0), false);
  assert.equal(needs(p(1, 0), 1000), false);
  assert.equal(needs(p(1, 0, true), 1200), true);
  // New books: reload, but at most once per interval.
  assert.equal(needs(p(1, 2), 2000), true);
  assert.equal(needs(p(1, 3), 2200), false, "throttled");
  assert.equal(needs(p(1, 3), 2600), true, "growth missed while throttled is caught up");
  assert.equal(needs(p(1, 3), 3200), false, "nothing new since");
  // Another folder scanning at the same time has its own counter.
  assert.equal(needs(p(2, 1), 3800), true);
  assert.equal(needs(p(1, 3), 4400), false);
  // A rescan restarts the folder's counters: its first additions still count.
  assert.equal(needs(p(1, 1), 5000), true);
  assert.equal(needs(p(1, 1, true), 5100), true);
  assert.equal(needs(p(1, 1), 6000), true, "after finishing, a new scan starts from zero");
});

test("libraryRowHeight preserves exact defaults at textZoom=1", () => {
  assert.equal(libraryRowHeight({ view: "grid", cardW: 140 }), 316);
  assert.equal(libraryRowHeight({ view: "grid", cardW: 140, textZoom: 1 }), 316);
  assert.equal(libraryRowHeight({ view: "grid", cardW: 180, textZoom: 1 }), 376);
  assert.equal(libraryRowHeight({ view: "list", cardW: 140 }), 60);
  assert.equal(libraryRowHeight({ view: "list", cardW: 180, textZoom: 1 }), 60);
});

test("libraryRowHeight grows monotonically for larger text zoom", () => {
  const g1 = libraryRowHeight({ view: "grid", cardW: 140, textZoom: 1 });
  const g12 = libraryRowHeight({ view: "grid", cardW: 140, textZoom: 1.2 });
  const g14 = libraryRowHeight({ view: "grid", cardW: 140, textZoom: 1.4 });
  assert.ok(g1 < g12 && g12 < g14, `expected ${g1} < ${g12} < ${g14}`);
  assert.equal(g14 - g1, 42);

  const l1 = libraryRowHeight({ view: "list", cardW: 140, textZoom: 1 });
  const l12 = libraryRowHeight({ view: "list", cardW: 140, textZoom: 1.2 });
  const l14 = libraryRowHeight({ view: "list", cardW: 140, textZoom: 1.4 });
  assert.ok(l1 < l12 && l12 < l14, `expected ${l1} < ${l12} < ${l14}`);
  assert.equal(l14, 84);
});

test("libraryRowHeight clamps out-of-range and non-finite textZoom values", () => {
  assert.equal(libraryRowHeight({ view: "grid", cardW: 140, textZoom: 0.5 }), 316);
  assert.equal(libraryRowHeight({ view: "grid", cardW: 140, textZoom: 2.5 }), 358);
  assert.equal(libraryRowHeight({ view: "grid", cardW: 140, textZoom: Number.NaN }), 316);
  assert.equal(libraryRowHeight({ view: "grid", cardW: 140, textZoom: Number.POSITIVE_INFINITY }), 316);
  assert.equal(libraryRowHeight({ view: "list", cardW: 140, textZoom: 0.5 }), 60);
  assert.equal(libraryRowHeight({ view: "list", cardW: 140, textZoom: 2.5 }), 84);
  assert.equal(libraryRowHeight({ view: "list", cardW: 140, textZoom: Number.NaN }), 60);
});
