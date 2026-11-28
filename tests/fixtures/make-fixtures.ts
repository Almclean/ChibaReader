// Generates small synthetic EPUBs into tests/fixtures/generated/. Content is generated text,
// so fixtures are copyright-free and deterministic. Run with `npm run fixtures`.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync, zlibSync, type Zippable } from "fflate";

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

const xhtml = (
  title: string,
  body: string,
  lang: string,
  dir: string,
  css = "",
) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}" dir="${dir}">
<head><title>${title}</title>${css ? `<style>${css}</style>` : ""}</head>
<body>
${body}
</body>
</html>`;

// Minimal PNG encoder (RGB, 8-bit) so fixtures can carry a real cover image (#34).
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type: string, data: Uint8Array) => {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(strToU8(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
};
const png = (w: number, h: number, pixel: (x: number, y: number) => [number, number, number]) => {
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(pixel(x, y), y * (1 + w * 3) + 1 + x * 3);
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, w);
  v.setUint32(4, h);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlibSync(raw)),
    pngChunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
};

interface FixtureSpec {
  name: string;
  title: string;
  lang: string;
  dir: "ltr" | "rtl";
  chapters: number;
  paragraphs: number;
  seed: number;
  /** EPUB 2 package with NCX navigation instead of an EPUB 3 nav document. */
  epub2?: boolean;
  /** Extra markup inserted into chapter 1 (used to provoke layout failures). */
  extra?: string;
  /** Publisher stylesheet for every chapter. */
  css?: string;
  /** Wrap each chapter title's text in a span (as Calibre conversions do). */
  titleSpan?: boolean;
  /** Include a cover image (EPUB 3 cover-image property). */
  cover?: boolean;
  /** Small inline images (#71): this many distinct ones, each used inline in chapter 1, plus
   *  one shared image used as often again. */
  glyphs?: number;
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
    if (n === 1 && spec.extra) paras.splice(4, 0, spec.extra);
    if (n === 1 && spec.glyphs)
      paras.splice(
        5,
        0,
        ...Array.from(
          { length: spec.glyphs },
          (_, g) =>
            `<p>Glyph <img class="glyph" src="../images/g${g}.png" alt="g${g}"/> and the shared mark <img class="shared" src="../images/shared.png" alt="*"/>.</p>`,
        ),
      );
    paras.push(`<aside epub:type="footnote" id="fn${n}"><p>Footnote ${n}.</p></aside>`);
    return {
      id: `ch${n}`,
      href: `text/ch${n}.xhtml`,
      title: `Chapter ${n}`,
      body: `<section epub:type="chapter"><h1>${spec.titleSpan ? `<span class="title">Chapter ${n}</span>` : `Chapter ${n}`}</h1>\n${paras.join("\n")}</section>`,
    };
  });

  const nav = `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${chapters
    .map((c) => `<li><a href="${c.href.replace("text/", "")}">${c.title}</a></li>`)
    .join("")}</ol></nav>`;

  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="urn:chibareader:fixture:${spec.name}"/></head>
  <docTitle><text>${spec.title}</text></docTitle>
  <navMap>${chapters
    .map(
      (c, i) =>
        `<navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${c.title}</text></navLabel><content src="${c.href}"/></navPoint>`,
    )
    .join("")}</navMap>
</ncx>`;

  const navItem = spec.epub2
    ? `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`
    : `<item id="nav" href="text/nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`;
  const svgProp = spec.epub2 ? "" : ` properties="svg"`;
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="${spec.epub2 ? "2.0" : "3.0"}" unique-identifier="uid" xml:lang="${spec.lang}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:chibareader:fixture:${spec.name}</dc:identifier>
    <dc:title>${spec.title}</dc:title>
    <dc:creator>ChibaReader Fixtures</dc:creator>
    <dc:language>${spec.lang}</dc:language>
    ${spec.epub2 ? "" : `<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>`}
  </metadata>
  <manifest>
    ${navItem}
    ${chapters.map((c) => `<item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"${svgProp}/>`).join("\n    ")}
    ${spec.cover ? `<item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>` : ""}
    ${Array.from({ length: spec.glyphs ?? 0 }, (_, g) => `<item id="g${g}" href="images/g${g}.png" media-type="image/png"/>`).join("")}
    ${spec.glyphs ? `<item id="shared" href="images/shared.png" media-type="image/png"/>` : ""}
  </manifest>
  <spine page-progression-direction="${spec.dir}"${spec.epub2 ? ` toc="ncx"` : ""}>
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
  };
  if (spec.epub2) files["OEBPS/toc.ncx"] = strToU8(ncx);
  else files["OEBPS/text/nav.xhtml"] = strToU8(xhtml("Contents", nav, spec.lang, spec.dir));
  // Navy-to-cyan gradient: recognisably a cover, and deterministic.
  if (spec.cover) files["OEBPS/images/cover.png"] = png(240, 360, (x, y) => [11 + y / 8, 16 + y / 2.5, 32 + x / 1.5]);
  for (let g = 0; g < (spec.glyphs ?? 0); g++)
    files[`OEBPS/images/g${g}.png`] = png(12, 12, (x, y) => [(g * 37) % 256, (x * 20) % 256, (y * 20 + g) % 256]);
  if (spec.glyphs) files["OEBPS/images/shared.png"] = png(12, 12, () => [255, 213, 74]);
  for (const c of chapters) files[`OEBPS/${c.href}`] = strToU8(xhtml(c.title, c.body, spec.lang, spec.dir, spec.css));
  // Fixed mtime keeps output byte-identical between runs.
  return zipSync(files, { mtime: new Date("2026-01-01T00:00:00Z") });
};

