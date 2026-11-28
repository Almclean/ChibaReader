// Real-app E2E (#10): drives the built Tauri app (WebView2 on Windows, WebKitGTK on Linux)
// through tauri-driver.
//   npm run test:e2e:build && npm run test:e2e
//
// tauri-driver hands `args` to the webview, not the app process, so books are opened through
// the E2E-only `__chibaTest.openPath` hook, which uses the same Rust registration and
// `book://` protocol as the dialog, drag-drop and file-association paths.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { spawn } from "node:child_process";
import { AppSession, appBinary, startDriver, waitForDriver } from "./webdriver.ts";
import { checkBudget } from "../budgets.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const fixture = (name: string) => join(root, "tests/fixtures/generated", `${name}.epub`);
const shotsDir = join(root, "test-results/e2e");

// E2E builds use their own identifier (src-tauri/tauri.e2e.conf.json), so this is a test-only
// library store, never the user's. Start every run from an empty store.
const e2eDataDir =
  process.platform === "win32"
    ? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "dev.chibareader.e2e")
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "dev.chibareader.e2e")
      : join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "dev.chibareader.e2e");
rmSync(e2eDataDir, { recursive: true, force: true });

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

test("opening an EPUB while the app runs hands it to the open window (#60)", async () => {
  await withApp("single-instance", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    // What the OS does on a double-click: start the app again with the book.
    const second = spawn(appBinary, [fixture("epub2-ncx")], { cwd: root, stdio: "ignore" });
    const code = await new Promise<number | null>((resolve) => second.on("exit", resolve));
    assert.equal(code, 0, "the second launch exits");
    assert.equal(await app.waitFor<string>(title), "Old Map Room");
  });
});

test("cold start and warm open stay within budget (#21)", async () => {
  // Launch to an interactive start screen, timed inside the app from navigation start (polled, so
  // up to one poll late). Starting the WebDriver session isn't counted: on Linux CI,
  // WebKitWebDriver alone takes ~28 s to create one, which is the driver, not the app.
  const t = performance.now();
  await withApp("perf", async (app) => {
    const sessionMs = Math.round(performance.now() - t);
    const ready = await app.waitFor<number>(
      `return !!window.__chibaTest && !!document.querySelector('[data-testid="open-button"]') && performance.now()`,
    );
    const cold = checkBudget("coldStartMs", ready);
    console.log(`app perf: WebDriver session ready after ${sessionMs} ms (not counted)`);
    // Opening a book in the running app, timed inside it: the second open is the warm one.
    await openBook(app, "epub2-ncx");
    await app.waitFor<string>(title);
    const warmMs = await app.execAsync<number>(
      `const t = performance.now(); window.__chibaTest.openPath(arguments[0]).then(() => done(performance.now() - t), () => done(-1))`,
      fixture("basic"),
    );
    assert.ok(warmMs > 0, "the book opened");
    const warm = checkBudget("warmOpenMs", warmMs);
    console.log(`app perf: coldStartMs ${cold.ms}/${cold.budget}, warmOpenMs ${warm.ms}/${warm.budget}`);
    for (const r of [cold, warm]) assert.ok(!r.gross, `${r.name} ${r.ms} ms is far over its ${r.budget} ms budget`);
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
    assert.match(message, /not a readable EPUB or PDF/i);
  });
});

const click = (app: AppSession, selector: string) =>
  app.exec(`document.querySelector(arguments[0]).click(); return true`, selector);

const openSettingsSection = async (app: AppSession, id: string) => {
  await click(app, '[data-testid="settings-button"]');
  await app.waitFor(`return !!document.querySelector('[data-testid="settings-screen"]')`);
  await click(app, `[data-testid="settings-nav-${id}"]`);
};

/** Picks one option from a row of buttons on the settings screen. */
const pickOption = (app: AppSession, id: string, label: string) =>
  app.exec(
    `[...document.querySelectorAll('[data-testid="setting-' + arguments[0] + '"] button')].find((b) => b.textContent.trim() === arguments[1]).click(); return true`,
    id,
    label,
  );

