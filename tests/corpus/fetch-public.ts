// Downloads the public test corpus (#6) into .corpus-cache/public with checksum verification.
//   npm run corpus:fetch               fetch missing files, verify pinned checksums
//   npm run corpus:fetch -- --pin      record checksums for entries that have none
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface Entry {
  file: string;
  covers: string[];
  sha256: string;
}

const manifestPath = fileURLToPath(new URL("./public-manifest.json", import.meta.url));
const outDir = fileURLToPath(new URL("../../.corpus-cache/public/", import.meta.url));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { baseUrl: string; books: Entry[] };
const pin = process.argv.includes("--pin");

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

mkdirSync(outDir, { recursive: true });
let failed = 0;
let pinned = 0;
for (const entry of manifest.books) {
  const target = outDir + entry.file;
  let data: Uint8Array;
  if (existsSync(target)) {
    data = readFileSync(target);
  } else {
    const res = await fetch(manifest.baseUrl + entry.file);
    if (!res.ok) {
      console.error(`✗ ${entry.file}: HTTP ${res.status}`);
      failed++;
      continue;
    }
    data = new Uint8Array(await res.arrayBuffer());
  }
  const hash = sha256(data);
  if (!entry.sha256) {
    if (!pin) {
      console.error(`✗ ${entry.file}: no pinned checksum (run with --pin)`);
      failed++;
      continue;
    }
    entry.sha256 = hash;
    pinned++;
  } else if (entry.sha256 !== hash) {
    console.error(`✗ ${entry.file}: checksum mismatch`);
    failed++;
    continue;
  }
  if (!existsSync(target)) writeFileSync(target, data);
  console.log(`✓ ${entry.file}`);
}

if (pinned) writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
console.log(`${manifest.books.length - failed}/${manifest.books.length} books ready in .corpus-cache/public`);
if (failed) process.exit(1);
