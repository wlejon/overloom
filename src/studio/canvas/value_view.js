// Overloom canvas — a value, shown where it is made: a picture, a sound (its waveform,
// played from a click), text, a number, a list of them, a voice, an event's count. Each
// view is built once per value and updated in place while it streams.

'use strict';

const { drawRgbaTo2DCanvas } = require('../gpu_viewport.js');

let player = null;
function audioPlayer() {
    if (!player) {
        const { StudioAudioPlayer } = require('../audio_player.js');
        player = new StudioAudioPlayer();
    }
    return player;
}

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

/** The picture's RGBA bytes, from bytes or a tensor. */
function rgbaOf(v) {
    const p = v.payload || {};
    const w = v.width || p.width, h = v.height || p.height;
    if (p.rgba instanceof Uint8Array || p.rgba instanceof Uint8ClampedArray) return { rgba: p.rgba, width: w, height: h };
    if (p.tensor && !p.tensor.disposed && typeof p.tensor.download === 'function' && w && h) {
        const f = p.tensor.download();
        const rgba = new Uint8Array(w * h * 4);
        for (let i = 0; i < rgba.length && i < f.length; i++) rgba[i] = Math.max(0, Math.min(255, Math.round(f[i] * 255)));
        return { rgba, width: w, height: h };
    }
    return null;
}

const strips = new Map(); // path -> thumbnail strip (or null), read once
function clipStrip(file) {
    if (!file || typeof bro === 'undefined' || !bro.media || typeof bro.media.thumbnails !== 'function') return null;
    if (!strips.has(file)) {
        let s = null;
        try { s = bro.media.thumbnails(file, { count: 5, height: 54 }); } catch (_) { s = null; }
        if (s && s.data && s.count > 0) {
            // The frames come one after another, each width × height: laid side by side.
            const { width: w, height: h, count: n } = s;
            const per = w * h * 4;
            const frames = Math.min(n, Math.floor(s.data.length / per));
            const out = new Uint8ClampedArray(w * frames * h * 4);
            for (let f = 0; f < frames; f++) {
                for (let y = 0; y < h; y++) {
                    out.set(s.data.subarray(f * per + y * w * 4, f * per + (y + 1) * w * 4), (y * w * frames + f * w) * 4);
                }
            }
            strips.set(file, frames ? { data: out, width: w * frames, height: h } : null);
        } else strips.set(file, null);
    }
    return strips.get(file);
}

function pictureView(v) {
    const wrap = el('div', 'val val-image');
    const c = el('canvas');
    wrap.appendChild(c);
    const meta = el('div', 'val-meta');
    wrap.appendChild(meta);
    const p = v.payload || {};
    // A live frame stays on the GPU: shown through a 'kernel' canvas, nothing read back.
    if (p.gpu) {
        const w = v.width || p.width, h = v.height || p.height;
        c.width = w; c.height = h;
        const ctx = typeof c.getContext === 'function' ? c.getContext('kernel') : null;
        meta.textContent = `${w} × ${h} live`;
        const show = (frame) => {
            const fp = frame.payload || {};
            if (!fp.gpu || (frame.width || fp.width) !== w || (frame.height || fp.height) !== h) return false;
            if (ctx) { try { ctx.present(fp.gpu, { format: 'rgba8' }); } catch (_) { return false; } }
            return true;
        };
        show(v);
        wrap.__update = show;
        return wrap;
    }
    const pic = rgbaOf(v);
    if (pic) {
        drawRgbaTo2DCanvas(c, pic.rgba, pic.width, pic.height);
        meta.textContent = `${pic.width} × ${pic.height}`;
    }
    return wrap;
}

function peaksOf(samples, bins) {
    const out = new Float32Array(bins);
    const step = Math.max(1, Math.floor(samples.length / bins));
    for (let b = 0; b < bins; b++) {
        let m = 0;
        for (let i = b * step, e = Math.min(samples.length, i + step); i < e; i++) { const a = Math.abs(samples[i]); if (a > m) m = a; }
        out[b] = m;
    }
    return out;
}