// Zero-width space, small square bullet, zero-width space (#81).
const BULLET_CELL = [0x200b, 0x25aa, 0x200b].map((c) => String.fromCharCode(c)).join("");

export const fixtures: FixtureSpec[] = [
  {
    name: "basic",
    title: "The Quiet Archive",
    lang: "en",
    dir: "ltr",
    chapters: 3,
    paragraphs: 40,
    seed: 1,
    cover: true,
  },
  { name: "long-chapter", title: "One Long Corridor", lang: "en", dir: "ltr", chapters: 1, paragraphs: 600, seed: 2 },
  {
    name: "epub2-ncx",
    title: "Old Map Room",
    lang: "en",
    dir: "ltr",
    chapters: 3,
    paragraphs: 20,
    seed: 3,
    epub2: true,
  },
  { name: "rtl", title: "Mirror Stacks", lang: "ar", dir: "rtl", chapters: 2, paragraphs: 20, seed: 4 },
  {
    name: "overflow",
    title: "Things That Do Not Fit",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 10,
    seed: 5,
    // Must trip the layout invariants: a table wider than any column (both engines) and an
    // overflow:hidden box taller than any page (clipped in Chromium; WebKit fragments it instead).
    // The wide box is an inline-block span: reader styles fit tables and blocks to the column
    // (#68), not arbitrary inline boxes.
    extra: `<div style="overflow: hidden; height: 4000px; border-left: 4px solid #ff2e88">tall block</div>
<p><span style="display: inline-block; width: 3000px; border-top: 4px solid #5ce1e6">wide box</span></p>`,
  },
  {
    name: "kindle-tables",
    title: "Fixed-Width Tables",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 12,
    seed: 7,
    // Patterns from Kindle conversions in the corpus (#68). All must fit the column once the
    // reader styles apply: tables pinned to 6in/576px or wider, width attributes, fixed
    // column and cell widths, captions, long unbreakable cell text and fixed-width rules.
    extra: `<table style="width: 576px"><caption><p>Table 1. Pinned to six inches</p></caption>
<thead><tr><th>Name</th><th>Value</th><th>Notes</th></tr></thead>
<tbody><tr><td>alpha</td><td>1</td><td>short</td></tr><tr><td>beta</td><td>2</td><td>short</td></tr></tbody></table>
<table width="720"><colgroup><col width="360"/><col width="360"/></colgroup>
<tr><td>left cell</td><td>right cell</td></tr></table>
<table><tr><td style="width: 684px">a cell with a fixed width far wider than the column</td></tr></table>
<table><tr><td>https://example.com/a/very/long/unbroken/path/segment-without-spaces-0123456789abcdefghijklmnopqrstuvwxyz</td></tr></table>
<hr style="width: 600px"/>`,
  },
  {
    name: "publisher-fonts",
    title: "House Typefaces",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 8,
    seed: 8,
    // How Calibre/Kindle conversions set fonts: on body, on every p, and on generated classes.
    // The reader's font choice must win over all of them, but code stays monospace.
    css: `body { font-family: "Courier New", monospace; }
p { font-family: "Trebuchet MS", sans-serif; }
.calibre3 { font-family: Arial, sans-serif; }
code { font-family: "Courier New", monospace; }`,
    extra: `<p class="calibre3" id="classed">A paragraph with a <span class="calibre3" id="span">classed span</span>.</p>
<p id="code-para">Run <code id="code">make fixtures</code> first.</p>`,
  },
  {
    name: "publisher-colours",
    title: "Inked Margins",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 4,
    seed: 21,
    // How some books colour their text: black set on every paragraph, and callouts in white boxes.
    // A dark page has to stay readable, without losing colours that already work on it.
    css: `body { background: #ffffff; color: #000000; }
p { color: #111111; }
.takeaway { background: #ffffff; padding: 8px; }
.takeaway p { color: #1a1a2e; }
.accent { color: #e05a3a; }
.night { background: #202030; padding: 8px; }
.night p { color: #f0f0f0; }`,
    extra: `<p id="plain">Ordinary text.</p>
<div class="takeaway" id="box"><p id="boxed">A callout in a white box.</p></div>
<p class="accent" id="accent" style="color: #e05a3a">A coloured line.</p>
<div class="night" id="night"><p id="night-text">Light text on its own dark box.</p></div>`,
  },
  {
    name: "image-pages",
    title: "Plates and Markers",
    lang: "en",
    dir: "ltr",
    chapters: 2,
    paragraphs: 12,
    seed: 9,
    // Pages that hold only an image, as in picture books and Kindle page-image runs (#70). Their
    // visible ranges run from one image to the next with no text between, so they have no client
    // rects: restoring a position there used to land on the section's first page.
    extra: `<div id="plates">${[1, 2, 3, 4]
      .map(
        (n) =>
          `<svg xmlns="http://www.w3.org/2000/svg" id="plate_${n}" width="300" height="1200" viewBox="0 0 300 1200" style="display: block; background: #16204a"></svg>`,
      )
      .join("")}</div>`,
  },
  {
    name: "tight-headings",
    title: "Solid Leading",
    lang: "en",
    dir: "ltr",
    chapters: 2,
    paragraphs: 20,
    seed: 10,
    // #69: headings set solid (line-height equal to font-size) at the top of a column. The
    // title span's content area is taller than its line, so its rect pokes a few px above the
    // column although every glyph is visible. This is not clipping.
    titleSpan: true,
    css: `body { margin: 0; } section { margin: 0; padding: 0; }
h1 { margin: 0; font-size: 36px; line-height: 1; }`,
  },
  {
    name: "split-table",
    title: "Ledger Rows",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 12,
    seed: 11,
    // #81: bulleted lists laid out as tables (a narrow cell holding zero-width space, bullet,
    // zero-width space, as some converters emit), with rows breaking across columns. A page can
    // start on the trailing zero-width space of a bullet cell whose row began a column earlier.
    extra: `<table style="border-collapse: collapse">${Array.from(
      { length: 80 },
      (_, r) =>
        `<tr><td style="width: 1px; padding: 0; vertical-align: top"><p style="margin: 0">${BULLET_CELL}</p></td><td><p style="margin: 0">${Array.from(
          { length: 1 + (r % 4) },
          (_, i) => `Item ${r + 1}.${i + 1}: lanterns, ledgers and maps kept in the quiet archive.`,
        ).join(" ")}</p></td></tr>`,
    ).join("")}</table>`,
  },
  {
    name: "kindle-margins",
    title: "Pulled Margins",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 10,
    seed: 13,
    // #68: Kindle-conversion patterns that pushed blocks past the column: negative side margins
    // (an auto-width box grows, and its width: 100% picture with it), width: 100% plus padding,
    // and nowrap table cells.
    css: `.pulled { margin-left: -7.8%; }
.pulled img { width: 100%; }
.padded { width: 100%; margin: 0 -4% 0 -4%; padding-left: 40px; }
td { white-space: nowrap; }`,
    extra: `<div class="pulled"><img src="../images/cover.png" alt="plate"/></div>
<ul class="padded"><li>A list given the full width and padding as well.</li><li>Another item.</li></ul>
<p style="margin-left: -28%">A paragraph pulled far to the left by an inline style.</p>
<table><tr><td>The first cell holds a long line that must not stay on one line</td><td>The second cell does too, as converters mark every cell nowrap</td></tr></table>`,
    cover: true,
  },
  {
    name: "inline-list",
    title: "Long Bibliography",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 4,
    seed: 14,
    // #69: a whole list made inline-block, several pages long. Chromium doesn't split
    // inline-blocks across columns, so everything after its first page was cut off.
    css: `ol.refs { display: inline-block; }`,
    extra: `<div><ol class="refs">${Array.from(
      { length: 120 },
      (_, i) => `<li><p>Reference ${i + 1}: an archive of lanterns and maps, second edition, with notes.</p></li>`,
    ).join("")}</ol></div>`,
  },
  {
    name: "marker-notes",
    title: "Marked Notes",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 6,
    seed: 15,
    cover: true,
    // #40: note references that point at a bare marker rather than the note: an empty anchor
    // span before the note's paragraph, one at the start of it, and a callout image whose
    // explanation sits beside it (as in code listings).
    extra: `<p id="refs">See the notes<a epub:type="noteref" id="r1" href="#m1">1</a>, <a epub:type="noteref" id="r2" href="#m2">2</a> and the callout <a epub:type="noteref" id="r3" href="#m3"><img src="../images/cover.png" alt="" style="width: 1em"/></a>, <a epub:type="noteref" id="r4" href="#m4"><img src="../images/cover.png" alt="" style="width: 1em"/></a>.</p>
<div class="endnotes"><span id="m1"></span><p>Note one: kept after an empty anchor.</p>
<p><span id="m2"></span>Note two: anchored at its start.</p>
<dl><dt><img id="m3" src="../images/cover.png" alt="" style="width: 1em"/></dt><dd>Callout three: explained beside its marker.</dd></dl>
<div><aside epub:type="footnote" id="m4"><a href="#r4"><img src="../images/cover.png" alt="" style="width: 1em"/></a></aside></div><div><p>Callout four: explained in the next block.</p></div></div>`,
  },
  {
    name: "many-images",
    title: "Inline Marks",
    lang: "en",
    dir: "ltr",
    chapters: 2,
    paragraphs: 6,
    seed: 12,
    // #71: hundreds of small inline images in one chapter (as in technical books that set
    // symbols as pictures), which foliate used to load one at a time.
    glyphs: 300,
  },
  {
    name: "scripted",
    title: "Do Not Run",
    lang: "en",
    dir: "ltr",
    chapters: 1,
    paragraphs: 10,
    seed: 6,
    // Book scripts must never execute (CSP); if either runs, it flags the parent window.
    extra: `<script>parent.__bookScriptRan = true;</script>
<img src="missing.png" alt="" onerror="parent.__bookScriptRan = true"/>`,
  },
];

