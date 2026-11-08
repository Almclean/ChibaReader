// Annotation export (#46): Obsidian-friendly Markdown that round-trips (each annotation carries
// an invisible <!-- chiba: … --> marker with its id, CFI, kind and colour), and a Readwise CSV.
// Pure functions: unit-tested in tests/unit/annotations.test.ts. Format: docs/annotations.md.

export interface Annotation {
  id: string;
  key: string;
  kind: "highlight" | "bookmark";
  cfi: string;
  color: number;
  note: string | null;
  text: string | null;
  chapter: string | null;
  fraction: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface BookMeta {
  key: string;
  title: string;
  author: string | null;
}

const yaml = (s: string) => JSON.stringify(s); // JSON strings are valid YAML scalars
const quote = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => `> ${l}`.trimEnd())
    .join("\n");

const marker = (a: Annotation) =>
  `<!-- chiba:${JSON.stringify({ id: a.id, kind: a.kind, cfi: a.cfi, color: a.color, fraction: a.fraction })} -->`;

/** One book's annotations as Markdown, in reading order, grouped by chapter. */
export function toMarkdown(book: BookMeta, annotations: Annotation[], exportedAt = new Date()): string {
  const sorted = [...annotations].sort((a, b) => (a.fraction ?? 0) - (b.fraction ?? 0) || a.createdAt - b.createdAt);
  const lines = [
    "---",
    `title: ${yaml(book.title)}`,
    ...(book.author ? [`author: ${yaml(book.author)}`] : []),
    `book_key: ${yaml(book.key)}`,
    `exported: ${exportedAt.toISOString()}`,
    "source: ChibaReader",
    "tags: [book-notes]",
    "---",
    "",
    `# ${book.title}`,
    ...(book.author ? ["", `_${book.author}_`] : []),
  ];
  let chapter: string | null | undefined;
  for (const a of sorted) {
    if (a.chapter !== chapter) {
      chapter = a.chapter;
      lines.push("", `## ${chapter || "Untitled section"}`);
    }
    lines.push("");
    if (a.kind === "bookmark") lines.push(`🔖 Bookmark${a.text ? `: ${a.text}` : ""}`);
    else if (a.text) lines.push(quote(a.text));
    if (a.note) lines.push("", a.note.trim());
    lines.push("", marker(a));
  }
  return lines.join("\n") + "\n";
}

/** Parse Markdown written by toMarkdown back into annotations (round trip). Edits to the quote
 *  or note text in between are kept; blocks without a marker are ignored. */
export function fromMarkdown(md: string): { key: string | null; annotations: Partial<Annotation>[] } {
  const key = /^book_key:\s*(".*")\s*$/m.exec(md)?.[1];
  const body = md.replace(/^---[\s\S]*?\n---\n/, "");
  const out: Partial<Annotation>[] = [];
  let chapter: string | null = null;
  let block: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const h = /^## (.*)$/.exec(line);
    if (h) {
      chapter = h[1] === "Untitled section" ? null : h[1];
      block = [];
      continue;
    }
    const m = /^<!-- chiba:(\{.*\}) -->$/.exec(line.trim());
    if (!m) {
      block.push(line);
      continue;
    }
    const meta = JSON.parse(m[1]);
    const content = block.join("\n").trim();
    const quoteLines = content.split("\n").filter((l) => l.startsWith(">"));
    const rest = content
      .split("\n")
      .filter((l) => !l.startsWith(">") && !l.startsWith("🔖"))
      .join("\n")
      .trim();
    const bookmark = /^🔖 Bookmark(?:: (.*))?$/m.exec(content);
    out.push({
      id: meta.id,
      kind: meta.kind,
      cfi: meta.cfi,
      color: meta.color ?? 0,
      fraction: meta.fraction ?? null,
      chapter,
      text:
        meta.kind === "bookmark"
          ? (bookmark?.[1] ?? null)
          : quoteLines.map((l) => l.replace(/^> ?/, "")).join("\n") || null,
      note: rest || null,
    });
    block = [];
  }
  return { key: key ? JSON.parse(key) : null, annotations: out };
}

const csv = (v: string | number | null | undefined) => {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Readwise's CSV import format: Highlight, Title, Author, URL, Note, Location, Date. */
export function toReadwiseCsv(books: Map<string, BookMeta>, annotations: Annotation[]): string {
  const rows = [["Highlight", "Title", "Author", "URL", "Note", "Location", "Date"]];
  for (const a of annotations) {
    if (a.kind !== "highlight" || !a.text) continue;
    const b = books.get(a.key);
    rows.push([
      a.text,
      b?.title ?? "",
      b?.author ?? "",
      "",
      a.note ?? "",
      a.fraction == null ? "" : String(Math.round(a.fraction * 10000)),
      new Date(a.createdAt).toISOString().replace("T", " ").slice(0, 19),
    ]);
  }
  return rows.map((r) => r.map(csv).join(",")).join("\r\n") + "\r\n";
}

/** A file-name-safe version of a title. */
export const fileSafe = (s: string) =>
  s
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "notes";
