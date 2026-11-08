# Annotations and export

ChibaReader keeps highlights, notes and bookmarks in its local library (SQLite), one record per
annotation with a UUID, the book's content fingerprint, an [EPUB CFI](https://idpf.org/epub/linking/cfi/)
and created/updated times. Highlights recolour with the theme: they store a colour slot (0–3) that
the current page palette turns into a colour.

## Markdown export (Obsidian-friendly, round-trip safe)

**Notes → Export → Markdown** writes one file per book:

```markdown
---
title: "Moby-Dick; or, The Whale"
author: "Herman Melville"
book_key: "4f1c…"
exported: 2026-11-08T00:00:00.000Z
source: ChibaReader
tags: [book-notes]
---

# Moby-Dick; or, The Whale

_Herman Melville_

## Loomings

🔖 Bookmark: Some years ago

<!-- chiba:{"id":"…","kind":"bookmark","cfi":"epubcfi(/6/4!/4/2/1:0)","color":0,"fraction":0.01} -->

> Call me Ishmael.

The narrator.

<!-- chiba:{"id":"…","kind":"highlight","cfi":"epubcfi(/6/4!/4/2,/1:0,/1:15)","color":2,"fraction":0.02} -->
```

- The YAML front matter and headings work as-is in Obsidian and other Markdown tools.
- Each annotation is a block: the highlighted text as a blockquote (or a 🔖 line for a bookmark), then the
  note, then an HTML comment marker. The marker is invisible when rendered and carries what is needed to
  put the annotation back exactly: its id, kind, CFI, colour slot and position.
- **Round trip:** `fromMarkdown` (in `src/lib/annotations.ts`) reads the file back. Edits to the quote or
  note text made in between are kept; blocks without a marker are ignored. Tested in
  `tests/unit/annotations.test.ts`.

## Readwise CSV

**Notes → Export → Readwise CSV** writes Readwise's import columns: Highlight, Title, Author, URL, Note,
Location (position in the book, out of 10,000) and Date. Bookmarks are not included.
