import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

const settle = () => new Promise((res) => setTimeout(res, 400));

test("switching to continuous scroll and back keeps the reading position (#15)", async ({ page }) => {
  await open(page, "/books/fixtures/long-chapter.epub", { layout: { animated: false } });
  const r = await page.evaluate(async () => {
    const settle = () => new Promise((res) => setTimeout(res, 400));
    const reader = window.harness.reader!;
    await reader.goToFraction(0.5);
    await settle();
    const paged = reader.location!.fraction;
    reader.setLayout({ flow: "scrolled" });
    await settle();
    const scrolled = reader.location!.fraction;
    const pageInScroll = reader.location!.page;
    reader.setLayout({ flow: "paginated" });
    await settle();
    return { paged, scrolled, back: reader.location!.fraction, pageInScroll };
  });
  expect(Math.abs(r.scrolled - r.paged)).toBeLessThan(0.02);
  expect(Math.abs(r.back - r.paged)).toBeLessThan(0.02);
  // No page numbers while scrolling.
  expect(r.pageInScroll).toBeUndefined();
});

test("scrolling reports the new position as the reader goes (#15)", async ({ page }) => {
  await open(page, "/books/fixtures/long-chapter.epub", { layout: { animated: false, flow: "scrolled" } });
  await settle();
  const before = await page.evaluate(() => window.harness.reader!.location!.fraction);
  await page.mouse.move(400, 300);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 800);
  await page.waitForFunction((f) => window.harness.reader!.location!.fraction > f + 0.01, before, { timeout: 10_000 });
});
