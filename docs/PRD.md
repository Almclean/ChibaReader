# ChibaReader — Product Requirements

> Status: draft v0.1 · Owner: Alistair McLean · Name: ChibaReader (after Chiba City, _Neuromancer_)

## 1. Vision

A cross-platform EPUB reader for **Windows, macOS and Linux**, built for **long reading sessions on a screen**. It should feel like a
futuristic archive — a vast, quiet, softly glowing library — while the page itself stays calm, typographically
excellent and easy on the eyes for hours.

**Design principle:** _neon in the chrome, calm on the page._ Glow, holographic effects and saturated accents live
in the library, HUD and controls. Body text always uses low-glare, comfortable contrast.

### Goals

- Best-in-class typography and pagination for reflowable EPUB 2/3.
- Distinctive "Neon Archive" visual identity with multiple colour combinations and a custom theme editor.
- Instant feel: open a book in < 500 ms (warm), page turns at 60 fps.
- Identical layout quality on **Chromium (WebView2, Windows)** and **WebKit (macOS / Linux)**, proven by
  automated cross-engine testing against a large real-world EPUB corpus.
- Local-first. No account required. Optional sync and optional AI.

### Non-goals

- DRM'd books (DRM-free EPUB only).
- PDF / comics in v1 (CBZ and fixed-layout EPUB may come later).
- A book store.

## 2. Platform & stack

| Layer         | Choice                                                                    | Notes                                                                                   |
| ------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Shell         | **Tauri 2** (Rust)                                                        | System WebView: WebView2 (Windows), WKWebView (macOS), WebKitGTK (Linux). Mobile later. |
| Renderer      | **foliate-js** (MIT)                                                      | Pagination, EPUB CFI, search, TTS hooks, footnotes, fixed-layout. Vendored/pinned.      |
| UI            | **Svelte 5 + TypeScript + Vite**                                          | Small, fast, fine-grained reactivity; good for animation-heavy chrome.                  |
| Backend       | Rust: `sqlx` (SQLite), `tantivy` (full-text), `image`, `zip`, `quick-xml` | Library indexing, covers, metadata, search off the UI thread.                           |
| Native polish | `window-vibrancy`                                                         | Mica / Acrylic on Windows 11, vibrancy on macOS, solid fallback on Linux.               |
| Package mgr   | npm                                                                       | (pnpm optional later)                                                                   |

### Engine reality check

- Windows renders with **Chromium**; macOS/Linux with **WebKit** (different builds per OS). CSS multi-column
  pagination, hyphenation, font metrics and `column-fill` differ between them.
- Therefore the reader core must be **engine-agnostic web code** that runs both inside Tauri and in a plain browser
  harness, so it can be tested in Chromium and WebKit side by side on any dev machine.
