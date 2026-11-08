// Minimal W3C WebDriver client for tauri-driver (#10). Enough for launching the app,
// running scripts and polling; avoids pulling in a full WebDriver framework.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const DRIVER_URL = "http://127.0.0.1:4444";

export const appBinary = join(
  root,
  "src-tauri/target/debug",
  process.platform === "win32" ? "chibareader.exe" : "chibareader",
);

export function startDriver(): ChildProcess {
  if (!existsSync(appBinary)) throw new Error(`Build the app first: npm run test:e2e:build (missing ${appBinary})`);
  const args =
    process.platform === "win32" ? ["--native-driver", join(root, ".tools/msedgedriver/msedgedriver.exe")] : [];
  // In CI, keep tauri-driver's (and the native driver's) output for diagnosing session failures (#73).
  if (!process.env.CI) return spawn("tauri-driver", args, { stdio: "ignore" });
  mkdirSync(join(root, "test-results/e2e"), { recursive: true });
  const log = openSync(join(root, "test-results/e2e/tauri-driver.log"), "a");
  return spawn("tauri-driver", args, { stdio: ["ignore", log, log] });
}

// On Linux CI an app that dies at startup leaves POST /session hanging forever; a healthy launch
// takes ~26 s there. Windows is left alone: msedgedriver answers with its own error at 60 s.
const SESSION_TIMEOUT_MS = process.platform === "linux" ? 45_000 : undefined;

async function call<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
  const res = await fetch(DRIVER_URL + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs),
  });
  const json = (await res.json()) as { value: T & { error?: string; message?: string } };
  if (!res.ok || json.value?.error) throw new Error(`${method} ${path}: ${json.value?.message ?? res.status}`);
  return json.value;
}

export async function waitForDriver(timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      await fetch(DRIVER_URL + "/status");
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error("tauri-driver did not start");
}

/** Set once the driver can't create a session at all (#73), so the rest fail at once. */
let sessionsBroken: string | undefined;

export class AppSession {
  private id: string;

  private constructor(id: string) {
    this.id = id;
  }

  /** Launch the real app with the given command-line arguments. */
  static async launch(args: string[] = []) {
    if (sessionsBroken) throw new Error(`not launched: an earlier session failed (${sessionsBroken})`);
    const create = () =>
      call<{ sessionId: string }>(
        "POST",
        "/session",
        { capabilities: { alwaysMatch: { "tauri:options": { application: appBinary, args } } } },
        SESSION_TIMEOUT_MS,
      );
    try {
      const { sessionId } = await create().catch((e: Error) => {
        if (e.name !== "TimeoutError") throw e;
        console.log("app launch hung; retrying once");
        return create();
      });
      return new AppSession(sessionId);
    } catch (e) {
      // "session not created" means the driver can't reach the WebView at all; every later
      // launch would wait out the same timeout.
      if (/session not created/i.test(String(e))) sessionsBroken = String(e);
      throw e;
    }
  }

  /** Run a synchronous script in the main window and return its result. */
  exec<T>(script: string, ...args: unknown[]) {
    return call<T>("POST", `/session/${this.id}/execute/sync`, { script, args });
  }

  /** Run an async script; it resolves by calling `done(value)`. */
  execAsync<T>(body: string, ...args: unknown[]) {
    return call<T>("POST", `/session/${this.id}/execute/async`, {
      script: `const done = arguments[arguments.length - 1]; ${body}`,
      args,
    });
  }

  /** Poll a script until it returns a truthy value. */
  async waitFor<T>(script: string, timeoutMs = 15_000): Promise<T> {
    const end = Date.now() + timeoutMs;
    let last: unknown;
    while (Date.now() < end) {
      try {
        const v = await this.exec<T>(script);
        if (v) return v;
      } catch (e) {
        last = e;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Timed out waiting for: ${script}${last ? ` (last error: ${last})` : ""}`);
  }

  screenshot(): Promise<string> {
    return call<string>("GET", `/session/${this.id}/screenshot`);
  }

  close() {
    return call("DELETE", `/session/${this.id}`).catch(() => {});
  }
}
