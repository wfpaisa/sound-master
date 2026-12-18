// Prueba A/B de HushMic: graba a la vez el micrófono físico (sin filtro) y
// «Mic sin ruido», luego reproduce ambas tomas y compara el ruido de fondo.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

const DIR = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'sound-master']);
export const RAW = GLib.build_filenamev([DIR, 'original.wav']);
export const CLEAN = GLib.build_filenamev([DIR, 'clean.wav']);

const SIGINT = 2;

function wait(proc) {
    return new Promise(resolve => {
        proc.wait_async(null, (p, res) => {
            try {
                p.wait_finish(res);
            } catch {}
            resolve();
        });
    });
}

function sleep(ms, cancellable) {
    return new Promise(resolve => {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            cancellable?.disconnect(handler);
            resolve();
            return GLib.SOURCE_REMOVE;
        });
        const handler = cancellable?.connect(() => {
            GLib.source_remove(id);
            resolve();
        }) ?? 0;
    });
}

/**
 * Nivel de ruido de fondo y de voz de un WAV PCM de 16 bits, en dBFS.
 * Ruido = percentil 10 de la energía por bloques de 20 ms; voz = percentil 95.
 *
 * @param {string} path
 * @returns {{noise: number, voice: number} | null}
 */
export function analyze(path) {
    let bytes;
    try {
        [, bytes] = GLib.file_get_contents(path);
    } catch {
        return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // Buscar los bloques fmt y data del RIFF.
    let pos = 12, channels = 1, rate = 48000, bits = 16, dataStart = -1, dataLen = 0;
    while (pos + 8 <= bytes.length) {
        const id = String.fromCharCode(...bytes.subarray(pos, pos + 4));
        const size = view.getUint32(pos + 4, true);
        if (id === 'fmt ') {
            channels = view.getUint16(pos + 10, true);
            rate = view.getUint32(pos + 12, true);
            bits = view.getUint16(pos + 22, true);
        } else if (id === 'data') {
            dataStart = pos + 8;
            dataLen = Math.min(size, bytes.length - dataStart);
            break;
        }
        pos += 8 + size + (size & 1);
    }
    if (dataStart < 0 || bits !== 16)
        return null;

    const frameBytes = 2 * channels;
    const block = Math.round(rate * 0.02);
    const frames = Math.floor(dataLen / frameBytes);
    // Descartar el primer medio segundo: el filtro aún se está asentando.
    const skip = Math.round(rate * 0.5);
    const levels = [];
    for (let f = skip; f + block <= frames; f += block) {
        let sum = 0;
        for (let i = 0; i < block; i++) {
            const o = dataStart + (f + i) * frameBytes;
            const s = view.getInt16(o, true) / 32768; // primer canal
            sum += s * s;
        }
        levels.push(10 * Math.log10(sum / block + 1e-12));
    }
    if (levels.length < 10)
        return null;
    levels.sort((a, b) => a - b);
    const pct = p => levels[Math.floor(p * (levels.length - 1))];
    return {noise: pct(0.10), voice: pct(0.95)};
}

export class MicTester {
    /**
     * @param {object} hooks
     * @param {() => Promise<{mic: string|null, stopAfter: boolean}>} hooks.prepare
     *   deja HushMic listo; devuelve el micrófono físico y si hay que pararlo al final
     * @param {() => Promise<void>} hooks.finish
     * @param {(state: string|null) => void} hooks.onState
     */
    constructor(hooks) {
        this._hooks = hooks;
        this.state = null; // null | 'preparing' | 'recording' | 'playing'
    }

    get hasRecording() {
        return GLib.file_test(RAW, GLib.FileTest.EXISTS) &&
            GLib.file_test(CLEAN, GLib.FileTest.EXISTS);
    }

    _setState(state) {
        this.state = state;
        this._hooks.onState(state);
    }

    _osd(icon, label, level = null, max = 1) {
        Main.osdWindowManager.showAll(Gio.ThemedIcon.new(icon), label, level, max);
    }

    /** Detiene la grabación (pasa a reproducir) o la reproducción en curso. */
    stop() {
        this._cancellable?.cancel();
    }

    destroy() {
        this._destroyed = true;
        this.stop();
        for (const p of this._procs ?? [])
            p.force_exit();
    }

    async record(seconds) {
        if (this.state)
            return;
        this._setState('preparing');
        this._osd('audio-input-microphone-symbolic', _('Preparing the filter…'));
        let stopAfter = false;
        try {
            const prep = await this._hooks.prepare();
            stopAfter = prep.stopAfter;
            if (!prep.mic)
                throw new Error(_('The physical microphone configured in HushMic was not found'));
            if (this._destroyed)
                return;

            GLib.mkdir_with_parents(DIR, 0o700);
            this._cancellable = new Gio.Cancellable();
            const flags = Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE;
            this._procs = [
                Gio.Subprocess.new(['pw-record', '--target', prep.mic, RAW], flags),
                Gio.Subprocess.new(['pw-record', '--target', 'hushmic_source', '--channels', '1', CLEAN], flags),
            ];
            this._setState('recording');
            const start = GLib.get_monotonic_time();
            while (!this._cancellable.is_cancelled()) {
                const elapsed = (GLib.get_monotonic_time() - start) / 1e6;
                if (elapsed >= seconds)
                    break;
                this._osd('media-record-symbolic',
                    _('Recording: speak normally (%d s)').format(Math.ceil(seconds - elapsed)),
                    elapsed / seconds, 1);
                await sleep(250, this._cancellable);
            }
            this._procs.forEach(p => p.send_signal(SIGINT));
            await Promise.all(this._procs.map(wait));
            this._procs = null;
        } catch (e) {
            Main.notifyError(_('Filter test'), e.message);
            this._setState(null);
            if (stopAfter)
                await this._hooks.finish();
            return;
        }
        if (stopAfter)
            await this._hooks.finish();
        if (this._destroyed)
            return;
        this._setState(null);
        await this.play();
    }

    async play(which = 'both') {
        if (this.state || !this.hasRecording)
            return;
        this._setState('playing');
        this._cancellable = new Gio.Cancellable();
        const takes = [
            ['original', RAW, _('Playing: without filter'), 'microphone-sensitivity-high-symbolic'],
            ['clean', CLEAN, _('Playing: with filter'), 'audio-input-microphone-symbolic'],
        ].filter(([id]) => which === 'both' || which === id);

        for (const [, path, label, icon] of takes) {
            if (this._cancellable.is_cancelled())
                break;
            this._osd(icon, label);
            try {
                const proc = Gio.Subprocess.new(['pw-play', path], Gio.SubprocessFlags.NONE);
                this._procs = [proc];
                const id = this._cancellable.connect(() => proc.force_exit());
                await wait(proc);
                this._cancellable.disconnect(id);
            } catch (e) {
                Main.notifyError(_('Filter test'), e.message);
                break;
            }
            await sleep(400, this._cancellable);
        }
        this._procs = null;
        if (this._destroyed)
            return;
        this._setState(null);
        if (which === 'both')
            this.report();
    }

    report() {
        const raw = analyze(RAW);
        const clean = analyze(CLEAN);
        if (!raw || !clean) {
            Main.notify(_('Filter test'), _('The recording is too short to measure.'));
            return;
        }
        const f = v => `${v.toFixed(0)} dB`;
        const reduction = raw.noise - clean.noise;
        let verdict;
        if (raw.voice - raw.noise < 6)
            verdict = _('Your voice was not heard. Repeat the test while speaking.');
        else if (clean.voice < -55)
            verdict = _('Your voice is barely audible with the filter. Check that the right microphone is active.');
        else if (reduction >= 10)
            verdict = _('The filter works.');
        else if (reduction >= 4)
            verdict = _('The filter removes some noise. If you still hear it, raise the strength.');
        else
            verdict = _('Almost no difference. The filter may not be working, or there was no noise.');
        Main.notify(_('Filter test'), [
            verdict,
            _('Background noise: %s without filter, %s with filter (%d dB less).')
                .format(f(raw.noise), f(clean.noise), Math.round(reduction)),
            _('Voice: %s without filter, %s with filter.').format(f(raw.voice), f(clean.voice)),
        ].join('\n'));
    }
}
