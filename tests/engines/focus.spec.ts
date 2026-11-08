import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("focus dimming fades all but the current paragraph without changing pagination (#49)", async ({ page }) => {
  await open(page, "/books/fixtures/long-chapter.epub", { layout: { animated: false } });
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const frames = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const pagesBefore = reader.view.renderer.pages;
    reader.setFocusMode({ dim: true, ruler: false });
    // Dimming fades over 0.2 s.
    await new Promise((res) => setTimeout(res, 350));
    const { doc } = reader.contents()[0];
    const focused = doc.querySelector(".chiba-focus")!;
    const other = [...doc.querySelectorAll("p")].find((p) => p !== focused)!;
    const op = (el: Element) => Number(getComputedStyle(el).opacity);
    const first = { focused: op(focused), other: op(other), pages: reader.view.renderer.pages };
    await reader.moveFocus(1);
    const moved = doc.querySelector(".chiba-focus") !== focused;
    reader.setFocusMode({ dim: false, ruler: false });
    await new Promise((res) => setTimeout(res, 350));
    return { pagesBefore, first, moved, offOpacity: op(other), cleared: !doc.querySelector(".chiba-focus") };
  });
  expect(r.first.focused).toBe(1);
  expect(r.first.other).toBeLessThan(0.5);
  expect(r.first.pages, "pagination unchanged").toBe(r.pagesBefore);
  expect(r.moved).toBe(true);
  expect(r.offOpacity).toBe(1);
  expect(r.cleared).toBe(true);
});

test("the reading ruler steps line by line and turns the page at the end (#49)", async ({ page }) => {
  await open(page, "/books/fixtures/long-chapter.epub", { layout: { animated: false, maxColumnCount: 1 } });
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const rulers: ({ y: number; height: number } | null)[] = [];
    reader.addEventListener("ruler", (e) => rulers.push((e as CustomEvent).detail));
    reader.setFocusMode({ dim: false, ruler: true });
    const first = rulers.at(-1);
    await reader.moveFocus(1);
    const second = rulers.at(-1);
    const page = reader.location!.page!.current;
    // Walk down until the page turns.
    for (let i = 0; i < 200 && reader.location!.page!.current === page; i++) {
      await reader.moveFocus(1);
      await new Promise((res) => requestAnimationFrame(res));
    }
    return { first, second, pageBefore: page, pageAfter: reader.location!.page!.current, last: rulers.at(-1) };
  });
  expect(r.first?.height).toBeGreaterThan(10);
  expect(r.second!.y).toBeGreaterThan(r.first!.y);
  expect(r.pageAfter).toBe(r.pageBefore + 1);
  expect(r.last, "ruler on the new page").not.toBeNull();
});
