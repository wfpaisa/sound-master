#!/bin/sh
# Builds the installable package: dist/sound-master@wfpaisa.shell-extension.zip
# Needs gnome-extensions (gnome-shell), glib-compile-schemas and msgfmt (gettext).
set -eu
cd "$(dirname "$0")"

# Refresh the translation template when xgettext is available.
if command -v xgettext >/dev/null 2>&1; then
    xgettext --from-code=UTF-8 -k_ -L JavaScript --package-name=sound-master \
        --msgid-bugs-address=https://github.com/wfpaisa/sound-master/issues \
        -o po/new.pot extension.js tester.js
    # Only replace the template when a string changed, not just its date.
    if diff -q -I '^"POT-Creation-Date' po/new.pot po/sound-master@wfpaisa.pot >/dev/null 2>&1; then
        rm po/new.pot
    else
        mv po/new.pot po/sound-master@wfpaisa.pot
    fi
    for po in po/*.po; do
        msgmerge -q -U --backup=none "$po" po/sound-master@wfpaisa.pot
    done
fi

mkdir -p dist
gnome-extensions pack --force \
    --extra-source=tester.js \
    --podir=po \
    --schema=schemas/org.gnome.shell.extensions.sound-master.gschema.xml \
    --out-dir=dist \
    .
echo "Package: dist/sound-master@wfpaisa.shell-extension.zip"