mkdirSync(outDir, { recursive: true });
for (const spec of fixtures) {
  writeFileSync(`${outDir}${spec.name}.epub`, makeEpub(spec));
  console.log(`fixture: ${spec.name}.epub`);
}

// Truncated zip: must fail gracefully, never hang or crash the harness.
const basic = makeEpub(fixtures[0]);
writeFileSync(`${outDir}malformed.epub`, basic.slice(0, Math.floor(basic.length * 0.6)));
console.log("fixture: malformed.epub");

const pdfEsc = (s: string) => s.replace(/([()\\])/g, "\\$1");

const makePdf = (
  title: string,
  author: string,
  pages: { heading: string; lines: string[]; link?: string }[],
): Buffer => {
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  // Reserve 1..4: Catalog, Pages, Font, Outlines
  addObj(""); // 1: Catalog
  addObj(""); // 2: Pages
  const fontObj = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"); // 3
  addObj(""); // 4: Outlines

  const pageObjs: number[] = [];
  const outlineObjs: number[] = [];

  for (const p of pages) {
    const streamLines = [
      "BT",
      "/F1 20 Tf",
      "72 720 Td",
      `(${pdfEsc(p.heading)}) Tj`,
      "/F1 12 Tf",
      "0 -28 Td",
      "18 TL",
      ...p.lines.map((line) => `(${pdfEsc(line)}) Tj T*`),
      "ET",
    ].join("\n");
    const contentObj = addObj(
      `<< /Length ${Buffer.byteLength(streamLines, "utf8")} >>\nstream\n${streamLines}\nendstream`,
    );
    const annotEntry = p.link
      ? ` /Annots [${addObj(
          `<< /Type /Annot /Subtype /Link /Rect [72 680 240 700] /Border [0 0 0] /A << /S /URI /URI (${pdfEsc(p.link)}) >> >>`,
        )} 0 R]`
      : "";
    const pageObj = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontObj} 0 R >> >> /Contents ${contentObj} 0 R${annotEntry} >>`,
    );
    pageObjs.push(pageObj);
  }

  const firstOutline = objects.length + 1;
  pages.forEach((p, idx) => {
    const num = firstOutline + idx;
    const prev = idx > 0 ? `/Prev ${num - 1} 0 R ` : "";
    const next = idx < pages.length - 1 ? `/Next ${num + 1} 0 R ` : "";
    outlineObjs.push(
      addObj(`<< /Title (${pdfEsc(p.heading)}) /Parent 4 0 R ${prev}${next}/Dest [${pageObjs[idx]} 0 R /Fit] >>`),
    );
  });

  const infoObj = addObj(`<< /Title (${pdfEsc(title)}) /Author (${pdfEsc(author)}) >>`);

  objects[0] = "<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R /PageMode /UseOutlines >>";
  objects[1] = `<< /Type /Pages /Kids [${pageObjs.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageObjs.length} >>`;
  objects[3] = `<< /Type /Outlines /First ${outlineObjs[0]} 0 R /Last ${outlineObjs[outlineObjs.length - 1]} 0 R /Count ${outlineObjs.length} >>`;

  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n", "utf8")];
  const offsets: number[] = [0];
  let cursor = chunks[0].length;
  objects.forEach((body, idx) => {
    offsets.push(cursor);
    const entry = Buffer.from(`${idx + 1} 0 obj\n${body}\nendobj\n`, "utf8");
    chunks.push(entry);
    cursor += entry.length;
  });

  const xrefOffset = cursor;
  const xrefLines = [
    `xref`,
    `0 ${objects.length + 1}`,
    `0000000000 65535 f `,
    ...offsets.slice(1).map((off) => `${String(off).padStart(10, "0")} 00000 n `),
    `trailer`,
    `<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoObj} 0 R >>`,
    `startxref`,
    `${xrefOffset}`,
    `%%EOF\n`,
  ];
  chunks.push(Buffer.from(xrefLines.join("\n"), "utf8"));
  return Buffer.concat(chunks);
};

writeFileSync(
  `${outDir}sample.pdf`,
  makePdf("Field Notes on Digital Paper", "ChibaReader Fixtures", [
    {
      heading: "Page 1: Introduction",
      link: "https://chibareader.dev",
      lines: [
        "Quiet archival light settles across digital paper like ink on vellum.",
        "Every margin holds space for careful reading and calm concentration.",
        "This first page introduces the ChibaReader PDF layout engine.",
      ],
    },
    {
      heading: "Page 2: Typography and Fit",
      lines: [
        "Fixed-layout documents scale crisply to fit width or full page.",
        "A brass lantern illuminates the amber desk beside open notebooks.",
        "Pinch or choose a zoom preset to inspect fine technical diagrams.",
      ],
    },
    {
      heading: "Page 3: Search and Read Aloud",
      lines: [
        "Invisible selectable text tracks spoken narration word by word.",
        "Full-text search locates citations anywhere across the whole manuscript.",
        "Final closing paragraph on page three completes the sample document.",
      ],
    },
  ]),
);
console.log("fixture: sample.pdf");
