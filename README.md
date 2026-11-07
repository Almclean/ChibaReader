# EReader (working title)

A Windows-first, cross-platform EPUB reader for long reading sessions — with a futuristic "Neon Archive" look.

Built with Tauri 2 (Rust), Svelte 5 and foliate-js. Tested side by side in Chromium (WebView2) and WebKit.

- Product requirements: [docs/PRD.md](docs/PRD.md)
- Roadmap: see GitHub milestones and issues.

## Layout

| Path                            | What                                                                  |
| ------------------------------- | --------------------------------------------------------------------- |
| `src/`                          | SvelteKit (SPA) app UI                                                |
| `src-tauri/`                    | Rust backend / Tauri shell                                            |
| `packages/reader-core/`         | Engine-agnostic reader (wraps vendored foliate-js). No Tauri imports. |
| `packages/reader-core/harness/` | Plain-browser page Playwright drives in Chromium and WebKit           |
| `tests/engines/`                | Cross-engine Playwright tests                                         |
| `tests/fixtures/`               | Generator for synthetic, copyright-free test EPUBs                    |

## Development

Prerequisites: Rust (stable, MSVC on Windows), Node 26+, WebView2 (built into Windows 11).

```bash
npm install
npx playwright install chromium webkit
npm run tauri dev        # run the app
npm run harness          # reader harness at http://127.0.0.1:5174/?book=/books/fixtures/basic.epub
npm run test:engines     # Chromium + WebKit layout tests
npm run lint             # prettier + eslint
npm run check            # svelte-check / TypeScript
npm run lint:rust        # rustfmt + clippy
```

Books under `$EREADER_CORPUS` are served by the harness at `/books/private/…` for local corpus runs. They are never committed.
