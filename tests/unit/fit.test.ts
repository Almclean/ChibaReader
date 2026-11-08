// Fitting publisher layout to the column (#68): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import { fitDeclarations, fitMarkup } from "../../packages/reader-core/src/fit.ts";

test("negative side margins become 0; positive and vertical ones stay", () => {
  assert.equal(fitDeclarations(".a{margin-left:-7.56297%;margin-right:auto}"), ".a{margin-left:0;margin-right:auto}");
  assert.equal(fitDeclarations(".b { margin-right: -2em !important; }"), ".b { margin-right: 0 !important; }");
  assert.equal(fitDeclarations(".c{margin-left:5.98%}"), ".c{margin-left:5.98%}");
  assert.equal(fitDeclarations(".d{margin-top:-1em;margin-bottom:-2px}"), ".d{margin-top:-1em;margin-bottom:-2px}");
  assert.equal(fitDeclarations(".e{margin-inline-start:-10px}"), ".e{margin-inline-start:0}");
});

test("the margin shorthand only loses negative left and right values", () => {
  assert.equal(fitDeclarations("p{margin:-1em -2em}"), "p{margin:-1em 0}");
  assert.equal(fitDeclarations("p{margin: 0 -5% 1em}"), "p{margin: 0 0 1em}");
  assert.equal(fitDeclarations("p{margin:-1px -2px -3px -4px;}"), "p{margin:-1px 0 -3px 0;}");
  assert.equal(fitDeclarations("p{margin:-1em}"), "p{margin:-1em}");
  assert.equal(fitDeclarations("p{margin:0.5em auto}"), "p{margin:0.5em auto}");
  // Left alone when it isn't plain lengths.
  assert.equal(fitDeclarations("p{margin:0 calc(-1 * 2em)}"), "p{margin:0 calc(-1 * 2em)}");
  // Not other properties that end in "margin".
  assert.equal(fitDeclarations("p{scroll-margin:0 -1em}"), "p{scroll-margin:0 -1em}");
});

test("in markup, only style blocks and attributes change, never the text", () => {
  const markup = `<style>.x{margin-left:-3%}</style><p class="x" style="margin-right: -10px">In CSS, margin-left: -3% pulls a box out.</p>`;
  assert.equal(
    fitMarkup(markup),
    `<style>.x{margin-left:0}</style><p class="x" style="margin-right: 0">In CSS, margin-left: -3% pulls a box out.</p>`,
  );
});