test("resumes at the saved position after a relaunch (#16)", async () => {
  let saved = 0;
  await withApp("resume-1", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    for (let i = 0; i < 6; i++) {
      await app.exec(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`);
      await new Promise((r) => setTimeout(r, 250));
    }
    ({ f: saved } = await app.waitFor<{ f: number }>(progress(0)));
    await new Promise((r) => setTimeout(r, 1000)); // position save is debounced
  });
  await withApp("resume-2", async (app) => {
    await openBook(app, "long-chapter");
    const { f } = await app.waitFor<{ f: number }>(progress(0));
    assert.ok(Math.abs(f - saved) < 0.02, `resumed at ${f}, expected ${saved}`);
  });
});

test("typography settings apply and persist (#18)", async () => {
  await withApp("typography-1", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    await click(app, '[data-testid="typography-button"]');
    const before = await app.waitFor<string>(`return document.querySelector('[data-testid="font-size"]')?.textContent`);
    await click(app, 'button[aria-label="Larger text"]');
    await click(app, 'button[aria-label="Larger text"]');
    const after = await app.waitFor<string>(
      `const t = document.querySelector('[data-testid="font-size"]')?.textContent; return t !== ${JSON.stringify(before)} && t`,
    );
    assert.equal(parseInt(after), parseInt(before) + 2);
    // The book itself picked up the new size.
    const bookSize = await app.waitFor<string>(
      `return window.__chibaTest.bookFontSize() === ${JSON.stringify(after)} && window.__chibaTest.bookFontSize()`,
    );
    assert.equal(bookSize, after);
  });
  await withApp("typography-2", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    await click(app, '[data-testid="typography-button"]');
    const size = await app.waitFor<string>(`return document.querySelector('[data-testid="font-size"]')?.textContent`);
    assert.ok(parseInt(size) > 19, `font size persisted (${size})`);
  });
});

test("choosing a font changes the book's text, even over publisher fonts", async () => {
  await withApp("font", async (app) => {
    await openBook(app, "publisher-fonts");
    await app.waitFor<string>(title);
    await click(app, '[data-testid="typography-button"]');
    const font = (label: string) =>
      `[...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.startsWith(${JSON.stringify(label)}))`;
    const paragraphFont = (expected: string) =>
      `const f = window.__chibaTest.bookParagraphFont(); return f && f.includes(${JSON.stringify(expected)}) && f`;
    await app.exec(`${font("Atkinson Hyperlegible")}.click()`);
    await app.waitFor<string>(paragraphFont("Chiba Atkinson"));
    await app.exec(`${font("Book's font")}.click()`);
    await app.waitFor<string>(paragraphFont("Trebuchet MS"));
  });
});

test("text is hyphenated even where the WebView has no dictionaries (#20)", async () => {
  await withApp("hyphenation", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    const h = await app.waitFor<{ mode: string; softHyphens: boolean }>(
      `const h = window.__chibaTest.bookHyphenation(); return h.mode && h`,
    );
    // WebView2 ships no hyphenation dictionaries, so Windows must use the soft-hyphen fallback.
    if (process.platform === "win32") assert.equal(h.mode, "fallback");
    assert.equal(h.softHyphens, h.mode === "fallback");
  });
});

test("mixing an interface palette with a page palette applies and persists (#24, #27)", async () => {
  // Sepia page (#f1e5cc / #3d2f20) under the Neon Noir interface.
  const sepia = `const c = window.__chibaTest.bookColors(); return c && c.background === "rgb(241, 229, 204)" && c`;
  await withApp("theme-1", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    await click(app, '[data-testid="theme-button"]');
    await click(app, '[data-testid="theme-tab-mix"]');
    await click(app, '[data-testid="chrome-noir"]');
    await click(app, '[data-testid="page-sepia"]');
    const c = await app.waitFor<{ ink: string }>(sepia);
    assert.equal(c.ink, "rgb(61, 47, 32)");
    assert.equal(
      await app.exec(`return getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()`),
      "#ff2e88",
    );
    // The save goes out as the page repaints. Closing before it lands loses it on slower machines.
    const saved = () =>
      app.execAsync<string | null>(
        `window.__TAURI_INTERNALS__.invoke("get_pref", { key: "theme" }).then(done, () => done(null))`,
      );
    for (let i = 0; i < 50 && !(await saved())?.includes('"sepia"'); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match((await saved()) ?? "", /"sepia"/, "the sepia page was saved");
  });
  await withApp("theme-2", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    await app.waitFor(sepia);
    assert.equal(await app.exec(`return document.documentElement.dataset.theme`), "noir/sepia");
  });
});

test("effects can be turned off, persist, and never touch the reading page (#28, #29)", async () => {
  const attrs = `const d = document.documentElement.dataset; return d.grain && { grain: d.grain, grid: d.grid, glow: d.glow, motion: d.motion, backdrop: d.backdrop ?? null }`;
  await withApp("effects-1", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    const on = await app.waitFor<Record<string, string>>(attrs);
    assert.equal(on.grain, "on");
    // The reading frame has no grain, grid or glow: only the chrome around it.
    const frame = await app.exec<{ image: string; before: string }>(
      `const f = document.querySelector(".frame"); return { image: getComputedStyle(f).backgroundImage, before: getComputedStyle(f, "::before").content }`,
    );
    assert.equal(frame.image, "none");
    assert.ok(frame.before === "none" || frame.before === "normal", frame.before);
    await openSettingsSection(app, "appearance");
    await click(app, '[data-testid="setting-grain"]');
    await pickOption(app, "motion", "Off");
    const off = await app.waitFor<Record<string, string>>(
      `const d = document.documentElement.dataset; return d.grain === "off" && d.motion === "off" && d`,
    );
    assert.equal(off.grid, "off");
    assert.equal(off.glow, "on");
    // Mica: offered only where Rust reports support (Windows 11), and active when switched on.
    const micaOffered = await app.exec<boolean>(`return !!document.querySelector('[data-testid="setting-mica"]')`);
    if (micaOffered) {
      await click(app, '[data-testid="setting-mica"]');
      await app.waitFor(`return document.documentElement.dataset.backdrop === "mica"`);
    } else {
      assert.equal(await app.exec(`return document.documentElement.dataset.backdrop ?? null`), null);
    }
  });
  await withApp("effects-2", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    const saved = await app.waitFor<Record<string, string>>(
      `const d = document.documentElement.dataset; return d.grain === "off" && d`,
    );
    assert.equal(saved.motion, "off");
  });
});

test("library: add a folder, browse shelves, search, and open a book (#32–#36)", async () => {
  const cards = `document.querySelectorAll('[data-testid="book-card"]')`;
  await withApp("library", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    await app.execAsync(
      `window.__chibaTest.addFolder(arguments[0]).then(() => done(true), (e) => done(String(e)))`,
      join(root, "tests/fixtures/generated"),
    );
    await app.waitFor(
      `return document.querySelector('[data-testid="scan-status"]')?.textContent.includes("Indexed")`,
      60_000,
    );
    // Every readable fixture is on the shelves; the truncated one never joins the library.
    const titles = await app.waitFor<string[]>(
      `const t = [...${cards}].map((c) => c.textContent); return t.length >= 10 && t`,
    );
    assert.ok(titles.some((t) => t.includes("The Quiet Archive")));
    assert.ok(!titles.some((t) => t.toLowerCase().includes("malformed")), "unreadable file left out");
    // The cover thumbnail loads through the book:// protocol (CSP img-src, /cover/<key> route).
    await app.waitFor(
      `const img = [...${cards}].find((c) => c.textContent.includes("The Quiet Archive"))?.querySelector("img");
       return !!img && img.complete && img.naturalWidth > 0`,
    );
    // Search narrows the shelves.
    await app.exec(
      `const s = document.querySelector('[data-testid="library-search"]'); s.value = "mirror"; s.dispatchEvent(new Event("input", { bubbles: true }))`,
    );
    const found = await app.waitFor<string[]>(
      `const t = [...${cards}].map((c) => c.textContent); return t.length === 1 && t`,
    );
    assert.ok(found[0].includes("Mirror Stacks"));
    // Opening from the shelf.
    await app.exec(`${cards}[0].click()`);
    assert.equal(await app.waitFor<string>(title), "Mirror Stacks");
    // Progress saves 400 ms after the book settles, and the shelves test below needs this book
    // to count as being read. Closing sooner loses the save on slower machines.
    await app.waitFor(progress());
    await new Promise((r) => setTimeout(r, 1000));
  });
  // Folders persist, and a relaunch rescans without losing the shelves.
  await withApp("library-2", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    await app.waitFor(`return ${cards}.length >= 10`);
  });
});

/** A copy of a fixture with its own title, so its content (the library's identity for a book)
 *  is unique to this test: the shared fixtures folder holds the originals. */
function uniqueEpub(name: string, title: string, to: string) {
  const files = unzipSync(readFileSync(fixture(name)));
  const opf = Object.keys(files).find((p) => p.endsWith(".opf"))!;
  files[opf] = strToU8(strFromU8(files[opf]).replace(/<dc:title>[^<]*<\/dc:title>/, `<dc:title>${title}</dc:title>`));
  writeFileSync(to, zipSync(files));
}

test("library folders are watched: added and deleted books update the shelves (#33)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiba-watch-"));
  uniqueEpub("kindle-tables", "Watched Shelf One", join(dir, "one.epub"));
  const shelfTitles = `return [...document.querySelectorAll('[data-testid="book-card"]')].map((c) => c.textContent).join("|")`;
  try {
    await withApp("watch", async (app) => {
      await app.waitFor(`return !!window.__chibaTest`);
      await app.execAsync(
        `window.__chibaTest.addFolder(arguments[0]).then(() => done(true), (e) => done(String(e)))`,
        dir,
      );
      await app.waitFor(`const t = (() => { ${shelfTitles} })(); return t.includes("Watched Shelf One") && t`, 30_000);
      // A book copied in while the app runs appears by itself...
      uniqueEpub("rtl", "Watched Shelf Two", join(dir, "new arrival.epub"));
      await app.waitFor(`const t = (() => { ${shelfTitles} })(); return t.includes("Watched Shelf Two") && t`, 30_000);
      // ...and a deleted, never-opened book leaves.
      rmSync(join(dir, "one.epub"));
      await app.waitFor(`const t = (() => { ${shelfTitles} })(); return !t.includes("Watched Shelf One") && t`, 30_000);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("removing a book: from the library only, or its file to the bin (#136)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chiba-remove-"));
  uniqueEpub("kindle-tables", "Removable Keep File", join(dir, "keep.epub"));
  uniqueEpub("rtl", "Removable To Bin", join(dir, "bin.epub"));
  const shelfTitles = `return [...document.querySelectorAll('[data-testid="book-card"]')].map((c) => c.textContent).join("|")`;
  const shelf = (check: string) => `const t = (() => { ${shelfTitles} })(); return (${check}) && t`;
  const removeVia = async (app: AppSession, title: string, choice: string) => {
    await app.exec(
      `[...document.querySelectorAll('[data-testid="book-card"]')].find((c) => c.textContent.includes(arguments[0])).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 300, clientY: 300 }))`,
      title,
    );
    await click(app, '[data-testid="menu-remove"]');
    await click(app, `[data-testid="${choice}"]`);
  };
  try {
    await withApp("remove", async (app) => {
      await app.waitFor(`return !!window.__chibaTest`);
      await app.execAsync(
        `window.__chibaTest.addFolder(arguments[0]).then(() => done(true), (e) => done(String(e)))`,
        dir,
      );
      await app.waitFor(shelf(`t.includes("Removable Keep File") && t.includes("Removable To Bin")`), 30_000);

      // From the library only: the book leaves the shelves and its file stays.
      await removeVia(app, "Removable Keep File", "menu-remove-library");
      await app.waitFor(shelf(`!t.includes("Removable Keep File")`));
      assert.ok(existsSync(join(dir, "keep.epub")), "the file is kept");
      // The watcher re-indexes the touched file; a later arrival shows the folder was scanned.
      const later = new Date(Date.now() + 5000);
      utimesSync(join(dir, "keep.epub"), later, later);
      uniqueEpub("basic", "Removable Marker", join(dir, "marker.epub"));
      await app.waitFor(shelf(`t.includes("Removable Marker")`), 30_000);
      await new Promise((r) => setTimeout(r, 1000));
      assert.ok(
        !(await app.exec<string>(shelfTitles)).includes("Removable Keep File"),
        "a rescan doesn't bring it back",
      );

      // Settings offers it back.
      await openSettingsSection(app, "library");
      assert.match(
        await app.waitFor<string>(`return document.querySelector('[data-testid="removed-books"]')?.textContent`),
        /1 book was removed/,
      );
      await click(app, '[data-testid="restore-removed"]');
      await app.waitFor(`return !document.querySelector('[data-testid="removed-books"]')`);
      await click(app, '[data-testid="settings-back"]');
      await app.waitFor(shelf(`t.includes("Removable Keep File")`));

      // To the bin, from the card's ⋯ button: the book leaves and so does its file.
      await app.exec(
        `[...document.querySelectorAll('[data-testid="book-card"]')].find((c) => c.textContent.includes("Removable To Bin")).parentElement.querySelector('[data-testid="book-more"]').click()`,
      );
      await click(app, '[data-testid="menu-remove"]');
      await click(app, '[data-testid="menu-remove-file"]');
      await app.waitFor(shelf(`!t.includes("Removable To Bin")`));
      assert.ok(!existsSync(join(dir, "bin.epub")), "the file went to the bin");
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shelves: a collection holds chosen books, a smart shelf follows its rule (#36)", async () => {
  const cards = `[...document.querySelectorAll('[data-testid="book-card"]')]`;
  const shelfTitles = `return ${cards}.map((c) => c.textContent).join("|")`;
  const setValue = (sel: string, value: string) =>
    `const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true }))`;
  await withApp("shelves-1", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    // The fixtures folder (added by the library test) is on the shelves.
    await app.waitFor(`return ${cards}.length >= 10`);
    await click(app, '[data-testid="new-shelf"]');
    await app.exec(setValue('[data-testid="shelf-name"]', "Favourites"));
    await click(app, '[data-testid="shelf-create"]');
    await app.waitFor(`return !!document.querySelector('[data-testid="shelf-Favourites"]')`);
    // Right-click a book and put it on the collection.
    await app.exec(
      `${cards}.find((c) => c.textContent.includes("Old Map Room")).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 300, clientY: 300 }))`,
    );
    await app.waitFor(`return !!document.querySelector('[data-testid="book-menu"]')`);
    await app.exec(
      `[...document.querySelectorAll('[data-testid="book-menu"] [role="menuitemcheckbox"]')].find((b) => b.textContent.includes("Favourites")).click()`,
    );
    await click(app, '[data-testid="shelf-Favourites"]');
    const onFavourites = await app.waitFor<string[]>(
      `const t = ${cards}.map((c) => c.textContent); return t.length === 1 && t`,
    );
    assert.ok(onFavourites[0].includes("Old Map Room"));
    // A smart shelf from the Reading filter.
    await app.exec(`[...document.querySelectorAll('[data-testid="shelves"] [role="radio"]')][0].click()`);
    await click(app, '[data-testid="filter-reading"]');
    await click(app, '[data-testid="new-shelf"]');
    await app.exec(setValue('[data-testid="shelf-name"]', "In progress"));
    await click(app, '[data-testid="shelf-smart"]');
    await click(app, '[data-testid="shelf-create"]');
    await app.waitFor(`return !!document.querySelector('[data-testid="shelf-In progress"]')`);
  });
  await withApp("shelves-2", async (app) => {
    await app.waitFor(`return !!document.querySelector('[data-testid="shelf-In progress"]')`);
    await click(app, '[data-testid="shelf-In progress"]');
    // Books opened by earlier tests are "reading"; never-opened fixtures are not.
    const t = await app.waitFor<string>(`const t = (() => { ${shelfTitles} })(); return t.length > 0 && t`);
    assert.ok(t.includes("Mirror Stacks"), t);
    assert.ok(!t.includes("Fixed-Width Tables"), t);
    await click(app, '[data-testid="shelf-Favourites"]');
    await app.waitFor(
      `const t = (() => { ${shelfTitles} })(); return t.includes("Old Map Room") && !t.includes("Mirror")`,
    );
  });
});

test("editing a book's details persists, survives rescans and can be reset (#39)", async () => {
  const cards = `[...document.querySelectorAll('[data-testid="book-card"]')]`;
  const titlesOnShelf = `return ${cards}.map((c) => c.textContent).join("|")`;
  const setValue = (sel: string, value: string) =>
    `const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true }))`;
  const openMenuOn = (title: string) =>
    `${cards}.find((c) => c.textContent.includes(${JSON.stringify(title)})).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 300, clientY: 300 }))`;
  await withApp("edit-1", async (app) => {
    await app.waitFor(`return ${cards}.length >= 10`);
    await app.exec(openMenuOn("Things That Do Not Fit"));
    await click(app, '[data-testid="menu-edit"]');
    await app.waitFor(`return !!document.querySelector('[data-testid="edit-book"]')`);
    await app.exec(setValue('[data-testid="edit-title"]', "Things That Fit Now"));
    await app.exec(setValue('[data-testid="edit-series"]', "Layout Trials"));
    await click(app, '[data-testid="edit-save"]');
    await app.waitFor(
      `const t = (() => { ${titlesOnShelf} })(); return t.includes("Things That Fit Now") && t.includes("Layout Trials") && t`,
    );
  });
  await withApp("edit-2", async (app) => {
    // The startup rescan rewrites indexed metadata; the edit still wins.
    await app.waitFor(`const t = (() => { ${titlesOnShelf} })(); return t.includes("Things That Fit Now") && t`);
    await app.exec(openMenuOn("Things That Fit Now"));
    await click(app, '[data-testid="menu-edit"]');
    await app.exec(
      `[...document.querySelectorAll('[data-testid="edit-book"] button')].find((b) => b.textContent.includes("Reset")).click()`,
    );
    await app.waitFor(
      `const t = (() => { ${titlesOnShelf} })(); return t.includes("Things That Do Not Fit") && !t.includes("Layout Trials") && t`,
    );
  });
});

test("books stream from disk through range requests (#76)", async () => {
  await withApp("streaming", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    const stats = await app.waitFor<{ requests: number; bytes: number }>(`return window.__chibaTest.streamStats()`);
    assert.ok(stats.requests > 1, `range requests: ${stats.requests}`);
    const size = statSync(fixture("long-chapter")).size;
    assert.ok(stats.bytes < size, `read ${stats.bytes} of ${size} bytes`);
    // Still a fully working book: turn a page.
    const { f: start } = await app.waitFor<{ f: number }>(progress());
    await app.exec(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))`);
    await app.waitFor(progress(start));
  });
});

