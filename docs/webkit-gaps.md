# WebKit gaps (#12)

ChibaReader ships on three WebKit-family or WebKit-adjacent engines:

| Platform | Engine in the app           | What the tests run                                    |
| -------- | --------------------------- | ----------------------------------------------------- |
| Windows  | WebView2 (Chromium)         | Playwright Chromium (engines), the real app (E2E)     |
| macOS    | WKWebView (Safari's WebKit) | Playwright WebKit on Windows/Linux, a stand-in only   |
| Linux    | WebKitGTK                   | Playwright WebKit (engines), the real app (E2E on CI) |

Playwright's WebKit is built from WebKit trunk with its own port layer, so it is close to WebKitGTK but **not** to
macOS WKWebView: text shaping, fonts, hyphenation dictionaries and media come from the platform. These notes record
what this project has measured so far and what still needs a real Mac and a real Linux desktop.

## Measured differences (Playwright WebKit on Windows vs Chromium)

All of these are covered by engine tests that run in both engines.

| Area                 | Behaviour                                                                                                                         | Handling                                                           | Test                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------- |
| Hyphenation          | No hyphenation dictionaries in Playwright WebKit on Windows: `hyphens: auto` does nothing.                                        | Soft-hyphen fallback (#20); CFI offsets ignore soft hyphens.       | `hyphenation.spec.ts`                  |
| Column breaks        | WebKit often starts a page right after a hyphenation break; Chromium avoids hyphenating a column's last line.                     | Accepted; positions stay exact.                                    | `hyphenation.spec.ts`                  |
| Fragmentation        | WebKit fragments `overflow: hidden` boxes, images and table rows across columns; Chromium keeps them whole and clips.             | Inspector reports both; lists forced to `display: block` (#69).    | `inspect.spec.ts`, `positions.spec.ts` |
| Ranges in split rows | A range inside a table row split across columns can report its first rect a column early.                                         | foliate patch: page to the range's first character (#81).          | `positions.spec.ts`                    |
| Visible range        | The visible range spills one column past the page, and the page number updates a frame after the scroll.                          | `#pageSpan` and a next-frame re-check in reader-core (#49).        | `focus.spec.ts`, `typography.spec.ts`  |
| Sub-pixel scroll     | Lines sit at sub-pixel offsets after a page turn.                                                                                 | Line checks use the line's centre.                                 | `focus.spec.ts`                        |
| Resource loading     | Each read from the book costs more (~20–30 ms); chapters with hundreds of images were 10–16 s.                                    | Parallel resource loading (#71).                                   | `resources.spec.ts`                    |
| Re-pagination        | A typography change on a 200-page chapter takes ~200 ms (Chromium ~50 ms).                                                        | At budget; tracked (#21).                                          | `perf.spec.ts`                         |
| Late callbacks       | `fonts.ready`/resize callbacks after a view is torn down threw (popover closed quickly).                                          | foliate patch: `expand()` returns when the document is gone (#40). | corpus run                             |
| Selection            | `Selection` and `Range.getClientRects()` behave the same for highlights and the toolbar.                                          | None needed.                                                       | `annotations.spec.ts`                  |
| `column-fill`        | foliate's paginator sets `column-fill: auto` and sizes the columns itself; no difference between the engines has shown up so far. | None needed.                                                       | `open-and-paginate.spec.ts`            |

Private-corpus figures (710 books) for both engines are in the corpus report; after the fixes above, both engines have
no position misses, no section timeouts, and near-zero too-wide or clipped elements.

## Linux (WSL2 Ubuntu 24.04, 2026-11-08)

The full engine suite passes on Linux in both engines: Chromium 55/55 and WebKit 55/55, the same tests as on Windows.

- **Headless Playwright WebKit on Linux is the WPE port** (`minibrowser-wpe`), not WebKitGTK, so it is a third WebKit
  build, separate from both the app's WebKitGTK and macOS WKWebView. Engine tests on Linux, in CI included, therefore
  don't exercise WebKitGTK itself; only the real-app E2E on Linux does.
- Running it needs four packages beyond a desktop install (`libevent-2.1-7t64`, `libgstreamer-plugins-bad1.0-0`,
  `libavif16`, `gstreamer1.0-libav`); `npx playwright install-deps` installs them (CI does).

## Not yet measured: needs real macOS and Linux

These can't be checked on Windows and must run on the real platforms before a release there:

1. **Hyphenation on macOS.** WKWebView has system dictionaries for many languages, so `hyphenatesNatively` should pick
   native hyphenation. Check that pages differ from the fallback only by break positions, and that CFIs restore.
   Run `npm run test:engines -- -g hyphenation` against Safari Technology Preview, or open fixtures in the app.
2. **Font metrics.** The bundled fonts (Literata, Source Serif 4, Atkinson Hyperlegible) are the same files, but
   Core Text and FreeType shape and hint differently. Record visual baselines per platform (`npm run test:visual --
--update-snapshots` on each; baselines are already kept per engine and OS, #11).
3. **Read aloud.** `speechSynthesis` exists in WKWebView (system voices) but usually has no voices in WebKitGTK; the
   button disables itself there. Linux needs a native engine (#98).
4. **Backdrop.** Mica is Windows-only. macOS and Linux stay solid by design (vibrancy needs Tauri's
   `macos-private-api`, which the Mac App Store rejects); check that the solid fallback looks right on both.
5. **Real-app E2E on macOS.** There is no WebDriver for WKWebView, so the E2E suite can't run there. Run the
   manual checklist: open by double-click (file association), resume position, typography, highlights, search,
   footnote popovers, read aloud.
6. **Large chapters in WKWebView.** Re-run the slow-section sample from #71 in the app on a Mac (Safari's per-read
   cost may differ from Playwright's).

## Workarounds in place

All foliate changes are listed, with their issue, in `packages/reader-core/vendor/README.md`. reader-core's own
engine-specific code is limited to the visible-range and page-number corrections in `index.ts` (#49) and the
hyphenation fallback (#20).
