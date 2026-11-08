// Warmth filter (#50): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import { comfortCheck } from "../../src/lib/theme/contrast.ts";
import { pagePalettes } from "../../src/lib/theme/palettes.ts";
import { blueness, warm } from "../../src/lib/theme/warmth.ts";

for (const p of pagePalettes) {
  test(`warmth never breaks the comfort check: ${p.name}`, () => {
    let prev = blueness(p.page);
    for (let a = 0; a <= 1.0001; a += 0.1) {
      const w = warm(p, a);
      const c = comfortCheck(w.ink, w.page);
      assert.ok(c.ok, `${p.name} at ${a.toFixed(1)}: ${c.message}`);
      const b = blueness(w.page);
      assert.ok(b <= prev + 1e-9, `${p.name}: less blue as warmth rises`);
      prev = b;
    }
  });
}

test("no warmth leaves the palette untouched; full warmth visibly warms", () => {
  const archivist = pagePalettes[0];
  assert.equal(warm(archivist, 0), archivist);
  assert.ok(blueness(warm(archivist, 1).page) < blueness(archivist.page) - 0.05);
  const vellum = pagePalettes.find((p) => p.id === "vellum")!;
  assert.ok(blueness(warm(vellum, 1).page) < blueness(vellum.page));
});
