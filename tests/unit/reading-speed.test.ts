// Personal reading speed (#43): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addSample,
  DEFAULT_CPM,
  initialSpeed,
  parseSpeed,
  personalMinutes,
  trusted,
  wordsPerMinute,
} from "../../src/lib/reading-speed.ts";

test("the estimate converges on the reader's speed within a session or two", () => {
  // A 250 wpm reader (~1425 chars/min): 1800-char pages in ~76 s, with natural variation.
  let s = initialSpeed;
  const pages = Array.from({ length: 40 }, (_, i) => 76 + ((i * 37) % 21) - 10);
  for (const seconds of pages) s = addSample(s, 1800, seconds);
  assert.ok(trusted(s));
  assert.ok(Math.abs(wordsPerMinute(s) - 250) < 15, `wpm ${wordsPerMinute(s)}`);
});

test("idle time and page flipping are ignored", () => {
  let s = initialSpeed;
  for (let i = 0; i < 20; i++) s = addSample(s, 1800, 76);
  const steady = s.cpm;
  assert.equal(addSample(s, 1800, 900), s, "left the book open for 15 minutes");
  assert.equal(addSample(s, 1800, 0.5), s, "flipped past a page");
  assert.equal(addSample(s, 40, 30), s, "a nearly blank page");
  assert.equal(s.cpm, steady);
});

test("time left uses the default speed until there are enough samples", () => {
  assert.equal(personalMinutes(10, initialSpeed), 10);
  const fast = { cpm: DEFAULT_CPM * 2, samples: 50 };
  assert.equal(personalMinutes(10, fast), 5);
  const tentative = { cpm: DEFAULT_CPM * 2, samples: 3 };
  assert.equal(personalMinutes(10, tentative), 10);
});

test("stored speed is validated", () => {
  assert.deepEqual(parseSpeed('{"cpm":1500,"samples":20}'), { cpm: 1500, samples: 20 });
  assert.deepEqual(parseSpeed("nonsense"), initialSpeed);
  assert.deepEqual(parseSpeed('{"cpm":-1}'), initialSpeed);
});
