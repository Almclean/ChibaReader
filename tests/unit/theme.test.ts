// Theme engine and page comfort check (#24, #25, #26): node --test tests/unit/
import assert from "node:assert/strict";
import { test } from "node:test";
import { comfortCheck, contrastRatio, COMFORT_MAX, COMFORT_MIN } from "../../src/lib/theme/contrast.ts";
import {
  chromePalettes,
  pagePalettes,
  parseChoice,
  presets,
  resolveTheme,
  validatePagePalette,
} from "../../src/lib/theme/palettes.ts";

test("contrast ratio matches WCAG reference values", () => {
  assert.equal(contrastRatio("#000000", "#ffffff").toFixed(2), "21.00");
  assert.equal(contrastRatio("#777777", "#ffffff").toFixed(2), "4.48");
  assert.equal(contrastRatio("#fff", "#fff"), 1);
});

for (const p of pagePalettes) {
  test(`page palette ${p.name} is inside the comfort band`, () => {
    const c = comfortCheck(p.ink, p.page);
    assert.ok(c.ok, `${p.name}: ${c.message}`);
    // Secondary text must still be readable (WCAG AA for body-size text).
    assert.ok(contrastRatio(p.mutedInk, p.page) >= 4.5, `${p.name} muted ink ${contrastRatio(p.mutedInk, p.page)}`);
  });
}

for (const c of chromePalettes) {
  test(`chrome palette ${c.name} keeps its interface text readable`, () => {
    for (const surface of [c.bg, c.surface, c.raised]) {
      assert.ok(contrastRatio(c.ui, surface) >= 7, `${c.name} ui on ${surface}`);
      assert.ok(contrastRatio(c.muted, surface) >= 4.5, `${c.name} muted on ${surface}`);
    }
  });
}

test("every cyberpunk and light palette exists, plus Sepia and E-ink pages", () => {
  const chrome = chromePalettes.map((c) => c.id);
  for (const id of ["noir", "synth-dusk", "ion-amber", "phosphor", "vellum", "paper", "crystal"])
    assert.ok(chrome.includes(id), id);
  assert.ok(!chrome.includes("archivist"), "Tauri-like archivist palette retired");
  const pages = pagePalettes.map((p) => p.id);
  for (const id of [...chrome, "sepia", "eink"]) assert.ok(pages.includes(id), id);
  assert.equal(presets[0].id, "noir", "Neon Noir is the flagship default");
});

test("neon and glaring inks are rejected", () => {
  assert.equal(comfortCheck("#39ff88", "#050806").saturatedInk, true, "green phosphor body text");
  assert.equal(comfortCheck("#ffffff", "#000000").verdict, "too-harsh");
  assert.equal(comfortCheck("#555555", "#333333").verdict, "too-low");
  assert.ok(COMFORT_MIN < COMFORT_MAX);
});

test("chrome and page palettes mix freely, with an accent override", () => {
  const { chrome, page } = resolveTheme({ chrome: "noir", page: "sepia", accent: "#ff8800" });
  assert.equal(chrome.id, "noir");
  assert.equal(chrome.accent, "#ff8800");
  assert.equal(page.id, "sepia");
  // Unknown and legacy ids fall back rather than crash.
  assert.equal(resolveTheme({ chrome: "nope", page: "nope" }).chrome.id, "noir");
  assert.equal(resolveTheme({ chrome: "archivist", page: "archivist" }).chrome.id, "noir");
});

test("v0.1.0 theme preferences (a bare id) still load", () => {
  assert.deepEqual(parseChoice("vellum"), { chrome: "vellum", page: "vellum" });
  assert.deepEqual(parseChoice("archivist"), { chrome: "noir", page: "noir" });
  assert.deepEqual(parseChoice({ chrome: "noir", page: "eink" }), { chrome: "noir", page: "eink" });
  assert.deepEqual(parseChoice(42), { chrome: "noir", page: "noir" });
});

test("imported page palettes are validated and comfort-checked", () => {
  const good = validatePagePalette({ name: "Midnight Study", page: "#141a2e", ink: "#e2dccb" });
  assert.deepEqual(good.errors, []);
  assert.equal(good.palette?.id, "custom-midnight-study");
  assert.equal(good.palette?.light, false);
  assert.ok(validatePagePalette({ name: "x", page: "red", ink: "#000" }).errors.some((e) => e.includes("page")));
  const harsh = validatePagePalette({ name: "Glare", page: "#000000", ink: "#ffffff" });
  assert.ok(harsh.errors.some((e) => e.includes("glaring")));
  assert.ok(validatePagePalette("nope").errors.length);
});
