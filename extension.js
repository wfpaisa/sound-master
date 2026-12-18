// Sound Master: renombrar dispositivos de audio y controlar HushMic desde
// el menú rápido de GNOME Shell 51.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gvc from 'gi://Gvc';
import St from 'gi://St';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

import {MicTester} from './tester.js';

const HUSHMIC_SOURCE = 'hushmic_source';
const HUSHMIC_UNIT = 'hushmic.service';
const REAR_PORT = 'analog-input-rear-mic';
const HUSHMIC_BIN = GLib.find_program_in_path('hushmic') ??
    GLib.build_filenamev([GLib.get_home_dir(), '.local', 'bin', 'hushmic']);
const ATTN_LEVELS = [15, 20, 25, 30, 40];
// Los nombres se traducen al usarlos: el dominio de gettext aún no está
// enlazado cuando se carga el módulo.
const GAIN_LEVELS = [0, 3, 6, 9, 12];
const gainName = db => ({
    0: _('No boost'), 3: _('A little louder'), 6: _('Louder'), 9: _('Much louder'), 12: _('Maximum'),
})[db];

function log(msg) {
    console.log(`[sound-master] ${msg}`);
}

/**
 * Ejecuta un comando sin bloquear el shell.
 *
 * @param {string[]} argv
 * @returns {Promise<{ok: boolean, out: string, err: string}>}
 */
function run(argv) {
    return new Promise(resolve => {
        try {
            const proc = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, out, err] = p.communicate_utf8_finish(res);
                    resolve({ok: p.get_successful(), out: out ?? '', err: err ?? ''});
                } catch (e) {
                    resolve({ok: false, out: '', err: e.message});
                }
            });
        } catch (e) {
            resolve({ok: false, out: '', err: e.message});
        }
    });
}

function defaultLabel(device) {
    const description = device.get_description();
    const origin = device.get_origin();
    return origin ? `${description} – ${origin}` : description;
}

// ---------------------------------------------------------------------------
// Diálogo de renombrado

const RenameDialog = GObject.registerClass(
class RenameDialog extends ModalDialog.ModalDialog {
    _init(original, current, onDone) {
        super._init({styleClass: 'sound-master-dialog'});
        this._onDone = onDone;

        const content = new Dialog.MessageDialogContent({
            title: _('Rename device'),
            description: _('Original name: %s').format(original),
        });
        this._entry = new St.Entry({
            style_class: 'sound-master-entry',
            text: current,
            hint_text: original,
            can_focus: true,
        });
        content.add_child(this._entry);
        content.add_child(new St.Label({
            style_class: 'sound-master-hint',
            text: _('Leave the field empty or press Reset to go back to the original name.'),
        }));
        this.contentLayout.add_child(content);

        this._entry.clutter_text.connect('activate', () => this._finish(this._entry.get_text()));

        this.setButtons([
            {label: _('Cancel'), action: () => this.close(), key: Clutter.KEY_Escape},
            {label: _('Reset'), action: () => this._finish('')},
            {label: _('Save'), action: () => this._finish(this._entry.get_text()), default: true},
        ]);
        this.setInitialKeyFocus(this._entry);
    }

    open() {
        const opened = super.open();
        this._entry.clutter_text.set_selection(0, -1);
        return opened;
    }

    _finish(text) {
        this._onDone(text.trim());
        this.close();
    }
});

// ---------------------------------------------------------------------------
// Texto de ayuda gris que se parte en varias líneas

function noteItem(text) {
    const item = new PopupMenu.PopupMenuItem(text,
        {reactive: false, style_class: 'sound-master-note'});
    item.label.x_expand = true;
    item.label.clutter_text.line_wrap = true;
    item.label.clutter_text.ellipsize = 0; // Pango.EllipsizeMode.NONE
    return item;
}

// ---------------------------------------------------------------------------
// Interruptor que no cierra el menú al pulsarlo

const EditSwitchItem = GObject.registerClass(
class EditSwitchItem extends PopupMenu.PopupSwitchMenuItem {
    activate(_event) {
        this.toggle();
    }
});

// Añade a una fila de dispositivo los botones de renombrar y ocultar.
// Solo se ven en modo edición; en ese modo la fila no cambia de dispositivo.
function decorateItem(ext, item, key, original) {
    item._smKey = key;
    item._smOriginal = original;

    const tools = new St.BoxLayout({
        style_class: 'sound-master-tools',
        x_expand: true,
        x_align: Clutter.ActorAlign.END,
        y_align: Clutter.ActorAlign.CENTER,
    });
    tools.add_child(ext.makeButton('document-edit-symbolic', _('Rename'),
        () => ext.openRename(key, original)));
    item._smEye = ext.makeButton('view-reveal-symbolic', _('Hide or show'),
        () => ext.toggleHidden(key));
    tools.add_child(item._smEye);
    item.add_child(tools);
    item._smTools = tools;
    syncItem(ext, item);
}

