// Visual baselines (#11): fixed books x page palettes x typography presets, per engine.
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";

const books = ["basic", "rtl", "tight-headings", "kindle-tables"];
// Paper (light) and Archivist (dark), the launch palettes' extremes.
const palettes = {
  paper: { page: "#fbf8f1", ink: "#1a1a1a", link: "#1a1a1a" },
  archivist: { page: "#11162a", ink: "#e6dfcc", link: "#e6dfcc" },
};
const presets = {
  default: {},
  large: { fontSize: 24, lineHeight: 1.8, measure: 55, justify: false },
};

test.beforeEach(async ({ page }, info) => {
  // Baselines exist per engine and OS. On a platform without them, say how to record them
  // rather than fail or silently write new ones.
  const dir = `tests/visual/baselines/${info.project.name}-${process.platform}`;
  test.skip(
    !info.config.updateSnapshots.match(/all|changed/) && !existsSync(dir),
    `No visual baselines for ${info.project.name} on ${process.platform}: record them with npm run test:visual -- --update-snapshots`,
  );
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
});

for (const book of books)
  for (const [paletteName, palette] of Object.entries(palettes))
    for (const [presetName, preset] of Object.entries(presets))
      test(`${book} · ${paletteName} · ${presetName}`, async ({ page }) => {
        await page.evaluate(
          ([u, typography]) => window.harness.open(u, { layout: { animated: false, maxColumnCount: 2 }, typography }),
          [`/books/fixtures/${book}.epub`, { ...palette, ...preset }] as const,
        );
        // Fonts, images and the hyphenation pass settle before the picture is taken.
        await page.evaluate(async () => {
          const { doc } = window.harness.reader!.contents()[0];
          await doc.fonts.ready;
          await Promise.all([...doc.images].map((i) => i.decode().catch(() => {})));
          for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
        });
        await expect(page.locator("#reader")).toHaveScreenshot(`${book}-${paletteName}-${presetName}.png`);
      });
