// Corpus runner (#7): inspects every EPUB in a corpus in Chromium and WebKit side by side.
//
//   npm run corpus -- [options]
//     --corpus private|public|fixtures   default: private if CHIBA_CORPUS is set, else public
//     --engines chromium,webkit          default: both
//     --workers N                        pages per engine (default 3)
//     --sample N                         deterministic sample of N books
//     --grep TEXT                        only books whose path contains TEXT
//     --keys FILE                        only books listed in FILE (one corpus key per line)
//     --retry-failed                     re-run books that did not complete last time
//     --force                            re-run selected books even if already inspected
//     --fresh                            ignore previous results
//
// Results never leave the machine: test-results/corpus/<corpus>/ (git-ignored).
// Runs are resumable: finished books are skipped unless the file changed.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, webkit, type Browser, type BrowserType } from "@playwright/test";
import { createServer } from "vite";
import { classify, divergence, thresholds, type RunRecord, type Status } from "./invariants.ts";
import { BUDGETS, percentile } from "../budgets.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const { values: args } = parseArgs({
  options: {
    corpus: { type: "string" },
    engines: { type: "string", default: "chromium,webkit" },
    workers: { type: "string", default: "3" },
    sample: { type: "string" },
    grep: { type: "string" },
    keys: { type: "string" },
    "retry-failed": { type: "boolean", default: false },
    force: { type: "boolean", default: false },
    fresh: { type: "boolean", default: false },
  },
});

const corpus = args.corpus ?? (process.env.CHIBA_CORPUS ? "private" : "public");
const corpusDir = {
  private: process.env.CHIBA_CORPUS,
  public: join(root, ".corpus-cache/public"),
  fixtures: join(root, "tests/fixtures/generated"),
}[corpus];
if (!corpusDir || !existsSync(corpusDir)) {
  console.error(
    corpus === "private"
      ? "Set CHIBA_CORPUS to your EPUB folder."
      : `Corpus folder missing for "${corpus}" (run npm run corpus:fetch / npm run fixtures).`,
  );
  process.exit(1);
}
const engines: Record<string, BrowserType> = { chromium, webkit };
const engineNames = args.engines.split(",").filter((e) => e in engines);
const workers = Math.max(1, Number(args.workers));
const outDir = join(root, "test-results/corpus", corpus);
if (args.fresh) rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// ---- book list ---------------------------------------------------------------------------
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(join(dir, d.name)) : /\.epub$/i.test(d.name) ? [join(dir, d.name)] : [],
  );
interface Book {
  key: string;
  sig: string;
  url: string;
  bytes: number;
}
let books: Book[] = walk(resolve(corpusDir)).map((file) => {
  const st = statSync(file);
  const key = relative(resolve(corpusDir), file).split(sep).join("/");
  return {
    key,
    sig: `${st.size}:${Math.round(st.mtimeMs)}`,
    url: `/books/${corpus}/${key.split("/").map(encodeURIComponent).join("/")}`,
    bytes: st.size,
  };
});
if (args.grep) books = books.filter((b) => b.key.toLowerCase().includes(args.grep!.toLowerCase()));
if (args.keys) {
  // A file of corpus keys (one per line), e.g. the books affected by one issue.
  const wanted = new Set(readFileSync(args.keys, "utf8").split(/\r?\n/).filter(Boolean));
  books = books.filter((b) => wanted.has(b.key));
}
if (args.sample) {
  const hash = (s: string) => createHash("sha1").update(s).digest("hex");
  books = books.sort((a, b) => hash(a.key).localeCompare(hash(b.key))).slice(0, Number(args.sample));
}
books.sort((a, b) => a.key.localeCompare(b.key));

// ---- previous results (resume) -----------------------------------------------------------
const resultsFile = (engine: string) => join(outDir, `results-${engine}.jsonl`);
const loadResults = (engine: string) => {
  const map = new Map<string, RunRecord>();
  if (!existsSync(resultsFile(engine))) return map;
  for (const line of readFileSync(resultsFile(engine), "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as RunRecord;
      map.set(rec.key, rec);
    } catch {
      // A torn final line from an interrupted run; the book will simply be re-run.
    }
  }
  return map;
};

