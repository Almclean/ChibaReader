// Generates small synthetic EPUBs into tests/fixtures/generated/. Content is generated text,
// so fixtures are copyright-free and deterministic. Run with `npm run fixtures`.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync, type Zippable } from "fflate";

const outDir = fileURLToPath(new URL("./generated/", import.meta.url));

const words =
  "archive lantern quiet signal amber vellum orbit silver harbor cipher meadow echo glass river ember atlas hollow beacon drift marble".split(
    " ",
  );

// Deterministic pseudo-random text (mulberry32).
const rng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const paragraph = (rand: () => number, sentences: number): string =>
  Array.from({ length: sentences }, () => {
    const n = 8 + Math.floor(rand() * 14);
    const s = Array.from({ length: n }, () => words[Math.floor(rand() * words.length)]).join(" ");
    return s[0].toUpperCase() + s.slice(1) + ".";
  }).join(" ");

const xhtml = (title: string, body: string, lang: string, dir: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}" dir="${dir}">
<head><title>${title}</title></head>
<body>
${body}
</body>
</html>`;

interface FixtureSpec {
  name: string;
  title: string;
  lang: string;
  dir: "ltr" | "rtl";
  chapters: number;
  paragraphs: number;
  seed: number;
}

const makeEpub = (spec: FixtureSpec): Uint8Array => {
  const rand = rng(spec.seed);
  const chapters = Array.from({ length: spec.chapters }, (_, i) => {
    const n = i + 1;
    const paras = Array.from({ length: spec.paragraphs }, () => `<p>${paragraph(rand, 5)}</p>`);
    paras.splice(
      2,
      0,
      `<p>A note follows<a epub:type="noteref" href="#fn${n}" id="ref${n}">${n}</a>.</p>`,
      `<figure><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 120" width="400" height="120"><rect width="400" height="120" fill="#0b1020"/><text x="20" y="70" fill="#5ce1e6" font-size="32">Figure ${n}</text></svg></figure>`,
    );
    paras.push(`<aside epub:type="footnote" id="fn${n}"><p>Footnote ${n}.</p></aside>`);
    return {
      id: `ch${n}`,
      href: `text/ch${n}.xhtml`,
      title: `Chapter ${n}`,
      body: `<section epub:type="chapter"><h1>Chapter ${n}</h1>\n${paras.join("\n")}</section>`,
    };
  });

  const nav = `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${chapters
    .map((c) => `<li><a href="${c.href.replace("text/", "")}">${c.title}</a></li>`)
    .join("")}</ol></nav>`;

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${spec.lang}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:chibareader:fixture:${spec.name}</dc:identifier>
    <dc:title>${spec.title}</dc:title>
    <dc:creator>ChibaReader Fixtures</dc:creator>
    <dc:language>${spec.lang}</dc:language>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="text/nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    ${chapters.map((c) => `<item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml" properties="svg"/>`).join("\n    ")}
  </manifest>
  <spine page-progression-direction="${spec.dir}">
    ${chapters.map((c) => `<itemref idref="${c.id}"/>`).join("\n    ")}
  </spine>
</package>`;

  const files: Zippable = {
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
    "OEBPS/content.opf": strToU8(opf),
    "OEBPS/text/nav.xhtml": strToU8(xhtml("Contents", nav, spec.lang, spec.dir)),
  };
  for (const c of chapters) files[`OEBPS/${c.href}`] = strToU8(xhtml(c.title, c.body, spec.lang, spec.dir));
  // Fixed mtime keeps output byte-identical between runs.
  return zipSync(files, { mtime: new Date("2026-01-01T00:00:00Z") });
};

export const fixtures: FixtureSpec[] = [
  { name: "basic", title: "The Quiet Archive", lang: "en", dir: "ltr", chapters: 3, paragraphs: 40, seed: 1 },
  { name: "long-chapter", title: "One Long Corridor", lang: "en", dir: "ltr", chapters: 1, paragraphs: 600, seed: 2 },
];

mkdirSync(outDir, { recursive: true });
for (const spec of fixtures) {
  writeFileSync(`${outDir}${spec.name}.epub`, makeEpub(spec));
  console.log(`fixture: ${spec.name}.epub`);
}
