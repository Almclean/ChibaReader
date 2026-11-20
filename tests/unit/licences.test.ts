// Third-party licences (#155): node --test tests/unit/
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bundledPackages, isAllowed } from "../../scripts/licences.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("permissive licences pass, copyleft ones fail", () => {
  for (const ok of [
    "MIT",
    "MIT OR Apache-2.0",
    "MIT/Apache-2.0",
    "Apache-2.0 / MIT / MPL-2.0",
    "(MIT OR Apache-2.0) AND Unicode-3.0",
    "Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT",
    "MIT OR Apache-2.0 OR LGPL-2.1-or-later",
    "OFL-1.1",
  ]) {
    assert.equal(isAllowed(ok), true, ok);
  }
  for (const bad of [
    "GPL-3.0-only",
    "LGPL-2.1-or-later",
    "AGPL-3.0",
    "MIT AND GPL-2.0+",
    "(MIT OR Apache-2.0) AND LGPL-3.0",
    "SEE LICENSE IN LICENSE.txt",
    "",
    null,
    "MIT OR",
    "(MIT",
  ]) {
    assert.equal(isAllowed(bad), false, String(bad));
  }
});

test("bundled modules map to their packages, and unknown vendored code fails the build", () => {
  const list = bundledPackages([
    join(root, "node_modules/svelte/src/index-client.js"),
    join(root, "node_modules/svelte/src/internal/client/index.js"),
    join(root, "node_modules/@fontsource-variable/literata/files/literata-latin-wght-normal.woff2") + "?url",
    join(root, "packages/reader-core/vendor/foliate-js/view.js"),
    join(root, "packages/reader-core/src/index.ts"),
    join(root, "src/routes/+page.svelte"),
    "\0virtual:module",
  ]);
  assert.deepEqual(
    list.map((c) => c.name),
    ["@fontsource-variable/literata", "foliate-js", "svelte"],
  );
  assert.throws(() => bundledPackages([join(root, "packages/reader-core/vendor/other/thing.js")]), /no licence entry/);
});
