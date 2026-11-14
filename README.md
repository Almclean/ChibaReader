# ChibaReader

A cross-platform EPUB reader for **Windows, macOS and Linux**, built for long reading sessions — with a futuristic
"Neon Archive" look: neon in the chrome, calm on the page.

Built with Tauri 2 (Rust), Svelte 5 and foliate-js. Every platform renders through its own system WebView, so every
layout change is tested in both engines those WebViews use: **Chromium** and **WebKit**.

![ChibaReader in the Archivist theme: Moby-Dick in a two-page spread with the progress rail below](docs/screenshots/themes/archivist.png)

- Product requirements: [docs/PRD.md](docs/PRD.md) · design notes: [docs/design/inspiration.md](docs/design/inspiration.md)
- Roadmap: GitHub milestones and issues

> Status: **v0.1.0 preview (MVP).** Open DRM-free EPUBs, resume where you left off, tune the typography, and pick from
> four themes (Archivist, Neon Noir, Vellum, Paper). Downloads are on the Releases page. The library ("The Stacks"),
> annotations, read-aloud and sync come in later milestones.

## Features (v0.1.0)

- Open with a dialog (Ctrl+O), drag and drop, or a `.epub` file association
- Paginated reading with an optional two-page spread; keyboard, mouse wheel, touchpad and on-screen page turns
- Reading position saved and restored, even when a file is moved or renamed; recent books on the start screen
- Typography panel: bundled Literata, Source Serif 4 and Atkinson Hyperlegible; size, line height, line length in
  characters, justification, hyphenation, publisher styles; remembered per book
- Contents drawer and a progress rail with chapter ticks
- Book scripts are always blocked by the content security policy

## Screenshots

| Neon Noir                                             | Vellum (light)                                            |
| ----------------------------------------------------- | --------------------------------------------------------- |
| ![Neon Noir theme](docs/screenshots/themes/noir.png)  | ![Vellum light theme](docs/screenshots/themes/vellum.png) |
| **Theme mixer**                                       | **Typography panel**                                      |
| ![Theme mixer open](docs/screenshots/theme-mixer.png) | ![Typography panel open](docs/screenshots/typography.png) |

All eight themes: [docs/themes.md](docs/themes.md). Book text in the screenshots is _Moby-Dick_ (public domain), from
the IDPF EPUB 3 samples. Regenerate with `npm run screenshots`.

## Platforms

| Platform | WebView (engine)    | Engine layout tests    | Real-app E2E                                    | App build |
| -------- | ------------------- | ---------------------- | ----------------------------------------------- | --------- |
| Windows  | WebView2 (Chromium) | ✓ Chromium + WebKit    | ✓ tauri-driver + Edge WebDriver (local; CI #73) | ✓         |
| Linux    | WebKitGTK (WebKit)  | ✓ Chromium + WebKit    | ✓ tauri-driver + WebKitWebDriver                | ✓         |
| macOS    | WKWebView (WebKit)  | covered by WebKit runs | not yet: no WebDriver for WKWebView apps (#12)  | ✓         |

All of this runs in CI on every pull request. Windows real-app E2E passes locally but can't yet attach to WebView2
on GitHub's runners, so that CI step reports without blocking until #73 is fixed.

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
| `src-tauri/`                    | Rust backend / Tauri shell (book registry, `book://` protocol)        |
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

- **Desktop (Windows, macOS, Linux) is free.** Signed installers are on the Releases page, with auto-update.
- **The iOS app is paid**, on the App Store. There is no free iOS version; the free desktop app is the way to try it.
- **Optional modules are paid, sold one by one:** read-aloud with neural voices, sync, and the AI companion. Their
  source is in a separate private repository, not here. This repo has their UI and stubs that report the module as
  not built in, so a build from this repo has every free feature and none of the paid modules.
- **You may build the app from source yourself,** for any platform including your own iOS device, under the MIT
  License.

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