function syncItem(ext, item) {
    if (!item._smTools)
        return;
    const editing = ext.editMode;
    const hidden = ext.isHidden(item._smKey);
    const active = item._ornament === PopupMenu.Ornament.CHECK;

    item.label.text = ext.displayName(item._smKey, item._smOriginal);
    item._smTools.visible = editing;
    item._smEye.child.icon_name = hidden ? 'view-conceal-symbolic' : 'view-reveal-symbolic';
    // Ojo apagado en el dispositivo en uso y en el último visible.
    const canToggle = !editing || ext.canHide(item._smKey);
    item._smEye.reactive = canToggle;
    item._smEye.can_focus = canToggle;
    item._smEye.opacity = canToggle ? 255 : 90;
    // El dispositivo en uso nunca desaparece, aunque esté marcado como oculto.
    item.visible = editing || !hidden || active;
    if (hidden)
        item.label.add_style_class_name('sound-master-hidden');
    else
        item.label.remove_style_class_name('sound-master-hidden');

    if (editing)
        item.activate = () => {};
    else
        delete item.activate;
}

function undecorateItem(item) {
    if (!item._smTools)
        return;
    item._smTools.destroy();
    item.label.text = item._smOriginal;
    item.label.remove_style_class_name('sound-master-hidden');
    item.visible = true;
    delete item.activate;
    for (const k of ['_smTools', '_smEye', '_smKey', '_smOriginal'])
        delete item[k];
}

// ---------------------------------------------------------------------------
// Parche sobre los menús de salida y entrada que trae GNOME

class SliderPatch {
    constructor(ext, slider, dir) {
        this._ext = ext;
        this._slider = slider;
        this._dir = dir;
    }

    enable() {
        const self = this;
        const slider = this._slider;
        const proto = Object.getPrototypeOf(slider);
        slider._addDevice = function (id) {
            proto._addDevice.call(this, id);
            self._decorate(id);
        };
        slider._setActiveDevice = function (id) {
            proto._setActiveDevice.call(this, id);
            self.refresh();
        };
        for (const id of slider._deviceItems.keys())
            this._decorate(id);

        // Interruptor de edición a la derecha de «Sound Settings» (la última
        // fila del menú). Es un botón propio, así que pulsarlo no abre Ajustes.
        const items = slider.menu._getMenuItems();
        const settingsItem = items[items.length - 1];
        this._editSwitch = new PopupMenu.Switch(false);
        // La bolita trae su propio gesto de arrastre: si recibe el clic cambia
        // de posición sin avisar al botón. Sin reactividad, todo clic llega
        // al botón y el estado sale siempre de editMode.
        this._editSwitch.reactive = false;
        const box = new St.BoxLayout({style_class: 'sound-master-edit-toggle'});
        box.add_child(new St.Icon({
            icon_name: 'document-edit-symbolic',
            style_class: 'popup-menu-icon',
            y_align: Clutter.ActorAlign.CENTER,
        }));
        box.add_child(this._editSwitch);
        this._editButton = new St.Button({
            child: box,
            can_focus: true,
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: _('Edit devices'),
        });
        this._editButton.connect('clicked',
            () => this._ext.setEditMode(!this._ext.editMode));
        settingsItem.add_child(this._editButton);
        slider.menu.connectObject('open-state-changed', (_m, open) => {
            if (!open)
                this._ext.setEditMode(false);
            this.refresh();
        }, this);

        if (this._dir === 'in') {
            this._patchRecording();
            this._ext.settings.connectObject('changed::always-show-input',
                () => this._syncVisibility(), this);
            this._syncVisibility();
        }
    }

    // GNOME enciende el icono naranja si cualquier stream graba del micrófono.
    // Las capturas internas de HushMic graban siempre, así que se ignoran: el
    // icono solo aparece cuando una aplicación de verdad usa el micrófono.
    _patchRecording() {
        const self = this;
        const slider = this._slider;
        const skipped = ['org.gnome.VolumeControl', 'org.PulseAudio.pavucontrol'];
        slider._maybeShowInput = function () {
            let recording = false;
            if (this._stream) {
                recording =
                    this._control.get_sources().some(s => s.state === Gvc.MixerStreamState.RUNNING) &&
                    this._control.get_source_outputs().some(o =>
                        !skipped.includes(o.get_application_id()) &&
                        !(o.get_name() ?? '').startsWith('HushMic'));
            }
            this._showInput = recording;
            self._recording = recording;
            this._sync();
            self._syncIndicator();
        };

        // El icono del panel copia la visibilidad de la barra; con la barra
        // fija hay que devolverle su propio valor.
        this._panelIcon = Main.panel.statusArea.quickSettings._volumeInput._indicator;
        this._panelIcon.connectObject('notify::visible', () => this._syncIndicator(), this);
        slider._maybeShowInput();
    }

