# Vendored dependencies

## foliate-js

- Upstream: https://github.com/johnfactotum/foliate-js (MIT, see `foliate-js/LICENSE`)
- Pinned commit: see `foliate-js/.pinned-commit`
- Removed from upstream: `pdf.js` + `vendor/pdfjs` (PDF out of scope, ~13 MB), demo reader (`reader.html`, `reader.js`, `ui/`),
  tests, build config and CI files.
- Added locally: `view.d.ts` (type surface used by reader-core) and a `pdf.js` stub that throws
  `UnsupportedTypeError` (view.js lazily imports it).
- Local patches to upstream files (each marked `ChibaReader patch (#issue)` in the code; re-apply on upgrade and
  offer upstream):
  - `paginator.js` `View.render()` and `Paginator.render()`: skip rendering and re-anchoring while the section
    document has no `<body>` yet (#65).
  - `paginator.js` `#scrollToAnchor()`: when a range has no client rects (it runs between element
    boundaries with no text, e.g. a spread of two full-page images), scroll to the element where it
    starts instead of not moving at all (#70).
  - `epubcfi.js` `partsToNode()` and `nodeToParts()`: soft hyphens (U+00AD) are zero-width in character
    offsets, so CFIs don't change when the reader inserts soft hyphens for hyphenation (#20).
  - `search.js` `search()`: accent-insensitive substring search folds the text once and uses `indexOf`
    (with a map back to original offsets) instead of comparing every grapheme with `Intl.Collator`, which
    took 13–35 s on a 325k-word book (#41). Whole-word search still uses the segmenter.
  - `view.js` `search()`: accepts `indexes` to search only some sections (the app pre-filters chapters
    that can match in Rust, #41), since parsing every section dominated search time on long books.
  - `paginator.js` `#scrollToAnchor()`: page to the column of the range's first visible character (or the
    start character's own rect, e.g. a zero-width space), not the range's first rect. WebKit fragments table
    rows across columns, and a row's boxes can come first, one column early (#81).
  - `epub.js` `Loader`: a section's `[src]` resources load 8 at a time instead of one by one, and parallel
    loads of the same file share one load (so blob URLs and reference counts stay right). Chapters with
    hundreds of small inline images took 10–16 s in WebKit and now take about 2 s (#71).
  - `footnotes.js` `handle()`: a note reference that points at a bare marker (an empty anchor span, or a callout
    image) shows the note it marks (the next block, or the marker's block) instead of the empty marker (#40).
  - `paginator.js` `View.expand()`: return when the view's document is already gone. Late `fonts.ready`
    and resize callbacks hit it when a footnote popover closed quickly, an uncaught error in WebKit (#40).
  - `paginator.js` scroll handler: after an anchored move, skip the next scroll report only if the view is
    still where the anchor put it. Upstream skipped it unconditionally, so when anchoring caused no scroll
    (opening at the top), the reader's first scroll in continuous mode was never reported or saved (#15).
  - `paginator.js` `anchorTo()`: sets what later re-layouts keep in view without moving the page. After a
    restored position or a link, the anchor is that point, not the start of the page it landed on; a
    bookmark marks the page's start, so the reader pins that, or opening a side panel could page past it (#42).

### Upgrading

1. Download the new commit's tarball into a fresh directory.
2. Replace the upstream files here, re-apply the removals above, keep `view.d.ts`.
3. Update `.pinned-commit`, then run `npm run test:engines` and the corpus suite before merging.
