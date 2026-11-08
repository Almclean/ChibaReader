// Corpus HTML report (#9): ranks the worst books and shows Chromium and WebKit screenshots
// side by side. Reads the results written by run.ts; writes a local, self-contained page.
//
//   npm run corpus:report -- [--corpus private|public|fixtures] [--shots N]
//     --shots N   screenshot the N worst books in both engines (default 25, 0 to skip)
//
// The report stays in git-ignored test-results/corpus/<corpus>/ and is never published:
// it contains titles and screenshots of the owner's books.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium, webkit, type BrowserType } from "@playwright/test";
import { createServer } from "vite";
import type { RunRecord, Status } from "./invariants.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    corpus: { type: "string" },
    shots: { type: "string", default: "25" },
  },
});
const corpus = args.corpus ?? (process.env.CHIBA_CORPUS ? "private" : "public");
const outDir = join(root, "test-results/corpus", corpus);
const summaryPath = join(outDir, "summary.json");
if (!existsSync(summaryPath)) {
  console.error(`No results for "${corpus}" yet. Run the corpus first.`);
  process.exit(1);
}

interface Row {
  key: string;
  status: Status;
  divergence: number | null;
  verdicts: Record<string, { status: Status; issues: string[] } | null>;
  issueCount: number;
}
const summary = JSON.parse(readFileSync(summaryPath, "utf8")) as {
  books: number;
  pass: number;
  warn: number;
  fail: number;
  divergent: number;
  durationMin: number;
  openMs: { p50: number; p95: number; max: number };
  /** Added in #21; absent in older summaries. */
  perf?: {
    turnMs: { p50: number; p95: number; max: number };
    repaginateMs: { p50: number; p95: number; max: number };
  };
  budgets?: { pageTurnMs: number; repaginateMs: number; warmOpenMs: number };
  rows: Row[];
};
const engines = ["chromium", "webkit"];
const records = Object.fromEntries(
  engines.map((e) => {
    const map = new Map<string, RunRecord>();
    const file = join(outDir, `results-${e}.jsonl`);
    if (existsSync(file))
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const rec = JSON.parse(line) as RunRecord;
          map.set(rec.key, rec);
        } catch {
          // torn line from an interrupted run
        }
      }
    return [e, map];
  }),
);

// ---- history / trend ---------------------------------------------------------------------
const historyPath = join(outDir, "history.jsonl");
const previous = existsSync(historyPath)
  ? readFileSync(historyPath, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { at: string; books: number; pass: number; warn: number; fail: number })
      .at(-1)
  : undefined;
const now = {
  at: new Date().toISOString(),
  books: summary.books,
  pass: summary.pass,
  warn: summary.warn,
  fail: summary.fail,
};
if (
  !previous ||
  previous.pass !== now.pass ||
  previous.warn !== now.warn ||
  previous.fail !== now.fail ||
  previous.books !== now.books
)
  appendFileSync(historyPath, JSON.stringify(now) + "\n");

// ---- screenshots -------------------------------------------------------------------------
const shotsDir = join(outDir, "shots");
mkdirSync(shotsDir, { recursive: true });
const shotName = (key: string, engine: string) =>
  `${createHash("sha1").update(key).digest("hex").slice(0, 12)}-${engine}.jpg`;

/** Where to look: the first section with layout offenders, else a failed CFI check, else the start. */
const target = (rec?: RunRecord): string | number | undefined => {
  const r = rec?.report;
  if (!r) return undefined;
  const bad = r.sections.find((s) => s.clipped + s.tooWide + s.sliced > 0 || s.error);
  if (bad) return (bad as { offenderCfi?: string }).offenderCfi ?? bad.index;
  const cfi = r.cfi.find((c) => !c.ok);
  return cfi?.expected || undefined;
};

const shotCount = Number(args.shots);
const worst = summary.rows.filter((r) => r.status !== "pass").slice(0, shotCount);
if (worst.length) {
  const server = await createServer({
    configFile: join(root, "packages/reader-core/harness/vite.config.ts"),
    server: { port: 5176, strictPort: false },
    logLevel: "error",
  });
  await server.listen();
  const baseUrl = server.resolvedUrls!.local[0];
  const types: Record<string, BrowserType> = { chromium, webkit };
  for (const engine of engines) {
    const browser = await types[engine].launch();
    for (const row of worst) {
      const rec = records[engine].get(row.key);
      if (!rec?.report) continue;
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      try {
        await page.goto(baseUrl);
        await page.waitForFunction(() => !!window.harness);
        const url = `/books/${corpus}/${row.key.split("/").map(encodeURIComponent).join("/")}`;
        await Promise.race([
          page.evaluate(
            // Open at the problem section, then jump to its first offending element.
            ([u, start]) =>
              window.harness
                .open(u, { layout: { animated: false }, startAt: start ?? undefined })
                .then(() => window.harness.revealOffender()),
            [url, target(rec) ?? null] as const,
          ),
          new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 60_000)),
        ]);
        await page.waitForTimeout(600);
        await page.screenshot({ path: join(shotsDir, shotName(row.key, engine)), type: "jpeg", quality: 70 });
      } catch {
        // No screenshot for this engine; the report shows a placeholder.
      } finally {
        await page.close();
      }
    }
    await browser.close();
    console.log(`${engine}: screenshots done`);
  }
  await server.close();
}