    _syncIndicator() {
        const want = !!this._slider._stream && !!this._recording;
        if (this._panelIcon && this._panelIcon.visible !== want)
            this._panelIcon.visible = want;
    }

    _syncVisibility() {
        const slider = this._slider;
        if (this._ext.settings.get_boolean('always-show-input'))
            slider._shouldBeVisible = function () {
                return this._stream !== null;
            };
        else
            delete slider._shouldBeVisible;
        slider._sync();
        this._syncIndicator();
    }

    _decorate(id) {
        const item = this._slider._deviceItems.get(id);
        if (!item || item._smTools)
            return;
        const device = this._slider._lookupDevice(id);
        if (!device)
            return;

        decorateItem(this._ext, item, this._ext.deviceKey(device, this._dir),
            defaultLabel(device));
    }

    refresh() {
        for (const item of this._slider._deviceItems.values())
            syncItem(this._ext, item);
        if (this._editSwitch)
            this._editSwitch.state = this._ext.editMode;
    }

    disable() {
        this._ext.settings.disconnectObject(this);
        this._slider.menu.disconnectObject(this);
        this._editButton.destroy();
        this._editButton = this._editSwitch = null;
        const slider = this._slider;
        delete slider._addDevice;
        delete slider._setActiveDevice;
        delete slider._shouldBeVisible;
        if (this._panelIcon) {
            this._panelIcon.disconnectObject(this);
            this._panelIcon = null;
            delete slider._maybeShowInput;
            slider._maybeShowInput();
        }
        slider._sync();
        for (const item of slider._deviceItems.values())
            undecorateItem(item);
    }
}

// ---------------------------------------------------------------------------
// Vigilante del selector ALSA "Input Source"
//
// En esta tarjeta (ALC897) el selector puede saltar a "Front Mic" con +30 dB
// aunque PipeWire siga diciendo que el puerto activo es el trasero. Se escucha
// alsactl monitor (no graba audio) y se devuelve a "Rear Mic" al instante.

class RearMicGuard {
    constructor(card) {
        this._card = card;
        this._running = false;
    }

    start() {
        this._running = true;
        this.fix();
        this._spawn();
    }

