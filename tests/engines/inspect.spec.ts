// Keeps the corpus invariants (#8) honest: clean fixtures pass, broken ones are caught.
import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const inspect = (page: Page, url: string) => page.evaluate((u) => window.harness.inspect(u), url);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

for (const name of ["basic", "long-chapter", "epub2-ncx", "rtl"]) {
  test(`clean fixture passes invariants: ${name}`, async ({ page }) => {
    const report = await inspect(page, `/books/fixtures/${name}.epub`);
    expect(report.sections.every((s) => !s.error)).toBe(true);
    expect(report.sections.map((s) => s.samples).flat()).toEqual([]);
    expect(report.sections.reduce((n, s) => n + s.brokenImages + s.fontErrors, 0)).toBe(0);
    expect(report.cfi.every((c) => c.ok)).toBe(true);
    expect(report.totalPages).toBeGreaterThan(0);
    expect(report.errors).toEqual([]);
  });
}

test("fixed-width tables from Kindle conversions fit the column (#68)", async ({ page }) => {
  const report = await inspect(page, "/books/fixtures/kindle-tables.epub");
  expect(report.sections.flatMap((s) => s.samples)).toEqual([]);
});

test("headings set solid at a column edge are not reported as clipped (#69)", async ({ page }) => {
  const report = await inspect(page, "/books/fixtures/tight-headings.epub");
  expect(report.sections.flatMap((s) => s.samples)).toEqual([]);
});

test("EPUB 2 NCX navigation is read", async ({ page }) => {
  const info = await page.evaluate(() => window.harness.open("/books/fixtures/epub2-ncx.epub"));
  expect(info.toc.map((t) => t.label)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
});

test("oversized content is detected", async ({ page, browserName }) => {
  const report = await inspect(page, "/books/fixtures/overflow.epub");
  const [section] = report.sections;
  expect(section.tooWide).toBeGreaterThan(0);
  // Engine difference (#12): Chromium treats overflow:hidden boxes as unbreakable and clips
  // them at the page edge; WebKit fragments them across columns, so nothing is lost.
  if (browserName === "chromium") expect(section.clipped).toBeGreaterThan(0);
  else expect(section.clipped).toBe(0);
});

test("book scripts are blocked by CSP", async ({ page }) => {
  const report = await inspect(page, "/books/fixtures/scripted.epub");
  expect(report.sections[0].scripts).toBeGreaterThan(0);
  expect(
    await page.evaluate(() => (window as unknown as { __bookScriptRan?: boolean }).__bookScriptRan),
  ).toBeUndefined();
});

test("malformed EPUB fails cleanly", async ({ page }) => {
  const error = await page.evaluate(() =>
    window.harness.inspect("/books/fixtures/malformed.epub").then(
      () => null,
      (e: Error) => e.message,
    ),
  );
  expect(error).toBeTruthy();
  await expect(page.evaluate(() => 1 + 1)).resolves.toBe(2);
});

test("a list made inline-block is split across pages, not cut off (#69)", async ({ page }) => {
  const report = await inspect(page, "/books/fixtures/inline-list.epub");
  const [section] = report.sections;
  expect(section.pages).toBeGreaterThan(3);
  expect(section.clipped, section.samples.join(" | ")).toBe(0);
});