// ---- HTML --------------------------------------------------------------------------------
const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

const rowHtml = (row: Row) => {
  const cells = engines.map((e) => {
    const rec = records[e].get(row.key);
    const v = row.verdicts[e];
    return { rec, v };
  });
  const pages = cells.map((c) => c.rec?.report?.totalPages ?? "—").join(" / ");
  const open = cells.map((c) => (c.rec?.report ? `${c.rec.report.openMs}` : "—")).join(" / ");
  const div = row.divergence === null ? "—" : `${(row.divergence * 100).toFixed(1)}%`;
  const issues = cells
    .map(
      (c, i) =>
        `<div class="eng"><b>${engines[i]}</b> ${c.rec?.report?.hyphenation ? `<small>hyphenation: ${c.rec.report.hyphenation}</small> · ` : ""}${c.v?.issues.length ? c.v.issues.map(esc).join("; ") : "no issues"}</div>`,
    )
    .join("");
  const samples = cells
    .map((c, i) => {
      const secs = (c.rec?.report?.sections ?? []).filter((s) => s.samples.length || s.error);
      if (!secs.length) return "";
      return `<div class="eng"><b>${engines[i]}</b><ul>${secs
        .slice(0, 6)
        .map((s) => `<li>section ${s.index}: ${esc(s.error ?? s.samples.join(", "))}</li>`)
        .join("")}</ul></div>`;
    })
    .join("");
  const shots = engines
    .map((e) => {
      // Embedded so the report is one self-contained file that can be moved or opened anywhere.
      const file = join(shotsDir, shotName(row.key, e));
      return existsSync(file)
        ? `<figure><img loading="lazy" src="data:image/jpeg;base64,${readFileSync(file).toString("base64")}" alt="${e} rendering"><figcaption>${e}</figcaption></figure>`
        : "";
    })
    .join("");
  return `<details class="row" data-status="${row.status}" data-div="${row.divergence !== null && row.divergence > 0.15 ? 1 : 0}" data-key="${esc(row.key.toLowerCase())}">
<summary><span class="badge ${row.status}">${row.status}</span><span class="title">${esc(row.key)}</span><span class="num">${pages}</span><span class="num">${div}</span><span class="num">${open}</span></summary>
<div class="body">${issues}${samples}${shots ? `<div class="shots">${shots}</div>` : ""}</div>
</details>`;
};

