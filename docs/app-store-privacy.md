# App Store privacy answers (#147)

What to enter in App Store Connect for the iOS app, and why, so the answers are the same every time. Re-check these
whenever a feature adds a network request, a dependency, or a new kind of stored data. The public
[privacy policy](https://almclean.github.io/ChibaReader/privacy/) (source: `site/privacy/index.html`) says the same
things in plain words and must change with them.

## Network audit (November 2026)

The webview's content security policy (`src-tauri/tauri.conf.json`) allows no remote origins, so the interface,
reader-core and book content can't make requests or load remote images and fonts. Every outbound request comes from
Rust, through `ureq` (rustls with ring, webpki roots), or from the desktop updater plugin.

| Request                                                                                                    | Sent                                               | When                                                                                                                 | iOS |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --- |
| `GET https://en.wiktionary.org/api/rest_v1/page/definition/{word}`                                         | The selected word, lowercased                      | User looks up a selection, after allowing online lookup (off by default, `lookup.rs`)                                | Yes |
| `GET https://{lang}.wikipedia.org/api/rest_v1/page/summary/{term}`                                         | The selected text; `lang` is the book's language   | Same lookup                                                                                                          | Yes |
| `GET https://openlibrary.org/search.json`                                                                  | `title` and optional `author` from the edit dialog | User presses "Look up" in Edit book (`openlibrary.rs`)                                                               | Yes |
| `GET https://covers.openlibrary.org/b/id/{id}-S.jpg`                                                       | Cover ids from those results                       | Same search, for previews                                                                                            | Yes |
| `GET https://covers.openlibrary.org/b/id/{id}-L.jpg`                                                       | The chosen cover id                                | User picks a result's cover                                                                                          | Yes |
| `GET https://github.com/Almclean/ChibaReader/releases/latest/download/latest.json`, then the release asset | Nothing beyond the request itself                  | Desktop only: 8 s after launch at most daily (can be turned off), or "Check for updates"; download only on "Install" | No  |

The `ureq` requests send `User-Agent: ChibaReader (https://github.com/Almclean/ChibaReader)` and no identifiers.
"Read more" in the lookup popover opens Wikipedia in the system browser, which is outside the app. Read aloud uses
native `AVSpeechSynthesizer` (with background playback and Lock Screen controls) on iOS and system Web Speech /
`spd-say` voices on desktop. There are no analytics, crash reporting, advertising or third-party SDKs, and no
developer-run server.

### In-app purchase (StoreKit 2)

ChibaReader on iOS offers an optional one-time non-consumable **ChibaReader Pro** purchase (`dev.chibareader.app.pro_unlock`)
to remove the 10-book free library limit. Purchases and restores are handled by Apple's StoreKit 2 framework
(`StoreManager.swift`), verified locally via `Transaction.currentEntitlements`, and cached in `UserDefaults` so Pro
keeps working offline. No receipts, payment details, Apple Account identifiers, or telemetry are sent to any developer
server.

## Privacy manifest

`src-tauri/gen/apple/chibareader_iOS/PrivacyInfo.xcprivacy`, added to the Resources phase through the `chibareader_iOS`
source path in `project.yml`.

- `NSPrivacyTracking`: false. `NSPrivacyTrackingDomains`: empty. `NSPrivacyCollectedDataTypes`: empty.
- Required-reason APIs, found in the symbols of an unsigned device build (see `mobile-spike.md`) and checked against
  the dependencies:

| Category         | Reasons        | Where it comes from                                                                               |
| ---------------- | -------------- | ------------------------------------------------------------------------------------------------- |
| File timestamp   | C617.1, 3B52.1 | `std::fs` metadata (library scan, imports, tantivy). 3B52.1 covers files the user picks to import |
| Disk space       | E174.1         | `fs4`, a tantivy dependency, which links `statvfs`-based free-space calls                         |
| System boot time | 35F9.1         | `std::time::Instant` (`mach_absolute_time`) for elapsed time                                      |
| User defaults    | CA92.1         | Seen in the built app's symbols, from the Tauri runtime; only the app's own defaults              |

`activeInputModes` (the active keyboard category) is not declared. It exists in the binary only as an unused binding in
`objc2-ui-kit`; nothing in the app reads the keyboard list, and neither allowed reason (3EC4.1, a keyboard app, or
54BD.1, UI shown for the active keyboards) is true. If an upload gets an ITMS-91053 warning naming it, check the
release binary first (`nm -u` or `strings` on `ChibaReader.app/ChibaReader`) and only then decide.

## Export compliance

`ITSAppUsesNonExemptEncryption` is false in `project.yml` and `Info.plist`. The only encryption is HTTPS (rustls, and
WebKit) to the services above, and SHA-256 for fingerprints, which is hashing. No other cipher, VPN, or encrypted
storage. If App Store Connect asks anyway: "Does your app use encryption?" Yes, but only exempt standard encryption
(HTTPS), so no documentation is needed.

## App Privacy questionnaire

**Do you or your third-party partners collect data from this app?** No → **Data Not Collected**.

Apple counts data as collected when it leaves the device and the developer or its partners can access it beyond the
time needed to answer the request. ChibaReader has no server, no SDKs and no partners. The lookups and Open Library
searches are user-initiated requests from the device straight to public services that the developer has no
relationship with and no access to, and they carry no identifier. So no data type applies, including Search History,
Usage Data, Diagnostics and Identifiers, and there is nothing to mark as linked to the user or used for tracking.

Revisit this if any of these arrive: sync (it would store reading data on a server), in-app purchase receipts sent to
a developer server, crash reporting, analytics, or AI features that send book text.

## Other App Store Connect fields

| Field                       | Answer                                            |
| --------------------------- | ------------------------------------------------- |
| Privacy Policy URL          | `https://almclean.github.io/ChibaReader/privacy/` |
| User Privacy Choices URL    | Leave empty (there is no data to choose about)    |
| Sign-in required for review | No; there are no accounts                         |
| Uses IDFA / tracking (ATT)  | No; no `NSUserTrackingUsageDescription`           |

The privacy policy is published from `site/` by `.github/workflows/pages.yml` on pushes to `main`. GitHub Pages must be
set to "GitHub Actions" in the repository settings once, and the repository must be public (or on a plan with Pages for
private repositories) for the URL to resolve.
