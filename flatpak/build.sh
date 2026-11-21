#!/usr/bin/env bash
# Builds the Flatpak bundle from a ChibaReader .deb (#62, #144):
#   flatpak/build.sh path/to/chibareader.deb path/to/output.flatpak
# Run from anywhere on a Linux machine with flatpak installed. The release workflow uses it too.
#
# flatpak-builder comes from Flathub (org.flatpak.Builder), not the distribution: a distribution's
# flatpak-builder can be older than the runtime in the manifest. Ubuntu 22.04's 1.2.2 composes
# AppStream with appstream-compose from inside the SDK, which GNOME 50's SDK no longer ships.
# org.flatpak.Builder is the one Flathub builds with, and it brings its own appstreamcli.
set -euo pipefail

deb=$(realpath "$1")
bundle=$(realpath -m "$2")
cd "$(dirname "$0")/.."

flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user --noninteractive flathub org.flatpak.Builder
flatpak info --user org.flatpak.Builder | grep -E '^ *(Version|Commit):' || true

cp "$deb" flatpak/chibareader.deb
# The Flatpak'd builder installs the runtime and SDK through the host's flatpak, over D-Bus; CI
# runners have no session bus, so start one if needed.
run_builder=(flatpak run org.flatpak.Builder)
if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]; then run_builder=(dbus-run-session -- "${run_builder[@]}"); fi
"${run_builder[@]}" --user --install-deps-from=flathub --force-clean --repo=flatpak-repo \
  flatpak-build flatpak/dev.chibareader.app.yml

# A Flatpak without composed AppStream data shows up badly in software centres: fail instead.
catalog=$(find flatpak-build/files/share -name 'dev.chibareader.app.xml.gz' -path '*xml*' | head -n 1)
if [ -z "$catalog" ]; then
  echo "No composed AppStream catalog in flatpak-build/files/share" >&2
  exit 1
fi
echo "AppStream catalog: $catalog"

flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo flatpak-repo "$bundle" \
  dev.chibareader.app
ls -la "$bundle"