test("full-text search finds a book by its contents and opens it at the match (#38)", async () => {
  await withApp("fulltext", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    // Text indexing runs in the background after the startup scan.
    const hits = `document.querySelector('[data-testid="text-hits"]')`;
    await app.waitFor(
      `const s = document.querySelector('[data-testid="library-search"]');
       if (!${hits}) { s.value = "classed span"; s.dispatchEvent(new Event("input", { bubbles: true })); }
       return !!${hits} && ${hits}.textContent.includes("House Typefaces")`,
      90_000,
    );
    assert.ok(await app.exec<boolean>(`return !!${hits}.querySelector("mark")`), "query words are highlighted");
    await app.exec(
      `[...${hits}.querySelectorAll("button")].find((b) => b.textContent.includes("House Typefaces")).click()`,
    );
    assert.equal(await app.waitFor<string>(title), "House Typefaces");
  });
});

test("the glow around the page takes the cover's colour, and can be turned off (#31)", async () => {
  await withApp("tint", async (app) => {
    // basic.epub has a navy-to-cyan cover.
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    const tint = await app.waitFor<string>(`return window.__chibaTest.tint()`);
    assert.match(tint, /^#[0-9a-f]{6}$/);
    const b = parseInt(tint.slice(5, 7), 16);
    const r = parseInt(tint.slice(1, 3), 16);
    assert.ok(b > r, `a blue-ish tint from the cover: ${tint}`);
    // The page itself is never tinted.
    const page = await app.exec<{ frame: string; palette: string }>(
      `const probe = document.createElement("div"); probe.style.background = "var(--page)"; document.body.append(probe);
       const palette = getComputedStyle(probe).backgroundColor; probe.remove();
       return { frame: getComputedStyle(document.querySelector(".frame")).backgroundColor, palette }`,
    );
    assert.equal(page.frame, page.palette);
    await openSettingsSection(app, "appearance");
    await click(app, '[data-testid="setting-tint"]');
    await app.waitFor(`return window.__chibaTest.tint() === null`);
  });
});

test("footnotes open in a popover over the page (#40)", async () => {
  await withApp("footnote", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    const { f: before } = await app.waitFor<{ f: number }>(progress());
    await app.waitFor(`return window.__chibaTest.clickInBook('a[href^="#fn"], a[epub\\\\:type="noteref"]')`);
    await app.waitFor(`return document.querySelector('[data-testid="footnote"]').classList.contains("open")`);
    // The note's own view renders the note text (soft hyphens aside).
    await app.waitFor(
      `const v = document.querySelector('[data-testid="footnote"] foliate-view');
       const doc = v?.renderer?.getContents?.()[0]?.doc;
       return !!doc && doc.body.textContent.replaceAll("\\u00ad", "").includes("Footnote 1.")`,
    );
    const { f: after } = await app.waitFor<{ f: number }>(progress(-1));
    assert.equal(after, before, "reading position unchanged");
    await app.exec(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
    await app.waitFor(`return !document.querySelector('[data-testid="footnote"]').classList.contains("open")`);
  });
});

test("in-book search lists matches and jumps to one (#41)", async () => {
  await withApp("book-search", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    await app.exec(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true }))`);
    await app.waitFor(`return !!document.querySelector('[data-testid="book-search"]')`);
    await app.exec(
      `const s = document.querySelector('[data-testid="book-search"]'); s.value = "CHAPTER"; s.dispatchEvent(new Event("input", { bubbles: true })); s.form.requestSubmit()`,
    );
    const status = await app.waitFor<string>(
      `const t = document.querySelector('[data-testid="search-status"]')?.textContent; return t && !t.includes("…") && t`,
    );
    assert.match(status, /[1-9]\d*\s+matches/);
    const { f: start } = await app.waitFor<{ f: number }>(progress());
    // The last match is in a later chapter.
    await app.exec(`[...document.querySelectorAll('[data-testid="search-panel"] .hit')].at(-1).click()`);
    await app.waitFor(progress(start + 0.05));
  });
});

test("pictures open in a zoomable lightbox (#44)", async () => {
  await withApp("lightbox", async (app) => {
    await openBook(app, "image-pages");
    await app.waitFor<string>(title);
    await app.waitFor(`return window.__chibaTest.clickInBook("#plate_1")`);
    await app.waitFor(`return !!document.querySelector('[data-testid="lightbox-image"]')?.complete`);
    await click(app, 'button[aria-label="Zoom in"]');
    assert.equal(
      await app.waitFor<string>(`return document.querySelector('[data-testid="lightbox-zoom"]').textContent`),
      "125%",
    );
    // Rotate (#133): a quarter turn is applied, and the turned picture still fits on screen.
    await click(app, 'button[aria-label="Reset zoom"]');
    await click(app, 'button[aria-label="Rotate right"]');
    const fits = `const img = document.querySelector('[data-testid="lightbox-image"]');
      const r = img.getBoundingClientRect();
      const s = img.parentElement.getBoundingClientRect();
      return /rotate\\(90deg\\)/.test(img.style.transform) &&
        r.left >= s.left - 1 && r.top >= s.top - 1 && r.right <= s.right + 1 && r.bottom <= s.bottom + 1 &&
        Math.abs(r.top + r.bottom - s.top - s.bottom) < 4`;
    await app.waitFor(fits);
    await app.exec(
      `document.querySelector('[data-testid="lightbox"]').dispatchEvent(new KeyboardEvent("keydown", { key: "R", bubbles: true }))`,
    );
    await app.waitFor(
      `return /rotate\\(0deg\\)/.test(document.querySelector('[data-testid="lightbox-image"]').style.transform)`,
    );
    await app.exec(
      `document.querySelector('[data-testid="lightbox"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`,
    );
    await app.waitFor(`return !document.querySelector('[data-testid="lightbox"]')`);
  });
});

