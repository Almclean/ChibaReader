# Third-party notices

ChibaReader bundles the following third-party components.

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
