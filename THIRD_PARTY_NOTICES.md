# Third-party notices

ChibaReader bundles the following third-party components. No component is under the GPL, LGPL or AGPL. The only
copyleft code is a few MPL-2.0 Rust crates (file-level copyleft, used unmodified; see below).

To list every crate and package with its licence:

```bash
cargo tree --manifest-path src-tauri/Cargo.toml -e normal --target all --prefix none -f "{p} {l}"
npm ls --omit=dev --all
```

## Application shell

- **Tauri** (`tauri`, `wry`, `tao` and the `tauri-plugin-*` crates) and its JavaScript packages (`@tauri-apps/api`,
  `@tauri-apps/plugin-dialog`, `-opener`, `-process`, `-updater`): MIT OR Apache-2.0 (`tao`: Apache-2.0).
- **Svelte** and **SvelteKit** (compiled into the front end, with `devalue`, `esm-env` and `clsx`): MIT.
- On Linux the app links dynamically to the system's WebKitGTK and GTK libraries (LGPL-2.1+). They are not bundled
  (the Flatpak takes them from the GNOME runtime).

## Rust crates

The Rust core uses about 490 crates (all targets together). Most are MIT, Apache-2.0, or dual MIT/Apache-2.0; the
rest are BSD-2/3-Clause, ISC, Zlib, Unlicense, 0BSD or CC0-1.0. The ones that carry their own notice or terms:

- **SQLite** (bundled by `rusqlite` / `libsqlite3-sys`, MIT): SQLite itself is in the public domain.
- **tantivy** (full-text search): MIT. `tantivy-fst`: Unlicense OR MIT.
- **image**, **zip**, **flate2**, **quick-xml**, **ureq**, **walkdir**, **sha2**, **base64**, **notify**: MIT and/or
  Apache-2.0 (`notify`: CC0-1.0).
- **rustls** (Apache-2.0 OR ISC OR MIT), **rustls-webpki** (ISC) and **ring** (Apache-2.0 AND ISC; includes code
  derived from BoringSSL and OpenSSL under ISC-style terms).
- **webpki-roots**: CDLA-Permissive-2.0. Mozilla's root certificate list, used for HTTPS (updates and metadata lookups).
- **ICU4X** (`icu_*`, `zerovec`, `yoke`, `zerofrom`, `tinystr`, `litemap`, `writeable`, `potential_utf`,
  `zerotrie`): Unicode License v3 (Unicode-3.0).
- **brotli**: BSD-3-Clause AND MIT.
- **MPL-2.0**: `cssparser`, `cssparser-macros`, `selectors`, `dtoa-short` (pulled in by Tauri's HTML handling) and
  `option-ext`. They are used unmodified; their source is available from crates.io
  (https://crates.io/crates/cssparser and so on).

## Rendering

- **foliate-js** by John Factotum: MIT License. Vendored at a pinned commit in
  `packages/reader-core/vendor/foliate-js` (see its `LICENSE` and `vendor/README.md` for local patches). Includes
  `zip.js` (BSD-3-Clause) and `fflate` (MIT).
- **hyphen** by Yevhen Tiurin: ISC License. Hyphenation for engines without dictionaries (WebView2). Its patterns
  were ported from the TeX hyphenation patterns on CTAN; the licence for each language's patterns is listed by the
  hyph-utf8 project (https://www.hyphenation.org). Only the patterns for an open book's language are loaded.

## Fonts

All bundled fonts are distributed under the **SIL Open Font License 1.1** (https://openfontlicense.org), packaged by
[Fontsource](https://fontsource.org):

| Font                  | Copyright                                          | Use               |
| --------------------- | -------------------------------------------------- | ----------------- |
| Literata              | © 2017 The Literata Project Authors                | Reading (default) |
| Source Serif 4        | © 2014–2021 Adobe (Source is a trademark of Adobe) | Reading           |
| Atkinson Hyperlegible | © 2020 Braille Institute of America, Inc.          | Reading           |
| Space Grotesk         | © 2020 The Space Grotesk Project Authors           | Interface         |
| JetBrains Mono        | © 2020 The JetBrains Mono Project Authors          | Interface (HUD)   |

The full license text ships with each package under `node_modules/@fontsource*/*/LICENSE`.

## WordNet 3.1 (offline dictionary)

The offline English dictionary (#45) is built from WordNet 3.1, via the `wordnet-db` package (MIT), by
`scripts/build-dictionary.mjs`. The license notice below is also kept at the top of the bundled data file.

> WordNet 3.1 Copyright 2011 by Princeton University. All rights reserved.
>
> Permission to use, copy, modify and distribute this software and database and its documentation for any purpose
> and without fee or royalty is hereby granted, provided that you agree to comply with the following copyright notice
> and statements, including the disclaimer, and that the same appear on ALL copies of the software, database and
> documentation, including modifications that you make for internal use or for distribution.
>
> THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES,
> EXPRESS OR IMPLIED. BY WAY OF EXAMPLE, BUT NOT LIMITATION, PRINCETON UNIVERSITY MAKES NO REPRESENTATIONS OR
> WARRANTIES OF MERCHANTABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE OF THE LICENSED SOFTWARE,
> DATABASE OR DOCUMENTATION WILL NOT INFRINGE ANY THIRD PARTY PATENTS, COPYRIGHTS, TRADEMARKS OR OTHER RIGHTS.
>
> The name of Princeton University or Princeton may not be used in advertising or publicity pertaining to
> distribution of the software and/or database. Title to copyright in this software, database and any associated
> documentation shall at all times remain with Princeton University and LICENSEE agrees to preserve same.