    stop() {
        this._running = false;
        this._cancellable?.cancel();
        this._proc?.force_exit();
        this._proc = null;
        for (const id of [this._restartId, this._debounceId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._restartId = this._debounceId = 0;
    }

    _spawn() {
        if (!this._running)
            return;
        try {
            this._cancellable = new Gio.Cancellable();
            this._proc = Gio.Subprocess.new(
                ['stdbuf', '-oL', 'alsactl', 'monitor', `hw:${this._card}`],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            const stream = new Gio.DataInputStream({
                base_stream: this._proc.get_stdout_pipe(),
                close_base_stream: true,
            });
            this._readLine(stream, this._cancellable);
            this._proc.wait_async(null, () => {
                if (!this._running)
                    return;
                this._restartId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
                    this._restartId = 0;
                    this._spawn();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } catch (e) {
            log(`cannot monitor hw:${this._card}: ${e.message}`);
        }
    }

    _readLine(stream, cancellable) {
        stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
            let line;
            try {
                [line] = s.read_line_finish_utf8(res);
            } catch {
                return;
            }
            if (line === null)
                return;
            if (line.includes('Input Source'))
                this._schedule();
            this._readLine(stream, cancellable);
        });
    }

    _schedule() {
        if (this._debounceId)
            return;
        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._debounceId = 0;
            this.fix();
            return GLib.SOURCE_REMOVE;
        });
    }

    async fix() {
        const card = this._card;
        const r = await run(['amixer', '-c', card, 'sget', 'Input Source,0']);
        if (!r.ok || !r.out.includes("'Rear Mic'"))
            return false; // la tarjeta no tiene ese selector
        if (!r.out.includes("Item0: 'Rear Mic'")) {
            await run(['amixer', '-q', '-c', card, 'sset', 'Input Source,0', 'Rear Mic']);
            log('ALSA input source was Front Mic; switched back to Rear Mic');
        }
        const boost = await run(['amixer', '-c', card, 'sget', 'Front Mic Boost']);
        if (boost.ok && /: [1-9]\d* \[/.test(boost.out))
            await run(['amixer', '-q', '-c', card, 'sset', 'Front Mic Boost', '0']);
        return true;
    }
}

// ---------------------------------------------------------------------------
// Botón del menú rápido: micrófono y supresión de ruido

const attnName = db => ({
    15: _('Gentle'), 20: _('Medium'), 25: _('Normal'), 30: _('Strong'), 40: _('Very strong'),
})[db];

const NoiseToggle = GObject.registerClass(
class NoiseToggle extends QuickMenuToggle {
    _init(ext) {
        super._init({
            title: _('Noise filter'),
            iconName: 'audio-input-microphone-symbolic',
            toggleMode: false,
        });
        this._ext = ext;

        this.connect('clicked', () => {
            const s = ext.settings;
            s.set_boolean('noise-enabled', !s.get_boolean('noise-enabled'));
        });

        this.menu.setHeader('audio-input-microphone-symbolic', _('Noise filter'));

        // Intensidad
        this._attnMenu = new PopupMenu.PopupSubMenuMenuItem(_('Strength'));
        this._attnItems = new Map();
        for (const db of ATTN_LEVELS) {
            const item = new PopupMenu.PopupMenuItem(`${attnName(db)} (${db} dB)`);
            item.connect('activate', () => ext.setAttenuation(db));
            this._attnMenu.menu.addMenuItem(item);
            this._attnItems.set(db, item);
        }
        this.menu.addMenuItem(this._attnMenu);

        // Volumen de la voz después del filtro
        this._gainMenu = new PopupMenu.PopupSubMenuMenuItem(_('Voice volume'));
        this._gainItems = new Map();
        for (const db of GAIN_LEVELS) {
            const item = new PopupMenu.PopupMenuItem(`${gainName(db)} (+${db} dB)`);
            item.connect('activate', () => ext.settings.set_int('voice-gain-db', db));
            this._gainMenu.menu.addMenuItem(item);
            this._gainItems.set(db, item);
        }
        this.menu.addMenuItem(this._gainMenu);
        ext.settings.connectObject('changed::voice-gain-db', () => this._markGain(), this);
        this._markGain();

        // Prueba A/B
        this._testMenu = new PopupMenu.PopupSubMenuMenuItem(_('Test the filter'));
        this._testMenu.menu.addMenuItem(noteItem(
            _('Records your voice with and without the filter at the same time, plays both and compares the noise.')));
        this._stopItem = new PopupMenu.PopupMenuItem(_('Stop'));
        this._stopItem.connect('activate', () => ext.tester.stop());
        this._testMenu.menu.addMenuItem(this._stopItem);
        this._recordItems = [5, 10, 20].map(sec => {
            const item = new PopupMenu.PopupMenuItem(_('Record %d seconds').format(sec));
            item.connect('activate', () => ext.tester.record(sec));
            this._testMenu.menu.addMenuItem(item);
            return item;
        });
        this._playItems = [
            [_('Replay the comparison'), 'both'],
            [_('Play without filter only'), 'original'],
            [_('Play with filter only'), 'clean'],
        ].map(([label, which]) => {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', () => ext.tester.play(which));
            this._testMenu.menu.addMenuItem(item);
            return item;
        });
        this.menu.addMenuItem(this._testMenu);

        // Opciones (interruptores que no cierran el menú)
        const options = new PopupMenu.PopupSubMenuMenuItem(_('Options'));
        const rear = new EditSwitchItem(_('Always use the rear mic'),
            ext.settings.get_boolean('force-rear-mic'));
        rear.connect('toggled', (_i, state) => ext.settings.set_boolean('force-rear-mic', state));
        options.menu.addMenuItem(rear);
        options.menu.addMenuItem(noteItem(
            _('If plugging in headphones makes the system switch to the front mic, it switches back to the rear one.')));
        const always = new EditSwitchItem(_('Show microphone slider'),
            ext.settings.get_boolean('always-show-input'));
        always.connect('toggled', (_i, state) => ext.settings.set_boolean('always-show-input', state));
        options.menu.addMenuItem(always);
        options.menu.addMenuItem(noteItem(
            _('Keeps the microphone volume slider visible at the top, even when no app is recording.')));
        this.menu.addMenuItem(options);
        ext.settings.connectObject(
            'changed::force-rear-mic', () => rear.setToggleState(ext.settings.get_boolean('force-rear-mic')),
            'changed::always-show-input', () => always.setToggleState(ext.settings.get_boolean('always-show-input')),
            this);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addSettingsAction(_('Sound Settings'), 'gnome-sound-panel.desktop');

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this.rebuild();
        });
    }

    rebuild() {
        const ext = this._ext;
        const installed = ext.hushmicInstalled;
        this._attnMenu.visible = installed;
        this._gainMenu.visible = installed;
        this._testMenu.visible = installed;
        this.syncTester();
        if (installed)
            ext.getAttenuation().then(db => this._markAttn(db));
    }

    syncTester() {
        const {state, hasRecording} = this._ext.tester;
        const busy = state !== null;
        this._stopItem.visible = state === 'recording' || state === 'playing';
        this._stopItem.label.text = state === 'recording' ? _('Stop and compare') : _('Stop playback');
        for (const item of [...this._recordItems, ...this._playItems])
            item.setSensitive(!busy);
        for (const item of this._playItems)
            item.visible = hasRecording;
    }

    _markGain() {
        const db = this._ext.settings.get_int('voice-gain-db');
        for (const [level, item] of this._gainItems)
            item.setOrnament(level === db ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        this._gainMenu.label.text = _('Voice volume: +%d dB').format(db);
    }

    _markAttn(db) {
        for (const [level, item] of this._attnItems)
            item.setOrnament(level === db ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
        this._attnMenu.label.text = attnName(db) ? _('Strength: %s').format(attnName(db)) : _('Strength');
    }

    sync({enabled, running, inputName, attn}) {
        this.checked = enabled;
        if (!this._ext.hushmicInstalled)
            this.subtitle = _('HushMic not installed');
        else if (!enabled)
            this.subtitle = _('Off');
        else if (!running)
            this.subtitle = _('Starting…');
        else
            this.subtitle = attn && attnName(attn) ? `${attnName(attn)} · ${attn} dB` : _('On');
        this.menu.setHeader('audio-input-microphone-symbolic', _('Noise filter'),
            inputName ? _('Input: %s').format(inputName) : '');
        if (attn)
            this._markAttn(attn);
    }
});

const NoiseIndicator = GObject.registerClass(
class NoiseIndicator extends SystemIndicator {
    _init(ext) {
        super._init();
        this.toggle = new NoiseToggle(ext);
        this.quickSettingsItems.push(this.toggle);
    }

    destroy() {
        this.quickSettingsItems.forEach(i => i.destroy());
        super.destroy();
    }
});

// ---------------------------------------------------------------------------

export default class SoundMasterExtension extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.control = getMixerControl();
        this.hushmicInstalled = GLib.file_test(HUSHMIC_BIN, GLib.FileTest.IS_EXECUTABLE);
        this.editMode = false;
        this.tester = new MicTester({
            prepare: () => this._prepareTest(),
            finish: () => this._finishTest(),
            onState: () => this._indicator?.toggle.syncTester(),
        });
        this._attn = null;
        this._running = false;

        const qs = Main.panel.statusArea.quickSettings;
        this._outputPatch = new SliderPatch(this, qs._volumeOutput._output, 'out');
        this._inputPatch = new SliderPatch(this, qs._volumeInput._input, 'in');
        this._outputPatch.enable();
        this._inputPatch.enable();

        this._indicator = new NoiseIndicator(this);
        qs.addExternalIndicator(this._indicator);

        this.settings.connectObject(
            'changed::custom-names', () => this._namesChanged(),
            'changed::hidden-devices', () => {
                this._namesChanged();
                this._syncCards();
            },
            'changed::noise-enabled', () => this._applyNoise(),
            'changed::force-rear-mic', () => this._syncGuard(),
            'changed::alsa-card', () => this._syncGuard(),
            'changed::force-rear-mic', () => this._fixRawPort(),
            'changed::voice-gain-db', () => this.applyVoiceGain(),
            'changed::raw-mic-volume', () => this._fixRawVolume(),
            this);

        this.control.connectObject(
            'state-changed', () => this._scheduleEnforce(),
            'stream-added', () => this._scheduleEnforce(),
            'card-added', () => this._scheduleEnforce(),
            'stream-removed', () => this._sync(),
            'default-source-changed', () => this._sync(),
            this);

        this._syncGuard();
        this._applyNoise();
        this._syncCards();
        this._watchRawMic();
    }

