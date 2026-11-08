import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("positions on image-only pages restore to the same page (#70)", async ({ page }) => {
  await open(page, "/books/fixtures/image-pages.epub", { layout: { animated: false } });
  const results = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const out: { cfi: string; saved: number; restored: number }[] = [];
    for (let turns = 1; turns <= 6; turns++) {
      await reader.goTo(0);
      for (let i = 0; i < turns; i++) await reader.next();
      await settle();
      const cfi = reader.location!.cfi;
      const saved = reader.view.renderer.page;
      await reader.goTo(1);
      await reader.goTo(cfi);
      await settle();
      out.push({ cfi, saved, restored: reader.view.renderer.page });
    }
    return out;
  });
  // The fixture must actually produce image-only positions, or this test proves nothing.
  expect(results.some((r) => r.cfi.includes("plate_"))).toBe(true);
  for (const r of results) expect(r.restored, r.cfi).toBe(r.saved);
});
