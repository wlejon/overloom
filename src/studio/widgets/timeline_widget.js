// Overloom Studio — the timeline: a Timeline step's edit (models/blueprints/video_edit.js),
// tracks of items over a time ruler. Pictures above, sound below; a later video track lies
// over the ones under it.
//   drag an item to move it (it snaps to other items' ends and the start; up or down to
//   another track of its kind) · drag its left or right end to trim · click it to choose it,
//   then set its fade and volume, split it at the playhead or delete it · click the ruler
//   to put the playhead there · + Picture track / + Sound track
// The value is { tracks } as video_edit.js lays them out; every change hands it on whole.

'use strict';

const { layoutTracks } = require('../../models/blueprints/video_edit.js');

const RULER = 22, ROW = 46, GAP = 4, HEAD = 64, EDGE = 7, SNAP = 8;
const KIND_COLOR = { video: '#7c6cf0', image: '#38bdf8', audio: '#22c39a' };

class TimelineWidget {
    /**
     * @param {HTMLElement} host
     * @param {{ value: {tracks}|null, onChange(value), large?: boolean, onSeek?(seconds) }} opts
     *   setSources(sources) once what is wired in is known: { key: { kind, title, duration } }
     */
    constructor(host, opts) {
        this.host = host;
        this.opts = opts;
        this.saved = opts.value || null;
        this.sources = null;
        this.tracks = [];
        this.selected = null;   // item id
        this.playhead = 0;
        this.status = 'Reading what is wired in…';
        this.root = document.createElement('div');
        this.root.className = `timeline-widget${opts.large ? ' large' : ''}`;
        this.root.innerHTML = `
            <canvas class="timeline-canvas"></canvas>
            <div class="timeline-bar">
                <button class="btn btn-sm tl-add-video" type="button">+ Picture track</button>
                <button class="btn btn-sm tl-add-audio" type="button">+ Sound track</button>
                <span class="timeline-item-tools">
                    <label>Fade <input class="tl-fade" type="number" min="0" max="10" step="0.1" /></label>
                    <label>Volume <input class="tl-volume" type="number" min="0" max="2" step="0.05" /></label>
                    <button class="btn btn-sm tl-split" type="button">Split at playhead</button>
                    <button class="btn btn-sm tl-delete" type="button">Delete</button>
                </span>
            </div>`;
        host.appendChild(this.root);
        this.canvas = this.root.querySelector('canvas');
        this.tools = this.root.querySelector('.timeline-item-tools');
        this.fadeInput = this.root.querySelector('.tl-fade');
        this.volumeInput = this.root.querySelector('.tl-volume');
        this.root.querySelector('.tl-add-video').addEventListener('click', () => this.addTrack('video'));
        this.root.querySelector('.tl-add-audio').addEventListener('click', () => this.addTrack('audio'));
        this.root.querySelector('.tl-split').addEventListener('click', () => this.splitSelected());
        this.root.querySelector('.tl-delete').addEventListener('click', () => this.deleteSelected());
        this.fadeInput.addEventListener('change', () => this._setOnSelected('fade', Math.max(0, parseFloat(this.fadeInput.value) || 0)));
        this.volumeInput.addEventListener('change', () => this._setOnSelected('volume', Math.max(0, parseFloat(this.volumeInput.value) || 0)));
        this._wireMouse();
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.draw()).observe(this.canvas);
        this._syncTools();
        this.draw();
    }

    setSources(sources) {
        this.sources = sources || {};
        this.tracks = layoutTracks(this.saved, this.sources);
        this.status = Object.keys(this.sources).length ? '' : 'Wire clips, sounds or pictures into the Timeline (a Collect of them)';
        this._syncTools();
        this.draw();
    }

    setStatus(text) { this.status = text; this.draw(); }

    /** Seconds the edit runs. */
    duration() {
        let d = 0;
        for (const t of this.tracks) for (const it of t.items) d = Math.max(d, it.at + (it.out - it.in));
        return d;
    }

    // ── geometry ────────────────────────────────────────────────────────────
    _width() { return Math.max(320, this.canvas.clientWidth || 640); }
    _scale() { return (this._width() - HEAD - 12) / Math.max(4, this.duration() * 1.1); }   // px per second
    xOf(t) { return HEAD + t * this._scale(); }
    tOf(x) { return Math.max(0, (x - HEAD) / this._scale()); }
    rowTop(i) { return RULER + i * (ROW + GAP); }
    rowAt(y) { const i = Math.floor((y - RULER) / (ROW + GAP)); return i >= 0 && i < this.tracks.length ? i : -1; }
    /** The item under (x, y) in canvas pixels, and which part: 'left' | 'right' | 'body'. */
    hit(x, y) {
        const r = this.rowAt(y);
        if (r < 0) return null;
        for (const it of this.tracks[r].items) {
            const x0 = this.xOf(it.at), x1 = this.xOf(it.at + it.out - it.in);
            if (x < x0 - 2 || x > x1 + 2) continue;
            const part = x - x0 < EDGE ? 'left' : (x1 - x < EDGE ? 'right' : 'body');
            return { track: r, item: it, part };
        }
        return null;
    }
    find(id) {
        for (let r = 0; r < this.tracks.length; r++) {
            const i = this.tracks[r].items.findIndex((it) => it.id === id);
            if (i >= 0) return { track: r, index: i, item: this.tracks[r].items[i] };
        }
        return null;
    }

    // ── editing ─────────────────────────────────────────────────────────────
    _wireMouse() {
        let drag = null;
        const pos = (e) => { const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
        this.canvas.addEventListener('mousedown', (e) => {
            const p = pos(e);
            if (p.y < RULER) { this.seek(this.tOf(p.x)); drag = { seek: true }; return; }
            const h = this.hit(p.x, p.y);
            this.selected = h ? h.item.id : null;
            this._syncTools();
            if (h) drag = { id: h.item.id, part: h.part, x0: p.x, start: Object.assign({}, h.item), track: h.track };
            this.draw();
        });
        this.canvas.addEventListener('mousemove', (e) => {
            const p = pos(e);
            if (!drag) { this._cursor(p); return; }
            if (drag.seek) { this.seek(this.tOf(p.x)); return; }
            const f = this.find(drag.id);
            if (!f) return;
            const s = drag.start, it = f.item, dt = (p.x - drag.x0) / this._scale();
            const src = this.sources && this.sources[it.source];
            const srcLen = src && src.kind !== 'image' ? src.duration : Infinity;
            if (drag.part === 'body') {
                it.at = this._snap(Math.max(0, s.at + dt), it.out - it.in, it.id);
                const r = this.rowAt(p.y);
                if (r >= 0 && r !== f.track && this.tracks[r].kind === this.tracks[f.track].kind) {
                    this.tracks[f.track].items.splice(f.index, 1);
                    this.tracks[r].items.push(it);
                }
            } else if (drag.part === 'left') {
                const d = Math.max(-s.in, Math.min(s.out - s.in - 0.1, dt));
                it.in = s.in + d; it.at = Math.max(0, s.at + d);
            } else {
                it.out = Math.max(s.in + 0.1, Math.min(srcLen, s.out + dt));
            }
            drag.moved = true;
            this.draw();
        });
        const end = () => {
            if (drag && drag.moved) {
                const f = this.find(drag.id);
                if (f) for (const k of ['at', 'in', 'out']) f.item[k] = Math.round(f.item[k] * 1000) / 1000;
                this._changed();
            }
            drag = null;
        };
        this.canvas.addEventListener('mouseup', end);
        this.canvas.addEventListener('mouseleave', end);
    }

    _cursor(p) {
        const h = p.y >= RULER ? this.hit(p.x, p.y) : null;
        this.canvas.style.cursor = !h ? (p.y < RULER ? 'text' : 'default') : (h.part === 'body' ? 'grab' : 'ew-resize');
    }

    /** An item's start, pulled to a nearby edge (another item's ends, the start, the playhead). */
    _snap(at, len, id) {
        const edges = [0, this.playhead];
        for (const t of this.tracks) for (const it of t.items) if (it.id !== id) edges.push(it.at, it.at + it.out - it.in);
        const tol = SNAP / this._scale();
        let best = at, bestD = tol;
        for (const e of edges) {
            if (Math.abs(e - at) < bestD) { best = e; bestD = Math.abs(e - at); }
            if (Math.abs(e - (at + len)) < bestD) { best = e - len; bestD = Math.abs(e - (at + len)); }
        }
        return Math.max(0, best);
    }

    /** Where playback is (drawn only; does not seek). */
    setPlayhead(t) {
        if (Math.abs(t - this.playhead) < 1e-3) return;
        this.playhead = t;
        this.draw();
    }

    seek(t) {
        this.playhead = Math.max(0, Math.min(this.duration(), t));
        this.draw();
        if (this.opts.onSeek) this.opts.onSeek(this.playhead);
    }

    addTrack(kind) {
        const n = this.tracks.filter((t) => t.kind === kind).length + 1;
        this.tracks.push({ id: `${kind === 'audio' ? 'a' : 'v'}${n}-${Date.now() % 100000}`, kind, items: [] });
        this.tracks.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'video' ? -1 : 1));
        this._changed();
    }

    splitSelected() {
        const f = this.selected && this.find(this.selected);
        if (!f) return;
        const it = f.item, cut = this.playhead - it.at;
        if (cut <= 0.05 || cut >= it.out - it.in - 0.05) return;
        const right = Object.assign({}, it, { id: `${it.source}@${this.playhead.toFixed(3)}`, at: this.playhead, in: it.in + cut });
        it.out = it.in + cut;
        this.tracks[f.track].items.splice(f.index + 1, 0, right);
        this.selected = right.id;
        this._changed();
    }

    deleteSelected() {
        const f = this.selected && this.find(this.selected);
        if (!f) return;
        // Left out, not forgotten: an item whose source is still wired comes back at the end
        // unless the edit says it was removed.
        this.tracks[f.track].items.splice(f.index, 1);
        this.selected = null;
        this._changed();
    }

    _setOnSelected(key, v) {
        const f = this.selected && this.find(this.selected);
        if (!f) return;
        f.item[key] = v;
        this._changed();
    }

    _syncTools() {
        const f = this.selected && this.find(this.selected);
        this.tools.style.visibility = f ? 'visible' : 'hidden';
        if (f) { this.fadeInput.value = String(f.item.fade || 0); this.volumeInput.value = String(f.item.volume ?? 1); }
    }

    /** The edit as saved: the tracks, with every wired source's placement (so none is re-added). */
    value() {
        const placedOrRemoved = new Set(this.saved && this.saved.removed ? this.saved.removed : []);
        const onTracks = new Set();
        for (const t of this.tracks) for (const it of t.items) onTracks.add(it.source);
        // A source that was wired and has no item now was deleted from the edit.
        for (const key of Object.keys(this.sources || {})) if (!onTracks.has(key)) placedOrRemoved.add(key);
        return {
            tracks: this.tracks.map((t) => ({ id: t.id, kind: t.kind, items: t.items.map((it) => Object.assign({}, it)) })),
            removed: [...placedOrRemoved].filter((k) => !onTracks.has(k)),
        };
    }

    _changed() {
        this.saved = this.value();
        this._syncTools();
        this.draw();
        if (this.opts.onChange) this.opts.onChange(this.saved);
    }

    // ── drawing ─────────────────────────────────────────────────────────────
    draw() {
        const cv = this.canvas;
        const w = this._width();
        const h = RULER + Math.max(2, this.tracks.length) * (ROW + GAP) + 4;
        if (cv.width !== w) cv.width = w;
        if (cv.height !== h) cv.height = h;
        cv.style.height = `${h}px`;
        const g = cv.getContext('2d');
        g.fillStyle = '#0e1016';
        g.fillRect(0, 0, w, h);
        if (this.status) {
            g.fillStyle = '#8b93a7';
            g.font = '13px sans-serif';
            g.fillText(this.status, 14, RULER + 26);
            if (!this.tracks.length) return;
        }
        // Ruler: a tick every second (every 5 when it is long), labelled.
        const sc = this._scale();
        const every = sc < 18 ? 10 : (sc < 40 ? 5 : 1);
        g.fillStyle = '#151923';
        g.fillRect(0, 0, w, RULER);
        g.font = '11px sans-serif';
        for (let t = 0; this.xOf(t) < w; t += every) {
            const x = Math.round(this.xOf(t)) + 0.5;
            g.fillStyle = '#2a3040';
            g.fillRect(x, RULER - 6, 1, 6);
            g.fillStyle = '#8b93a7';
            g.fillText(`${t}s`, x + 3, 14);
        }
        // Tracks, top to bottom.
        let nv = 0, na = 0;
        this.tracks.forEach((t, r) => {
            const y = this.rowTop(r);
            g.fillStyle = '#12151d';
            g.fillRect(0, y, w, ROW);
            g.fillStyle = '#8b93a7';
            g.font = '12px sans-serif';
            g.fillText(t.kind === 'audio' ? `Sound ${++na}` : `Picture ${++nv}`, 8, y + ROW / 2 + 4);
            for (const it of t.items) this._drawItem(g, it, y);
        });
        // Playhead.
        const px = Math.round(this.xOf(this.playhead)) + 0.5;
        g.fillStyle = '#f5f7fb';
        g.fillRect(px, 0, 1, h);
        g.beginPath(); g.moveTo(px - 5, 0); g.lineTo(px + 6, 0); g.lineTo(px + 0.5, 7); g.fill();
    }

    _drawItem(g, it, y) {
        const src = this.sources && this.sources[it.source];
        const x0 = this.xOf(it.at), x1 = this.xOf(it.at + it.out - it.in);
        const sel = it.id === this.selected;
        g.fillStyle = KIND_COLOR[src ? src.kind : 'video'] || '#7c6cf0';
        g.globalAlpha = 0.85;
        roundRect(g, x0 + 1, y + 3, Math.max(4, x1 - x0 - 2), ROW - 6, 5);
        g.fill();
        g.globalAlpha = 1;
        if (sel) { g.strokeStyle = '#f5f7fb'; g.lineWidth = 2; roundRect(g, x0 + 1, y + 3, Math.max(4, x1 - x0 - 2), ROW - 6, 5); g.stroke(); }
        // Fades as ramps at the ends.
        if (it.fade > 0) {
            const fw = Math.min((x1 - x0) / 2, it.fade * this._scale());
            g.fillStyle = 'rgba(0,0,0,0.35)';
            g.beginPath(); g.moveTo(x0 + 1, y + 3); g.lineTo(x0 + 1 + fw, y + 3); g.lineTo(x0 + 1, y + ROW - 3); g.fill();
            g.beginPath(); g.moveTo(x1 - 1, y + 3); g.lineTo(x1 - 1 - fw, y + 3); g.lineTo(x1 - 1, y + ROW - 3); g.fill();
        }
        g.save();
        g.beginPath(); g.rect(x0 + 4, y, Math.max(0, x1 - x0 - 8), ROW); g.clip();
        g.fillStyle = '#ffffff';
        g.font = '12px sans-serif';
        g.fillText(src ? src.title : it.source, x0 + 8, y + 19);
        g.fillStyle = 'rgba(255,255,255,0.7)';
        g.font = '11px sans-serif';
        const vol = it.volume !== 1 ? ` · vol ${it.volume}` : '';
        g.fillText(`${(it.out - it.in).toFixed(1)}s${vol}`, x0 + 8, y + 35);
        g.restore();
    }
}

function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
}

module.exports = { TimelineWidget };
