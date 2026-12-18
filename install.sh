#!/bin/sh
# Downloads and installs the latest Sound Master release.
#
#   curl -fsSL https://raw.githubusercontent.com/wfpaisa/sound-master/main/install.sh | sh
#
# Uses the zip attached to the latest GitHub release. If there is no release
# yet, it builds the package from the main branch (needs gnome-extensions,
# glib-compile-schemas and msgfmt).
set -eu

REPO="wfpaisa/sound-master"
UUID="sound-master@wfpaisa"
ZIP_NAME="$UUID.shell-extension.zip"

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v gnome-extensions >/dev/null 2>&1 || die "gnome-extensions not found (is GNOME Shell installed?)"
command -v curl >/dev/null 2>&1 || die "curl not found"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

url=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null |
    grep -o "\"browser_download_url\": *\"[^\"]*\.shell-extension\.zip\"" |
    head -n 1 | sed 's/.*"\(https[^"]*\)"/\1/') || true

if [ -n "$url" ]; then
    say "Downloading $url"
    curl -fsSL -o "$tmp/$ZIP_NAME" "$url"
else
    say "No release found; building from the main branch"
    command -v msgfmt >/dev/null 2>&1 || die "msgfmt not found (install gettext)"
    curl -fsSL "https://github.com/$REPO/archive/refs/heads/main.tar.gz" | tar -xz -C "$tmp"
    src=$(find "$tmp" -mindepth 1 -maxdepth 1 -type d | head -n 1)
    sh "$src/build.sh" >/dev/null
    cp "$src/dist/$ZIP_NAME" "$tmp/$ZIP_NAME"
fi

# A development copy linked into the extensions folder must not be replaced:
# gnome-extensions would delete what the link points to.
dest="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID"
if [ -L "$dest" ]; then
    die "$dest is a symbolic link (development copy). Remove the link first if you want to install the package."
fi

gnome-extensions install --force "$tmp/$ZIP_NAME"
say "Installed $UUID"

# On Wayland the shell only loads new extensions after logging in again.
if gnome-extensions enable "$UUID" 2>/dev/null; then
    say "Enabled. If the menus do not change, log out and back in."
else
    current=$(gsettings get org.gnome.shell enabled-extensions)
    case "$current" in
        *"'$UUID'"*) ;;
        "@as []"|"[]") gsettings set org.gnome.shell enabled-extensions "['$UUID']" ;;
        *) gsettings set org.gnome.shell enabled-extensions "$(printf '%s' "$current" | sed "s/]\$/, '$UUID']/")" ;;
    esac
    say "Log out and back in to load it; it will start enabled."
fi
