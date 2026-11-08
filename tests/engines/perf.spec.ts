// Performance budgets in each engine (#21): opening a book, turning pages, re-paginating. Over
// budget is a warning (an annotation on the CI run); only a gross regression fails.
import { expect, test } from "@playwright/test";
import type {} from "../../packages/reader-core/harness/main";
import { checkBudget, percentile } from "../budgets.ts";

test("opening, page turns and re-pagination stay within budget (#21)", async ({ page }, info) => {
  await page.goto("/");
  await page.waitForFunction(() => !!window.harness);
  // Warm: the engine and the reader code are loaded; time opening a typical book.
  await page.evaluate(() => window.harness.open("/books/fixtures/epub2-ncx.epub", { layout: { animated: false } }));
  const openMs = await page.evaluate(async () => {
    const t = performance.now();
    await window.harness.open("/books/fixtures/basic.epub", { layout: { animated: false } });
    return performance.now() - t;
  });
  // Page turns and re-pagination in a long chapter (about 200 pages).
  await page.evaluate(() => window.harness.open("/books/fixtures/long-chapter.epub", { layout: { animated: false } }));
  const sample = await page.evaluate(() => window.harness.perf(20));
  const results = [
    checkBudget("warmOpenMs", openMs),
    checkBudget("pageTurnMs", percentile(sample.turnMs, 0.95)),
    checkBudget("repaginateMs", sample.repaginateMs),
  ];
  console.log(`${info.project.name} perf: ${results.map((r) => `${r.name} ${r.ms}/${r.budget}`).join(", ")}`);
  for (const r of results)
    info.annotations.push({
      type: r.over ? "performance warning" : "performance",
      description: `${info.project.name}: ${r.name} ${r.ms} ms (budget ${r.budget} ms)`,
    });
  expect(sample.turnMs.length, "pages turned").toBeGreaterThan(5);
  for (const r of results) expect(r.gross, `${r.name} ${r.ms} ms is far over its ${r.budget} ms budget`).toBe(false);
});
