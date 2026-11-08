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

for (const columns of [1, 2])
  test(`positions inside table cells split across columns restore to the same page, ${columns} column(s) (#81)`, async ({
    page,
  }) => {
    await open(page, "/books/fixtures/split-table.epub", { layout: { animated: false, maxColumnCount: columns } });
    const results = await page.evaluate(async () => {
      const reader = window.harness.reader!;
      const settle = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const index = reader.contents()[0].sectionIndex;
      const out: { cfi: string; saved: number; restored: number; inCell: boolean }[] = [];
      // Walk the chapter once, noting where each page starts.
      await reader.goTo(index);
      await settle();
      const pages: { cfi: string; saved: number }[] = [];
      for (let i = 0; i < 60; i++) {
        await reader.next();
        await settle();
        const saved = reader.view.renderer.page;
        if (pages.some((p) => p.saved === saved) || reader.contents()[0].sectionIndex !== index) break;
        pages.push({ cfi: reader.location!.cfi, saved });
      }
      // Then restore each one, as reopening the book would.
      for (const { cfi, saved } of pages) {
        const { doc } = reader.contents()[0];
        const anchor = reader.view.resolveCFI(cfi).anchor(doc);
        const node = "startContainer" in anchor ? anchor.startContainer : anchor;
        const inCell = !!(node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest("td");
        await reader.goTo(index);
        await settle();
        await reader.goTo(cfi);
        await settle();
        out.push({ cfi, saved, restored: reader.view.renderer.page, inCell });
      }
      return out;
    });
    // WebKit splits these rows across columns, so pages start inside cells; the fixture must
    // produce that there, or this test proves nothing. Chromium keeps rows whole.
    if (test.info().project.name === "webkit") expect(results.filter((r) => r.inCell).length).toBeGreaterThan(2);
    const cellStarts = results.filter((r) => r.inCell).map((r) => r.cfi);
    test.info().annotations.push({ type: "cell starts", description: JSON.stringify(cellStarts) });
    for (const r of results) expect(r.restored, `${r.cfi} (in a cell: ${r.inCell})`).toBe(r.saved);
  });
