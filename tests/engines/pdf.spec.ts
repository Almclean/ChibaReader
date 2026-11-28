import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

const location = (page: Page) => page.evaluate(() => window.harness.reader!.location!);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

test("opens a PDF and reads metadata, TOC, and selectable text", async ({ page }) => {
  const info = await open(page, "/books/fixtures/sample.pdf");
  expect(info.title).toBe("Field Notes on Digital Paper");
  expect(info.authors).toEqual(["ChibaReader Fixtures"]);
  expect(info.fixedLayout).toBe(true);
  expect(info.sectionCount).toBe(3);
  expect(info.toc.map((t) => t.label)).toEqual([
    "Page 1: Introduction",
    "Page 2: Typography and Fit",
    "Page 3: Search and Read Aloud",
  ]);
  expect(await page.evaluate(() => window.harness.errors)).toEqual([]);

  const rendered = await page.evaluate(() => {
    const reader = window.harness.reader!;
    const c = reader.contents()[0];
    const doc = c?.doc;
    const canvas = doc?.querySelector("canvas");
    const spans = doc?.querySelectorAll(".textLayer span").length ?? 0;
    const link = doc?.querySelector<HTMLAnchorElement>('.annotationLayer a[href^="https://chibareader.dev"]');
    const linkRect = link?.getBoundingClientRect();
    return {
      sectionIndex: c?.sectionIndex,
      text: doc?.body?.textContent ?? "",
      canvasW: canvas?.width ?? 0,
      canvasH: canvas?.height ?? 0,
      spans,
      linkHref: link?.getAttribute("href") ?? "",
      linkW: linkRect?.width ?? 0,
      linkH: linkRect?.height ?? 0,
    };
  });
  expect(rendered.sectionIndex).toBe(0);
  expect(rendered.canvasW).toBeGreaterThan(0);
  expect(rendered.canvasH).toBeGreaterThan(0);
  expect(rendered.spans).toBeGreaterThan(0);
  expect(rendered.linkHref).toContain("https://chibareader.dev");
  expect(rendered.linkW).toBeGreaterThan(0);
  expect(rendered.linkH).toBeGreaterThan(0);
  expect(rendered.text).toContain("Quiet archival light settles across digital paper");
});

test("paginates, switches to scrolled/zoom options, and jumps via TOC", async ({ page }) => {
  await open(page, "/books/fixtures/sample.pdf");
  expect((await location(page)).sectionIndex).toBe(0);

  await page.evaluate(() => window.harness.reader!.next());
  expect((await location(page)).sectionIndex).toBe(1);
  const p2Text = await page.evaluate(() => window.harness.reader!.contents()[0]?.doc?.body?.textContent ?? "");
  expect(p2Text).toContain("brass lantern");

  await page.evaluate(() => window.harness.reader!.prev());
  expect((await location(page)).sectionIndex).toBe(0);

  await page.evaluate(() => window.harness.reader!.goTo(2));
  expect((await location(page)).sectionIndex).toBe(2);

  await page.evaluate(async () => {
    const reader = window.harness.reader!;
    reader.setPdfOptions({ flow: "scrolled", zoom: 1.5, spread: false });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  const rendererAttrs = await page.evaluate(() => {
    const r = window.harness.reader!.view.renderer;
    return {
      flow: r.getAttribute("flow"),
      zoom: r.getAttribute("zoom"),
      spread: r.getAttribute("spread"),
    };
  });
  expect(rendererAttrs).toEqual({ flow: "scrolled", zoom: "1.5", spread: "none" });
  expect(await page.evaluate(() => window.harness.errors)).toEqual([]);
});

test("searches PDF text and matches location", async ({ page }) => {
  await open(page, "/books/fixtures/sample.pdf");
  const hits = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const results: { cfi: string; pre: string; match: string; post: string }[] = [];
    for await (const u of reader.search("lantern")) {
      if ("group" in u) results.push(...u.group.matches);
    }
    const first = results[0];
    if (first) await reader.goTo(first.cfi);
    return { count: results.length, firstCfi: first?.cfi ?? null, sectionAfter: reader.location?.sectionIndex };
  });
  expect(hits.count).toBeGreaterThan(0);
  expect(hits.firstCfi).toBeTruthy();
  expect(hits.sectionAfter).toBe(1);
});

test("supports Read Aloud sentences over PDF text layer", async ({ page }) => {
  await open(page, "/books/fixtures/sample.pdf");
  const res = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const spoken: string[] = [];
    await reader.readAloud({
      speak: async (text: string) => {
        spoken.push(text);
        reader.stopReading();
      },
      stop: () => {},
    });
    for (let i = 0; i < 40 && spoken.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    return {
      spoken,
      errors: window.harness.errors,
    };
  });
  expect(res.errors).toEqual([]);
  expect(res.spoken.length).toBeGreaterThan(0);
  expect(res.spoken.join(" ")).toContain("Introduction");
});
