// Build the offline English dictionary (#45) from WordNet 3.1 (the wordnet-db package):
// one line per word and part of speech, its senses in WordNet's frequency order (at most 4),
// gzipped into src-tauri/resources/dictionary-en.tsv.gz for the app to bundle.
//   word \t part of speech \t definition \x1f definition ...
// Runs before builds (npm run build, npm run dev) and skips work when the output is current.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "src-tauri/resources/dictionary-en.tsv.gz");
const wordnet = require("wordnet-db");
const script = fileURLToPath(import.meta.url);

if (existsSync(out) && statSync(out).mtimeMs > statSync(script).mtimeMs && !process.argv.includes("--force")) {
  process.exit(0);
}

const POS = { noun: "noun", verb: "verb", adj: "adjective", adv: "adverb" };
const MAX_SENSES = 4;

const entries = new Map(); // "word\tpos" -> definitions
for (const [file, label] of Object.entries(POS)) {
  const data = readFileSync(join(wordnet.path, `data.${file}`), "latin1");
  // Synset offset -> gloss definition (the part before any quoted examples).
  const glosses = new Map();
  for (const line of data.split("\n")) {
    if (!line || line.startsWith(" ")) continue; // licence header lines start with spaces
    const bar = line.indexOf(" | ");
    if (bar < 0) continue;
    const offset = line.slice(0, 8);
    const gloss = line
      .slice(bar + 3)
      .trim()
      .split(/;\s*"/)[0]
      .replace(/\s+/g, " ")
      .trim();
    glosses.set(offset, gloss);
  }
  const index = readFileSync(join(wordnet.path, `index.${file}`), "latin1");
  for (const line of index.split("\n")) {
    if (!line || line.startsWith(" ")) continue;
    // lemma pos synset_cnt p_cnt [ptr_symbol]{p_cnt} sense_cnt tagsense_cnt synset_offset...
    const parts = line.trim().split(" ");
    const lemma = parts[0].replaceAll("_", " ");
    const pCnt = Number(parts[3]);
    const offsets = parts.slice(4 + pCnt + 2);
    const defs = offsets
      .map((o) => glosses.get(o))
      .filter(Boolean)
      .slice(0, MAX_SENSES);
    if (defs.length) entries.set(`${lemma}\t${label}`, defs);
  }
}

const lines = [...entries.entries()]
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  .map(([key, defs]) => `${key}\t${defs.join("\x1f")}`);
// WordNet's licence asks for its notice on every copy, modified ones included: keep it at the
// top of the file (the app skips lines without tabs).
const licence = readFileSync(join(wordnet.path, "data.noun"), "latin1")
  .split("\n")
  .filter((l) => l.startsWith("  "))
  .map((l) => `# ${l.replace(/^\s*\d+\s?/, "").trimEnd()}`);
const gz = gzipSync(Buffer.from([...licence, ...lines].join("\n"), "utf8"), { level: 9 });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, gz);
console.log(`dictionary: ${lines.length} entries, ${(gz.length / 1e6).toFixed(1)} MB → ${out}`);
