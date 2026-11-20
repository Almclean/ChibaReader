// Third-party licences (#155).
//
// The app build (vite.config.js) writes third-party-licences.txt into the front end, so every
// installer and the iOS app carry it and Settings → Updates and about shows it. It holds
// THIRD_PARTY_NOTICES.md (hand-maintained: vendored code, fonts, dictionary data), then every Rust
// crate compiled into the app (from `cargo metadata`, all targets) and every npm package in the
// front-end bundle (from the bundle's own module graph), with the licence files those packages ship.
//
//   node scripts/licences.mjs --check   fails when any npm package in package-lock.json or any Rust
//                                       crate the app links has a licence outside ALLOWED (CI lint)
//   node scripts/licences.mjs --print   writes what a build would ship to stdout, with the npm
//                                       packages taken from the lockfile instead of the bundle
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * Licences a dependency may use. Everything here is permissive, apart from MPL-2.0 (file-level
 * copyleft, fine unmodified). GPL, LGPL and AGPL stay out: paid builds statically link a private
 * plugin. A dependency offering a choice (`MIT OR LGPL-2.1`) passes when one choice is allowed.
 */
export const ALLOWED = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BSL-1.0",
  "CC0-1.0",
  "CDLA-Permissive-2.0",
  "ISC",
  "MIT",
  "MIT-0",
  "MPL-2.0",
  "OFL-1.1",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "Unlicense",
  "Zlib",
  "zlib-acknowledgement",
]);

/**
 * Whether an SPDX licence expression is satisfied by ALLOWED. Understands AND, OR, WITH (an
 * exception only adds permissions, so it is ignored), parentheses, `+`, and the old Cargo `/`
 * meaning OR. Unparseable or missing expressions are not allowed.
 * @param {string | null | undefined} expression
 * @returns {boolean}
 */
export function isAllowed(expression) {
  if (!expression) return false;
  const tokens = expression
    .replace(/\s*\/\s*/g, " OR ")
    .replace(/[()]/g, " $& ")
    .trim()
    .split(/\s+/);
  let i = 0;
  /** @returns {boolean} */
  const any = () => {
    let ok = all();
    while (tokens[i] === "OR") {
      i++;
      ok = all() || ok;
    }
    return ok;
  };
  /** @returns {boolean} */
  const all = () => {
    let ok = term();
    while (tokens[i] === "AND") {
      i++;
      ok = term() && ok;
    }
    return ok;
  };
  /** @returns {boolean} */
  const term = () => {
    const token = tokens[i++];
    if (token === "(") {
      const ok = any();
      if (tokens[i++] !== ")") throw new Error("unbalanced parentheses");
      return ok;
    }
    if (!token || ["AND", "OR", "WITH", ")"].includes(token)) throw new Error(`unexpected ${token ?? "end"}`);
    if (tokens[i] === "WITH") i += 2;
    return ALLOWED.has(token.replace(/\+$/, ""));
  };
  try {
    const ok = any();
    return i === tokens.length && ok;
  } catch {
    return false;
  }
}

/** @typedef {{ name: string, version: string, licence: string, dir: string | null, file?: string }} Component */

/**
 * The Rust crates compiled into the app: the app's normal (not build or dev) dependencies, for
 * every target at once, so the list covers the iOS build too.
 * @param {{ locked?: boolean }} [options]
 * @returns {Component[]}
 */
export function rustCrates({ locked = false } = {}) {
  const args = ["metadata", "--format-version", "1", "--manifest-path", join(root, "src-tauri/Cargo.toml")];
  if (locked) args.push("--locked");
  /** @type {{ packages: any[], resolve: { root: string, nodes: any[] } }} */
  const meta = JSON.parse(execFileSync("cargo", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const queue = [meta.resolve.root];
  while (queue.length) {
    const id = queue.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some((/** @type {{ kind: string | null }} */ k) => k.kind === null)) queue.push(dep.pkg);
    }
  }
  seen.delete(meta.resolve.root);
  return [...seen]
    .map((id) => packages.get(id))
    .map((p) => ({ name: p.name, version: p.version, licence: p.license ?? "", dir: dirname(p.manifest_path) }))
    .sort(byName);
}

/**
 * Every npm package in the lockfile, development tools included (what --check vets).
 * @param {{ shippedOnly?: boolean }} [options] only packages that aren't development dependencies
 * @returns {Component[]}
 */
