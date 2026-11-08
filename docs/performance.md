# Performance budgets (#21)

| Budget        | Limit  | Source   | Measured by                                                              |
| ------------- | ------ | -------- | ------------------------------------------------------------------------ |
| Cold start    | 1.5 s  | PRD §5.3 | E2E: app launch to an interactive start screen (includes WebDriver)      |
| Warm open     | 500 ms | PRD §5.3 | E2E: opening a book in the running app; engines: the same in each engine |
| Page turn     | 16 ms  | PRD §5.3 | Engines: from `next()` to the new page being reported, p95 of 20 turns   |
| Re-pagination | 200 ms | ours     | Engines: a font-size change until the chapter is laid out and reported   |

The numbers live in [tests/budgets.ts](../tests/budgets.ts).

## In CI

`tests/engines/perf.spec.ts` (Chromium and WebKit) and the cold-start test in the E2E suite measure on every run.
Shared runners are noisy, so going **over** a budget adds a warning annotation to the run, and only going over ten
times the budget fails it.

Page turns exclude foliate's 100 ms post-turn lock, which throttles turns rather than doing work.

## In the corpus report

`npm run corpus` measures page turns and re-pagination in each book's longest chapter. It prints p50 and p95 next to
the budgets, and `npm run corpus:report` shows them as stats.

## Baseline (2026-11-08, Windows 11 desktop)

| Measurement                      | Chromium | WebKit (Playwright) | App (WebView2) |
| -------------------------------- | -------- | ------------------- | -------------- |
| Cold start                       | —        | —                   | 747 ms         |
| Warm open (3-chapter fixture)    | 59 ms    | 370 ms              | 74 ms          |
| Page turn p95 (200-page chapter) | 3.8 ms   | 4 ms                | —              |
| Re-pagination (200-page chapter) | 53 ms    | 204 ms              | —              |

WebKit's re-pagination of very long chapters sits at its budget. That is the same slow path as #71.
