// Android emulator/device smoke test (#android).
//
// Uses Node 22 built-ins ONLY (zero third-party npm packages):
//   node scripts/android-smoke.mjs [path/to/app.apk]
//
// Steps:
//   1. Ensure test-results/android/ exists.
//   2. Install the APK via `adb install -r`.
//   3. Push tests/fixtures/generated/basic.epub (and sample.pdf if present) to /sdcard/Download/.
//   4. Clear logcat and launch dev.chibareader.app/.MainActivity.
//   5. Attach to the WebView DevTools socket via `adb forward tcp:9222` and verify over CDP:
//      - document.documentElement.dataset.touch === "on"
//      - typeof window.__chibaBack === "function"
//      - dictionary_define("lantern") returns non-empty senses
//      - tts_available and tts_queue_supported return true
//      - VIEW intent (or fallback import) opens basic.epub (data-reading="true", title visible)
//   6. Capture phone-portrait.png, phone-landscape.png, and tablet-landscape.png, then restore wm/rotation.
//   7. Dump `adb logcat -d` to test-results/android/logcat.txt and fail on dev.chibareader.app crashes.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const APP_ID = "dev.chibareader.app";
const MAIN_ACTIVITY = `${APP_ID}/.MainActivity`;
const CDP_PORT = Number(process.env.ANDROID_CDP_PORT || 9222);
const root = fileURLToPath(new URL("..", import.meta.url));
const outDir = join(root, "test-results/android");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(args, options = {}) {
  return execFileSync("adb", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
}

function adbBinary(args) {
  return execFileSync("adb", args, {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function findApks(dir, results = []) {
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) findApks(full, results);
    else if (entry.isFile() && entry.name.endsWith(".apk")) results.push(full);
  }
  return results;
}

function resolveApkPath(arg) {
  if (arg) {
    const fromCwd = resolve(process.cwd(), arg);
    if (existsSync(fromCwd) && statSync(fromCwd).isFile()) return fromCwd;
    const fromRoot = resolve(root, arg);
    if (existsSync(fromRoot) && statSync(fromRoot).isFile()) return fromRoot;
    throw new Error(`APK not found: ${arg}`);
  }
  const searchRoot = join(root, "src-tauri/gen/android/app/build/outputs/apk");
  const apks = findApks(searchRoot);
  if (!apks.length) {
    throw new Error(
      `No APK found under ${searchRoot}. Pass <apk-path> or run: npx tauri android build --debug --apk --target x86_64`,
    );
  }
  const score = (p) => {
    const norm = p.replaceAll("\\", "/");
    let s = 0;
    if (norm.includes("/debug/")) s += 100;
    if (norm.includes("/x86_64/")) s += 50;
    else if (norm.includes("/universal/")) s += 40;
    if (!norm.includes("-unsigned")) s += 10;
    return s;
  };
  apks.sort((a, b) => score(b) - score(a) || statSync(b).mtimeMs - statSync(a).mtimeMs);
  return apks[0];
}

async function waitFor(label, fn, timeoutMs = 30_000, intervalMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  const suffix = lastError ? ` (last error: ${lastError instanceof Error ? lastError.message : lastError})` : "";
  throw new Error(`${label}: timed out after ${timeoutMs} ms${suffix}`);
}

/**
 * Minimal RFC 6455 WebSocket fallback over node:net in case global WebSocket is unavailable.
 * Only used for localhost CDP JSON-RPC when `typeof globalThis.WebSocket !== "function"`.
 */
function openNetWebSocket(url) {
  const parsed = new URL(url);
  const key = randomBytes(16).toString("base64");
  const expectedAccept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");

  return new Promise((resolveConn, rejectConn) => {
    const socket = netConnect({ host: parsed.hostname, port: Number(parsed.port || 80) });
    let upgraded = false;
    let buf = Buffer.alloc(0);
    let fragments = [];
    const handlers = { message: [], close: [], error: [] };

    const emit = (type, value) => {
      for (const fn of handlers[type]) fn(value);
    };

    const sendFrame = (opcode, payload = Buffer.alloc(0)) => {
      const mask = randomBytes(4);
      const len = payload.length;
      const header = [];
      header.push(0x80 | opcode);
      if (len < 126) {
        header.push(0x80 | len);
      } else if (len < 65536) {
        header.push(0x80 | 126, (len >> 8) & 0xff, len & 0xff);
      } else {
        const lenBuf = Buffer.alloc(8);
        lenBuf.writeBigUInt64BE(BigInt(len));
        header.push(0x80 | 127, ...lenBuf);
      }
      const masked = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i % 4];
      socket.write(Buffer.concat([Buffer.from(header), mask, masked]));
    };

    const parseFrames = () => {
      while (buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let offset = 2;
        let len = b1 & 0x7f;
        if (len === 126) {
          if (buf.length < offset + 2) return;
          len = buf.readUInt16BE(offset);
          offset += 2;
        } else if (len === 127) {
          if (buf.length < offset + 8) return;
          len = Number(buf.readBigUInt64BE(offset));
          offset += 8;
        }
        const maskOffset = offset;
        if (masked) offset += 4;
        if (buf.length < offset + len) return;
        const payload = Buffer.from(buf.subarray(offset, offset + len));
        if (masked) {
          const m = buf.subarray(maskOffset, maskOffset + 4);
          for (let i = 0; i < payload.length; i++) payload[i] ^= m[i % 4];
        }
        buf = buf.subarray(offset + len);

        if (opcode === 0x8) {
          socket.end();
          emit("close");
          return;
        }
        if (opcode === 0x9) {
          sendFrame(0x0a, payload);
          continue;
        }
        if (opcode === 0x0a) continue;
        if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
          fragments.push(payload);
          if (fin) {
            const text = Buffer.concat(fragments).toString("utf8");
            fragments = [];
            emit("message", text);
          }
        }
      }
    };

    socket.on("error", (err) => {
      if (!upgraded) rejectConn(err);
      else emit("error", err);
    });

    socket.on("connect", () => {
      const path = `${parsed.pathname}${parsed.search}`;
      const req = [
        `GET ${path} HTTP/1.1`,
        `Host: ${parsed.host}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
        "",
        "",
      ].join("\r\n");
      socket.write(req);
    });

    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const rawHeaders = buf.subarray(0, end).toString("latin1");
        buf = buf.subarray(end + 4);
        const lines = rawHeaders.split("\r\n");
        if (!/^HTTP\/1\.1 101\b/i.test(lines[0])) {
          rejectConn(new Error(`WebSocket upgrade failed: ${lines[0]}`));
          socket.destroy();
          return;
        }
        const acceptLine = lines.find((l) => /^sec-websocket-accept:/i.test(l));
        const acceptVal = acceptLine?.split(":").slice(1).join(":").trim();
        if (acceptVal !== expectedAccept) {
          rejectConn(new Error(`Invalid Sec-WebSocket-Accept: ${acceptVal}`));
          socket.destroy();
          return;
        }
        upgraded = true;
        resolveConn({
          send: (text) => sendFrame(0x1, Buffer.from(text, "utf8")),
          close: () => {
            try {
              sendFrame(0x8);
            } catch {
              // ignore
            }
            socket.end();
          },
          on: (event, fn) => handlers[event]?.push(fn),
        });
      }
      parseFrames();
    });
  });
}

async function connectCdp(wsUrl) {
  let socket;
  let closed = false;
  if (typeof globalThis.WebSocket === "function") {
    socket = await new Promise((resolveConn, rejectConn) => {
      const ws = new globalThis.WebSocket(wsUrl);
      const timer = setTimeout(() => rejectConn(new Error(`Timed out connecting to ${wsUrl}`)), 10_000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolveConn({
          isOpen: () => !closed && ws.readyState === globalThis.WebSocket.OPEN,
          send: (text) => ws.send(text),
          close: () => {
            closed = true;
            ws.close();
          },
          on: (event, fn) => {
            if (event === "message") ws.addEventListener("message", (ev) => fn(String(ev.data)));
            else ws.addEventListener(event, fn);
          },
        });
      });
      ws.addEventListener("error", (ev) => {
        clearTimeout(timer);
        closed = true;
        rejectConn(new Error(`WebSocket error connecting to ${wsUrl}: ${ev?.message ?? "connection failed"}`));
      });
    });
  } else {
    socket = await openNetWebSocket(wsUrl);
    socket.isOpen = () => !closed;
  }

  let nextId = 1;
  const pending = new Map();

  const rejectAll = (err) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  };

  socket.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
      else entry.resolve(msg.result);
    }
  });

  socket.on("close", () => {
    closed = true;
    rejectAll(new Error("CDP WebSocket closed"));
  });

  socket.on("error", (err) => {
    closed = true;
    rejectAll(err instanceof Error ? err : new Error(String(err)));
  });

  const send = (method, params = {}, timeoutMs = 10_000) =>
    new Promise((res, rej) => {
      if (closed || (socket.isOpen && !socket.isOpen())) {
        rej(new Error("CDP WebSocket is closed"));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        rej(new Error(`CDP ${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      pending.set(id, { resolve: res, reject: rej, timer });
      try {
        socket.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        rej(err);
      }
    });

  const evaluate = async (expression, timeoutMs = 10_000) => {
    const res = await send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
      },
      timeoutMs,
    );
    if (res?.exceptionDetails) {
      const ex = res.exceptionDetails;
      throw new Error(ex.exception?.description || ex.text || "CDP evaluation exception");
    }
    return res?.result?.value;
  };

  return {
    send,
    evaluate,
    close: () => {
      closed = true;
      rejectAll(new Error("CDP WebSocket closed"));
      socket.close();
    },
  };
}

function captureScreenshot(filename) {
  const png = adbBinary(["exec-out", "screencap", "-p"]);
  if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) {
    throw new Error(`Invalid PNG screenshot returned for ${filename} (${png.length} bytes)`);
  }
  const dest = join(outDir, filename);
  writeFileSync(dest, png);
  console.log(`captured: ${dest} (${png.length} bytes)`);
}

function findCrashInLogcat(logcatText) {
  const lines = logcatText.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/(FATAL EXCEPTION|AndroidRuntime\b|Fatal signal)/i.test(line)) continue;
    const windowLines = lines.slice(i, Math.min(lines.length, i + 20));
    if (windowLines.some((w) => w.includes(APP_ID))) {
      hits.push(windowLines.join("\n"));
    }
  }
  return hits;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node scripts/android-smoke.mjs [<apk-path>]");
    process.exit(0);
  }
  const apkArg = args.find((a) => !a.startsWith("-"));
  const apkPath = resolveApkPath(apkArg);
  const basicEpub = join(root, "tests/fixtures/generated/basic.epub");
  const samplePdf = join(root, "tests/fixtures/generated/sample.pdf");
  if (!existsSync(basicEpub)) {
    throw new Error(`Missing fixture ${basicEpub}. Run: npm run fixtures`);
  }

  // 1. Ensure output dir test-results/android/
  mkdirSync(outDir, { recursive: true });
  console.log(`APK: ${apkPath}`);

  // 2. Install APK via adb install -r
  adb(["wait-for-device"]);
  try {
    adb(["shell", "am", "force-stop", APP_ID]);
  } catch {
    // ignore if not installed yet
  }
  console.log("Installing APK...");
  const installOut = adb(["install", "-r", apkPath]);
  console.log(installOut.trim());

  // 3. Push fixtures to /sdcard/Download/
  console.log("Pushing fixtures...");
  adb(["push", basicEpub, "/sdcard/Download/basic.epub"]);
  if (existsSync(samplePdf)) {
    adb(["push", samplePdf, "/sdcard/Download/sample.pdf"]);
  }

  // 4. Clear logcat and launch MainActivity
  adb(["logcat", "-c"]);
  console.log(`Launching ${MAIN_ACTIVITY}...`);
  const startOut = adb(["shell", "am", "start", "-W", "-n", MAIN_ACTIVITY]);
  console.log(startOut.trim());

  let logcat = "";
  let runError = null;
  let cdp = null;
  let forwarded = false;
  let modifiedSettings = false;
  try {
    // 5. Poll pidof + /proc/net/unix for webview_devtools_remote_<pid>, forward, and evaluate CDP checks
    const connectAppCdp = async ({ excludeTargetId = null, targetTimeoutMs = 20_000 } = {}) => {
      const pid = await waitFor(
        "WebView DevTools socket",
        () => {
          let rawPid;
          try {
            rawPid = adb(["shell", "pidof", APP_ID]).trim();
          } catch {
            return null;
          }
          const firstPid = rawPid.split(/\s+/).find((p) => /^\d+$/.test(p));
          if (!firstPid) return null;
          const unixSockets = adb(["shell", "cat", "/proc/net/unix"]);
          const rx = new RegExp(`webview_devtools_remote_${firstPid}\\b`);
          return rx.test(unixSockets) ? firstPid : null;
        },
        45_000,
        500,
      );

      const socketName = `webview_devtools_remote_${pid}`;
      console.log(`Forwarding tcp:${CDP_PORT} -> localabstract:${socketName}`);
      adb(["forward", `tcp:${CDP_PORT}`, `localabstract:${socketName}`]);
      forwarded = true;

      let discoveredPages = [];
      const target = await waitFor(
        "CDP page target",
        async () => {
          let list;
          for (const path of ["/json/list", "/json"]) {
            try {
              const resp = await fetch(`http://127.0.0.1:${CDP_PORT}${path}`);
              if (resp.ok) {
                list = await resp.json();
                break;
              }
            } catch {
              // keep polling
            }
          }
          if (!Array.isArray(list)) return null;
          const allPages = list.filter((t) => t.type === "page");
          discoveredPages = allPages;
          const pages = allPages.filter((t) => !excludeTargetId || t.id !== excludeTargetId);
          return pages.find((t) => t.url && !t.url.startsWith("about:blank")) ?? pages[0] ?? null;
        },
        targetTimeoutMs,
        400,
      );
      console.log(
        `Discovered CDP page targets: ${JSON.stringify(discoveredPages.map((t) => ({ id: t.id, url: t.url })))}`,
      );

      const parsedWs = target.webSocketDebuggerUrl
        ? new URL(target.webSocketDebuggerUrl)
        : new URL(`ws://127.0.0.1:${CDP_PORT}/devtools/page/${target.id}`);
      parsedWs.hostname = "127.0.0.1";
      parsedWs.port = String(CDP_PORT);

      console.log(`Connecting CDP: ${parsedWs.toString()} (id=${target.id}, url=${target.url})`);
      const client = await connectCdp(parsedWs.toString());
      return { ...client, targetId: target.id };
    };

    const getViewportMetrics = (client) =>
      client.evaluate(`(() => {
        const header = document.querySelector('[data-testid="main"] > header');
        const main = document.querySelector('[data-testid="main"]');
        const rs = getComputedStyle(document.documentElement);
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          dpr: window.devicePixelRatio,
          compact: document.documentElement.dataset.compact || null,
          headerWidth: header ? Math.round(header.getBoundingClientRect().width) : 0,
          reading: main?.dataset.reading || null,
          safeTop: rs.getPropertyValue("--safe-top").trim(),
          safeLeft: rs.getPropertyValue("--safe-left").trim(),
        };
      })()`);

    const waitForPaint = async (client, settleMs = 3000) => {
      try {
        await client.evaluate(
          `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
          5_000,
        );
      } catch {
        // ignore if WebView is navigating
      }
      await sleep(settleMs);
    };

    cdp = await connectAppCdp();

    await waitFor(
      "dataset.touch === 'on'",
      () => cdp.evaluate(`document.documentElement.dataset.touch === "on"`),
      25_000,
    );
    await waitFor(
      "typeof window.__chibaBack === 'function'",
      () => cdp.evaluate(`typeof window.__chibaBack === "function"`),
      15_000,
    );
    console.log("Verified touch mode and window.__chibaBack");

    const senses = await waitFor(
      "dictionary_define('lantern')",
      async () => {
        const res = await cdp.evaluate(`window.__TAURI_INTERNALS__.invoke("dictionary_define", { word: "lantern" })`);
        return Array.isArray(res) &&
          res.length > 0 &&
          Array.isArray(res[0]?.definitions) &&
          res[0].definitions.length > 0
          ? res
          : null;
      },
      25_000,
      500,
    );
    console.log(`Verified dictionary_define('lantern'): ${senses.length} sense(s)`);

    const ttsAvailable = await cdp.evaluate(`window.__TAURI_INTERNALS__.invoke("tts_available")`);
    const ttsQueueSupported = await cdp.evaluate(`window.__TAURI_INTERNALS__.invoke("tts_queue_supported")`);
    if (ttsAvailable !== true || ttsQueueSupported !== true) {
      throw new Error(
        `Expected tts_available === true and tts_queue_supported === true, got ${ttsAvailable} / ${ttsQueueSupported}`,
      );
    }
    console.log("Verified tts_available and tts_queue_supported");

    const checkBookRendered = () =>
      cdp.evaluate(`(() => {
        const main = document.querySelector('[data-testid="main"]');
        const title = document.querySelector('[data-testid="book-title"]');
        const rect = title?.getBoundingClientRect();
        return Boolean(
          main?.dataset.reading === "true" &&
            title &&
            title.textContent?.includes("The Quiet Archive") &&
            rect &&
            rect.width > 0 &&
            rect.height > 0 &&
            getComputedStyle(title).display !== "none"
        );
      })()`);

    // Trigger VIEW intent on /sdcard/Download/basic.epub; if Android 15 scoped storage denies
    // raw file:// reads from /sdcard/Download/, stage into app cache via run-as for VIEW intent,
    // or fall back to importing via library_import_data / drop event over CDP.
    console.log("Triggering VIEW intent for /sdcard/Download/basic.epub...");
    try {
      adb([
        "shell",
        "am",
        "start",
        "-W",
        "-a",
        "android.intent.action.VIEW",
        "-d",
        "file:///sdcard/Download/basic.epub",
        "-t",
        "application/epub+zip",
        "-n",
        MAIN_ACTIVITY,
      ]);
    } catch (err) {
      console.warn(`Direct VIEW intent command failed: ${err instanceof Error ? err.message : err}`);
    }

    let opened = false;
    try {
      opened = Boolean(await waitFor("book open via /sdcard VIEW intent", checkBookRendered, 6_000, 350));
    } catch {
      opened = false;
    }

    if (!opened) {
      console.log(
        "Direct /sdcard/Download file:// VIEW intent did not open (likely Scoped Storage); trying run-as cache VIEW intent...",
      );
      try {
        const appDir = adb(["shell", "run-as", APP_ID, "pwd"]).trim();
        execFileSync(
          "adb",
          ["shell", "-T", `run-as ${APP_ID} sh -c 'mkdir -p cache && cat > cache/smoke-basic.epub'`],
          {
            cwd: root,
            input: readFileSync(basicEpub),
            stdio: ["pipe", "pipe", "pipe"],
          },
        );
        adb([
          "shell",
          "am",
          "start",
          "-W",
          "-a",
          "android.intent.action.VIEW",
          "-d",
          `file://${appDir}/cache/smoke-basic.epub`,
          "-t",
          "application/epub+zip",
          "-n",
          MAIN_ACTIVITY,
        ]);
        opened = Boolean(await waitFor("book open via app-cache VIEW intent", checkBookRendered, 12_000, 350));
      } catch (err) {
        console.warn(`run-as VIEW intent fallback failed: ${err instanceof Error ? err.message : err}`);
      }
    }

    if (!opened) {
      console.log("Falling back to importing basic.epub over CDP...");
      const b64 = readFileSync(basicEpub).toString("base64");
      await cdp.evaluate(`(() => {
        const raw = atob(${JSON.stringify(b64)});
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], "basic.epub", { type: "application/epub+zip" }));
        const ev = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(ev, "dataTransfer", { value: dt });
        window.dispatchEvent(ev);
      })()`);
      opened = Boolean(await waitFor("book open via CDP drop import", checkBookRendered, 15_000, 400));
    }

    if (!opened) {
      throw new Error("Failed to open and render basic.epub");
    }
    console.log("Verified basic.epub opened (data-reading='true' and title visible)");
    await sleep(1200);

    // 6. Capture screenshots across phone portrait, phone landscape, and tablet landscape
    const portraitMetrics = await getViewportMetrics(cdp);
    console.log("Portrait metrics:", JSON.stringify(portraitMetrics));
    captureScreenshot("phone-portrait.png");

    modifiedSettings = true;
    adb(["shell", "settings", "put", "system", "accelerometer_rotation", "0"]);
    adb(["shell", "settings", "put", "system", "user_rotation", "1"]);
    const landscapeMetrics = await waitFor(
      "landscape viewport",
      async () => {
        const m = await getViewportMetrics(cdp);
        return m && m.innerWidth > m.innerHeight && m.innerWidth >= 700 && m.headerWidth >= m.innerWidth - 4 ? m : null;
      },
      15_000,
      300,
    );
    console.log("Landscape metrics:", JSON.stringify(landscapeMetrics));
    await waitForPaint(cdp, 3000);
    captureScreenshot("phone-landscape.png");

    const prevTargetId = cdp?.targetId ?? null;
    adb(["shell", "wm", "size", "1600x2560"]);
    adb(["shell", "wm", "density", "320"]);
    try {
      cdp?.close();
    } catch {
      // ignore
    }
    cdp = null;
    await sleep(2000);

    const reconnectTabletCdp = async (targetTimeoutMs) => {
      if (cdp) {
        try {
          cdp.close();
        } catch {
          // ignore
        }
        cdp = null;
      }
      if (prevTargetId) {
        try {
          return await connectAppCdp({ excludeTargetId: prevTargetId, targetTimeoutMs });
        } catch (err) {
          console.warn(
            `No distinct CDP target after ${targetTimeoutMs} ms (${err instanceof Error ? err.message : err}); retrying any page target...`,
          );
        }
      }
      return connectAppCdp({ targetTimeoutMs });
    };

    cdp = await reconnectTabletCdp(15_000);

    let lastTabletMetrics = null;
    let tabletMetrics;
    try {
      tabletMetrics = await waitFor(
        "tablet viewport",
        async () => {
          let m;
          try {
            if (!cdp) cdp = await reconnectTabletCdp(10_000);
            m = await getViewportMetrics(cdp);
          } catch {
            cdp = await reconnectTabletCdp(10_000);
            m = await getViewportMetrics(cdp);
          }
          lastTabletMetrics = m;
          return m && m.innerWidth >= 1000 && !m.compact && m.headerWidth >= m.innerWidth - 4 ? m : null;
        },
        30_000,
        500,
      );
    } catch (err) {
      console.error(`Last tablet metrics: ${JSON.stringify(lastTabletMetrics)}`);
      throw err;
    }
    if (tabletMetrics.reading !== "true") {
      await waitFor(
        "book reopen or library book card after density recreate",
        () =>
          cdp.evaluate(`(() => {
            const main = document.querySelector('[data-testid="main"]');
            if (main?.dataset.reading === "true") return "reading";
            const card = document.querySelector('[data-testid="book-card"]');
            if (!card) return false;
            card.click();
            return "clicked";
          })()`),
        15_000,
        300,
      );
    }
    await waitFor("book open after density recreate", checkBookRendered, 15_000, 400);
    console.log("Tablet metrics:", JSON.stringify(await getViewportMetrics(cdp)));
    await waitForPaint(cdp, 3000);
    captureScreenshot("tablet-landscape.png");
  } catch (err) {
    runError = err;
  } finally {
    if (modifiedSettings) {
      for (const cmd of [
        ["shell", "wm", "size", "reset"],
        ["shell", "wm", "density", "reset"],
        ["shell", "settings", "put", "system", "user_rotation", "0"],
      ]) {
        try {
          adb(cmd);
        } catch {
          // best effort restore
        }
      }
    }
    if (cdp) {
      try {
        cdp.close();
      } catch {
        // ignore
      }
    }
    if (forwarded) {
      try {
        adb(["forward", "--remove", `tcp:${CDP_PORT}`]);
      } catch {
        // ignore
      }
    }
    // 7. Dump logcat even on failure so CI uploads diagnostic logs
    try {
      logcat = adb(["logcat", "-d"]);
      const logPath = join(outDir, "logcat.txt");
      writeFileSync(logPath, logcat, "utf8");
      console.log(`Saved logcat: ${logPath}`);
    } catch (logErr) {
      console.warn(`Could not dump logcat: ${logErr instanceof Error ? logErr.message : logErr}`);
    }
  }

  const crashes = logcat ? findCrashInLogcat(logcat) : [];
  if (crashes.length > 0) {
    console.error("Detected Android crash in logcat for", APP_ID);
    for (const block of crashes) {
      console.error("---\n" + block);
    }
    if (runError) console.error(runError instanceof Error ? runError.stack || runError.message : String(runError));
    process.exit(1);
  }
  if (runError) throw runError;
  console.log("Android smoke test passed with zero crashes.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : String(err));
  process.exit(1);
});