export function lockfilePackages({ shippedOnly = false } = {}) {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  /** @type {Component[]} */
  const list = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path.includes("node_modules/") || entry.link || (shippedOnly && entry.dev)) continue;
    const name = entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    const dir = join(root, path);
    list.push({ name, version: entry.version, licence: entry.license ?? "", dir: existsSync(dir) ? dir : null });
  }
  return dedupe(list);
}

/**
 * Code copied into the repository rather than installed. Each bundled file outside node_modules and
 * the app's own sources must match one of these, or the build fails. `file` is a licence file in
 * the repository; without one, the text is in THIRD_PARTY_NOTICES.md.
 * @type {{ path: string, name: string, licence: string, file?: string }[]}
 */
const VENDORED = [
  {
    path: "packages/reader-core/vendor/foliate-js/vendor/zip.js",
    name: "zip.js (in foliate-js)",
    licence: "BSD-3-Clause",
  },
  { path: "packages/reader-core/vendor/foliate-js/vendor/fflate.js", name: "fflate (in foliate-js)", licence: "MIT" },
  {
    path: "packages/reader-core/vendor/foliate-js/",
    name: "foliate-js",
    licence: "MIT",
    file: "packages/reader-core/vendor/foliate-js/LICENSE",
  },
];
/** The app's own code. */
const OWN = ["src/", "packages/reader-core/src/", ".svelte-kit/", "package.json"];

/**
 * The npm packages and vendored code that a front-end build bundled, from its module ids.
 * @param {Iterable<string>} moduleIds
 * @returns {Component[]}
 */
