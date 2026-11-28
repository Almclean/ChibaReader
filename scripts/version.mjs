// Keeps the app version in sync across package.json, src-tauri/Cargo.toml,
// src-tauri/tauri.conf.json, and the iOS Apple project files (#72).
//   npm run version:set -- 0.1.1     update all five
//   node scripts/version.mjs --check 0.1.0   exit 1 unless all five equal 0.1.0
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const files = {
  package: `${root}package.json`,
  cargo: `${root}src-tauri/Cargo.toml`,
  tauri: `${root}src-tauri/tauri.conf.json`,
  appleYml: `${root}src-tauri/gen/apple/project.yml`,
  applePlist: `${root}src-tauri/gen/apple/chibareader_iOS/Info.plist`,
};
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const cargoVersion = /^(version\s*=\s*")([^"]+)(")/m;
const ymlVersion = /^(\s*CFBundleShortVersionString:\s*)(\S+)/m;
const plistVersion = /(<key>CFBundleShortVersionString<\/key>\s*<string>)([^<]+)(<\/string>)/;

const current = () => ({
  package: JSON.parse(readFileSync(files.package, "utf8")).version,
  cargo: readFileSync(files.cargo, "utf8").match(cargoVersion)?.[2],
  tauri: JSON.parse(readFileSync(files.tauri, "utf8")).version,
  appleYml: readFileSync(files.appleYml, "utf8").match(ymlVersion)?.[2],
  applePlist: readFileSync(files.applePlist, "utf8").match(plistVersion)?.[2],
});

const [flag, value] = process.argv.slice(2);
if (flag === "--check") {
  const v = current();
  const ok = Object.values(v).every((x) => x === value);
  console.log(`${ok ? "✓" : "✗"} expected ${value}: ${JSON.stringify(v)}`);
  process.exit(ok ? 0 : 1);
}

const next = flag;
if (!next || !SEMVER.test(next)) {
  console.error("Usage: npm run version:set -- <semver>   (current: " + JSON.stringify(current()) + ")");
  process.exit(1);
}
for (const key of ["package", "tauri"]) {
  const json = JSON.parse(readFileSync(files[key], "utf8"));
  json.version = next;
  writeFileSync(files[key], JSON.stringify(json, null, 2) + "\n");
}
writeFileSync(files.cargo, readFileSync(files.cargo, "utf8").replace(cargoVersion, `$1${next}$3`));
writeFileSync(files.appleYml, readFileSync(files.appleYml, "utf8").replace(ymlVersion, `$1${next}`));
writeFileSync(files.applePlist, readFileSync(files.applePlist, "utf8").replace(plistVersion, `$1${next}$3`));
console.log(`Version set to ${next}: ${JSON.stringify(current())}`);
