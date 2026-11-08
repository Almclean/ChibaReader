// Annotation export round trip (#46): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileSafe, fromMarkdown, toMarkdown, toReadwiseCsv, type Annotation } from "../../src/lib/annotations.ts";

const base = { key: "abc123", note: null, chapter: "Loomings", createdAt: 1_700_000_000_000, updatedAt: 0 };
const anns: Annotation[] = [
  {
    ...base,
    id: "h2",
    kind: "highlight",
    cfi: "epubcfi(/6/4!/4/2,/1:0,/1:15)",
    color: 2,
    text: "Call me Ishmael.",
    note: 'The narrator, "probably".\nTwo lines.',
    fraction: 0.02,
  },
  {
    ...base,
    id: "b1",
    kind: "bookmark",
    cfi: "epubcfi(/6/4!/4/2/1:0)",
    color: 0,
    text: "Some years ago",
    fraction: 0.01,
  },
  {
    ...base,
    id: "h3",
    kind: "highlight",
    cfi: "epubcfi(/6/8!/4/10,/1:3,/1:40)",
    color: 0,
    text: "a damp, drizzly November\nin my soul",
    chapter: "The Carpet-Bag",
    fraction: 0.05,
  },
];
const book = { key: "abc123", title: "Moby-Dick; or, The Whale", author: "Herman Melville" };

test("Markdown export is Obsidian-friendly and in reading order", () => {
  const md = toMarkdown(book, anns, new Date("2026-11-08T00:00:00Z"));
  assert.ok(md.startsWith('---\ntitle: "Moby-Dick; or, The Whale"\nauthor: "Herman Melville"\n'));
  assert.ok(md.includes("exported: 2026-11-08T00:00:00.000Z"));
  assert.ok(md.indexOf("🔖 Bookmark: Some years ago") < md.indexOf("> Call me Ishmael."), "reading order");
  assert.ok(md.includes("> a damp, drizzly November\n> in my soul"));
  assert.ok(md.includes("## The Carpet-Bag"));
});

test("Markdown round-trips: ids, CFIs, colours, kinds, text and notes come back", () => {
  const back = fromMarkdown(toMarkdown(book, anns));
  assert.equal(back.key, "abc123");
  const byId = new Map(back.annotations.map((a) => [a.id, a]));
  for (const a of anns) {
    const b = byId.get(a.id)!;
    assert.equal(b.cfi, a.cfi);
    assert.equal(b.kind, a.kind);
    assert.equal(b.color, a.color);
    assert.equal(b.text, a.text);
    assert.equal(b.note, a.note);
    assert.equal(b.chapter, a.chapter);
  }
});

test("edits made in Obsidian survive the round trip", () => {
  const md = toMarkdown(book, anns).replace("The narrator", "Ishmael, the narrator");
  const h2 = fromMarkdown(md).annotations.find((a) => a.id === "h2")!;
  assert.ok(h2.note!.startsWith("Ishmael, the narrator"));
});

test("Readwise CSV escapes quotes, commas and newlines", () => {
  const out = toReadwiseCsv(new Map([["abc123", book]]), anns);
  const lines = out.split("\r\n");
  assert.equal(lines[0], "Highlight,Title,Author,URL,Note,Location,Date");
  assert.ok(out.includes('"Moby-Dick; or, The Whale"'), "a title with a comma is quoted");
  assert.ok(out.includes('"The narrator, ""probably"".\nTwo lines."'));
  assert.ok(!out.includes("Some years ago"), "bookmarks are not highlights");
  assert.ok(out.includes(",200,"), "location from the position in the book");
});

test("file names are safe", () => {
  assert.equal(fileSafe('Moby-Dick: "The Whale"?'), "Moby-Dick The Whale");
  assert.equal(fileSafe("///"), "notes");
});
