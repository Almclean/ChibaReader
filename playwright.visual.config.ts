// Visual regression (#11): screenshot baselines of rendered books, kept per engine and per OS
// (font rendering differs between platforms). `npm run test:visual` compares;
// `npm run test:visual -- --update-snapshots` records new baselines after an intended change.
import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig({
  ...base,
  testDir: "tests/visual",
  outputDir: "test-results/visual",
  // Diffs (expected, actual, diff images) land in outputDir; keep the engines' HTML report.
  reporter: [["list"]],
  snapshotPathTemplate: "tests/visual/baselines/{projectName}-{platform}/{arg}{ext}",
  // Anti-aliasing varies a little between runs and machines; layout changes are far bigger.
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: "disabled", caret: "hide" } },
  // Never write baselines implicitly: a missing one is a skip (see the spec), not a new truth.
  updateSnapshots: "none",
});