const delta = (k: "pass" | "warn" | "fail") => {
  if (!previous) return "";
  const d = summary[k] - previous[k];
  return d ? ` <span class="delta">${d > 0 ? "+" : ""}${d}</span>` : "";
};

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Corpus report — ${esc(corpus)}</title>
<style>
:root{--bg:#0b1020;--surface:#0e1426;--raised:#151c34;--line:rgba(92,225,230,.14);--ui:#d6dae6;--muted:#8f97ad;--accent:#5ce1e6;--brass:#c9a227;--fail:#ff6aa2;--warn:#ffb347}
body{margin:0;background:var(--bg);color:var(--ui);font:14px/1.5 "Segoe UI",system-ui,sans-serif}
main{max-width:1280px;margin:0 auto;padding:32px 16px}
h1{font-weight:500;margin:0 0 4px}.kicker{font:11px ui-monospace,monospace;letter-spacing:.3em;color:var(--accent)}
.stats{display:flex;flex-wrap:wrap;gap:12px;margin:20px 0}
.stat{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px 16px;min-width:120px}
.stat b{display:block;font:24px ui-monospace,monospace}.stat span{color:var(--muted);font-size:12px}
.delta{font-size:12px;color:var(--muted)}
.tools{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 16px}
.tools button,.tools input{height:36px;border-radius:18px;border:1px solid var(--line);background:transparent;color:var(--ui);padding:0 14px;font:inherit}
.tools button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:rgba(92,225,230,.1)}
.tools input{flex:1;min-width:200px}
.head,.row summary{display:grid;grid-template-columns:72px 1fr 120px 80px 120px;gap:12px;align-items:center;padding:10px 14px}
.head{color:var(--muted);font:11px ui-monospace,monospace;letter-spacing:.12em}
.row{background:var(--surface);border:1px solid var(--line);border-radius:10px;margin-bottom:6px}
.row summary{cursor:pointer;list-style:none}.row summary::-webkit-details-marker{display:none}
.title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.num{font:12px ui-monospace,monospace;color:var(--muted);text-align:right}
.badge{font:11px ui-monospace,monospace;text-transform:uppercase;letter-spacing:.1em;text-align:center;border-radius:10px;padding:2px 0;border:1px solid}
.badge.fail{color:var(--fail)}.badge.warn{color:var(--warn)}.badge.pass{color:var(--accent)}
.body{padding:4px 14px 16px;border-top:1px solid var(--line)}.eng{margin-top:8px}.eng b{color:var(--brass);font-weight:500;margin-right:6px}
.eng ul{margin:4px 0 0;padding-left:18px;color:var(--muted);font:12px ui-monospace,monospace}
.shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-top:12px}
figure{margin:0}img{width:100%;border-radius:6px;border:1px solid var(--line)}figcaption{color:var(--muted);font-size:12px;margin-top:4px}
@media (max-width:700px){.head{display:none}.row summary{grid-template-columns:64px 1fr}.row summary .num{display:none}}
</style></head>
<body><main>
<div class="kicker">CHIBAREADER · CORPUS REPORT</div>
<h1>${esc(corpus)} corpus — ${summary.books} books</h1>
<div style="color:var(--muted)">Generated ${esc(now.at.slice(0, 16).replace("T", " "))} · local only, never committed</div>
<div class="stats">
<div class="stat"><b style="color:var(--accent)">${summary.pass}${delta("pass")}</b><span>pass</span></div>
<div class="stat"><b style="color:var(--warn)">${summary.warn}${delta("warn")}</b><span>warn</span></div>
<div class="stat"><b style="color:var(--fail)">${summary.fail}${delta("fail")}</b><span>fail</span></div>
<div class="stat"><b>${summary.divergent}</b><span>page-count divergence &gt;15%</span></div>
<div class="stat"><b>${summary.openMs.p50}<small> / ${summary.openMs.p95}</small></b><span>open ms p50 / p95</span></div>
${
  summary.perf
    ? `<div class="stat"><b>${summary.perf.turnMs.p50}<small> / ${summary.perf.turnMs.p95}</small></b><span>page turn ms p50 / p95 (budget ${summary.budgets?.pageTurnMs ?? "—"})</span></div>
<div class="stat"><b>${summary.perf.repaginateMs.p50}<small> / ${summary.perf.repaginateMs.p95}</small></b><span>re-pagination ms p50 / p95 (budget ${summary.budgets?.repaginateMs ?? "—"})</span></div>`
    : ""
}
</div>
<div class="tools" role="toolbar" aria-label="Filter">
<button aria-pressed="false" data-f="fail">Fail</button><button aria-pressed="false" data-f="warn">Warn</button><button aria-pressed="false" data-f="div">Divergent</button><button aria-pressed="true" data-f="all">All</button>
<input type="search" placeholder="Filter by title or author" aria-label="Filter by title or author">
</div>
<div class="head"><span>STATUS</span><span>BOOK</span><span style="text-align:right">PAGES C / W</span><span style="text-align:right">DIVERGE</span><span style="text-align:right">OPEN MS C / W</span></div>
<div id="rows">${summary.rows.map(rowHtml).join("\n")}</div>
</main>
<script>
const rows=[...document.querySelectorAll('.row')];let f='all';const q=document.querySelector('.tools input');
const apply=()=>{const t=q.value.toLowerCase();for(const r of rows){const ok=(f==='all'||(f==='div'?r.dataset.div==='1':r.dataset.status===f))&&r.dataset.key.includes(t);r.hidden=!ok}};
for(const b of document.querySelectorAll('.tools button'))b.onclick=()=>{f=b.dataset.f;for(const o of document.querySelectorAll('.tools button'))o.setAttribute('aria-pressed',o===b);apply()};
q.oninput=apply;
</script>
</body></html>`;

const reportPath = join(outDir, "report.html");
writeFileSync(reportPath, html);
console.log(`Report: ${relative(root, reportPath)}\n${pathToFileURL(reportPath).href}`);
process.exit(0);