function drawWave(c, samples, at = -1) {
    const w = c.width = 280, h = c.height = 56;
    const g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    const pk = peaksOf(samples, w);
    g.fillStyle = '#34d399';
    for (let x = 0; x < w; x++) { const a = Math.min(1, pk[x]) * (h / 2 - 2); g.fillRect(x, h / 2 - a, 1, Math.max(1, a * 2)); }
    if (at >= 0) { g.fillStyle = '#f8fafc'; g.fillRect(Math.round(at * w), 0, 2, h); }
}

function soundView(v) {
    const p = v.payload || {};
    const wrap = el('div', 'val val-sound');
    const play = el('button', 'val-play', '▶');
    const c = el('canvas');
    const meta = el('div', 'val-meta');
    wrap.append(play, c, meta);
    const rate = p.sampleRate || v.sampleRate || 48000;
    const samples = p.samples || new Float32Array(0);
    if (p.live) {
        meta.textContent = `live · ${(rate / 1000).toFixed(1)} kHz`;
        play.remove();
    } else {
        meta.textContent = `${(samples.length / rate).toFixed(1)} s${p.tag ? ` · ${p.tag}` : ''}`;
    }
    drawWave(c, samples);
    let timer = null;
    play.addEventListener('click', (e) => {
        e.stopPropagation();
        const pl = audioPlayer();
        if (pl.isPlaying() && pl.__value === v) { pl.stop(); play.textContent = '▶'; return; }
        pl.stop();
        pl.__value = v;
        const stereo = Array.isArray(p.channels) && p.channels.length > 1;
        pl.play(stereo ? p.channels[0] : samples, rate, null, 0, stereo ? p.channels[1] : null);
        play.textContent = '■';
        clearInterval(timer);
        timer = setInterval(() => {
            if (!pl.isPlaying() || pl.__value !== v) { clearInterval(timer); play.textContent = '▶'; drawWave(c, samples); return; }
            drawWave(c, samples, pl.positionSec() / Math.max(1e-3, samples.length / rate));
        }, 100);
    });
    // A live sound's next chunk is drawn in place; a whole new sound gets a view of its own.
    if (p.live) {
        wrap.__update = (nv) => {
            if (!nv.payload || !nv.payload.live) return false;
            drawWave(c, nv.payload.samples || new Float32Array(0));
            return true;
        };
    }
    return wrap;
}

function textView(v) {
    const p = v.payload;
    const t = typeof p === 'string' ? p : String((p && (p.text ?? p.value)) ?? '');
    const wrap = el('div', 'val val-text');
    wrap.textContent = t;
    wrap.title = t;
    wrap.__update = (nv) => { const q = nv.payload; wrap.textContent = typeof q === 'string' ? q : String((q && (q.text ?? q.value)) ?? ''); };
    return wrap;
}

function numberView(v) {
    const p = v.payload;
    const n = typeof p === 'number' ? p : Number(p && p.value);
    const wrap = el('div', 'val val-number', Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '—');
    wrap.__update = (nv) => { const q = nv.payload; const m = typeof q === 'number' ? q : Number(q && q.value); wrap.textContent = Number.isFinite(m) ? String(Math.round(m * 1000) / 1000) : '—'; };
    return wrap;
}

// What an item is, in a few words: the line it says, its tag, its words.
function itemWords(it) {
    const p = (it && it.payload) || {};
    return String(p.script || p.tag || p.label || (typeof p.text === 'string' ? p.text : '') || '').replace(/\s+/g, ' ');
}

/**
 * A list; with opts.retake(key) (the step ran once per item), each item is a row of its
 * own with its words and a Retake that makes that item alone again, and opts.takeOf(key)
 * says which take it is on.
 */
