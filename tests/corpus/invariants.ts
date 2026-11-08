// Turns raw inspection reports into pass/warn/fail verdicts (#8). Thresholds live here so
// they are reviewed like code.
import type { BookReport } from "../../packages/reader-core/harness/inspect";

export const thresholds = {
  /** Sections whose content is cut off at the page edge. */
  maxClipped: 0,
  /** Elements wider than a column. */
  maxTooWide: 0,
  /** Images/SVG split across columns. */
  maxSliced: 0,
  maxBrokenImages: 0,
  maxFontErrors: 0,
  /** Time to first page, ms. */
  maxOpenMs: 5000,
  /** Slowest section load, ms. */
  maxSectionMs: 3000,
  /** Relative page-count difference between Chromium and WebKit. */
  maxPageDivergence: 0.15,
};

export type Status = "pass" | "warn" | "fail";

export interface RunRecord {
  key: string;
  sig: string;
  engine: string;
  status: "ok" | "fatal" | "timeout" | "crash";
  report?: BookReport;
  error?: string;
  pageErrors?: string[];
  wallMs: number;
  at: string;
}

export interface Verdict {
  status: Status;
  issues: string[];
}

const worse = (a: Status, b: Status): Status =>
  a === "fail" || b === "fail" ? "fail" : a === "warn" || b === "warn" ? "warn" : "pass";

export function classify(rec: RunRecord): Verdict {
  if (rec.status !== "ok" || !rec.report)
    return { status: "fail", issues: [`${rec.status}: ${rec.error ?? "unknown"}`] };
  const r = rec.report;
  const issues: string[] = [];
  let status: Status = "pass";
  const flag = (s: Status, msg: string) => {
    status = worse(status, s);
    issues.push(msg);
  };
  const sum = (k: "clipped" | "tooWide" | "sliced" | "brokenImages" | "fontErrors") =>
    r.sections.reduce((n, s) => n + s[k], 0);

  const errored = r.sections.filter((s) => s.error);
  if (errored.length) flag("fail", `${errored.length} section(s) failed: ${errored[0].error}`);
  if (sum("clipped") > thresholds.maxClipped) flag("fail", `${sum("clipped")} clipped element(s)`);
  if (sum("tooWide") > thresholds.maxTooWide) flag("warn", `${sum("tooWide")} element(s) wider than a column`);
  if (sum("sliced") > thresholds.maxSliced) flag("warn", `${sum("sliced")} image(s) split across columns`);
  if (sum("brokenImages") > thresholds.maxBrokenImages) flag("warn", `${sum("brokenImages")} broken image(s)`);
  if (sum("fontErrors") > thresholds.maxFontErrors) flag("warn", `${sum("fontErrors")} font(s) failed to load`);
  // Older result files predate the `scripts` field; treat it as zero.
  const scripts = r.sections.reduce((n, s) => n + (s.scripts ?? 0), 0);
  if (scripts) issues.push(`${scripts} script(s) in book, blocked by CSP (info)`);
  const badCfi = r.cfi.filter((c) => !c.ok);
  if (badCfi.length) flag("fail", `${badCfi.length}/${r.cfi.length} CFI round-trip(s) failed`);
  if (r.openMs > thresholds.maxOpenMs) flag("warn", `slow open ${r.openMs}ms`);
  const slowest = Math.max(0, ...r.sections.map((s) => s.loadMs));
  if (slowest > thresholds.maxSectionMs) flag("warn", `slow section ${slowest}ms`);
  if (r.errors.length || rec.pageErrors?.length)
    flag("warn", `page errors: ${[...r.errors, ...(rec.pageErrors ?? [])][0]}`);
  return { status, issues };
}

/** Relative page-count difference between engines, or null when not comparable. */
export function divergence(a?: RunRecord, b?: RunRecord): number | null {
  const pa = a?.report?.totalPages;
  const pb = b?.report?.totalPages;
  if (!pa || !pb || a?.report?.fixedLayout) return null;
  return Math.abs(pa - pb) / Math.max(pa, pb);
}
