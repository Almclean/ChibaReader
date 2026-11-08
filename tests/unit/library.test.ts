// Library search, filters, sorting and grid virtualisation (#35, #36): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  displayTitle,
  filterCounts,
  highlight,
  onShelf,
  parseRule,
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
