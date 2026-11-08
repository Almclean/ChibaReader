# Releasing ChibaReader

## Cutting a release

1. Set the version everywhere: `npm run version:set -- 1.0.0` (package.json, Cargo.toml and tauri.conf.json).
2. Merge that to `main` and wait for CI to pass.
3. Tag the commit and push the tag: `git tag v1.0.0 && git push origin v1.0.0`.
4. The **Release** workflow checks that the tag matches the app version, runs lint and type checks, builds every
   platform, and attaches the installers to a **draft** release. Review the draft, write the notes, then publish it.

### Dry run

Actions → Release → **Run workflow** runs the same builds without a tag. The installers are uploaded as workflow
artifacts (`ChibaReader-Windows`, `ChibaReader-macOS`, `ChibaReader-Linux`), and no release is created.

## What gets built

| Platform | Artifacts                                         | Notes                                                        |
| -------- | ------------------------------------------------- | ------------------------------------------------------------ |
| Windows  | NSIS `-setup.exe`, `.msi`                         | Per-user install, Start menu entry, `.epub` file association |
| macOS    | `.dmg`, `.app` (universal: Apple silicon + Intel) | `.epub` file association (Open With)                         |
| Linux    | `.AppImage`, `.deb`, `.rpm`                       | Built on Ubuntu 22.04 so the AppImage runs on older distros  |

Opening an EPUB while ChibaReader is already running hands it to the open window instead of starting a second copy
(#60).

## Signing

Every kind of signing is optional: the workflow uses it when its secrets are set and skips it otherwise. Unsigned
builds work, but Windows SmartScreen and macOS Gatekeeper warn on first launch.

Set secrets under Settings → Secrets and variables → Actions → **Secrets**, and plain values under **Variables**.

### Windows: Azure Artifact Signing

[Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/) (formerly Trusted Signing) keeps the
certificate in Azure, so CI only holds a service principal. It is the cheapest route to a trusted signature since
code-signing keys must now live in hardware.

1. Create an Artifact Signing account and a **Public Trust** certificate profile (identity validation takes a few
   days).
2. Create an app registration (service principal) and give it the **Artifact Signing Certificate Profile Signer**
   role on the account.
3. Add to the repository:

| Name                     | Kind     | Value                                                                   |
| ------------------------ | -------- | ----------------------------------------------------------------------- |
| `AZURE_CLIENT_ID`        | secret   | The app registration's client ID                                        |
| `AZURE_CLIENT_SECRET`    | secret   | A client secret for it                                                  |
| `AZURE_TENANT_ID`        | secret   | Your directory (tenant) ID                                              |
| `AZURE_SIGNING_ENDPOINT` | variable | The account's region endpoint, e.g. `https://eus.codesigning.azure.net` |
| `AZURE_SIGNING_ACCOUNT`  | variable | The Artifact Signing account name                                       |
| `AZURE_SIGNING_PROFILE`  | variable | The certificate profile name                                            |

The workflow then signs the app executable and both installers with `trusted-signing-cli`.
