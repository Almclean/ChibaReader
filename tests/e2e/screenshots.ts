// Theme gallery for the docs (#25): drives the real app (E2E build) through every preset on the
// public-domain Moby-Dick sample and saves screenshots to docs/screenshots/themes/.
//   npm run corpus:fetch && npm run test:e2e:build && npm run screenshots
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { presets } from "../../src/lib/theme/palettes.ts";
import { AppSession, startDriver, waitForDriver } from "./webdriver.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const book = join(root, ".corpus-cache/public/moby-dick.epub");
const outDir = join(root, "docs/screenshots/themes");
if (!existsSync(book)) throw new Error("Run `npm run corpus:fetch` first (needs the public Moby-Dick sample).");
mkdirSync(outDir, { recursive: true });

// Start from default settings: the E2E suite leaves its last choices (e.g. "Book's font") in the
// test-only data folder.
const e2eDataDir =
  process.platform === "win32"
    ? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "dev.chibareader.e2e")
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "dev.chibareader.e2e")
      : join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "dev.chibareader.e2e");
rmSync(e2eDataDir, { recursive: true, force: true });

const driver = startDriver();
try {
  await waitForDriver();
  const app = await AppSession.launch();
  try {
    await app.waitFor(`return !!window.__chibaTest`);
    // Library ("The Stacks") in the flagship Neon Noir theme.
    await app.execAsync(
      `window.__chibaTest.addFolder(arguments[0]).then(() => done(true), () => done(false))`,
      join(root, "tests/fixtures/generated"),
    );
    await app.waitFor(
      `return document.querySelector('[data-testid="scan-status"]')?.textContent.includes("Indexed")`,
      60_000,
    );
    await new Promise((r) => setTimeout(r, 800));
    writeFileSync(join(outDir, "..", "library.png"), Buffer.from(await app.screenshot(), "base64"));
    console.log("saved library.png");

    await app.execAsync(`window.__chibaTest.openPath(arguments[0]).then(() => done(true), () => done(false))`, book);
    await app.waitFor(`return document.querySelector('[data-testid="book-title"]')?.textContent`);
    // Chapter 1 opening, a couple of pages in: real text in both columns.
    await app.execAsync(
      `Promise.resolve(window.__chibaTest.goToFraction(0.03)).then(() => done(true), () => done(true))`,
    );
    for (const p of presets) {
      await app.exec(`window.__chibaTest.setTheme(${JSON.stringify({ chrome: p.chrome, page: p.page })})`);
      await new Promise((r) => setTimeout(r, 700));
      const png = await app.screenshot();
      writeFileSync(join(outDir, `${p.id}.png`), Buffer.from(png, "base64"));
      console.log(`saved ${p.id}.png`);
    }
    // Panels, in the flagship theme.
    await app.exec(`window.__chibaTest.setTheme({ chrome: "noir", page: "noir" })`);
    const panelShot = async (name: string, clicks: string[]) => {
      for (const sel of clicks) await app.exec(`document.querySelector(${JSON.stringify(sel)}).click()`);
      await new Promise((r) => setTimeout(r, 500));
      writeFileSync(join(outDir, "..", `${name}.png`), Buffer.from(await app.screenshot(), "base64"));
      console.log(`saved ${name}.png`);
      await app.exec(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    };
    await panelShot("typography", ['[data-testid="typography-button"]']);
    await panelShot("theme-mixer", ['[data-testid="theme-button"]', '[data-testid="theme-tab-mix"]']);
  } finally {
    await app.close();
  }
} finally {
  driver.kill();
}
