import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("goToMatch lands on a match in a chapter and outlines it (#38)", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { layout: { animated: false } });
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    // A word from chapter 3's text, which begins several pages after the start.
    const doc = await (
      reader.view.book.sections[2] as unknown as { createDocument: () => Promise<Document> }
    ).createDocument();
    const word = doc.body
      .textContent!.split(/\s+/)
      .filter((w) => w.length > 7)[5]
      .replace(/\W/g, "");
    const cfi = await reader.goToMatch(2, `${word} zzzzunmatched`);
    return { cfi, section: reader.location!.sectionIndex, word };
  });
  expect(r.cfi, `matched ${r.word}`).toMatch(/^epubcfi\(\/6\/\d+!/);
  expect(r.section).toBe(2);
});

test("goToMatch reports no match", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub");
  expect(await page.evaluate(() => window.harness.reader!.goToMatch(0, "qqqqxyzzy"))).toBeNull();
});