    disable() {
        this.settings.disconnectObject(this);
        this.control.disconnectObject(this);
        if (this._enforceId) {
            GLib.source_remove(this._enforceId);
            this._enforceId = 0;
        }
        this._guard?.stop();
        this._guard = null;
        this._rawStream?.disconnectObject(this);
        this._rawStream = this._gainAppliedTo = null;
        if (this._rawFixId) {
            GLib.source_remove(this._rawFixId);
            this._rawFixId = 0;
        }
        this.tester.destroy();
        this.tester = null;
        this._outputPatch.disable();
        this._inputPatch.disable();
        this._outputPatch = this._inputPatch = null;
        this._indicator.destroy();
        this._indicator = null;
        this._dialog?.close();
        this._dialog = null;
        this.settings = null;
        this.control = null;
    }

    // --- nombres -----------------------------------------------------------

    deviceKey(device, dir) {
        const port = device.get_port();
        if (port)
            return `${dir}:${device.get_origin() ?? ''}:${port}`;
        const stream = this.control.lookup_stream_id(device.get_stream_id());
        return `${dir}:${stream?.get_name() ?? device.get_description()}`;
    }

    displayName(key, fallback) {
        const names = this.settings.get_value('custom-names').deepUnpack();
        return names[key] || fallback;
    }

