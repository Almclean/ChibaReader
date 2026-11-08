# Spike: ChibaReader on Tauri mobile (#63)

**Verdict: go, as a post-1.0 prototype, with an import-based library.** reader-core and most of the Rust core carry
over unchanged. The real work is file access, which mobile sandboxes make different in kind, and a touch-first layout.

This was a desk evaluation against the codebase as of M6. No Android SDK or Xcode build was run, so the first
prototype task is to confirm the build items below on real toolchains.

## What carries over

| Area                                                                             | Status     | Why                                                                                                                                                     |
| -------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| reader-core (pagination, CFI, search, annotations, focus, read-aloud controller) | ✅ as is   | It is already tested in Chromium and WebKit, the engines behind Android System WebView and iOS WKWebView. foliate's paginator has touch swipe built in. |
| Rust crate layout                                                                | ✅ ready   | `lib.rs` already has `#[cfg_attr(mobile, tauri::mobile_entry_point)]` and the `staticlib`/`cdylib` crate types.                                         |
| Store (SQLite, `rusqlite` bundled)                                               | ✅ likely  | Bundled SQLite builds with the NDK and Xcode toolchains. Needs a build to confirm.                                                                      |
| EPUB parsing, covers, tint (`zip`, `quick-xml`, `image`, zlib-rs)                | ✅         | All pure Rust.                                                                                                                                          |
| Full-text index (`tantivy`)                                                      | ✅ likely  | Runs on Android and iOS. The index lives in the app data directory, which is writable on both.                                                          |
| `book://` protocol, range streaming                                              | ✅         | Tauri serves custom protocols on mobile (as `http://book.localhost` on Android, like Windows).                                                          |
| Desktop-only plugins                                                             | ✅ handled | Single instance and the updater are already `#[cfg(desktop)]`. Stores update the app on mobile. Mica is `#[cfg(windows)]`.                              |

## What has to change

1. **File access (the main redesign).** The desktop library reads books in place from folders it watches
   (`library.rs`, `watch.rs`, plain `std::fs` paths).
   - **Android:** scoped storage hands out `content://` URIs through the Storage Access Framework, not paths, and
     watching them with `notify` doesn't work.
   - **iOS:** the app is sandboxed. Files come from the document picker as security-scoped URLs.
   - **Recommendation:** on mobile, _import_ books into app storage, with a share target and "Open in ChibaReader".
     Index and stream the copy. Keep the content fingerprint, so positions and annotations sync with desktop later
     (the M8 sync work). Folder watching stays desktop-only.
2. **Folder picker and exports.** `@tauri-apps/plugin-dialog` folder picking isn't available on mobile. Exports
   (`saveExport`) should go through the system share sheet instead.
3. **Read aloud.** iOS WKWebView has `speechSynthesis`, so the current engine works. Android System WebView does not
   expose it, so Android needs a small native plugin wrapping `android.speech.tts.TextToSpeech` behind the same
   `SpeechEngine` interface (the same shape as the Linux follow-up, #98).
4. **Touch-first chrome.**
   - The reader is keyboard- and hover-friendly; 23 component styles use `:hover`.
   - Mobile needs tap zones for page turns, a long-press selection toolbar that doesn't fight the native selection menu,
     bottom-sheet panels instead of popovers, and safe-area insets.
   - The window's `minWidth: 480` is moot on phones, so the layout needs a narrow breakpoint for the header tools.
5. **Payments (with the Pro plan, PRD §6.1).** On iOS, unlocking Pro inside the app must use Apple's in-app purchase.
   On Google Play, Play Billing is required for digital unlocks in most regions. So the Pro plugin needs a store-billing
   licence path besides the desktop licence key.

## Suggested prototype plan

1. Add `tauri android init` and `tauri ios init` scaffolding, and get `cargo` builds of the core for
   `aarch64-linux-android` and `aarch64-apple-ios`. This confirms SQLite, tantivy and the image codecs.
2. Open one imported EPUB end to end: import → index → read → position saved.
3. Add a touch layout for the reader (tap zones, bottom sheets), then the library grid.
4. Android TTS plugin. Share sheet for exports.

**Android first:** sideloaded APKs make device testing free, and Chromium is the engine the Windows build already
uses. iOS follows once the import model is settled. It needs the $99/year developer programme and in-app purchase
for Pro.

## Risks

- Large books on low-memory phones. Range streaming (#76) already avoids loading whole files, which helps.
- Android WebView versions vary by device. Chromium 111+ is needed for some CSS used in themes. Gate on WebView
  version at startup.
- App review: both stores require a privacy policy, even though ChibaReader collects nothing.
