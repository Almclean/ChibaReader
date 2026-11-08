import { expect, test, type Page } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const READER_FONT = "Chiba Test Serif";

const open = (page: Page, url: string, opts: object = {}) =>
  page.evaluate(([u, o]) => window.harness.open(u, o), [url, opts] as const);

/** Computed font-family of elements in the first rendered section, by selector. */
const fonts = (page: Page, selectors: string[]) =>
  page.evaluate((sels) => {
    const { doc } = window.harness.reader!.contents()[0];
    return Object.fromEntries(
      sels.map((s) => [
        s,
        doc.querySelector(s) ? doc.defaultView!.getComputedStyle(doc.querySelector(s)!).fontFamily : null,
      ]),
    );
  }, selectors);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

for (const overridePublisher of [false, true]) {
  test(`chosen font beats publisher fonts (publisher styles ${overridePublisher ? "off" : "on"})`, async ({ page }) => {
    await open(page, "/books/fixtures/publisher-fonts.epub", {
      typography: { fontFamily: `'${READER_FONT}', serif`, overridePublisher },
    });
    const got = await fonts(page, ["body", "p", "#classed", "#span", "h1", "#code"]);
    for (const sel of ["body", "p", "#classed", "#span", "h1"]) expect(got[sel], sel).toContain(READER_FONT);
    // Code keeps the publisher's monospace font.
    expect(got["#code"]).toContain("Courier New");
  });
}

test("the book's own font leaves publisher fonts alone", async ({ page }) => {
  await open(page, "/books/fixtures/publisher-fonts.epub", { typography: { fontFamily: "" } });
  const got = await fonts(page, ["p", "#classed"]);
  expect(got.p).toContain("Trebuchet MS");
  expect(got["#classed"]).toContain("Arial");
});

test("changing the font applies live", async ({ page }) => {
  await open(page, "/books/fixtures/publisher-fonts.epub", { typography: { fontFamily: "" } });
  await page.evaluate((f) => window.harness.reader!.setTypography({ fontFamily: `'${f}', serif` }), READER_FONT);
  expect((await fonts(page, ["p"])).p).toContain(READER_FONT);
});
