# ChibaReader

A cross-platform EPUB and PDF reader for **Windows, macOS, Linux, iPad, iPhone and Android**, built for long reading
sessions — with a futuristic "Neon Archive" look: neon in the chrome, calm on the page.

Built with Tauri 2 (Rust), Svelte 5, foliate-js and PDF.js. Every platform renders through its own system WebView, so
every layout change is tested in both engines those WebViews use: **Chromium** and **WebKit**.

![ChibaReader in the Neon Noir theme: Moby-Dick in a two-page spread with the progress rail below](docs/screenshots/themes/noir.png)

- Download: [Desktop & Android APK Releases (Windows, macOS, Linux, Android — Free, MIT)](https://github.com/Almclean/ChibaReader/releases/latest) · [iPhone & iPad (App Store)](https://apps.apple.com/app/id6832300454)
- Website & Privacy Policy: [almclean.github.io/ChibaReader](https://almclean.github.io/ChibaReader/)
- Product requirements: [docs/PRD.md](docs/PRD.md) · design notes: [docs/design/inspiration.md](docs/design/inspiration.md)
- Roadmap: GitHub milestones and issues

> Version **1.1.0** adds full Android support (signed universal APK, native TextToSpeech, SAF import, and 16 KB page
> alignment) alongside Windows, macOS, Linux, iPad and iPhone for DRM-free EPUBs and PDFs. Sync and neural-voice
> read-aloud are planned for future releases.

## Features

Everything works offline for DRM-free EPUBs and PDFs.

### Reading

- Open with a dialog (Ctrl+O / ⌘O), drag and drop, or a `.epub` / `.pdf` file association
- Paginated reading with an optional two-page spread, or continuous scroll; keyboard, mouse wheel, touchpad and
  on-screen/swipe page turns
- Reading position saved and restored, even when a file is moved or renamed
- Typography panel: bundled Literata, Source Serif 4 and Atkinson Hyperlegible; size, line height, line length in
  characters, justification, hyphenation, publisher styles; remembered per book (plus zoom and page controls for PDFs)
- Contents drawer and a progress rail with chapter ticks
- Footnote popovers, search inside the book, and an image lightbox with rotation
- Focus aids: zero-chrome mode, focus dimming, a reading ruler, break reminders and a session timer
- Read aloud with system voices and sentence highlighting — native `AVSpeechSynthesizer` on iOS and macOS (including
  Enhanced and Premium voices), background playback and Lock Screen controls on iOS, and native Android `TextToSpeech`
  with foreground `MediaSession` notification controls
- Book scripts are always blocked by the content security policy

### Library ("The Stacks")

- Add folders on desktop, or import files on iOS and Android (via Storage Access Framework `content://` URI import,
  with native `PdfRenderer` covers and `FileProvider` export); books are indexed with their covers and shown as a grid
  or a list, and desktop folders are watched for changes
- Shelves: your own collections, smart shelves and series labels
- Full-text search across every book in the library
- Edit a book's details, set a custom cover, or look one up on Open Library (opt-in)
- Remove a book from the library, optionally moving its file to the bin
- [Calibre libraries](#calibre-libraries) are recognised and their metadata used

### Notes and lookup

- Highlights, notes and bookmarks, with export (Markdown / Obsidian / Readwise) and shareable quote cards
  ([docs/annotations.md](docs/annotations.md))
- Offline English dictionary (WordNet); opt-in online word and Wikipedia lookup

### Themes

- Seven built-in themes (**Neon Noir** default, Synth Dusk, Ion Amber, Phosphor, Vellum, Paper, Crystal) plus Sepia
  and E-ink page palettes; interface and page palettes mix freely, with custom page palettes and a comfort check on
  contrast ([docs/themes.md](docs/themes.md))
- A warmth filter, time-of-day themes, cover-derived ambient tint, and the Mica backdrop on Windows

### App

- Auto-update from signed GitHub releases, with an opt-out (Windows, macOS, Linux AppImage)
- A full-window Settings screen

## Calibre libraries

Add a Calibre library folder (one with Calibre's `metadata.db` at its root) to the library and ChibaReader uses
Calibre's title, authors, series, tags and cover for each EPUB, in place of what the file says about itself. Calibre's
database is opened read-only and never changed, and it is read again on every scan, so edits made in Calibre carry
over. Formats other than EPUB are ignored.

## Screenshots

### Desktop (Windows, macOS, Linux)

| Neon Noir                                             | Vellum (light)                                            |
| ----------------------------------------------------- | --------------------------------------------------------- |
| ![Neon Noir theme](docs/screenshots/themes/noir.png)  | ![Vellum light theme](docs/screenshots/themes/vellum.png) |
| **Theme mixer**                                       | **Typography panel**                                      |
| ![Theme mixer open](docs/screenshots/theme-mixer.png) | ![Typography panel open](docs/screenshots/typography.png) |

**The Stacks (Library)**

![The Stacks library on desktop](docs/screenshots/library.png)

All seven themes: [docs/themes.md](docs/themes.md). Book text in the desktop screenshots is _Moby-Dick_ (public domain),
from the IDPF EPUB 3 samples. Regenerate desktop screenshots with `npm run screenshots`.

### iPad

| The Stacks (Library)                                    | EPUB Reader                                           | PDF Reader                                        | Themes                                                |
| ------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| ![iPad library view](docs/screenshots/ipad/library.png) | ![iPad EPUB reader](docs/screenshots/ipad/reader.png) | ![iPad PDF reader](docs/screenshots/ipad/pdf.png) | ![iPad theme panel](docs/screenshots/ipad/themes.png) |

### iPhone

| The Stacks (Library)                                        | EPUB Reader                                               | PDF Reader                                            | Themes                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- |
| ![iPhone library view](docs/screenshots/iphone/library.png) | ![iPhone EPUB reader](docs/screenshots/iphone/reader.png) | ![iPhone PDF reader](docs/screenshots/iphone/pdf.png) | ![iPhone theme panel](docs/screenshots/iphone/themes.png) |

## Platforms

| Platform | WebView (engine)    | Engine layout tests    | Real-app E2E                                   | App build |
| -------- | ------------------- | ---------------------- | ---------------------------------------------- | --------- |
| Windows  | WebView2 (Chromium) | ✓ Chromium + WebKit    | ✓ tauri-driver + Edge WebDriver                | ✓         |
| Linux    | WebKitGTK (WebKit)  | ✓ Chromium + WebKit    | ✓ tauri-driver + WebKitWebDriver               | ✓         |
| macOS    | WKWebView (WebKit)  | covered by WebKit runs | not yet: no WebDriver for WKWebView apps (#12) | ✓         |

All of this runs in CI on every pull request. iPad and iPhone builds (WKWebView) and Android builds (Android System
WebView, minSdk 26 / targetSdk 35, 16 KB page aligned) come from the same codebase; see
[docs/mobile-spike.md](docs/mobile-spike.md).

## Testing

Three layers, all engine-aware:

1. **Engine layout tests.** `packages/reader-core` runs in a plain browser page, so Playwright drives the same
   reader in Chromium and WebKit side by side (`npm run test:engines`).
2. **Real-app E2E.** The built app is driven through `tauri-driver`: open a book, turn pages, confirm book scripts
   are blocked by the CSP, and reject damaged or non-EPUB files (`npm run test:e2e`).
3. **Corpus runs.** Every book in a corpus is inspected section by section in both engines for clipped or too-wide
   content, broken images and fonts, CFI round-trips, page-count divergence and timings, with a local HTML report.
   Public corpus: `npm run corpus:fetch && npm run corpus:public`. Your own library: set `CHIBA_CORPUS`, run
   `npm run corpus`, then `npm run corpus:report`. Books and results never leave your machine.

## Layout

| Path                            | What                                                                  |
| ------------------------------- | --------------------------------------------------------------------- |
| `src/`                          | SvelteKit (SPA) app UI                                                |
| `src-tauri/`                    | Rust backend / Tauri shell (library, search, `book://` protocol)      |
| `packages/reader-core/`         | Engine-agnostic reader (wraps vendored foliate-js). No Tauri imports. |
| `packages/reader-core/harness/` | Plain-browser page Playwright drives in Chromium and WebKit           |
| `tests/engines/`                | Cross-engine Playwright tests                                         |
| `tests/e2e/`                    | Real-app tests through tauri-driver                                   |
| `tests/corpus/`                 | Corpus fetcher, runner, invariants and report                         |
| `tests/fixtures/`               | Generator for synthetic, copyright-free test EPUBs                    |

## Development

Common: Rust (stable), Node 26+.

| Platform | Also needs                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| Windows  | MSVC build tools; WebView2 (built into Windows 11)                                                           |
| macOS    | Xcode Command Line Tools                                                                                     |
| Linux    | `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf` (plus `webkitgtk-webdriver xvfb` for E2E) |

```bash
npm install
npx playwright install chromium webkit
npm run tauri dev        # run the app
npm run harness          # reader harness at http://127.0.0.1:5174/?book=/books/fixtures/basic.epub
npm run test:engines     # Chromium + WebKit layout tests
npm run test:visual      # screenshot baselines per engine and OS (add -- --update-snapshots after an intended change)
npm run lint             # prettier + eslint
npm run check            # svelte-check / TypeScript
npm run lint:rust        # rustfmt + clippy
npm run dictionary       # rebuild the bundled offline dictionary (cargo needs it; the scripts above build it)
```

Real-app E2E (Windows and Linux; needs `cargo install tauri-driver`):

```bash
npm run test:e2e:build
npm run test:e2e
```

## How ChibaReader is distributed

- **Desktop (Windows, macOS, Linux) and Android are free.** Installers and the signed universal Android APK
  (`arm64-v8a` + `armeabi-v7a`, with `.sha256` checksum) are published on the
  [Releases page](https://github.com/Almclean/ChibaReader/releases/latest). **macOS** builds are Developer ID signed and
  Apple notarized (and auto-updates are cryptographically signed); **Windows** installers are currently unsigned
  (SmartScreen: click **More info** → **Run anyway**).
- **iPhone & iPad (iOS) on the App Store is free to download** for up to **10 books** in your library, with an optional
  one-time **ChibaReader Pro** in-app purchase (\$4.99, no subscription, verified locally via StoreKit 2) to unlock
  unlimited books.
- **Optional post-v1.0 paid modules are planned, sold one by one:** read-aloud with neural voices, sync, and the AI
  companion. Their source will live in a separate private repository, not here. A build from this repo has every free
  feature.
- **You may build the app from source yourself,** for any platform including your own iOS or Android device, under the
  MIT License.

The details are in [docs/PRD.md §6.1](docs/PRD.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for building, testing and the workflow. Contributions are accepted under the
MIT License with a DCO sign-off. Report security problems privately: see [SECURITY.md](SECURITY.md).

## License

ChibaReader is released under the [MIT License](LICENSE). Bundled third-party components are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Trademarks

The MIT License covers the code, not the ChibaReader name, logo or icon. If you publish a fork or your own build,
give it its own name and icon so it isn't mistaken for the official app.
