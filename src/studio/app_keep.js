// Overloom Studio — keeping what a flow makes (installed on OverloomApp). Any output on
// the canvas can be kept (its Keep), and a live part can keep what passes through it; a
// kept thing waits on the shelf under the canvas, named for where it came from, to be
// looked at, played, or saved to a file (a picture as PNG with the flow in it, a sound
// as WAV).

'use strict';

const fs = require('fs');
const path = require('path');
const { valueView } = require('./canvas/value_view.js');

function exportsDir() {
    const base = typeof bro !== 'undefined' && bro.app && bro.app.dataDir ? path.join(bro.app.dataDir, 'exports') : require('os').tmpdir();
    fs.mkdirSync(base, { recursive: true });
    return base;
}

function slug(s) { return (String(s || 'kept').toLowerCase().match(/[a-z0-9]+/g) || ['kept']).slice(0, 6).join('-').slice(0, 48); }

const keep = {
    /** Keep value `value` of `node`'s output `port`. */
    keep(node, port, value) {
        const bp = this.blueprint(node.blueprint);
        const who = bp && bp.model ? bp.model.name : (node.title || bp && bp.title || 'Kept');
        const p = value && value.payload;
        const what = (p && (p.tag || p.script)) || '';
        return this.keepValue(value, `${who}${what ? ` · ${String(what).slice(0, 40)}` : ''}`);
    },

    /** Keep any value, named `label` (a live part keeping what it heard calls this too). */
    keepValue(value, label) {
        if (!value) return null;
        // The flow as it was when kept: a saved picture reopens the flow that made it.
        const item = { id: `k${Date.now().toString(36)}${this.kept.length}`, label: String(label || 'Kept'), value, at: Date.now(), flow: this.graph.toJSON() };
        this.kept.push(item);
        this.renderShelf();
        this.toast(`Kept ${item.label}`, { kind: 'ok' });
        return item;
    },

    renderShelf() {
        const host = this.shelfEl;
        host.innerHTML = '';
        host.classList.toggle('shown', this.kept.length > 0);
        for (const item of this.kept) {
            const card = document.createElement('div');
            card.className = 'shelf-item';
            const view = valueView(item.value, { small: true });
            const name = document.createElement('div');
            name.className = 'shelf-name';
            name.textContent = item.label;
            name.title = item.label;
            const bar = document.createElement('div');
            bar.className = 'shelf-bar';
            const save = document.createElement('button');
            save.className = 'btn btn-sm';
            save.textContent = 'Save';
            save.addEventListener('click', () => this.saveKept(item));
            const drop = document.createElement('button');
            drop.className = 'btn btn-sm btn-ghost';
            drop.textContent = '✕';
            drop.title = 'Take it off the shelf';
            drop.addEventListener('click', () => { this.kept = this.kept.filter((k) => k !== item); this.renderShelf(); });
            bar.append(save, drop);
            card.append(view, name, bar);
            host.appendChild(card);
        }
    },

    /** Save kept `item` to a file (asked where); resolves to the path or null. */
    async saveKept(item, filePath = null) {
        const v = item.value;
        const p = v.payload || {};
        let ext = null;
        if (v.modality === 'image' || v.modality === 'mask') ext = 'png';
        else if (v.modality === 'audio') ext = 'wav';
        else if (v.modality === 'text') ext = 'txt';
        if (!ext) { this.toast('This kind of thing cannot be saved yet.'); return null; }
        let dest = filePath;
        if (!dest) {
            const suggested = path.join(exportsDir(), `${slug(item.label)}.${ext}`);
            dest = typeof showSaveFileDialogAsync === 'function' ? await showSaveFileDialogAsync(`${ext.toUpperCase()}|${ext}`, suggested) : suggested;
            if (!dest) return null;
            if (!path.extname(dest)) dest += `.${ext}`;
        }
        try {
            if (ext === 'png') {
                const { rgbaOf } = require('./canvas/value_view.js');
                const pic = rgbaOf(v);
                const { savePngWithProvenance } = require('../ir/adapters/png_provenance.js');
                savePngWithProvenance(dest, pic.rgba, pic.width, pic.height, { graph: item.flow || this.graph.toJSON() }, { comment: 'Made with Overloom' });
            } else if (ext === 'wav') {
                const chans = Array.isArray(p.channels) && p.channels.length ? p.channels : [p.samples];
                const rate = p.sampleRate || v.sampleRate || 48000;
                const n = chans[0].length;
                const planar = new Float32Array(n * chans.length);
                chans.forEach((c, i) => planar.set(c.subarray(0, n), i * n));
                bro.music.writeWav(dest, { samples: planar, channels: chans.length, sampleRate: rate }, { bits: 24 });
            } else {
                fs.writeFileSync(dest, typeof p === 'string' ? p : String(p.text ?? ''));
            }
            this.toast(`Saved ${path.basename(dest)}`, { kind: 'ok' });
            return dest;
        } catch (e) {
            this.toast(`Save failed: ${e.message}`, { kind: 'bad' });
            return null;
        }
    },
};

function installKeep(Cls) {
    for (const [name, fn] of Object.entries(keep)) Object.defineProperty(Cls.prototype, name, { value: fn, writable: true, configurable: true });
}

module.exports = { installKeep };
