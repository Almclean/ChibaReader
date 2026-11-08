// Performance budgets (#21). The first three are PRD §5.3; re-pagination is ours (a settings change
// should feel instant). Tests measure against these and *warn* when over: CI machines are shared
// and noisy, so a slow run is a signal to look, not a failure. Only a gross regression (FAIL_AT
// times the budget) fails.
export const BUDGETS = {
  /** Launch to an interactive start screen. */
  coldStartMs: 1500,
  /** Opening a book in a running app. */
  warmOpenMs: 500,
  /** Main-thread work for one page turn. */
  pageTurnMs: 16,
  /** Re-laying out a chapter after a typography change. */
  repaginateMs: 200,
} as const;

export type Budget = keyof typeof BUDGETS;
export const FAIL_AT = 10;

export interface BudgetResult {
  name: Budget;
  ms: number;
  budget: number;
  over: boolean;
  gross: boolean;
}

export function checkBudget(name: Budget, ms: number): BudgetResult {
  const budget = BUDGETS[name];
  const result = { name, ms: Math.round(ms * 10) / 10, budget, over: ms > budget, gross: ms > budget * FAIL_AT };
  if (result.over) {
    const msg = `${name} ${result.ms} ms is over its ${budget} ms budget`;
    // GitHub shows workflow commands as annotations on the run and the PR.
    console.log(process.env.CI ? `::warning title=Performance budget::${msg}` : `warning: ${msg}`);
  }
  return result;
}

/** The value at a percentile (0–1) of a list. */
export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}
