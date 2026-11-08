import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const SHY = "­";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("the fallback inserts soft hyphens into body text, never into code (#20)", async ({ page }) => {
  const info = await open(page, "/books/fixtures/publisher-fonts.epub", { hyphenationFallback: true });
  expect(info.hyphenation).toBe("fallback");
  const got = await page.evaluate((shy) => {
    const { doc } = window.harness.reader!.contents()[0];
    return {
      body: [...doc.querySelectorAll("p")].some((p) => p.textContent!.includes(shy)),
      code: doc.getElementById("code")!.textContent!.includes(shy),
      title: doc.title.includes(shy),
    };
  }, SHY);
  expect(got).toEqual({ body: true, code: false, title: false });
});

test("each engine reports how it hyphenates the book's language", async ({ page }) => {
  const info = await open(page, "/books/fixtures/basic.epub");
  // Native where the engine has dictionaries (Playwright Chromium), fallback otherwise.
  expect(["native", "fallback"]).toContain(info.hyphenation);
});

test("soft hyphens break lines when hyphenation is on and not when it is off", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { hyphenationFallback: true });
  const height = (on: boolean) =>
    page.evaluate(
      async ([on, shy]) => {
        const reader = window.harness.reader!;
        reader.setTypography({ hyphenate: on });
        const { doc } = reader.contents()[0];
        const word = doc.body.textContent!.match(new RegExp(`[\\p{L}${shy}]*${shy}[\\p{L}${shy}]*`, "u"))![0];
        // A paragraph (so the book's hyphens rule applies) far narrower than the word.
        const p = doc.createElement("p");
        // Normal wrapping: otherwise an overlong word breaks anywhere and soft hyphens don't matter.
        p.style.cssText =
          "position:absolute;visibility:hidden;inline-size:2ch;text-align:start;overflow-wrap:normal;word-break:normal";
        p.textContent = word;
        doc.body.append(p);
        const h = p.offsetHeight;
        p.remove();
        return { h, hyphens: getComputedStyle(doc.querySelector("p")!).hyphens };
      },
      [on, SHY] as const,
    );
  const on = await height(true);
  const off = await height(false);
  expect(on.hyphens).toBe("auto");
  expect(off.hyphens).toBe("none");
  expect(on.h).toBeGreaterThan(off.h);
});

test("CFI offsets ignore soft hyphens, so positions do not depend on hyphenation", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", { hyphenationFallback: true });
  const got = await page.evaluate((shy) => {
    const reader = window.harness.reader!;
    const { doc, sectionIndex } = reader.contents()[0];
    // A text node with soft hyphens, and the raw offset just after its 40th visible character.
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    while (walker.nextNode()) {
      const t = walker.currentNode as Text;
      if (t.data.includes(shy) && t.data.replaceAll(shy, "").length > 60) {
        node = t;
        break;
      }
    }
    let raw = 0;
    for (let visible = 0; visible < 40; raw++) if (node!.data[raw] !== shy) visible++;
    const range = doc.createRange();
    range.setStart(node!, raw);
    range.setEnd(node!, raw);
    const cfi = reader.view.getCFI(sectionIndex, range);
    const shysBefore = node!.data.slice(0, raw).split(shy).length - 1;
    const resolved = reader.view.resolveCFI(cfi).anchor(doc) as Range;
    return { cfi, shysBefore, sameNode: resolved.startContainer === node, offset: resolved.startOffset, raw };
  }, SHY);
  expect(got.shysBefore).toBeGreaterThan(0);
  expect(got.cfi).toMatch(/:40\)$/);
  expect(got.sameNode).toBe(true);
  expect(got.offset).toBe(got.raw);
});

test("a page that starts mid-word, after a soft hyphen, restores to that page", async ({ page, browserName }) => {
  test.setTimeout(90000);
  await open(page, "/books/fixtures/long-chapter.epub", {
    hyphenationFallback: true,
    layout: { animated: false, maxColumnCount: 1 },
  });
  const r = await page.evaluate(async (shy) => {
    const reader = window.harness.reader!;
    const settle = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    // Find a page whose first visible character follows a soft-hyphen break.
    for (let i = 0; i < 120; i++) {
      await reader.next();
      await settle();
      const cfi = reader.location!.cfi;
      const { doc } = reader.contents()[0];
      const range = reader.view.resolveCFI(cfi).anchor(doc) as Range;
      const node = range.startContainer as Text;
      const at = range.startOffset;
      if (node.nodeType !== 3 || !(node.data[at] === shy || node.data[at - 1] === shy)) continue;
      const saved = reader.view.renderer.page;
      await reader.goTo(0);
      await reader.goTo(cfi);
      await settle();
      return { found: true, saved, restored: reader.view.renderer.page };
    }
    return { found: false };
  }, SHY);
  // WebKit often starts a page after a hyphenation break; Chromium avoids hyphenating the last
  // line of a column, so it may never produce one.
  if (browserName === "webkit") expect(r.found, "no page in the fixture starts after a soft hyphen").toBe(true);
  if (r.found) expect(r.restored).toBe(r.saved);
});

test("positions restore to the same page with the fallback on", async ({ page }) => {
  await open(page, "/books/fixtures/long-chapter.epub", { hyphenationFallback: true, layout: { animated: false } });
  const r = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    for (let i = 0; i < 5; i++) await reader.next();
    const cfi = reader.location!.cfi;
    const saved = reader.view.renderer.page;
    await reader.goTo(0);
    await reader.goTo(cfi);
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    return { saved, restored: reader.view.renderer.page, same: reader.location!.cfi === cfi };
  });
  expect(r.restored).toBe(r.saved);
  expect(r.same).toBe(true);
});
