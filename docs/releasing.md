# Releasing ChibaReader

## Cutting a release

1. Set the version everywhere: `npm run version:set -- 1.0.0` (`package.json`, `Cargo.toml`, `tauri.conf.json`,
   `src-tauri/gen/apple/project.yml`, and `src-tauri/gen/apple/chibareader_iOS/Info.plist`).
2. Merge that to `main` and wait for CI to pass.
3. Tag the commit and push the tag: `git tag v1.0.0 && git push origin v1.0.0`.
4. The **Release** workflow checks that the tag matches the app version, runs lint and type checks, builds every
   platform, and attaches the installers to a **draft** release. Review the draft, write the notes, then publish it.

### Dry run

Actions → Release → **Run workflow** runs the same builds without a tag. The installers are uploaded as workflow
artifacts (`ChibaReader-Windows`, `ChibaReader-macOS`, `ChibaReader-Linux`), and no release is created.

## What gets built

| Platform | Artifacts                                         | Notes                                                            |
| -------- | ------------------------------------------------- | ---------------------------------------------------------------- |
| Windows  | NSIS `-setup.exe`, `.msi`                         | Per-user install, Start menu entry, `.epub` / `.pdf` file assoc. |
| macOS    | `.dmg`, `.app` (universal: Apple silicon + Intel) | `.epub` / `.pdf` file association (Open With)                    |
| Linux    | `.AppImage`, `.deb`, `.rpm`, `.flatpak`           | Built on Ubuntu 22.04 so the AppImage runs on older distros      |

Opening an EPUB while ChibaReader is already running hands it to the open window instead of starting a second copy
(#60).

## Third-party licences (#155)

Every build carries its own licence notices; nothing is copied by hand. `vite build` (run by every `tauri build`,
desktop and iOS) writes `third-party-licences.txt` into the front end, and Settings → Updates and about →
**Third-party licences** shows it. It is made by `scripts/licences.mjs` from:

- `THIRD_PARTY_NOTICES.md`: hand-maintained, for vendored code (foliate-js and its copies of zip.js and fflate),
  fonts and the WordNet data. Update it when you vendor something.
- Every Rust crate the app links, for all targets (`cargo metadata`), and every npm package in the bundle (the
  build's own module list), each with the licence files it ships.

The build fails if the list can't be made (no `cargo`), if a dependency's licence is outside the allow-list
(`ALLOWED` in the script), or if a bundled file outside `node_modules` has no entry in `VENDORED`. So a release
never ships without notices. Separately, `npm run licences:check` (in CI's lint job and the release's verify job)
checks every package in `package-lock.json`, development tools included, and every linked crate against the same
allow-list. GPL, LGPL and AGPL are not allowed, since paid builds statically link a private plugin; a choice such as
`MIT OR LGPL-2.1-or-later` passes. To read the list without building: `node scripts/licences.mjs --print`.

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

### macOS: Developer ID and notarisation

Without a certificate, macOS builds are ad-hoc signed: they run, but Gatekeeper asks readers to confirm the first
launch (Control-click → Open). With an Apple Developer account:

| Name                         | Kind   | Value                                                                           |
| ---------------------------- | ------ | ------------------------------------------------------------------------------- |
| `APPLE_CERTIFICATE`          | secret | The **Developer ID Application** certificate exported as `.p12`, base64-encoded |
| `APPLE_CERTIFICATE_PASSWORD` | secret | The `.p12` export password                                                      |
| `APPLE_SIGNING_IDENTITY`     | secret | e.g. `Developer ID Application: Your Name (TEAMID)`                             |
| `APPLE_ID`                   | secret | Apple ID email, for notarisation                                                |
| `APPLE_PASSWORD`             | secret | An app-specific password for that Apple ID                                      |
| `APPLE_TEAM_ID`              | secret | The team ID                                                                     |

Encode the certificate with `base64 -i certificate.p12 | pbcopy`. The notarisation secrets are optional, but a
signed build that isn't notarised still warns.

## Flatpak (#62)

The Linux job repackages the `.deb` as a Flatpak on the GNOME runtime (`flatpak/dev.chibareader.app.yml`) and
attaches `ChibaReader_<version>_x86_64.flatpak` to the release. It reads library folders in your home folder and under
`/media`, `/run/media` and `/mnt`, read-only. Exports and opened files go through the file chooser portal.

`flatpak/build.sh` does the build, in the release workflow and locally. It uses Flathub's own flatpak-builder
(`org.flatpak.Builder`), not the distribution's (#144): Ubuntu 22.04's flatpak-builder 1.2.2 composes AppStream with
`appstream-compose` from inside the SDK, which the GNOME 50 SDK no longer ships, so the Flatpak step failed there.
The script fails if no AppStream catalog was composed. In a dry run the Flatpak is its own workflow artifact,
`ChibaReader-Linux-Flatpak`, uploaded after `ChibaReader-Linux`, so a Flatpak failure doesn't lose the other Linux
installers.

To build it locally on Linux (with `flatpak` installed), pass it a release `.deb`, then install the bundle:

```sh
flatpak/build.sh path/to/ChibaReader_<version>_amd64.deb ChibaReader.flatpak
flatpak install --user ChibaReader.flatpak
flatpak run dev.chibareader.app
```

Publishing on Flathub is a separate submission (a pull request to `flathub/flathub` with this manifest, pointing at
the release `.deb`).

The GNOME runtime is supported for about a year. Move `runtime-version` up with each GNOME release.

## Auto-update (#61)

Installed copies check `https://github.com/Almclean/ChibaReader/releases/latest/download/latest.json` a few seconds
after launch, at most once a day. Readers can turn this off with **Check for updates** under Settings, in Updates and
about. When a newer version exists, a small card offers **Restart to update**; nothing installs without that click.

- The updater only installs a package signed by the private key that matches the public key in
  `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`).
- The package is downloaded completely and its signature checked before the installed copy is touched. A failed
  download or a bad signature leaves the current version as it is.
- On Linux, only the AppImage updates itself. The `.deb`, `.rpm` and Flatpak update through the system, so they
  have no update check and no toggle.
- "Latest" means the latest **full** release. Tags with a suffix (`v1.1.0-beta.1`) become pre-releases, which the
  updater ignores.

### The updater key

The keypair was generated with `npx tauri signer generate`. The private key is not in the repository.

| Name                                 | Kind   | Value                                     |
| ------------------------------------ | ------ | ----------------------------------------- |
| `TAURI_SIGNING_PRIVATE_KEY`          | secret | The contents of the private key file      |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | secret | Its password (leave unset if it has none) |

With the secret set, releases also carry `.sig` files and `latest.json`. Without it, releases build as before, but
installed copies find no update.

Keep a backup of the private key somewhere safe, such as a password manager. If it is lost, installed copies can't
verify new releases, and everyone has to download the next version by hand. To rotate it, generate a new pair, ship
one release signed with the **old** key that carries the **new** public key, then switch the secret.

## Rolling back

To go back a version, install the older release from the Releases page over the current one. The library is safe
either way:

- Before a new version changes the library database's schema, it saves a copy next to it
  (`library.v<old schema>.bak` in the app data folder).
- An older version opening a newer library leaves the schema version alone, so upgrading again later doesn't re-run
  migrations.