    _setName(key, name) {
        const names = this.settings.get_value('custom-names').deepUnpack();
        if (name)
            names[key] = name;
        else
            delete names[key];
        this.settings.set_value('custom-names', new GLib.Variant('a{ss}', names));
    }

    isHidden(key) {
        return this.settings.get_strv('hidden-devices').includes(key);
    }

    // Nunca se oculta el dispositivo en uso ni el último que queda visible en
    // su lista, para que siempre haya una salida y una entrada a mano.
    canHide(key) {
        if (this.isHidden(key))
            return true;
        const patch = key.startsWith('in:') ? this._inputPatch : this._outputPatch;
        const items = [...patch._slider._deviceItems.values()].filter(it => it._smKey);
        const item = items.find(it => it._smKey === key);
        if (item?._ornament === PopupMenu.Ornament.CHECK)
            return false;
        return items.some(it => it._smKey !== key && !this.isHidden(it._smKey));
    }

    toggleHidden(key) {
        const hidden = this.settings.get_strv('hidden-devices');
        const i = hidden.indexOf(key);
        if (i >= 0) {
            hidden.splice(i, 1);
        } else {
            if (!this.canHide(key))
                return;
            hidden.push(key);
        }
        this.settings.set_strv('hidden-devices', hidden);
    }

    setEditMode(editing) {
        if (this.editMode === editing)
            return;
        this.editMode = editing;
        this._namesChanged();
    }

    makeButton(iconName, accessibleName, callback) {
        const button = new St.Button({
            style_class: 'sound-master-edit',
            child: new St.Icon({icon_name: iconName}),
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
            accessible_name: accessibleName,
        });
        button.connect('clicked', () => {
            callback();
            return Clutter.EVENT_STOP;
        });
        return button;
    }

    openRename(key, original) {
        Main.panel.closeQuickSettings();
        this._dialog?.close();
        this._dialog = new RenameDialog(original, this.displayName(key, ''),
            name => this._setName(key, name === original ? '' : name));
        this._dialog.connect('closed', () => (this._dialog = null));
        this._dialog.open();
    }

    _namesChanged() {
        this._outputPatch.refresh();
        this._inputPatch.refresh();
        this._sync();
    }

    // Las apps (grabadoras, navegadores) leen PipeWire directamente y no ven el
    // ocultado del menú. Si todos los dispositivos de una tarjeta están ocultos,
    // se apaga su perfil para que desaparezca de todas partes; al mostrar uno,
    // se devuelve el perfil que tenía. GNOME sigue listando la tarjeta apagada,
    // así que en «Editar dispositivos» se puede volver a mostrar.
    async _syncCards() {
        const res = await run(['pactl', '-f', 'json', 'list', 'cards']);
        if (!res.ok || !this.settings)
            return;
        let cards;
        try {
            cards = JSON.parse(res.out);
        } catch (e) {
            return;
        }
        const hidden = new Set(this.settings.get_strv('hidden-devices'));
        const saved = this.settings.get_value('cards-off').deepUnpack();
        const keep = new Set([this.control.get_default_sink(), this.control.get_default_source()]
            .filter(s => s).map(s => s.get_name()));
        const [defSink, defSource] = await Promise.all([
            run(['pactl', 'get-default-sink']), run(['pactl', 'get-default-source'])]);
        keep.add(defSink.out.trim());
        keep.add(defSource.out.trim());
        if (this._rawMicName)
            keep.add(this._rawMicName);
        let changed = false;

        for (const card of cards) {
            const desc = card.properties?.['device.description'];
            const ports = Object.entries(card.ports ?? {})
                .filter(([, p]) => p.availability !== 'not available')
                .map(([name]) => `${name.includes('input') ? 'in' : 'out'}:${desc}:${name}`);
            const allHidden = ports.length > 0 && ports.every(k => hidden.has(k));
            const isOff = card.active_profile === 'off';
            const short = card.name.replace(/^alsa_card\./, '');
            const inUse = [...keep].some(n => n && n.includes(short));

            if (allHidden && !isOff && !inUse) {
                const r = await run(['pactl', 'set-card-profile', card.name, 'off']);
                if (r.ok) {
                    saved[card.name] = card.active_profile;
                    changed = true;
                    log(`${desc}: all devices hidden, card turned off`);
                }
            } else if (!allHidden && card.name in saved) {
                if (isOff) {
                    const r = await run(['pactl', 'set-card-profile', card.name, saved[card.name]]);
                    if (r.ok)
                        log(`${desc}: card turned back on (${saved[card.name]})`);
                }
                delete saved[card.name];
                changed = true;
            }
        }
        if (changed && this.settings)
            this.settings.set_value('cards-off', new GLib.Variant('a{ss}', saved));
    }