// ---- harness server ----------------------------------------------------------------------
const server = await createServer({
  configFile: join(root, "packages/reader-core/harness/vite.config.ts"),
  server: { port: 5175, strictPort: false },
  logLevel: "error",
});
await server.listen();
const baseUrl = server.resolvedUrls!.local[0];

// ---- run ---------------------------------------------------------------------------------
const bookTimeout = (b: Book) => 180_000 + Math.round(b.bytes / 1_000_000) * 2_000;
const started = Date.now();
let done = 0;
const total = { value: 0 };

async function runEngine(name: string) {
  const previous = loadResults(name);
  const queue = books.filter((b) => {
    if (args.force) return true;
    const prev = previous.get(b.key);
    if (!prev || prev.sig !== b.sig) return true;
    return args["retry-failed"] && prev.status !== "ok";
  });
  total.value += queue.length;
  const skipped = books.length - queue.length;
  if (skipped) console.log(`${name}: skipping ${skipped} book(s) already inspected`);

  let browser: Browser | null = null;
  const getBrowser = async () => {
    if (!browser?.isConnected()) browser = await engines[name].launch();
    return browser;
  };

  const worker = async () => {
    for (let book = queue.shift(); book; book = queue.shift()) {
      const t0 = Date.now();
      const rec: RunRecord = { key: book.key, sig: book.sig, engine: name, status: "ok", wallMs: 0, at: "" };
      const pageErrors: string[] = [];
      let page;
      try {
        const context = await (await getBrowser()).newContext({ viewport: { width: 1280, height: 800 } });
        page = await context.newPage();
        page.on("pageerror", (e) => {
          // Keep the top of the stack: enough to locate the failing code without a full trace.
          if (!/ResizeObserver loop/.test(e.message))
            pageErrors.push([e.message, ...(e.stack ?? "").split("\n").slice(1, 4)].join(" | "));
        });
        await page.goto(baseUrl);
        await page.waitForFunction(() => !!window.harness);
        let timer: NodeJS.Timeout | undefined;
        rec.report = await Promise.race([
          page.evaluate((u) => window.harness.inspect(u), book.url),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("book timeout")), bookTimeout(book));
          }),
        ]).finally(() => clearTimeout(timer));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        rec.status = msg === "book timeout" ? "timeout" : browser?.isConnected() === false ? "crash" : "fatal";
        rec.error = msg.split("\n")[0].slice(0, 500);
      } finally {
        await page
          ?.context()
          .close()
          .catch(() => {});
      }
      rec.pageErrors = pageErrors.slice(0, 10);
      rec.wallMs = Date.now() - t0;
      rec.at = new Date().toISOString();
      appendFileSync(resultsFile(name), JSON.stringify(rec) + "\n");
      done++;
      const v = classify(rec);
      const mark = { pass: "✓", warn: "!", fail: "✗" }[v.status];
      console.log(
        `[${done}/${total.value}] ${name.padEnd(8)} ${mark} ${(rec.wallMs / 1000).toFixed(1).padStart(5)}s  ${book.key}${
          v.issues.length ? `  — ${v.issues[0]}` : ""
        }`,
      );
    }
  };
  await Promise.all(Array.from({ length: workers }, worker));
  await (browser as Browser | null)?.close();
}

console.log(
  `Corpus "${corpus}": ${books.length} book(s), engines: ${engineNames.join(", ")}, ${workers} worker(s) each`,
);
try {
  await Promise.all(engineNames.map(runEngine));
} finally {
  await server.close();
}

// ---- summary -----------------------------------------------------------------------------
const results = Object.fromEntries(engineNames.map((e) => [e, loadResults(e)]));
const keys = new Set(books.map((b) => b.key));
const rows = [...keys].map((key) => {
  const verdicts = Object.fromEntries(
    engineNames.map((e) => {
      const rec = results[e].get(key);
      return [e, rec ? classify(rec) : null];
    }),
  );
  const div = divergence(results.chromium?.get(key), results.webkit?.get(key));
  const statuses = Object.values(verdicts).map((v) => v?.status ?? "fail");
  let status: Status = statuses.includes("fail") ? "fail" : statuses.includes("warn") ? "warn" : "pass";
  if (div !== null && div > thresholds.maxPageDivergence && status === "pass") status = "warn";
  const issueCount = Object.values(verdicts).reduce((n, v) => n + (v?.issues.length ?? 1), 0);
  return { key, status, divergence: div, verdicts, issueCount };
});
const rank = { fail: 0, warn: 1, pass: 2 };
rows.sort((a, b) => rank[a.status] - rank[b.status] || b.issueCount - a.issueCount || a.key.localeCompare(b.key));