- **All three platforms are first-class.** Each one is a release target; no platform is a port. CI builds the app
  on Windows, macOS and Linux, runs the engine tests on Windows and Linux, and runs real-app E2E on Windows
  (WebView2) and Linux (WebKitGTK). macOS real-app E2E waits on WebDriver support for WKWebView apps (#12).
- Platform polish is per platform: Mica/Acrylic on Windows 11, vibrancy on macOS, native-feeling fallbacks on Linux.

## 3. Visual identity — "Neon Archive"

A futuristic library: towering shelves receding into darkness, holographic book spines, soft glows, HUD readouts —
mixed with warm, archival reading surfaces.

### Theme system

- Themes are **token sets** (JSON): surface, page, ink, muted ink, accent A, accent B, glow, selection, highlight
  palette, grain, motion intensity.
- Every theme has two independent parts: **Chrome palette** (UI, may be neon) and **Page palette** (reading surface,
  always comfort-checked: contrast ratio within a target band, not max contrast).
- User can mix any chrome palette with any page palette, and create/save custom themes.
- **Comfort band:** page ink/background contrast must sit between **7:1 and 15:1**. Pure white on black (21:1) is
  flagged as too harsh for long sessions.
- **Approved mockups (#22):** [ChibaReader Mockups](https://claude.ai/artifact/DX8TKEfFbmqQ1HSw5Ua1Pd) (private
  design canvas) are the M2 build spec: reader (dark, light, Neon Noir, focus mode), The Stacks, typography panel
  and theme mixer. Design rationale: [design/inspiration.md](design/inspiration.md).

### Launch palettes (colour combinations)

| Name                     | Chrome                                                    | Page                                                   | Feel                                                 |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| **Archivist**            | deep navy `#0B1020`, holo-cyan `#5CE1E6`, brass `#C9A227` | navy `#11162A`, warm parchment ink `#E6DFCC` (≈13.5:1) | Ancient archive lit by holograms (flagship, default) |
| **Neon Noir**            | near-black `#0A0A0F`, magenta `#FF2E88`, cyan `#00F0FF`   | charcoal `#16161D`, soft lilac-grey ink                | Rain-slick cyberpunk city                            |
| **Synth Dusk**           | violet `#1A1027`, amber `#FFB347`, rose `#FF6AA2`         | plum-grey, warm ink                                    | Synthwave sunset                                     |
| **Ion Amber**            | graphite `#121212`, amber `#FFB000`                       | graphite, amber-tinted ink                             | Old terminal, very low blue light                    |
| **Phosphor**             | black, green `#39FF88` accents                            | dark green-grey, soft green-white ink                  | Retro CRT (accents only — never green body text)     |
| **Vellum** (light)       | cream `#F3EFE5`, teal `#0E7C83`, brass `#9A7412`          | cream `#FBF8F1`, ink `#2A2722`                         | Archivist by daylight (default light theme)          |
| **Paper** (light)        | warm grey `#F1EEE8`, rust `#B4532A`                       | `#F6F1E7`, ink `#2B2622`                               | Quiet, bookish                                       |
| **Crystal** (light)      | ice `#EEF2F7`, electric blue `#2F6BFF`, violet            | `#F7F9FC`, ink `#243047`                               | Daylight holo-lab                                    |
| **Sepia / E-ink** (page) | —                                                         | classic                                                | Traditional page palettes for any chrome             |

### Signature effects (all respect `prefers-reduced-motion` and a "motion intensity" setting)

- Library as **"The Stacks"**: perspective shelves with subtle parallax; covers rendered as holographic cards with
  a scanline shimmer and accent-coloured edge glow on hover.
- **Cover-derived ambient tint**: dominant colour of the current book subtly tints the chrome glow.
- **HUD progress**: thin glowing progress rail with chapter ticks, time-left readouts in a monospace HUD font.
- Page turn: fast slide/fade (~150 ms); optional "data-dissolve" transition.
- Subtle grid/hex backdrop and film grain on chrome surfaces; Mica/Acrylic on Windows 11.
- Opening a book: brief "retrieve from archive" animation (skippable, < 400 ms).

## 4. Feature requirements

### 4.1 Core reading (MVP)

- Open EPUB 2/3 (file dialog, drag-drop, file association).
- Paginated and scrolled modes; single page / two-page spread (auto by window aspect).
- Position persistence (CFI) per book; resume exactly.
- Table of contents panel; keyboard, wheel, touchpad, touch navigation.
- Typography controls: font family, size, line height, margins, **measure in characters (55–75ch)**, justification,
  hyphenation, paragraph spacing, publisher-styles override toggle.
- Bundled fonts: Literata, Source Serif 4, Charter, Atkinson Hyperlegible, iA Writer Quattro, OpenDyslexic,
  plus a monospace HUD font (e.g. JetBrains Mono / Space Grotesk for UI).
- Per-book settings memory.

### 4.2 Library

- Folder watching + import; Calibre library import.
- Cover grid ("The Stacks"), list view, series grouping, collections, smart shelves, progress rings.
- Metadata editing; optional Open Library lookup.
- Full-text search across library (tantivy).

### 4.3 Navigation & annotation

- Footnote popovers (EPUB3 `noteref` + heuristics for EPUB2).
- Image lightbox; in-book search with context snippets.
- Dictionary / Wikipedia lookup on selection.
- Time left in chapter/book from **personal reading speed**.
- Highlights (colour palette per theme), notes, bookmarks.
- Export to Markdown / Obsidian / Readwise; quote cards (themed image of a highlight).

### 4.4 Comfort & focus

- Zero-chrome mode (auto-hide after ~2s idle).
- Focus dimming of non-current paragraphs; reading ruler.
- Time-of-day automatic theme switching; in-app warmth (blue-light) filter.
- Break nudges (20-20-20), session timer.

### 4.5 Read-aloud

- System TTS (Windows SAPI/OneCore; platform equivalents) with sentence highlighting.
- Optional local neural TTS (Kokoro / Piper), downloaded on demand.
- Seamless read ↔ listen handoff.

### 4.6 Sync & stats

- Progress/highlights sync via a user-chosen folder (OneDrive/Dropbox/iCloud Drive).
- KOReader sync-server (kosync) compatibility.
- Reading stats: streaks, heatmap, WPM, books finished.

### 4.7 AI companion (opt-in, spoiler-safe)

- "Previously on…" recap of text up to current position only.
- Character / term lookup grounded in text before the current position.
- Provider-agnostic; local model option; nothing sent without explicit opt-in.

## 5. Quality & testing strategy

### 5.1 Layers

1. **Unit** — Rust (`cargo test`) and TS (`vitest`).
2. **Cross-engine layout harness** — the reader core is served as a plain web page and driven by **Playwright with
   `chromium` and `webkit` projects running in parallel on Windows**. Same test, two engines, side-by-side results.
3. **Real-app E2E** — `tauri-driver` (WebDriver) against the actual app on **Windows (WebView2)** and
   **Linux (WebKitGTK)** in CI. macOS: smoke-tested manually / via build job until driver support allows.
4. **Visual regression** — per-engine screenshot baselines + Chromium↔WebKit divergence report.

### 5.2 Corpus testing

- **Private corpus**: the owner's large EPUB library, referenced by `CHIBA_CORPUS` env var. **Never committed.**
  Results stored locally (`test-results/`, git-ignored); only anonymised aggregate metrics may be shared.
- **Public corpus** (committed or fetched in CI): Standard Ebooks / Project Gutenberg samples + W3C/EPUB test suite
  files, covering RTL, vertical CJK, fixed layout, MathML, SVG, embedded fonts, huge chapters, malformed files.
- **Per-book invariants**, checked in both engines:
  - opens without uncaught errors; every spine item loads;
  - no horizontal overflow / clipped text outside the column box; images fit the page;
  - CFI round-trip stable (go to CFI → read CFI back → equal);
  - page count difference Chromium vs WebKit within tolerance (flag outliers);
  - fonts load; no layout shift after first paint;
  - timings: time-to-first-page, pagination time per chapter, memory.
- Output: HTML report ranking worst books, with screenshots per engine for triage. Sharded + resumable for big
  libraries.

### 5.3 Performance budgets

- Cold start < 1.5 s; warm open < 500 ms; page turn < 16 ms main-thread work; library of 10k books scrolls at 60 fps.

## 6. Milestones

M0–M6 make up v1.0, the free reader. M7–M9 are premium features that come after v1.0, behind a
payment gate (#79; architecture in §6.1).

| #   | Milestone                          | Outcome                                                                               |
| --- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| M0  | Foundations & cross-engine harness | Repo, CI, Tauri+Svelte scaffold, Playwright Chromium+WebKit harness, corpus runner    |
| M1  | Core reader (MVP)                  | Open, paginate, typography, position memory, TOC                                      |
| M2  | Neon Archive design system         | Token-based theme engine, launch palettes, effects, Mica                              |
| M3  | Library — "The Stacks"             | Import, covers, grid, search, Calibre                                                 |
| M4  | Navigation & annotation            | Footnotes, search, highlights, notes, export, time-left                               |
| M5  | Comfort & focus                    | Zero-chrome, focus dimming, ruler, warmth, breaks, system TTS                         |
| M6  | Ship it (v1.0)                     | Installers, signing, auto-update, file associations, macOS/Linux builds, mobile spike |
| M7  | Read-aloud (premium)               | Neural TTS (Kokoro/Piper) with highlighting; system TTS stays free (M5)               |
| M8  | Sync & stats (premium)             | Folder sync, kosync, stats                                                            |
| M9  | AI companion (premium)             | Spoiler-safe recap & lookup                                                           |

### 6.1 Free and Pro editions (decided)

Premium features are kept out of the public source rather than hidden behind a frontend switch.

- **Public repo (open source):** the whole app, including the free reader and the UI for premium features. Each
  premium backend command (`start_tts`, …) exists as a stub that returns a "premium feature" error.
- **Private Pro crate:** the real premium implementations (Kokoro TTS orchestration, sync, AI) and the licence
  check, built as a Tauri plugin in a private repository.
- **Edition switch:** a `premium` Cargo feature in `src-tauri`. Without it the stubs are registered; with it the
  official build pipeline pulls in the private crate and registers its plugin instead. The frontend asks
  `invoke("edition")` and shows locked or unlocked features accordingly. Public CI builds the free edition only.
- **Two apps per store:** Free and Pro have different bundle identifiers and are listed as separate apps (Microsoft
  Store, Mac App Store, Linux stores, direct downloads). In a store, buying Pro is the licence; licence keys are
  only needed for direct downloads. This also avoids unlocking with keys bought outside a store, which the Mac App
  Store generally does not allow (re-check each store's current rules before launch).
- **Large assets:** neural voice models are downloaded on first use, not bundled, so packages stay small.
- **Limits:** keeping premium code out of the public source stops casual bypassing (deleting a frontend check does
  nothing), but no client-side check is uncrackable. That is an accepted risk.
- **Licence consequence:** linking a proprietary plugin into the same binary needs a permissive licence for the
  public repo (MIT or Apache-2.0), not GPL.

## 7. Open questions

- License: MIT or Apache-2.0 for the public repo (GPL is ruled out by §6.1).
- Premium pricing and payment provider for direct downloads: one-off or subscription, what stays free (#79).
- Sync conflict model for highlights.
- Which AI providers to support first.
