// Real-app E2E (#10): drives the built Tauri app (WebView2 on Windows, WebKitGTK on Linux)
// through tauri-driver.
//   npm run test:e2e:build && npm run test:e2e
//
// tauri-driver hands `args` to the webview, not the app process, so books are opened through
// the E2E-only `__chibaTest.openPath` hook, which uses the same Rust registration and
// `book://` protocol as the dialog, drag-drop and file-association paths.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { AppSession, startDriver, waitForDriver } from "./webdriver.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const fixture = (name: string) => join(root, "tests/fixtures/generated", `${name}.epub`);
const shotsDir = join(root, "test-results/e2e");

const driver = startDriver();
before(() => waitForDriver());
after(() => driver.kill());

async function withApp(name: string, fn: (app: AppSession) => Promise<void>) {
  const app = await AppSession.launch();
  try {
    await fn(app);
  } finally {
    mkdirSync(shotsDir, { recursive: true });
    await app
      .screenshot()
      .then((png) => writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(png, "base64")))
      .catch(() => {});
    await app.close();
  }
}

async function openBook(app: AppSession, name: string) {
  await app.waitFor(`return !!window.__chibaTest`);
  await app.execAsync(
    `window.__chibaTest.openPath(arguments[0]).then(() => done(true), () => done(false))`,
    fixture(name),
  );
}

const title = `return document.querySelector('[data-testid="book-title"]')?.textContent?.trim()`;
// Wrapped in an object so a fraction of 0 still counts as "ready" for waitFor.
const progress = (above = -1) =>
  `const f = document.querySelector('[data-testid="progress"]')?.dataset.fraction;
   return f !== undefined && f !== "" && Number(f) > ${above} ? { f: Number(f) } : null`;

test("starts empty, then opens a book and turns pages", async () => {
  await withApp("open-and-turn", async (app) => {
    assert.ok(await app.waitFor<boolean>(`return !!document.querySelector('[data-testid="open-button"]')`));
    await openBook(app, "basic");
    assert.equal(await app.waitFor<string>(title), "The Quiet Archive");
    const { f: start } = await app.waitFor<{ f: number }>(progress());
    await app.exec(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`);
    const { f: next } = await app.waitFor<{ f: number }>(progress(start));
    assert.ok(next > start, `progress should advance (${start} → ${next})`);
  });
});

test("book scripts never run (CSP)", async () => {
  await withApp("csp", async (app) => {
    await openBook(app, "scripted");
    assert.equal(await app.waitFor<string>(title), "Do Not Run");
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(await app.exec(`return window.__bookScriptRan === true`), false);
  });
});

test("a damaged EPUB shows a friendly error", async () => {
  await withApp("malformed", async (app) => {
    await openBook(app, "malformed");
    const message = await app.waitFor<string>(
      `return document.querySelector('[data-testid="error"]')?.textContent?.trim()`,
    );
    assert.match(message, /damaged|not a readable EPUB/i);
  });
});

test("a file that is not an EPUB is rejected by Rust", async () => {
  await withApp("not-epub", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    await app.execAsync(
      `window.__chibaTest.openPath(arguments[0]).then(() => done(true), () => done(false))`,
      join(root, "package.json"),
    );
    const message = await app.waitFor<string>(
      `return document.querySelector('[data-testid="error"]')?.textContent?.trim()`,
    );
    assert.match(message, /not an EPUB/i);
  });
});
