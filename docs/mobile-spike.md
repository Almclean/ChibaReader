# Spike: ChibaReader on Tauri mobile (#63)

**Verdict: go, as a post-1.0 prototype, with an import-based library.** reader-core and most of the Rust core carry
over unchanged. The real work is file access, which mobile sandboxes make different in kind, and a touch-first layout.

This began as a desk evaluation against the codebase as of M6. The iPad prototype has since confirmed it on a real
toolchain: see [iPad prototype results](#ipad-prototype-results-november-2026). No Android SDK build has been run. iPad
now comes first, as a paid App Store app, which replaces the "Android first" suggestion below.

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

## iPad prototype results (November 2026)

Tested with Xcode 27.2 and the iOS 26.4 Simulator (iPad Air 11-inch M4), using the generated `basic.epub` fixture.

**End to end in the Simulator:** a real tap through the document picker imported the fixture, and it opened and turned
pages by swipe. After killing and relaunching the app, it reopened on the same page (4 of 12) at the same saved CFI. The
cover and metadata were indexed, tantivy wrote its index, and the bundled WordNet dictionary answered a lookup.

**Built unchanged** for `aarch64-apple-ios-sim` and `aarch64-apple-ios`: bundled SQLite, tantivy, the image codecs,
`zip`, `quick-xml`, and the Tauri opener and dialog plugins. `speech.rs` also needed nothing: `tts_available` is false
off Linux, so read aloud falls back to Web Speech. Mica was already `#[cfg(windows)]`.

**What had to change:**

- `capabilities/default.json` granted updater and process permissions, which fails the build on iOS because those
  plugins don't exist there. They moved to `capabilities/desktop.json`, limited to desktop platforms.
- `watch.rs` and `notify-debouncer-mini` are now desktop-only.
- `updates_supported` is false on mobile, and `second_launch_book` is desktop-only.
- New `import.rs`: on iOS, `library_import` copies each picked file to `<app data>/books/<fingerprint>.epub` and indexes
  that copy with the existing `index_file`. Books have no library folder on iOS.
- At startup on mobile, `rebase_imported` repoints stored paths at those copies, because iOS can move the app's
  container when the app is updated.
- The library offers "Import EPUBs…" instead of folders when `library_uses_import` is true.
- `src-tauri/gen/apple` is now tracked, except for build output and copied resources.

**Running it.** `tauri ios run` builds for a physical device even when given a Simulator name. `tauri ios dev` stops
before building, and opens Xcode instead, unless a Simulator runtime matching the Xcode SDK is installed (27.2 here).
Without that runtime, leave `tauri ios dev` running, because the Xcode "Build Rust Code" step reads its options from it,
and build separately for an installed runtime:

```sh
npx tauri ios dev "iPad Air 11-inch (M4)" --no-watch --no-dev-server -f tauri/custom-protocol \
  -c '{"build":{"devUrl":null,"beforeDevCommand":null}}'
```

```sh
xcodebuild -scheme chibareader_iOS -workspace src-tauri/gen/apple/chibareader.xcodeproj/project.xcworkspace \
  -sdk iphonesimulator -configuration debug -destination "platform=iOS Simulator,name=iPad Air 11-inch (M4)" \
  -derivedDataPath build/ios CODE_SIGNING_ALLOWED=NO build
```

Then install `ChibaReader.app` with `xcrun simctl install`. Without `tauri/custom-protocol`, a debug build proxies
`tauri://localhost` to a dev server and shows an error page instead of the app.

**Not verified:**

- A physical iPad, a signed build, and a release build. The device Rust library compiles, but no device app was linked.
- Large books and memory use. The fixture is 65 KB.
- Books from iCloud Drive or other file providers; only "On My iPad" was used.
- In the Simulator: importing a duplicate or damaged file, and a moved container. These are covered by unit tests only.
- Read aloud, online lookup and exports on iOS.

## iPad touch layout (November 2026)

All of this applies only to mobile builds (`html[data-touch="on"]`), and was verified in the iOS 26.4 Simulator in
portrait and landscape.

- **Reading space:** the page runs the full height of the screen, with a 40px top and bottom margin instead of 48px. The
  toolbars float over the page instead of taking space from it, and the system status bar is hidden throughout the app.
- **Page turns:** the side margins stay as the forward and back controls, along their whole height, and swipes turn
  pages too. Tapping the page shows or hides the toolbars, which fade after the time set in Settings.
- **Library:** shelves and filters share one row, the header's "Import…" replaces the Library's own button, the footer is
  gone, and covers grow to fill each row. Touching and holding a card opens the shelf and edit menu, which is right-click
  only on desktop.
- **Toolbar:** Library, Contents, title, Search, Bookmark, Notes, Read aloud, Aa and Settings while reading. The wordmark
  shows only in the library on iPad and iPhone, and Import only appears there too.
- **Panels:** Aa, Theme, Search and Settings hang from the toolbar at the right, like an iPad popover, and scroll inside
  if they are taller than the screen. Aa holds type settings and theme swatches. Panels stop above the on-screen keyboard
  and scale with the Larger Text setting. Lookup is a bottom sheet.
- **Drawers:** contents and notes slide over the page below 1100pt wide, so it doesn't repaginate, and sit beside it in
  wider windows.
- **Other apps:** "Open in ChibaReader" imports and opens the book. Books dragged in are imported as bytes. Exports go
  through the share sheet. Holding ⌘ lists the keyboard shortcuts, which are `UIKeyCommand`s in `main.mm`.
- **Library:** touch and hold a book to delete it with its annotations, cover, search text and imported copy.
- **Selection:** ChibaReader's selection toolbar is docked at the foot of the screen with labelled 44pt targets. A
  category in `gen/apple/Sources/chibareader/main.mm` removes the system's edit menu, except while the keyboard is up.
- **Two pages:** no divider on any platform, only the gap between the two text blocks.

Two things to keep in mind:

- The layout has the same geometry with or without a book open, because foliate measures the page while the book opens.
  For the same reason, the entrance animation is fade-only on touch: its `scale()` made the first page land between
  columns. Desktop still uses the scaling animation at full motion, so a restored page could land off by a fraction
  there. That hasn't been tested.
- foliate only snaps a swiped page at exactly 1× zoom, so the viewport is fixed at 1× on iPad and the page must never
  overflow it.

**Not verified:** a physical iPad, Pencil and hardware keyboards, iPad windowed mode (Stage Manager), and whether
App Review accepts the app without a status bar.

## iPhone and folding phones (November 2026)

The layout follows the space available, not the device, so iPad Split View and a folded iPhone Duo get the phone layout
too. `compact` in `+page.svelte` is `narrow` below 600pt wide, `short` below 500pt tall, and unset otherwise.

- **Page:** edge to edge, with the text inside the safe area. The page margin is 16px, and the side margins are gone.
- **Page turns:** the outer quarters of the screen turn the page, and the middle shows or hides the toolbars. The arrows
  stay in the page for VoiceOver.
- **Portrait toolbars:** Library and Contents at the top, the reading tools in a row at the bottom. Landscape keeps one
  row at the top.
- **Panels:** bottom sheets in portrait, and the iPad popover at full height in landscape. Contents and Notes are full
  screen in portrait.
- **Library:** search, sort and view share one row, and shelves and filters scroll sideways in a second row.
- **Selection toolbar:** colours above icons, and it moves to the top when the selection is low on the screen.
- **iPhone Duo:** folded it is 466×678pt, and unfolded 951×669pt with the crease down the middle of the wide layout. The
  two-page gap is centred, so it falls on the crease. The side margins drop to 48px on this screen.

foliate settles the page on the frame after any touch, which undoes a turn begun before then. So reader-core sends its
`tap` event two frames after the touch ends.

Tested in the Simulator on the iPhone 17e, iPhone 18 Pro Max and folded Duo. Xcode has no command-line way to unfold the
Duo Simulator, so unfolded sizes and folding back and forth were tested by running the built app in WebKit at the Duo's
sizes. Its safe areas when unfolded, and a real fold, still need a device.

## Book colours

`legibility.ts` compares a book's text colours with what is behind them, each time a section loads or the theme changes.
Text below 3:1 contrast takes the theme's ink, and on a dark page light boxes are toned down. Anything readable is left
alone, including coloured headings and dark boxes with light text. This applies on every platform.

## TestFlight readiness (November 2026)

The project is set up for team `4A9SDGY88J` as one app for iPad and iPhone (`TARGETED_DEVICE_FAMILY = 1,2`). Apple
doesn't allow removing iPhone support once it has shipped, so the phone layout has to be right before an App Store
release. An unsigned build for a real iPad (arm64, debug) links and carries the privacy manifest.

- `ExportOptions.plist` uses `app-store-connect`, which TestFlight needs. Export doesn't upload by itself.
- `bundle.iOS.bundleVersion` in `tauri.conf.json` is the build number, and must increase with every upload.
- `ITSAppUsesNonExemptEncryption` is false, so TestFlight doesn't stop at the export compliance question. The app only
  uses standard HTTPS and hashing. Revisit this if the app ever adds its own encryption.
- `chibareader_iOS/PrivacyInfo.xcprivacy` declares the required-reason APIs seen in the built app's symbols: file
  timestamps, disk space, system boot time and user defaults. The app declares no tracking or data collection. The binary
  also references `activeInputModes` (the keyboard category), which isn't declared because the app doesn't use it for
  anything. If Apple's upload checks flag it, add the reason then.
- `xcodegen` strips the `.epub` file association from `Info.plist` until the Tauri CLI runs, so run a Tauri build after
  regenerating the project and before committing.
- `tauri ios build` passes `-allowProvisioningUpdates`, so with a team set it can create certificates and profiles.
  Treat the first signed build as a change to the Apple account.

Still to do in the Apple account: register the App ID, create the app record, upload a build and add a tester.

## Risks

- Large books on low-memory phones. Range streaming (#76) already avoids loading whole files, which helps.
- Android WebView versions vary by device. Chromium 111+ is needed for some CSS used in themes. Gate on WebView
  version at startup.
- App review: both stores require a privacy policy, even though ChibaReader collects nothing.
