import { expect, test } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("a chapter with hundreds of inline images loads them all, in parallel (#71)", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const t = performance.now();
    await window.harness.open("/books/fixtures/many-images.epub", { layout: { animated: false } });
    const openMs = performance.now() - t;
    const reader = window.harness.reader!;
    const { doc } = reader.contents()[0];
    const images = [...doc.querySelectorAll<HTMLImageElement>("img.glyph, img.shared")];
    await Promise.all(images.map((img) => img.decode().catch(() => {})));
    const broken = images.filter((img) => !img.complete || img.naturalWidth === 0).length;
    // One blob URL per distinct file: the shared image is loaded once, however often it is used.
    const shared = new Set(images.filter((i) => i.classList.contains("shared")).map((i) => i.src));
    const glyphs = new Set(images.filter((i) => i.classList.contains("glyph")).map((i) => i.src));
    // Away and back: the chapter's resources are released and loaded again cleanly.
    await reader.goTo(reader.contents()[0].sectionIndex + 1);
    await reader.goTo(0);
    const again = reader.contents()[0].doc.querySelectorAll<HTMLImageElement>("img.glyph");
    await Promise.all([...again].map((img) => img.decode().catch(() => {})));
    const brokenAgain = [...again].filter((img) => img.naturalWidth === 0).length;
    return { count: images.length, broken, shared: shared.size, glyphs: glyphs.size, brokenAgain, openMs };
  });
  expect(r.count).toBe(600);
  expect(r.broken).toBe(0);
  expect(r.shared, "the shared image is one blob").toBe(1);
  expect(r.glyphs).toBe(300);
  expect(r.brokenAgain).toBe(0);
  // Loading 300 images one by one took several seconds in WebKit; in parallel it's well under.
  expect(r.openMs).toBeLessThan(5000);
});