function listView(v, opts = {}) {
    const items = (v.payload && v.payload.items) || [];
    const keys = (v.payload && v.payload.keys) || items.map((_, i) => String(i));
    const wrap = el('div', 'val val-list');
    const head = el('div', 'val-meta', `${items.length} item${items.length === 1 ? '' : 's'}`);
    wrap.appendChild(head);
    if (!opts.retake) {
        const row = el('div', 'val-list-items');
        for (const it of items.slice(0, 12)) row.appendChild(valueView(it, { small: true }));
        wrap.appendChild(row);
        return wrap;
    }
    const rows = el('div', 'val-list-rows');
    items.forEach((it, i) => {
        const r = el('div', 'val-list-row');
        r.dataset.key = keys[i];
        const words = itemWords(it);
        if (words) r.appendChild(el('div', 'val-list-words', words.length > 80 ? `${words.slice(0, 80)}…` : words));
        const line = el('div', 'val-list-line');
        line.appendChild(valueView(it, { small: true }));
        const take = opts.takeOf ? opts.takeOf(keys[i]) : 0;
        const again = el('button', 'btn btn-sm val-retake', take ? `Retake · ${take + 1}` : 'Retake');
        again.title = 'Make this one again with a new seed; the others stay';
        again.addEventListener('mousedown', (e) => e.stopPropagation());
        again.addEventListener('click', (e) => { e.stopPropagation(); opts.retake(keys[i]); });
        line.appendChild(again);
        r.appendChild(line);
        rows.appendChild(r);
    });
    wrap.appendChild(rows);
    return wrap;
}

function vectorView(v) {
    const p = v.payload || {};
    const vals = Array.isArray(p.values) ? p.values : (p.values ? Array.from(p.values) : []);
    const wrap = el('div', 'val val-vector');
    const c = el('canvas');
    c.width = 140; c.height = 18;
    const g = c.getContext('2d');
    const n = Math.min(vals.length, 140);
    let m = 1e-6;
    for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(vals[i]));
    for (let i = 0; i < n; i++) { const a = vals[i] / m; g.fillStyle = a >= 0 ? '#c084fc' : '#64748b'; g.fillRect(i, 9 - Math.max(0, a) * 9, 1, Math.abs(a) * 9 + 1); }
    wrap.append(c, el('div', 'val-meta', `${v.space && v.space !== '*' ? v.space : 'vector'} · ${vals.length}`));
    return wrap;
}

function eventView(v) {
    const n = (v.payload && v.payload.count) || 0;
    const wrap = el('div', 'val val-number', `${n}×`);
    wrap.__update = (nv) => { wrap.textContent = `${(nv.payload && nv.payload.count) || 0}×`; };
    return wrap;
}

/** A view of value `v`; `.__update(next)` refreshes it in place where the kind allows. */
function valueView(v, opts = {}) {
    if (!v) return el('div', 'val val-empty', '');
    let view;
    switch (v.modality) {
    case 'image': case 'mask': view = pictureView(v); break;
    case 'audio': view = soundView(v); break;
    case 'text': view = textView(v); break;
    case 'number': view = numberView(v); break;
    case 'list': view = listView(v, opts); break;
    case 'vector': view = vectorView(v); break;
    case 'event': view = eventView(v); break;
    case 'timeline': {
        const p = v.payload || {};
        const items = (p.tracks || []).reduce((n, t) => n + (t.items || []).length, 0);
        view = el('div', 'val val-meta', `${(p.duration || 0).toFixed(1)} s · ${(p.tracks || []).length} track${(p.tracks || []).length === 1 ? '' : 's'} · ${items} item${items === 1 ? '' : 's'} · ${p.width}×${p.height}`);
        break;
    }
    case 'clip': {
        const p = v.payload || {};
        const name = String(p.path || p.name || '').split(/[\\/]/).pop();
        const secs = p.duration || v.durationSec;
        view = el('div', 'val val-image');
        // A strip of frames across it, so a clip is seen for what it is.
        const strip = clipStrip(p.path);
        if (strip) { const c = el('canvas'); drawRgbaTo2DCanvas(c, strip.data, strip.width, strip.height); view.appendChild(c); }
        view.appendChild(el('div', 'val-meta', `${name || 'clip'}${secs ? ` · ${Number(secs).toFixed(1)} s` : ''}${v.width ? ` · ${v.width}×${v.height}` : ''}`));
        break;
    }
    default: view = el('div', 'val val-text', v.modality || 'value');
    }
    if (opts.small) view.classList.add('small');
    return view;
}

module.exports = { valueView, rgbaOf, audioPlayer };
