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
