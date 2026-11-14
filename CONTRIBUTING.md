# Contributing to ChibaReader

Thanks for taking the time. This file covers how to build and test the app, how work is organised, and the terms
contributions are accepted under.

## What's welcome

- **Bug reports**, especially books that render wrongly. Say which platform and which engine (Chromium or WebKit)
  if you know it. If the book is public domain or you can share a cut-down copy, attach it; otherwise describe it.
- **Fixes** for open issues.
- **Layout and compatibility fixes** for EPUBs that break in one engine or the other, with a test that covers them.
- **Accessibility** improvements: keyboard use, screen readers, contrast, reduced motion.
- **Platform fixes** for Linux distributions, macOS versions or Windows setups we don't test on.
- **Documentation** fixes.

Please open an issue before starting a large change or a new feature, so we can agree on the approach first. Some
things are out of scope here:

- **Premium modules.** Read-aloud with neural voices, sync and the AI companion are paid modules whose source lives
  in a separate private repository. This repo has only their stubs and UI (see [README](README.md#how-chibareader-is-distributed)).
  Changes to the stubs, the UI or the free features around them are welcome.
- **New themes or a redesign** without a prior discussion. The look follows [docs/PRD.md](docs/PRD.md) and
  [docs/design/inspiration.md](docs/design/inspiration.md).
- **DRM.** ChibaReader opens DRM-free EPUBs only, and won't remove or work around DRM.

## Building and running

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
```

The iOS build needs a Mac with Xcode; see [docs/mobile-spike.md](docs/mobile-spike.md) for how it is set up and run.

## Checks and tests

CI runs all of these on every pull request. Run the ones that touch your change before you push.

```bash
npm run lint             # prettier + eslint (npm run format fixes formatting)
npm run check            # svelte-check / TypeScript
npm run test:unit        # Node unit tests in tests/unit
npm run test:engines     # Chromium + WebKit layout tests (Playwright)
npm run test:visual      # screenshot baselines per engine and OS
npm run lint:rust        # rustfmt + clippy
npm run test:rust        # Rust tests
```

If a change alters the reader's look on purpose, update the screenshot baselines with
`npm run test:visual -- --update-snapshots` and include them in the pull request.

Real-app E2E (Windows and Linux; needs `cargo install tauri-driver`):

```bash
npm run test:e2e:build
npm run test:e2e
```

Corpus runs check many books at once in both engines and write a local HTML report. They are not run in CI, but are
worth running for layout changes:

```bash
npm run corpus:fetch && npm run corpus:public
```

To run against your own library, set `CHIBA_CORPUS` to a folder of EPUBs, then `npm run corpus` and
`npm run corpus:report`. Books and results never leave your machine. Don't commit books that aren't public domain.

Every layout change must work in both Chromium and WebKit, since Windows uses one and macOS, Linux and iOS use the
other.

## Workflow

Work is issue-first.

1. Find or open an issue that describes the problem or change.
2. Branch from `main`.
3. Reference the issue in your commits (for example `Reader: keep the position on resize (#123)`) and in the pull
   request (`Closes #123`).
4. Open the pull request against `main` and fill in the template. Keep each pull request to one change.
5. CI must pass before merging.

Write commit messages and docs in plain, direct English. Code is formatted with prettier and rustfmt; don't reformat
files you aren't otherwise changing.

## Licence and sign-off

ChibaReader is released under the [MIT License](LICENSE). By contributing, you agree that your contribution is
licensed under the same terms.

The same code also ships in the paid iOS app and in paid builds, which MIT allows. To keep a clear record that each
contribution may be used this way, every commit must be signed off under the
[Developer Certificate of Origin](https://developercertificate.org/) (DCO). Signing off means you wrote the change,
or otherwise have the right to submit it under the MIT License.

Sign off with `-s`:

```bash
git commit -s -m "Reader: keep the position on resize (#123)"
```

This adds a line with your name and the email address from your git config:

```text
Signed-off-by: Your Name <you@example.com>
```

To sign off commits you've already made on your branch, run `git rebase --signoff main` and force-push.

The ChibaReader name, logo and icon are not covered by the MIT License; see [README](README.md#trademarks).

## Security

Please don't report vulnerabilities in public issues. See [SECURITY.md](SECURITY.md).