export function bundledPackages(moduleIds) {
  const base = root.replaceAll("\\", "/");
  /** @type {Component[]} */
  const list = [];
  for (const raw of moduleIds) {
    const id = raw.replaceAll("\\", "/").replace(/[?#].*$/, "");
    if (!id.startsWith(base)) continue; // virtual modules (\0…, vite/…)
    const path = id.slice(base.length).replace(/^\//, "");
    const at = path.lastIndexOf("node_modules/");
    if (at >= 0) {
      const rest = path.slice(at + "node_modules/".length).split("/");
      const pkgPath = path.slice(0, at) + "node_modules/" + rest.slice(0, rest[0].startsWith("@") ? 2 : 1).join("/");
      const dir = join(root, pkgPath);
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      const licence = typeof pkg.license === "string" ? pkg.license : (pkg.license?.type ?? "");
      list.push({ name: pkg.name, version: pkg.version, licence, dir });
      continue;
    }
    if (OWN.some((p) => path.startsWith(p))) continue;
    const vendored = VENDORED.find((v) => path.startsWith(v.path));
    if (!vendored) throw new Error(`${path} is bundled but has no licence entry (scripts/licences.mjs, VENDORED)`);
    list.push({ name: vendored.name, version: "", licence: vendored.licence, dir: null, file: vendored.file });
  }
  return dedupe(list);
}

/**
 * @param {Component[]} components
 * @param {string} kind
 */
function assertAllowed(components, kind) {
  const bad = components.filter((c) => !isAllowed(c.licence));
  if (bad.length) {
    const lines = bad.map((c) => `  ${c.name} ${c.version}: ${c.licence || "no licence declared"}`).join("\n");
    throw new Error(
      `${kind} with a licence outside the allow-list in scripts/licences.mjs (#155):\n${lines}\n` +
        "Replace the dependency, or (if its licence is permissive) add it to ALLOWED.",
    );
  }
}

const LICENCE_FILE = /^(un)?licen[cs]e|^copying|^copyright|^notice/i;

/**
 * The licence files a component ships, as normalised text.
 * @param {Component & { file?: string }} c
 * @returns {string[]}
 */
function licenceTexts(c) {
  const files = [];
  if (c.file) files.push(join(root, c.file));
  if (c.dir && existsSync(c.dir)) {
    for (const name of readdirSync(c.dir).sort()) {
      const path = join(c.dir, name);
      if (LICENCE_FILE.test(name) && statSync(path).isFile()) files.push(path);
    }
  }
  return files.map((f) =>
    readFileSync(f, "utf8")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.trimEnd())
      .join("\n")
      .trim(),
  );
}

/**
 * The notices file the app ships.
 * @param {{ rust: Component[], npm: Component[], version?: string }} parts
 * @returns {string}
 */
export function render({ rust, npm, version = "" }) {
  assertAllowed(rust, "Rust crates");
  assertAllowed(npm, "npm packages");
  const rule = "=".repeat(78);
  const heading = (/** @type {string} */ title) => `\n\n${rule}\n${title}\n${rule}\n\n`;
  const label = (/** @type {Component} */ c) => (c.version ? `${c.name} ${c.version}` : c.name);
  // Texts that differ only in line wrapping (most copies of the Apache licence) are printed once.
  /** @type {Map<string, { text: string, users: string[] }>} */
  const texts = new Map();
  /** @type {Component[]} */
  const withoutText = [];
  for (const c of [...rust, ...npm]) {
    const found = licenceTexts(c);
    if (!found.length && !("file" in c)) withoutText.push(c);
    for (const text of found) {
      const key = text.replace(/\s+/g, " ");
      const entry = texts.get(key) ?? { text, users: [] };
      if (!entry.users.includes(label(c))) entry.users.push(label(c));
      texts.set(key, entry);
    }
  }

  let out = `ChibaReader${version ? ` ${version}` : ""}: third-party licences\n\n`;
  out += "ChibaReader is open source under the MIT License:\n\n";
  out += readFileSync(join(root, "LICENSE"), "utf8").replace(/\r\n?/g, "\n").trim();
  out += "\n\nIt is built with the open-source software listed below, under the terms that follow.";
  out += heading("NOTICES");
  out += readFileSync(join(root, "THIRD_PARTY_NOTICES.md"), "utf8").replace(/\r\n?/g, "\n").trim();
  out += heading(`RUST CRATES (${rust.length})`);
  out += rust.map((c) => `${label(c)}: ${c.licence}`).join("\n");
  out += heading(`JAVASCRIPT PACKAGES (${npm.length})`);
  out += npm.map((c) => `${label(c)}: ${c.licence}`).join("\n");
  out += heading("LICENCE TEXTS");
  out += "Each licence text below is followed by the components it came with.";
  for (const { text, users } of [...texts.values()].sort((a, b) => a.users[0].localeCompare(b.users[0]))) {
    out += `\n\n${"-".repeat(78)}\n${text}\n\n(${users.join(", ")})`;
  }
  if (withoutText.length) {
    out += `\n\n${"-".repeat(78)}\n`;
    out += "These components ship no licence file of their own; their licences' standard texts are at\n";
    out += "https://spdx.org/licenses/ (and most appear above).\n\n";
    out += withoutText.map((c) => `${label(c)}: ${c.licence}`).join("\n");
  }
  return out + "\n";
}

/**
 * Vite plugin: emits third-party-licences.txt into the client build, from the modules that build
 * bundled. Fails the build when the list can't be made (no cargo, or a disallowed licence).
 * @returns {import("vite").Plugin}
 */
export function licencesPlugin() {
  /** @type {boolean} */
  let ssr = false;
  return {
    name: "chibareader-licences",
    configResolved(config) {
      ssr = !!config.build.ssr;
    },
    configureServer(server) {
      // Development: the crates and the lockfile's runtime packages, made on request.
      server.middlewares.use("/third-party-licences.txt", (_req, res) => {
        try {
          const text = render({ rust: rustCrates(), npm: lockfilePackages({ shippedOnly: true }) });
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end(text);
        } catch (e) {
          res.statusCode = 500;
          res.end(String(e));
        }
      });
    },
    generateBundle() {
      if (ssr) return;
      const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
      const source = render({ rust: rustCrates(), npm: bundledPackages(this.getModuleIds()), version });
      this.emitFile({ type: "asset", fileName: "third-party-licences.txt", source });
    },
  };
}

/** @param {Component} a @param {Component} b */
function byName(a, b) {
  return a.name.localeCompare(b.name) || a.version.localeCompare(b.version);
}

/** @param {Component[]} list */
function dedupe(list) {
  const seen = new Map(list.map((c) => [`${c.name}@${c.version}`, c]));
  return [...seen.values()].sort(byName);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--check")) {
    const npm = lockfilePackages();
    const rust = rustCrates({ locked: true });
    try {
      assertAllowed(npm, "npm packages");
      assertAllowed(rust, "Rust crates");
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    }
    console.log(`Licences OK: ${npm.length} npm packages, ${rust.length} Rust crates.`);
  } else if (process.argv.includes("--print")) {
    process.stdout.write(render({ rust: rustCrates(), npm: lockfilePackages({ shippedOnly: true }) }));
  } else {
    console.error("Usage: node scripts/licences.mjs --check | --print");
    process.exit(2);
  }
}