    _hushmicStream() {
        return this.control.get_sources().find(s => s.get_name() === HUSHMIC_SOURCE) ?? null;
    }

    // --- HushMic -----------------------------------------------------------

    async _isRunning() {
        const r = await run(['systemctl', '--user', 'is-active', HUSHMIC_UNIT]);
        return r.out.trim() === 'active';
    }

    async _applyNoise() {
        if (!this.hushmicInstalled) {
            this._sync();
            return;
        }
        const enabled = this.settings.get_boolean('noise-enabled');
        this._running = await this._isRunning();
        if (!this.settings)
            return;
        this._sync();
        if (enabled && !this._running) {
            log('starting HushMic');
            const r = await run(['systemctl', '--user', 'start', HUSHMIC_UNIT]);
            if (!r.ok)
                Main.notifyError('Sound Master', _('Could not start HushMic: %s').format(r.err.trim()));
        } else if (!enabled && this._running) {
            log('stopping HushMic');
            await run(['systemctl', '--user', 'stop', HUSHMIC_UNIT]);
        }
        if (!this.settings)
            return;
        this._running = await this._isRunning();
        await this._guard?.fix();
        this._enforce();
        this.getAttenuation().then(() => this._sync());
    }

    // Para la prueba: HushMic debe estar corriendo aunque la supresión esté apagada.
    async _prepareTest() {
        if (!this.hushmicInstalled)
            throw new Error(_('HushMic is not installed'));
        let stopAfter = false;
        if (!this._hushmicStream()) {
            stopAfter = !this.settings.get_boolean('noise-enabled');
            await run(['systemctl', '--user', 'start', HUSHMIC_UNIT]);
            for (let i = 0; i < 40 && !this._hushmicStream(); i++)
                await new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => r() ?? GLib.SOURCE_REMOVE));
            if (!this._hushmicStream())
                throw new Error(_('HushMic did not create its virtual microphone'));
        }
        await this._guard?.fix();
        const r = await run([HUSHMIC_BIN, 'config', 'get', 'mic']);
        const mic = r.out.trim();
        return {mic: mic.startsWith('alsa_') || mic.includes('input') ? mic : null, stopAfter};
    }

    async _finishTest() {
        if (this.settings && !this.settings.get_boolean('noise-enabled'))
            await run(['systemctl', '--user', 'stop', HUSHMIC_UNIT]);
    }

    async getAttenuation() {
        if (!this.hushmicInstalled)
            return null;
        const r = await run([HUSHMIC_BIN, 'config', 'get', 'attn_limit']);
        const db = Math.round(parseFloat(r.out));
        this._attn = Number.isFinite(db) ? db : null;
        return this._attn;
    }

    async setAttenuation(db) {
        const r = await run([HUSHMIC_BIN, 'config', 'set', 'attn_limit', String(db)]);
        if (!r.ok)
            Main.notifyError('Sound Master', _('HushMic rejected %d dB: %s').format(db, r.err.trim()));
        await this.getAttenuation();
        this._sync();
    }

    // Tras un cambio de hardware (auriculares, reinicio de PipeWire) se
    // recupera el estado elegido. Un cambio de entrada hecho a mano en otro
    // sitio no dispara esto, así que no se pelea con el usuario.
    _scheduleEnforce() {
        this._sync();
        if (this._enforceId)
            return;
        this._enforceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
            this._enforceId = 0;
            this._guard?.fix();
            this._watchRawMic();
            this._enforce();
            return GLib.SOURCE_REMOVE;
        });
    }

    _enforce() {
        if (!this.settings?.get_boolean('noise-enabled'))
            return;
        const hush = this._hushmicStream();
        if (!hush) {
            // PipeWire o HushMic se reiniciaron: si el servicio cayó, levantarlo.
            this._isRunning().then(running => {
                if (this.settings && !running && !this._starting) {
                    this._starting = true;
                    this._applyNoise().finally(() => (this._starting = false));
                }
            });
            return;
        }
        const current = this.control.get_default_source();
        if (current?.get_name() !== HUSHMIC_SOURCE) {
            log('restoring the HushMic source as default input');
            this.control.set_default_source(hush);
        }
        // Cada vez que HushMic crea de nuevo su fuente, se le aplica la ganancia elegida.
        if (hush !== this._gainAppliedTo) {
            this._gainAppliedTo = hush;
            this.applyVoiceGain(true);
        }
        this._watchRawMic();
        this._sync();
    }

    // --- niveles -------------------------------------------------------------

    // La voz se amplifica dentro del filtro, en la etapa «gain» (builtin
    // linear) que voz.sed añade tras el ecualizador. Así la barra del
    // micrófono de GNOME queda en 100 % y es solo del usuario. Si la cadena no
    // trae esa etapa (ecualizador apagado), se usa el volumen de la fuente.
    async applyVoiceGain(newStream = false) {
        const hush = this._hushmicStream();
        if (!hush)
            return;
        const db = this.settings.get_int('voice-gain-db');
        const mult = Math.pow(10, db / 20);

        let feed = null;
        for (let i = 0; i < 10 && !feed; i++) {
            const r = await run(['pw-dump', 'Node']);
            try {
                feed = JSON.parse(r.out).find(o =>
                    o.info?.props?.['node.name'] === 'hushmic_feed' &&
                    (o.info.params?.Props ?? []).some(x => x.params?.includes('gain:Mult')));
            } catch (e) {}
            if (!feed)
                await new Promise(res => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => res() ?? GLib.SOURCE_REMOVE));
            if (!this.settings)
                return;
        }

        if (feed) {
            const r = await run(['pw-cli', 'set-param', `${feed.id}`, 'Props',
                `{ params = [ "gain:Mult" ${mult.toFixed(3)} ] }`]);
            if (r.ok && newStream)
                run(['pactl', 'set-source-volume', HUSHMIC_SOURCE, '100%']);
            if (r.ok)
                return;
        }
        run(['pactl', 'set-source-volume', HUSHMIC_SOURCE, `${db}dB`]);
    }

    // El micrófono físico solo alimenta a HushMic, así que su volumen se fija.
    // A 100 % PipeWire sube también «Rear Mic Boost» (+30 dB más) y la señal
    // se satura: el filtro recibe ruido recortado y se come parte de la voz.
    async _watchRawMic() {
        if (!this._rawMicName) {
            const r = await run([HUSHMIC_BIN, 'config', 'get', 'mic']);
            const name = r.out.trim();
            if (!name.startsWith('alsa_input'))
                return;
            this._rawMicName = name;
        }
        if (!this.control)
            return;
        const stream = this.control.get_sources().find(s => s.get_name() === this._rawMicName) ?? null;
        if (stream === this._rawStream)
            return;
        this._rawStream?.disconnectObject(this);
        this._rawStream = stream;
        const schedule = () => {
            if (this._rawFixId)
                return;
            this._rawFixId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                this._rawFixId = 0;
                this._fixRawPort();
                this._fixRawVolume();
                return GLib.SOURCE_REMOVE;
            });
        };
        stream?.connectObject('notify::volume', schedule, 'notify::port', schedule, this);
        this._fixRawPort();
        this._fixRawVolume();
    }

    // Al conectar unos auriculares con micrófono, PipeWire puede pasar solo al
    // puerto delantero. Con «Usar siempre el mic trasero» se vuelve al trasero.
    _fixRawPort() {
        const stream = this._rawStream;
        if (!stream || !this.settings?.get_boolean('force-rear-mic'))
            return;
        const port = stream.get_port()?.port;
        const hasRear = stream.get_ports().some(p => p.port === REAR_PORT);
        if (!hasRear || port === REAR_PORT)
            return;
        log(`physical mic switched to ${port}; switching back to ${REAR_PORT}`);
        run(['pactl', 'set-source-port', this._rawMicName, REAR_PORT]);
    }

    _fixRawVolume() {
        const stream = this._rawStream;
        if (!stream || !this.settings?.get_boolean('noise-enabled') ||
            !this.settings.get_boolean('force-rear-mic'))
            return;
        const target = this.settings.get_int('raw-mic-volume');
        const pct = Math.round(100 * stream.volume / this.control.get_vol_max_norm());
        if (Math.abs(pct - target) <= 1)
            return;
        log(`physical mic volume at ${pct} %; setting it back to ${target} %`);
        run(['pactl', 'set-source-volume', this._rawMicName, `${target}%`]);
    }

    _syncGuard() {
        this._guard?.stop();
        this._guard = null;
        if (this.settings.get_boolean('force-rear-mic')) {
            this._guard = new RearMicGuard(this.settings.get_string('alsa-card'));
            this._guard.start();
        }
    }

    _sync() {
        if (!this._indicator)
            return;
        const stream = this.control.get_default_source();
        let inputName = null;
        if (stream) {
            const device = this.control.lookup_device_from_stream(stream);
            inputName = device
                ? this.displayName(this.deviceKey(device, 'in'), defaultLabel(device))
                : stream.get_description();
        }
        const running = this._running || !!this._hushmicStream();
        this._indicator.toggle.sync({
            enabled: this.settings.get_boolean('noise-enabled'),
            running,
            inputName,
            attn: this._attn,
        });
    }
}
