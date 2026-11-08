import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("highlights survive re-pagination, typography changes and leaving the chapter (#42)", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { layout: { animated: false } });
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const frames = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const drawn = () => {
      const c = reader.view.renderer.getContents() as unknown as { overlayer?: { element: SVGElement } }[];
      const svg = c[0]?.overlayer?.element;
      return svg ? svg.querySelectorAll('[fill="rgb(255, 0, 0)"] rect').length : -1;
    };
    // Select the first 40 characters of a paragraph and highlight them.
    const { doc, sectionIndex } = reader.contents()[0];
    const text = [...doc.querySelectorAll("p")].find((p) => (p.textContent ?? "").length > 80)!.firstChild!;
    const range = doc.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 40);
    const cfi = reader.view.getCFI(sectionIndex, range);
    reader.setHighlights([{ cfi, color: "rgb(255, 0, 0)" }]);
    await frames();
    const first = drawn();
    reader.setTypography({ fontSize: 28 });
    await frames();
    await frames();
    const afterTypography = drawn();
    await reader.goTo(2);
    await reader.goTo(cfi);
    await frames();
    const afterLeaving = drawn();
    reader.setHighlights([]);
    await frames();
    return { first, afterTypography, afterLeaving, cleared: drawn() };
  });
  expect(r.first).toBeGreaterThan(0);
  expect(r.afterTypography).toBeGreaterThan(0);
  expect(r.afterLeaving).toBeGreaterThan(0);
  expect(r.cleared).toBe(0);
});

test("selecting text reports its CFI and text; bookmarks know when they're on the page", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { layout: { animated: false } });
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const got = new Promise<{ cfi: string; text: string } | null>((resolve) =>
      reader.addEventListener("selection", (e) => resolve((e as CustomEvent).detail), { once: true }),
    );
    const { doc } = reader.contents()[0];
    const p = [...doc.querySelectorAll("p")].find((x) => (x.textContent ?? "").length > 80)!;
    const range = doc.createRange();
    range.setStart(p.firstChild!, 0);
    range.setEnd(p.firstChild!, 25);
    doc.getSelection()!.removeAllRanges();
    doc.getSelection()!.addRange(range);
    doc.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    const sel = await got;
    const here = reader.location!.cfi;
    const onThisPage = reader.bookmarksOnPage([here]);
    await reader.goTo(2);
    const elsewhere = reader.bookmarksOnPage([here]);
    return { sel, expectedText: range.toString().trim(), onThisPage: onThisPage.length, elsewhere: elsewhere.length };
  });
  expect(r.sel?.cfi).toMatch(/^epubcfi\(/);
  expect(r.sel?.text.replaceAll("­", "")).toBe(r.expectedText.replaceAll("­", ""));
  expect(r.onThisPage).toBe(1);
  expect(r.elsewhere).toBe(0);
});