/** Print the reader's position, its bookmarks and the stored position, so a red run on CI can be
 *  compared with a green one (#42, #73). */
async function logReaderState(app: AppSession, label: string) {
  const state = await app.exec(`return window.__chibaTest.readerState()`).catch((e) => String(e));
  const saved = await app
    .execAsync(
      `window.__TAURI_INTERNALS__.invoke("open_book", { path: arguments[0] }).then((b) => done(b.saved), (e) => done(String(e)))`,
      fixture("long-chapter"),
    )
    .catch((e) => String(e));
  console.log(`reader-state ${label} ${JSON.stringify({ saved, state })}`);
}

test("highlights, notes, bookmarks and quote cards (#42, #47)", async () => {
  const items = `document.querySelectorAll('[data-testid="annotation-item"]')`;
  const pressed = `return document.querySelector('[data-testid="bookmark-button"]').getAttribute("aria-pressed") === "true"`;
  await withApp("annotations-1", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    // Select text: the toolbar appears; pick a colour.
    await app.waitFor(`return window.__chibaTest.selectInBook("p", 30)`);
    await click(app, '[data-testid="highlight-2"]');
    await app.waitFor(`return !document.querySelector('[data-testid="selection-toolbar"]')`);
    // A second selection gets a note.
    await app.waitFor(`return window.__chibaTest.selectInBook("p + p", 20)`);
    await click(app, '[data-testid="add-note"]');
    await app.exec(
      `const t = document.querySelector('[data-testid="note-input"]'); t.value = "Worth rereading"; t.dispatchEvent(new Event("input", { bubbles: true }))`,
    );
    await click(app, '[data-testid="note-save"]');
    // Bookmark this page.
    await click(app, '[data-testid="bookmark-button"]');
    await app.waitFor(pressed);
    await logReaderState(app, "bookmarked");
    // The notes panel lists all three.
    await click(app, '[data-testid="notes-button"]');
    await app.waitFor(`return ${items}.length === 3`);
    assert.ok(
      (
        await app.exec<string>(`return document.querySelector('[data-testid="annotations-panel"]').textContent`)
      ).includes("Worth rereading"),
    );
    // A quote card renders the highlight in the current palette.
    await app.waitFor(`return window.__chibaTest.selectInBook("p", 30)`);
    await click(app, '[data-testid="quote-card"]');
    await app.waitFor(
      `const c = document.querySelector('[data-testid="quote-canvas"]'); return !!c && c.width === 1080 && c.height >= 560`,
    );
    // The position is saved once it has been still for a moment, and the panel's re-layout keeps
    // moving it until just now. The app is killed here, not quit: without this wait the relaunch
    // reopens at an earlier test's position, whose re-layout can start a page after the bookmark.
    const stored = () =>
      app.execAsync<boolean>(
        `const here = window.__chibaTest.readerState().location?.cfi;
         window.__TAURI_INTERNALS__.invoke("open_book", { path: arguments[0] })
           .then((b) => done(!!here && b.saved?.cfi === here), () => done(false))`,
        fixture("long-chapter"),
      );
    for (let i = 0; i < 50 && !(await stored()); i++) await new Promise((r) => setTimeout(r, 100));
    await logReaderState(app, "before-relaunch");
    assert.ok(await stored(), "the reading position was saved");
  });
  await withApp("annotations-2", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    await logReaderState(app, "reopened");
    await click(app, '[data-testid="notes-button"]');
    await app.waitFor(`return ${items}.length === 3`);
    // Unbookmark from the toolbar: the panel follows.
    await app.waitFor(pressed).then(
      () => logReaderState(app, "restored"),
      async (e) => {
        await logReaderState(app, "restored-failed");
        throw e;
      },
    );
    await click(app, '[data-testid="bookmark-button"]');
    await app.waitFor(`return ${items}.length === 2`);
  });
});

