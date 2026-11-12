// Unit tests for the markup side of the hyphenation fallback (#20): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hyphenateMarkup,
  hyphenateSection,
  markupLanguage,
  patternKey,
  SOFT_HYPHEN,
} from "../../packages/reader-core/src/hyphenation.ts";

// Marks every word it is given, so tests can see exactly what was treated as text.
const mark = (w: string) => `[${w}]`;

test("hyphenates only text, leaving tags and attributes byte-identical", () => {
  const src = `<p class="calibre1" title="extraordinary attribute">extraordinary words</p>`;
  assert.equal(
    hyphenateMarkup(src, mark),
    `<p class="calibre1" title="extraordinary attribute">[extraordinary] words</p>`,
  );
});

test("leaves short words, entities and numbers alone", () => {
  const src = `<p>tiny &amp; &mdash; &#8212; 1234567 wonderful</p>`;
  assert.equal(hyphenateMarkup(src, mark), `<p>tiny &amp; &mdash; &#8212; 1234567 [wonderful]</p>`);
});

test("skips head, code, pre, script, style, svg and math, including namespaced tags", () => {
  const src = [
    `<html><head><title>Remarkable</title><style>.remarkable{}</style></head><body>`,
    `<p>remarkable <code>remarkable</code> <pre>remarkable <b>remarkable</b></pre></p>`,
    `<svg:svg><svg:text>remarkable</svg:text></svg:svg><m:math><m:mi>remarkable</m:mi></m:math>`,
    `<script>remarkable</script><p>remarkable</p></body></html>`,
  ].join("");
  const out = hyphenateMarkup(src, mark);
  assert.equal(out.match(/\[remarkable\]/g)?.length, 2, out);
  assert.ok(out.startsWith(`<html><head><title>Remarkable</title>`));
});

test("self-closing skip elements do not swallow the rest of the document", () => {
  const src = `<p>and<code/>remarkable<svg/>wonderful</p>`;
  assert.equal(hyphenateMarkup(src, mark), `<p>and<code/>[remarkable]<svg/>[wonderful]</p>`);
});

test("comments, CDATA, processing instructions and doctypes are untouched", () => {
  const src = `<?xml version="1.0"?><!DOCTYPE html><!-- remarkable --><p><![CDATA[remarkable]]>wonderful</p>`;
  assert.equal(
    hyphenateMarkup(src, mark),
    `<?xml version="1.0"?><!DOCTYPE html><!-- remarkable --><p><![CDATA[remarkable]]>[wonderful]</p>`,
  );
});

test("attribute values containing > do not end the tag early", () => {
  const src = `<p data-x="a > remarkable">wonderful</p>`;
  assert.equal(hyphenateMarkup(src, mark), `<p data-x="a > remarkable">[wonderful]</p>`);
});

test("non-Latin words are hyphenated too", () => {
  assert.equal(hyphenateMarkup(`<p>достопримечательность</p>`, mark), `<p>[достопримечательность]</p>`);
});

test("language tags map to bundled pattern sets", () => {
  assert.equal(patternKey("en"), "en-us");
  assert.equal(patternKey("en-US"), "en-us");
  assert.equal(patternKey("en_GB"), "en-gb");
  assert.equal(patternKey("en-AU"), "en-gb");
  assert.equal(patternKey("de-DE"), "de");
  assert.equal(patternKey("pt-BR"), "pt");
  assert.equal(patternKey("no"), "nb");
  assert.equal(patternKey("ja"), null);
  assert.equal(patternKey(undefined), null);
});

test("reads the document language from lang or xml:lang", () => {
  assert.equal(markupLanguage(`<html xmlns="x" xml:lang="fr" lang="fr">`), "fr");
  assert.equal(markupLanguage(`<html xmlns="x" lang='de'>`), "de");
  assert.equal(markupLanguage(`<html xmlns="x">`), undefined);
});

type PatternModule = { hyphenateSync?: Hyphenate; default: { hyphenateSync: Hyphenate } };
type Hyphenate = (t: string, o: object) => string;
const freshly = async (key: "en-us" | "en-gb") => {
  const m = (await import(`hyphen/${key}/index.js`)) as PatternModule;
  const sync = m.hyphenateSync ?? m.default.hyphenateSync;
  return (markup: string) => hyphenateMarkup(markup, (w) => sync(w, { hyphenChar: SOFT_HYPHEN, minWordLength: 6 }));
};

test("cached section hyphenation matches hyphenating every word afresh", async () => {
  const [us, gb] = [await freshly("en-us"), await freshly("en-gb")];
  const chapter = (n: number) =>
    `<html><body><h1>Chapter ${n}</h1><p>Extraordinary hyphenation, extraordinary again. ` +
    `<code>untouchable</code> Remarkable &amp; wonderful paragraphs number ${n}.</p></body></html>`;
  for (const n of [1, 2, 1, 3, 4, 5, 1]) {
    const out = await hyphenateSection(chapter(n), "en-us");
    assert.equal(out, us(chapter(n)));
    assert.ok(out.includes(SOFT_HYPHEN));
  }
  // The same markup under another pattern set gets that set's hyphens, not the cached ones.
  assert.equal(await hyphenateSection(chapter(1), "en-gb"), gb(chapter(1)));
});