const count = (s: Status) => rows.filter((r) => r.status === s).length;
const openTimes = engineNames.flatMap((e) =>
  [...results[e].values()].filter((r) => keys.has(r.key) && r.report).map((r) => r.report!.openMs),
);
openTimes.sort((a, b) => a - b);
const pct = (p: number) => openTimes[Math.min(openTimes.length - 1, Math.floor(openTimes.length * p))] ?? 0;
// Performance (#21): every page turn and re-pagination across books and engines.
const perfs = engineNames.flatMap((e) =>
  [...results[e].values()].filter((r) => keys.has(r.key) && r.report?.perf).map((r) => r.report!.perf!),
);
const turns = perfs.flatMap((p) => p.turnMs);
const repaginations = perfs.map((p) => p.repaginateMs);
const perf = {
  turnMs: { p50: percentile(turns, 0.5), p95: percentile(turns, 0.95), max: Math.max(0, ...turns) },
  repaginateMs: {
    p50: percentile(repaginations, 0.5),
    p95: percentile(repaginations, 0.95),
    max: Math.max(0, ...repaginations),
  },
};
// Footnotes (#40): note references clicked, by outcome.
const footnotes = Object.fromEntries(
  engineNames.map((e) => {
    const checks = [...results[e].values()]
      .filter((r) => keys.has(r.key) && r.report?.footnotes)
      .map((r) => r.report!.footnotes!);
    const sum = (k: "shown" | "navigated" | "failed") => checks.reduce((n, c) => n + c[k], 0);
    return [
      e,
      {
        books: checks.filter((c) => c.refs).length,
        shown: sum("shown"),
        navigated: sum("navigated"),
        failed: sum("failed"),
      },
    ];
  }),
);
const summary = {
  corpus,
  books: rows.length,
  pass: count("pass"),
  warn: count("warn"),
  fail: count("fail"),
  openMs: { p50: pct(0.5), p95: pct(0.95), max: openTimes.at(-1) ?? 0 },
  perf,
  footnotes,
  budgets: BUDGETS,
  divergent: rows.filter((r) => r.divergence !== null && r.divergence > thresholds.maxPageDivergence).length,
  durationMin: +((Date.now() - started) / 60000).toFixed(1),
  rows,
};
writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2));

console.log(
  `\n${summary.books} books: ${summary.pass} pass, ${summary.warn} warn, ${summary.fail} fail · ` +
    `open p50 ${summary.openMs.p50}ms p95 ${summary.openMs.p95}ms · ${summary.divergent} with page-count divergence · ${summary.durationMin} min`,
);
for (const [e, f] of Object.entries(footnotes))
  console.log(
    `footnotes (${e}): ${f.books} books with notes · ${f.shown} shown, ${f.navigated} followed as links, ${f.failed} failed`,
  );
console.log(
  `page turn p50 ${perf.turnMs.p50}ms p95 ${perf.turnMs.p95}ms (budget ${BUDGETS.pageTurnMs}) · ` +
    `re-pagination p50 ${perf.repaginateMs.p50}ms p95 ${perf.repaginateMs.p95}ms (budget ${BUDGETS.repaginateMs}) · ` +
    `open p95 vs warm-open budget ${BUDGETS.warmOpenMs}ms`,
);
for (const r of rows.filter((r) => r.status !== "pass").slice(0, 25)) {
  const detail = engineNames
    .map((e) => {
      const v = r.verdicts[e];
      return v?.issues.length ? `${e}: ${v.issues.join("; ")}` : null;
    })
    .filter(Boolean)
    .join(" | ");
  const div =
    r.divergence !== null && r.divergence > thresholds.maxPageDivergence
      ? ` | pages differ ${Math.round(r.divergence * 100)}%`
      : "";
  console.log(`${r.status.toUpperCase().padEnd(4)} ${r.key}\n     ${detail}${div}`);
}
console.log(`\nFull results: ${relative(root, outDir)}`);
// Vite's watcher and browser pipes can keep the event loop alive after close.
process.exit(0);
