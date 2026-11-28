// Copies permissive PDF.js assets (Adobe BSD-3 CMaps + BSD-3 Foxit standard fonts, explicitly
// excluding GPL-2 Liberation fonts) into static/pdfjs/ so embedded/CID/Type1 PDFs render crisply.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkgDir = join(root, "node_modules/pdfjs-dist");
const outDir = join(root, "static/pdfjs");
const marker = join(outDir, ".stamp");

const cmapsSrc = join(pkgDir, "cmaps");
const fontsSrc = join(pkgDir, "standard_fonts");
const pkgJson = join(pkgDir, "package.json");

if (!existsSync(pkgJson)) {
  process.exit(0);
}

const isUpToDate = () => {
  if (!existsSync(marker)) return false;
  const stamp = statSync(marker).mtimeMs;
  return statSync(pkgJson).mtimeMs <= stamp;
};

if (isUpToDate() && !process.argv.includes("--force")) {
  process.exit(0);
}

const cmapsOut = join(outDir, "cmaps");
const fontsOut = join(outDir, "standard_fonts");
mkdirSync(cmapsOut, { recursive: true });
mkdirSync(fontsOut, { recursive: true });

for (const name of readdirSync(cmapsSrc)) {
  if (name.endsWith(".bcmap") || name === "LICENSE") {
    copyFileSync(join(cmapsSrc, name), join(cmapsOut, name));
  }
}

for (const name of readdirSync(fontsSrc)) {
  if ((name.startsWith("Foxit") && name.endsWith(".pfb")) || name === "LICENSE_FOXIT") {
    copyFileSync(join(fontsSrc, name), join(fontsOut, name));
  }
}

// Stamp marker last.
writeFileSync(marker, `${Date.now()}\n`);
