import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("books are streamed: only the parts read leave the server (#76)", async ({ page }) => {
  const info = await open(page, "/books/fixtures/long-chapter.epub");
  expect(info.title).toBe("One Long Corridor");
  const stats = await page.evaluate(() => window.harness.reader!.streamStats);
  expect(stats, "opened through range reads").not.toBeNull();
  expect(stats!.requests).toBeGreaterThan(1);
  // The file is several hundred KB; opening reads its directory and the first section.
  const size = await page.evaluate(async () =>
    Number((await fetch("/books/fixtures/long-chapter.epub", { method: "HEAD" })).headers.get("Content-Length")),
  );
  expect(stats!.bytes).toBeLessThan(size);
});

test("a streamed book reads, paginates and restores like a whole one", async ({ page }) => {
  const read = async (url: string) => {
    await open(page, url, { layout: { animated: false } });
    return page.evaluate(async () => {
      const r = window.harness.reader!;
      for (let i = 0; i < 4; i++) await r.next();
      const { doc } = r.contents()[0];
      return { cfi: r.location!.cfi, pages: r.view.renderer.pages, text: doc.body.textContent!.length };
    });
  };
  const streamed = await read("/books/fixtures/basic.epub");
  const whole = await read("/books/fixtures/basic.epub?whole");
  expect(await page.evaluate(() => window.harness.reader!.streamStats)).toBeNull();
  expect(streamed).toEqual(whole);
});