test("lookup defines English words offline, and asks before going online (#45)", async () => {
  await withApp("lookup", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    // The first word of the first paragraph is "Archive".
    await app.waitFor(`return window.__chibaTest.selectInBook("p", 7)`);
    await click(app, '[data-testid="lookup-button"]');
    // The bundled dictionary answers at once, with nothing sent anywhere.
    const offline = await app.waitFor<string>(
      `return document.querySelector('[data-testid="offline-senses"]')?.textContent`,
    );
    assert.ok(/depository|records/i.test(offline), offline);
    // Online lookup still explains what is sent and waits for consent.
    await app.waitFor(`return !!document.querySelector('[data-testid="lookup-allow"]')`);
    const text = await app.exec<string>(`return document.querySelector('[data-testid="lookup"]').textContent`);
    assert.ok(text.includes("Wiktionary and Wikipedia"), text);
    // Not allowing closes it without a request; lookup stays off.
    await app.exec(
      `[...document.querySelectorAll('[data-testid="lookup"] button')].find((b) => b.textContent === "Not now").click()`,
    );
    await app.waitFor(`return !document.querySelector('[data-testid="lookup"]')`);
  });
});

test("time left appears in the HUD (#43)", async () => {
  await withApp("time-left", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    const t = await app.waitFor<string>(`return document.querySelector('[data-testid="time-left"]')?.textContent`);
    assert.match(t, /min left|h \d+ min left/);
    const note = await app.exec<string>(`return document.querySelector('[data-testid="time-left"]').title`);
    assert.ok(note.includes("reading speed"), note);
  });
});

