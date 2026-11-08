import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

const location = (page: Page) => page.evaluate(() => window.harness.reader!.location!);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("opens a book and reads metadata and TOC", async ({ page }) => {
  const info = await open(page, "/books/fixtures/basic.epub");
  expect(info.title).toBe("The Quiet Archive");
  expect(info.authors).toEqual(["ChibaReader Fixtures"]);
  expect(info.sectionCount).toBe(3);
  expect(info.toc.map((t) => t.label)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
  expect(await page.evaluate(() => window.harness.errors)).toEqual([]);
});

test("paginates forward and back", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub");
  const start = await location(page);
  await page.evaluate(() => window.harness.reader!.next());
  const after = await location(page);
  expect(after.fraction).toBeGreaterThan(start.fraction);
  await page.evaluate(() => window.harness.reader!.prev());
  expect((await location(page)).fraction).toBeCloseTo(start.fraction, 5);
});

test("CFI round-trip is stable", async ({ page }) => {
  await open(page, "/books/fixtures/long-chapter.epub");
  for (let i = 0; i < 5; i++) await page.evaluate(() => window.harness.reader!.next());
  const before = await location(page);
  await open(page, "/books/fixtures/long-chapter.epub", { startAt: before.cfi });
  const after = await location(page);
  expect(after.cfi).toBe(before.cfi);
});

test("rendered text stays inside the column box", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { startAt: 1 });
  const overflow = await page.evaluate(() => {
    const { doc } = window.harness.reader!.contents()[0];
    const html = doc.documentElement;
    // In paginated mode content flows horizontally into columns; nothing should exceed
    // the column height (vertical overflow means clipped text).
    return html.scrollHeight - html.clientHeight;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});

test("re-rendering while a section has no body does not throw (#65)", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Recreate the race deterministically: the paginator re-renders while the section document
  // has no <body> (as when Chromium exposes an iframe document that is still parsing).
  const threw = await page.evaluate(() => {
    const { doc } = window.harness.reader!.contents()[0];
    const body = doc.body;
    body.remove();
    try {
      window.harness.reader!.view.renderer.render();
      return null;
    } catch (e) {
      return String(e);
    } finally {
      doc.documentElement.append(body);
    }
  });
  expect(threw).toBeNull();
  expect(errors).toEqual([]);
});

test("contents markers give each chapter's position for the progress rail", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub");
  const markers = await page.evaluate(() => window.harness.reader!.tocMarkers());
  expect(markers.map((m) => m.label)).toEqual(["Chapter 1", "Chapter 2", "Chapter 3"]);
  const fractions = markers.map((m) => m.fraction);
  expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
  expect(fractions[0]).toBeLessThan(0.01);
  expect(fractions[2]).toBeLessThan(1);
});

test("line length in characters sets the column width", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { typography: { fontSize: 20, measure: 60 } });
  const width = () => page.evaluate(() => window.harness.reader!.view.renderer.getAttribute("max-inline-size"));
  expect(await width()).toBe("600px");
  await page.evaluate(() => window.harness.reader!.setTypography({ measure: 0 }));
  expect(await width()).toBe("720px");
});

test("measures page count for engine comparison", async ({ page }, testInfo) => {
  await open(page, "/books/fixtures/long-chapter.epub", { layout: { maxColumnCount: 1, animated: false } });
  const pages = await page.evaluate(() => window.harness.reader!.view.renderer.pages);
  testInfo.annotations.push({ type: "pages", description: `${testInfo.project.name}: ${pages}` });
  expect(pages).toBeGreaterThan(10);
});
