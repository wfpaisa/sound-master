# Sound Master

[Español](README.es.md)

A GNOME Shell extension that adds what the Quick Settings sound menus are missing: you can rename and hide audio devices, and control [HushMic](https://github.com/Fovty/hushmic) noise suppression without opening a terminal.

<p>
  <img src="docs/screenshots/output-edit.png" width="300" alt="Output menu in edit mode">
  <img src="docs/screenshots/noise-filter.png" width="300" alt="Noise filter menu">
</p>

## Features

**Rename and hide devices.** The output and input menus get a switch with a pencil next to *Sound Settings*. Turn it on and every device shows two buttons: the pencil renames it and the eye hides it. Hidden devices are dimmed while editing and disappear from the normal menu.

<p>
  <img src="docs/screenshots/output-menu.png" width="300" alt="Output menu with renamed devices">
  <img src="docs/screenshots/input-edit.png" width="300" alt="Input menu in edit mode">
</p>

- The device in use and the last visible device of each list cannot be hidden, so there is always an output and an input at hand.
- Apps such as recorders and browsers read PipeWire directly and do not see what the menu hides. When every device of a sound card is hidden, the extension turns the card off (profile *off*) so it disappears everywhere, and turns it back on with its previous profile when you show any of its devices again. A card whose output or input is in use is never turned off.

**Noise filter (HushMic).** A *Noise filter* button in Quick Settings turns HushMic on and off. Its menu has:

- *Strength*: HushMic's attenuation limit, from Gentle (15 dB) to Very strong (40 dB).
- *Voice volume*: extra gain after the filter, from 0 to +12 dB, because noise suppression makes the voice quieter.
- *Test the filter*: records 5, 10 or 20 seconds from the physical microphone and from the filtered one at the same time, plays both back and reports how much background noise was removed.
- *Options*: *Always use the rear mic* and *Show microphone slider* (see below).

If HushMic stops (PipeWire restart, headphones plugged in), the extension starts it again and makes its microphone the default input. It also hides the orange "recording" icon that HushMic's internal streams would otherwise keep on all the time: the icon only shows when a real app is using the microphone.

**Always use the rear mic** (off by default). Meant for desktop boards with a Realtek codec (such as ALC897) that have an ALSA *Input Source* selector. Plugging in headphones can switch the input to the front mic port, sometimes with +30 dB of boost. With this option on, the extension switches back to the rear port and keeps the physical microphone volume fixed (36 % by default, because at 100 % PipeWire also raises the hardware boost and the signal clips).

**Show microphone slider** (off by default). Keeps the microphone volume slider in Quick Settings even when no app is recording.

## Requirements

- GNOME Shell 51
- PipeWire with `pipewire-pulse` (`pactl`) and WirePlumber
- For the noise filter: [HushMic](https://github.com/Fovty/hushmic), with `hushmic` in `PATH` or in `~/.local/bin`, running as the `hushmic.service` user unit. Without it, renaming and hiding still work and the button shows *HushMic not installed*.
- For the filter test: `pw-record` and `pw-play` (included with PipeWire)
- For *Always use the rear mic*: `alsa-utils` (`alsactl`, `amixer`)

## Install

Latest release, one command:

```bash
curl -fsSL https://raw.githubusercontent.com/wfpaisa/sound-master/main/install.sh | sh
```

The script downloads the zip from the latest GitHub release (or builds it from `main` if there is no release yet), installs it and enables it. On Wayland, log out and back in to load it.

From a downloaded zip:

```bash
gnome-extensions install --force sound-master@wfpaisa.shell-extension.zip
```

From source:

```bash
git clone https://github.com/wfpaisa/sound-master.git
cd sound-master
./build.sh
gnome-extensions install --force dist/sound-master@wfpaisa.shell-extension.zip
```

`build.sh` needs `gnome-extensions`, `glib-compile-schemas` and `msgfmt` (gettext).

## Voice volume inside the filter

The extension looks for a node named `gain` that uses PipeWire's builtin `linear` plugin in HushMic's filter graph. If it finds it, *Voice volume* changes that node's multiplier live with `pw-cli`, and the microphone slider in GNOME stays at 100 %. If there is no such node, it raises the volume of the HushMic source instead, and the slider shows more than 100 %.

To get the in-filter gain, add this node at the end of the filter graph and link the previous node's output to `gain:In`:

```
{ type = builtin name = gain label = linear control = { "Mult" = 1.0 "Add" = 0.0 } }
```

There is no limiter, so with a lot of gain a loud voice can clip.

## Settings

Everything is stored with GSettings under `/org/gnome/shell/extensions/sound-master/`. The menus cover the usual options; these keys can be changed with `dconf-editor` or `gsettings`:

| Key | Default | What it does |
| --- | --- | --- |
| `raw-mic-volume` | `36` | Fixed volume (%) of the physical mic when *Always use the rear mic* is on |
| `alsa-card` | `'PCH'` | ALSA card with the *Input Source* selector |
| `custom-names` | `{}` | Custom device names |
| `hidden-devices` | `[]` | Hidden devices |
| `cards-off` | `{}` | Cards the extension turned off, with the profile to restore |

## Translations

Available in English, Spanish, Brazilian Portuguese, French and German. To add a language, create `po/<code>.po` from `po/sound-master@wfpaisa.pot` (for example with `msginit -l <code> -i po/sound-master@wfpaisa.pot -o po/<code>.po`), translate it and run `./build.sh`.

## Uninstall

```bash
gnome-extensions uninstall sound-master@wfpaisa
```

Cards the extension turned off stay off. Choose one of their devices in GNOME Settings > Sound, or run `pactl set-card-profile <card> <profile>`, to turn them back on.

## Releasing (maintainers)

```bash
./build.sh
gh release create v1.0.0 dist/sound-master@wfpaisa.shell-extension.zip --title "v1.0.0"
```

The installer always picks the zip from the latest release.
