// Windows E2E diagnostics (#73). On GitHub's Windows runners every WebDriver session fails with
// "DevToolsActivePort file doesn't exist", while the same build passes locally. This launches
// the E2E app directly with WebView2's remote debugging on, then reports:
//   - whether the app stays up (and what it printed if it didn't),
//   - whether WebView2 answers on the debugging port (WebView2 itself can start),
//   - where WebView2 wrote DevToolsActivePort, if anywhere.
// Run: node tests/e2e/diagnose-webview2.ts. It never fails the job; it only reports.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { appBinary } from "./webdriver.ts";

const PORT = 9333;
const log = (...a: unknown[]) => console.log("[webview2]", ...a);

if (process.platform !== "win32") {
  log("Windows only; skipping.");
  process.exit(0);
}
if (!existsSync(appBinary)) {
  log(`missing ${appBinary}: run npm run test:e2e:build first`);
  process.exit(0);
}

const findFiles = (dir: string, name: string, depth = 5): string[] => {
  if (depth < 0 || !existsSync(dir)) return [];
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry);
    if (entry === name) out.push(path);
    try {
      if (statSync(path).isDirectory()) out.push(...findFiles(path, name, depth - 1));
    } catch {
      // Unreadable entries are skipped.
    }
  }
  return out;
};

log("runtime:", process.env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER ?? "(system Evergreen runtime)");
const started = Date.now();
const app = spawn(appBinary, [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
app.stdout.on("data", (d) => (output += d));
app.stderr.on("data", (d) => (output += d));
let exited: number | null | undefined;
app.on("exit", (code) => (exited = code));

let version: unknown = null;
for (let i = 0; i < 80 && version === null && exited === undefined; i++) {
  await new Promise((r) => setTimeout(r, 250));
  version = await fetch(`http://127.0.0.1:${PORT}/json/version`)
    .then((r) => r.json())
    .catch(() => null);
}
const seconds = ((Date.now() - started) / 1000).toFixed(1);
if (exited !== undefined) log(`the app exited after ${seconds}s with code ${exited}`);
else log(`the app is running after ${seconds}s`);
log(
  version
    ? `WebView2 answers on the debugging port: ${JSON.stringify(version)}`
    : "WebView2 never answered on the debugging port",
);
const local = process.env.LOCALAPPDATA ?? "";
const ports = [
  ...findFiles(join(local, "dev.chibareader.e2e"), "DevToolsActivePort"),
  ...findFiles(process.env.TEMP ?? "", "DevToolsActivePort", 3),
];
log(ports.length ? `DevToolsActivePort files: ${ports.join(", ")}` : "no DevToolsActivePort file found");
if (output.trim()) log("app output:\n" + output.trim().slice(0, 4000));
app.kill();
process.exit(0);