test("zero-chrome, focus ruler and session timer (#48, #49, #51)", async () => {
  await withApp("comfort", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    await openSettingsSection(app, "comfort");
    await pickOption(app, "hide-chrome", "2 s");
    await click(app, '[data-testid="setting-ruler"]');
    await click(app, '[data-testid="setting-session-timer"]');
    await app.exec(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
    // The ruler sits on a line and moves down with the arrow key.
    const y0 = await app.waitFor<number>(
      `const r = document.querySelector('[data-testid="ruler"]'); return r && r.getBoundingClientRect().top`,
    );
    const stage = await app.exec<number>(`return document.querySelector(".frame").getBoundingClientRect().height`);
    await app.exec(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }))`);
    await app.waitFor(`return document.querySelector('[data-testid="ruler"]').getBoundingClientRect().top > ${y0}`);
    // Two seconds of stillness: the interface fades, without the page changing size.
    await app.waitFor(`return document.querySelector('[data-testid="main"]').dataset.chrome === "hidden"`, 8000);
    assert.equal(
      await app.exec<number>(`return document.querySelector(".frame").getBoundingClientRect().height`),
      stage,
    );
    await app.exec(`window.dispatchEvent(new MouseEvent("mousemove"))`);
    await app.waitFor(`return document.querySelector('[data-testid="main"]').dataset.chrome === "shown"`);
    // Session timer readout.
    assert.match(
      await app.waitFor<string>(`return document.querySelector('[data-testid="session"]')?.textContent`),
      /\d+ min read/,
    );
  });
});

test("read aloud speaks the page and pauses and resumes from the player (#52)", async () => {
  await withApp("read-aloud", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    // Earlier tests may have left this book mid-way; reading starts from the page on screen.
    await app.exec(`return window.__chibaTest.goToFraction(0).then(() => true)`);
    // A silent engine: CI machines may have no voices, and tests shouldn't talk. It goes first
    // because the button stays disabled until there is something to speak with.
    await app.exec(`window.__chibaTest.silentSpeech()`);
    await app.waitFor(
      `return document.querySelector('[data-testid="read-aloud-button"]') && !document.querySelector('[data-testid="read-aloud-button"]').disabled`,
    );
    await click(app, '[data-testid="read-aloud-button"]');
    await app.waitFor(`return window.__chibaTest.spoken().length >= 3`);
    assert.equal(await app.exec<string>(`return window.__chibaTest.readAloudState()`), "playing");
    const first = await app.exec<string[]>(`return window.__chibaTest.spoken().slice(0, 2)`);
    assert.equal(first[0], "Chapter 1", JSON.stringify(first));
    // Pause from the player, then resume on the same sentence.
    await click(app, '[data-testid="read-aloud-play"]');
    await app.waitFor(`return window.__chibaTest.readAloudState() === "paused"`);
    const n = await app.exec<number>(`return window.__chibaTest.spoken().length`);
    const last = await app.exec<string>(`return window.__chibaTest.spoken().at(-1)`);
    await click(app, '[data-testid="read-aloud-play"]');
    await app.waitFor(`return window.__chibaTest.spoken().length > ${n}`);
    const spoken = await app.exec<string[]>(`return window.__chibaTest.spoken()`);
    assert.equal(spoken[n], last, JSON.stringify(spoken.slice(n - 2)));
    // Closing the player stops reading.
    await click(app, '[data-testid="read-aloud-button"]');
    await app.waitFor(`return window.__chibaTest.readAloudState() === "stopped"`);
    assert.equal(await app.exec(`return !!document.querySelector('[data-testid="read-aloud-bar"]')`), false);
  });
});

test("warmth warms the page and schedules switch themes by time of day (#50)", async () => {
  const pageRgb = `const c = window.__chibaTest.bookColors(); return c && c.background`;
  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  await withApp("day-night", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    await click(app, '[data-testid="theme-button"]');
    await click(app, '[data-testid="preset-noir"]');
    const before = await app.waitFor<string>(`const b = (() => { ${pageRgb} })(); return b === "rgb(22, 22, 29)" && b`);
    await app.exec(
      `const s = document.querySelector('[data-testid="warmth"]'); s.value = "100"; s.dispatchEvent(new Event("input", { bubbles: true }))`,
    );
    const warmed = await app.waitFor<string>(
      `const b = (() => { ${pageRgb} })(); return b !== ${JSON.stringify(before)} && b`,
    );
    const [r, , b] = warmed.match(/\d+/g)!.map(Number);
    assert.ok(r > 22 && b < 29, `warmer and less blue: ${warmed}`);
    await app.exec(
      `const s = document.querySelector('[data-testid="warmth"]'); s.value = "0"; s.dispatchEvent(new Event("input", { bubbles: true }))`,
    );
    // Night is now (night began an hour ago, day starts in an hour): Paper by day, Neon Noir by night.
    const now = new Date();
    await openSettingsSection(app, "comfort");
    await pickOption(app, "schedule", "Set times");
    const times = `[data-testid="settings-screen"] input[type="time"]`;
    await app.waitFor(`return document.querySelectorAll('${times}').length === 2`);
    await app.exec(
      `const [day, night] = document.querySelectorAll('[data-testid="settings-screen"] select'); day.value = "paper"; day.dispatchEvent(new Event("change", { bubbles: true }));
       night.value = "noir"; night.dispatchEvent(new Event("change", { bubbles: true }));
       const [dayFrom, nightFrom] = document.querySelectorAll('${times}');
       dayFrom.value = ${JSON.stringify(hhmm(new Date(now.getTime() + 3_600_000)))}; dayFrom.dispatchEvent(new Event("change", { bubbles: true }));
       nightFrom.value = ${JSON.stringify(hhmm(new Date(now.getTime() - 3_600_000)))}; nightFrom.dispatchEvent(new Event("change", { bubbles: true }));`,
    );
    await app.waitFor(`return document.documentElement.dataset.theme === "noir/noir"`);
    // Swap the times: it's day now.
    await app.exec(
      `const [dayFrom, nightFrom] = document.querySelectorAll('${times}');
       dayFrom.value = ${JSON.stringify(hhmm(new Date(now.getTime() - 3_600_000)))}; dayFrom.dispatchEvent(new Event("change", { bubbles: true }));
       nightFrom.value = ${JSON.stringify(hhmm(new Date(now.getTime() + 3_600_000)))}; nightFrom.dispatchEvent(new Event("change", { bubbles: true }));`,
    );
    await app.waitFor(`return document.documentElement.dataset.theme === "paper/paper"`);
    await pickOption(app, "schedule", "Off");
  });
});

test("contents drawer navigates to a chapter (#17)", async () => {
  await withApp("toc", async (app) => {
    await openBook(app, "basic");
    await app.waitFor<string>(title);
    await click(app, '[data-testid="toc-button"]');
    await app.waitFor(
      `return [...document.querySelectorAll('[data-testid="toc"] button')].some(b => b.textContent.includes('Chapter 3'))`,
    );
    await app.exec(
      `[...document.querySelectorAll('[data-testid="toc"] button')].find(b => b.textContent.includes('Chapter 3')).click(); return true`,
    );
    await app.waitFor<boolean>(`return /Chapter 3/i.test(document.querySelector('.chapter')?.textContent ?? '')`);
  });
});

test("update checks can be turned off, and stay off (#61)", async () => {
  const box = `document.querySelector('[data-testid="setting-auto-update"]')`;
  const footerVersion = `return /v\\d+\\./.test(document.querySelector("footer").textContent)`;
  await withApp("updates-off", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    await app.waitFor(footerVersion);
    await openSettingsSection(app, "about");
    await app.waitFor(
      `return /\\d+\\.\\d+\\.\\d+/.test(document.querySelector('[data-testid="settings-version"]')?.textContent)`,
    );
    if (process.platform === "linux") {
      // Outside an AppImage, Linux copies update through the system: no updater, no toggle (#62).
      assert.equal(await app.exec<boolean>(`return ${box} === null`), true);
      return;
    }
    await app.waitFor(`return ${box}?.getAttribute("aria-checked") === "true"`);
    await click(app, '[data-testid="setting-auto-update"]');
    await app.waitFor(`return ${box}.getAttribute("aria-checked") === "false"`);
  });
  if (process.platform === "linux") return;
  await withApp("updates-off-relaunch", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    await app.waitFor(footerVersion);
    await openSettingsSection(app, "about");
    await app.waitFor(`return ${box}?.getAttribute("aria-checked") === "false"`);
    await click(app, '[data-testid="setting-auto-update"]');
  });
});

test("the app shows the third-party licences the build bundled (#155)", async () => {
  await withApp("licences", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    await openSettingsSection(app, "about");
    await app.waitFor(`return !!document.querySelector('[data-testid="settings-licences"]')`);
    await click(app, '[data-testid="settings-licences"]');
    const text = await app.waitFor<string>(
      `return document.querySelector('[data-testid="licences-text"]')?.textContent || null`,
    );
    // The hand-maintained notices, a Rust crate, an npm package and a vendored library, each
    // with licence text.
    for (const expected of ["WordNet 3.1", "tauri ", "svelte ", "foliate-js", "Apache License", "SIL OPEN FONT"]) {
      assert.ok(text.includes(expected), `licences should mention ${expected}`);
    }
    await click(app, '[data-testid="licences-back"]');
    await app.waitFor(`return !!document.querySelector('[data-testid="settings-version"]')`);
  });
});

test("the settings screen applies changes, remembers them and keeps keys from the book (#119)", async () => {
  const fontSize = `document.querySelector('[data-testid="setting-font-size"]')`;
  const online = `document.querySelector('[data-testid="setting-online-lookup"]')`;
  const setSize = (px: number) =>
    `const r = ${fontSize}; r.value = ${px}; r.dispatchEvent(new Event("input", { bubbles: true }));`;
  const pressKey = (key: string) =>
    `document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "${key}", bubbles: true }))`;
  await withApp("settings", async (app) => {
    await openBook(app, "basic");
    await app.waitFor(progress());
    await openSettingsSection(app, "reading");
    assert.equal(await app.exec<boolean>(`return document.querySelector("main").inert`), true, "the book is inert");

    // A slider applies straight to the open book.
    await app.exec(setSize(26));
    await app.waitFor(`return window.__chibaTest.bookFontSize() === "26px"`);

    // Page-turn keys stay away from the book while settings are open.
    await new Promise((r) => setTimeout(r, 800));
    const before = await app.exec<{ f: number }>(progress());
    await app.exec(pressKey("ArrowRight"));
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(await app.exec<{ f: number }>(progress()), before, "the page did not turn");

    // Online lookup can be switched on, and off again.
    await click(app, '[data-testid="settings-nav-lookup"]');
    await app.waitFor(`return ${online}?.getAttribute("aria-checked") === "false"`);
    await click(app, '[data-testid="setting-online-lookup"]');
    await app.waitFor(`return ${online}.getAttribute("aria-checked") === "true"`);

    // Escape returns to the book.
    await app.exec(pressKey("Escape"));
    await app.waitFor(`return document.querySelector('[data-testid="settings-screen"]') === null`);
    assert.equal(await app.exec<boolean>(`return document.querySelector("main").inert`), false);
  });
  await withApp("settings-relaunch", async (app) => {
    await app.waitFor(`return !!window.__chibaTest`);
    await openSettingsSection(app, "reading");
    await app.waitFor(`return ${fontSize}?.value === "26"`);
    await click(app, '[data-testid="settings-nav-lookup"]');
    await app.waitFor(`return ${online}?.getAttribute("aria-checked") === "true"`);
    await click(app, '[data-testid="setting-online-lookup"]');
    await app.waitFor(`return ${online}.getAttribute("aria-checked") === "false"`);
    // Leave the next tests on the default size.
    await click(app, '[data-testid="settings-nav-reading"]');
    await app.waitFor(`return !!${fontSize}`);
    await app.exec(setSize(19));
    await new Promise((r) => setTimeout(r, 300));
  });
});

test("continuous scroll replaces page turns and is remembered (#15)", async () => {
  const flow = `return window.__chibaTest.bookFlow()`;
  const turnButtons = `return document.querySelectorAll("button.turn").length`;
  await withApp("scrolled-1", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    assert.equal(await app.exec<string>(flow), "paginated");
    assert.equal(await app.exec<number>(turnButtons), 2);
    await click(app, '[data-testid="typography-button"]');
    await click(app, '[data-testid="toggle-scrolled"]');
    await app.waitFor(`return window.__chibaTest.bookFlow() === "scrolled"`);
    assert.equal(await app.exec<number>(turnButtons), 0, "no page-turn buttons while scrolling");
    assert.equal(
      await app.exec<boolean>(`return document.querySelector('[data-testid="toggle-spread"]').disabled`),
      true,
      "two-page spread doesn't apply",
    );
  });
  await withApp("scrolled-2", async (app) => {
    await openBook(app, "long-chapter");
    await app.waitFor<string>(title);
    await app.waitFor(`return window.__chibaTest.bookFlow() === "scrolled"`);
    // Back to pages, so later tests start from the default.
    await click(app, '[data-testid="typography-button"]');
    await click(app, '[data-testid="toggle-scrolled"]');
    await app.waitFor(`return window.__chibaTest.bookFlow() === "paginated"`);
  });
});

test("recently opened books are listed on the start screen", async () => {
  await withApp("recent", async (app) => {
    await openBook(app, "epub2-ncx");
    await app.waitFor<string>(title);
    await app.execAsync(`window.__chibaTest.backToLibrary().then(() => done(true))`);
    await app.waitFor<boolean>(
      `return document.querySelector('[data-testid="recent-books"]')?.textContent.includes('Old Map Room')`,
    );
    // Books that failed to open (earlier tests) never join the library.
    assert.equal(
      await app.exec(`return document.querySelector('[data-testid="recent-books"]').textContent.includes('malformed')`),
      false,
    );
  });
});
