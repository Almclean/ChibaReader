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

test("page palette colours reach links and selections (#24)", async ({ page }) => {
  await open(page, "/books/fixtures/basic.epub", {
    typography: { ink: "#e6dfcc", page: "#11162a", link: "#e6dfcc", selection: "rgb(1, 2, 3)" },
  });
  const got = await page.evaluate(() => {
    const { doc } = window.harness.reader!.contents()[0];
    const css = [...doc.querySelectorAll("style")].map((s) => s.textContent).join("\n");
    return {
      link: getComputedStyle(doc.querySelector("a")!).color,
      background: getComputedStyle(doc.documentElement).backgroundColor,
      selectionRule: css.includes("::selection { background: rgb(1, 2, 3); }"),
    };
  });
  expect(got.link).toBe("rgb(230, 223, 204)");
  expect(got.background).toBe("rgb(17, 22, 42)");
  expect(got.selectionRule).toBe(true);
});

test("the location reports the page within the chapter (#30)", async ({ page }) => {
  await open(page, "/books/fixtures/long-chapter.epub", { layout: { animated: false } });
  const pages = await page.evaluate(async () => {
    const reader = window.harness.reader!;
    const first = reader.location!.page!;
    await reader.next();
    const second = reader.location!.page!;
    return { first, second, minutes: reader.location!.minutesLeft };
  });
  expect(pages.first.current).toBe(1);
  expect(pages.second.current).toBe(2);
  expect(pages.first.total).toBeGreaterThan(5);
  expect(pages.minutes?.section).toBeGreaterThan(0);
});

test("changing the font applies live", async ({ page }) => {
  await open(page, "/books/fixtures/publisher-fonts.epub", { typography: { fontFamily: "" } });
  await page.evaluate((f) => window.harness.reader!.setTypography({ fontFamily: `'${f}', serif` }), READER_FONT);
  expect((await fonts(page, ["p"])).p).toContain(READER_FONT);
});
