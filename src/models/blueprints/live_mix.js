// Overloom Blueprints — live steps that combine: captions from live sound (a speech
// recognition model in the loop), words drawn onto a live picture, one picture laid over
// another, and two sounds mixed. Stream steps (fabric/streams.js), run in the page.

'use strict';

const { createMediaValue } = require('../../ir/types.js');
const { frameValue } = require('./live_video.js');

const textValue = (text) => createMediaValue('text', { text, live: true });
const textOf = (v) => (v == null ? '' : typeof v === 'string' ? v : v.payload && typeof v.payload.text === 'string' ? v.payload.text : '');

// ── Live Captions ────────────────────────────────────────────────────────────

/** The last `seconds` of a sound, as a ring of samples. */
class Ring {
    constructor(n) { this.buf = new Float32Array(n); this.at = 0; this.filled = 0; }
    push(s) {
        const n = this.buf.length;
        for (let i = s.length > n ? s.length - n : 0; i < s.length; i++) {
            this.buf[this.at] = s[i];
            this.at = (this.at + 1) % n;
        }
        this.filled = Math.min(n, this.filled + s.length);
    }
    last() {
        const n = this.buf.length, k = this.filled, out = new Float32Array(k);
        for (let i = 0; i < k; i++) out[i] = this.buf[(this.at - k + i + n) % n];
        return out;
    }
}

function rms(s) {
    let e = 0;
    for (let i = 0; i < s.length; i++) e += s[i] * s[i];
    return s.length ? Math.sqrt(e / s.length) : 0;
}

const loadAsync = (fn, ...args) => new Promise((resolve, reject) => {
    fn(...args, { onReady: resolve, onError: (m) => reject(new Error(String(m))) });
});

// A loaded model and its tokenizer, kept for the page's life: rewiring a live flow
// restarts it, and a restart must not load the model again.
const speechModels = new Map();
function speechModel(dir) {
    if (!speechModels.has(dir)) {
        const p = Promise.all([
            loadAsync(bro.stt.loadParakeet, dir),
            loadAsync(bro.stt.loadParakeetTokenizer, `${dir}/tokenizer.json`),
        ]);
        p.catch(() => speechModels.delete(dir));
        speechModels.set(dir, p);
    }
    return speechModels.get(dir);
}
// One decode at a time per model (bro.stt), across restarts.
const decoding = new Set();

const CAPTIONS_BLUEPRINT = {
    id: 'live.captions',
    version: '1',
    title: 'Live Captions',
    category: 'Live',
    kind: 'stream',
    modality: 'text',
    description: 'What is being said in live sound, as words, by a speech recognition model on the GPU.',
    inputs: [{ name: 'audio', label: 'Sound', modality: 'audio' }],
    outputs: [{ name: 'text', label: 'Words', modality: 'text', stream: true }],
    params: [
        { key: 'model', label: 'Speech Model', type: 'model', familyFilter: 'asr', default: 'parakeet/0.6b-v3' },
        { key: 'seconds', label: 'Hears the last (s)', type: 'range', min: 2, max: 15, step: 0.5, default: 6, hint: 'How much sound each caption is heard from.' },
        { key: 'every', label: 'Every (s)', type: 'range', min: 0.3, max: 3, step: 0.1, default: 0.8 },
        { key: 'quiet', label: 'Quiet below', type: 'range', min: 0, max: 0.05, step: 0.001, default: 0.004, hint: 'Sound softer than this is silence: the caption clears.' },
    ],
    async open({ params, modelPath }) {
        if (typeof bro === 'undefined' || !bro.stt || typeof bro.stt.loadParakeet !== 'function') {
            throw new Error('This machine has no speech recognition (bro.stt).');
        }
        const id = String(params.model || '');
        const dir = modelPath(id);
        if (!dir) throw new Error(`The speech model '${id}' is not installed on this machine: choose one in Live Captions' settings.`);
        const [model, tok] = await speechModel(dir);
        // lastIn: a wire holds its last value between chunks; only a new one is new sound.
        let ring = null, rate = 0, lastAt = 0, text = null, failed = null, closed = false, lastIn = null;
        return {
            tick({ inputs, params: p, now }) {
                if (failed) throw failed;
                const a = inputs.audio;
                const samples = a && a !== lastIn && a.payload && a.payload.samples;
                lastIn = a;
                if (samples && samples.length) {
                    const r = a.payload.sampleRate || 48000;
                    const want = Math.round(r * Number(p.seconds || 6));
                    if (!ring || rate !== r || ring.buf.length !== want) { ring = new Ring(want); rate = r; }
                    ring.push(samples);
                }
                let out = null;
                if (text !== null) { out = { text: textValue(text) }; text = null; }
                // Half a second heard, at least, before the first decode.
                if (!ring || ring.filled < rate / 2 || decoding.has(model) || now - lastAt < Number(p.every || 0.8) * 1000) return out;
                lastAt = now;
                const heard = ring.last();
                if (rms(heard.subarray(Math.max(0, heard.length - rate))) < Number(p.quiet ?? 0.004)) return out || { text: textValue('') };
                decoding.add(model);
                try {
                    bro.stt.transcribe(model, { samples: heard, sampleRate: rate }, {
                        onDone: (res, info) => {
                            decoding.delete(model);
                            if (closed) return;
                            if (info && info.error) { failed = new Error(`Live Captions: ${info.error}`); return; }
                            if (res && res.tokenIds) text = tok.decode(res.tokenIds).trim();
                        },
                    });
                } catch (err) { decoding.delete(model); failed = err; }
                return out;
            },
            close() { closed = true; },
        };
    },
};

// ── Words on a picture ───────────────────────────────────────────────────────

// Lay a picture `top` (a 1-D store, tw x th, straight alpha) over `base` at (ox, oy),
// scaled to ow x oh, with an opacity: nearest sampling, on the GPU.
const OVER_BK = `@kernel @grid(2)
fn k_over(g: grid<2>, base: read_store<u32, 2>, top: read_store<u32, 1>, dst: write_store<u32, 2>, tw: f32, th: f32, ox: f32, oy: f32, ow: f32, oh: f32, opacity: f32) {
    let x = g.x();
    let y = g.y();
    let p = base[x, y];
    let u = (x as f32 + 0.5 - ox) / ow;
    let v = (y as f32 + 0.5 - oy) / oh;
    if (u < 0.0 || v < 0.0 || u >= 1.0 || v >= 1.0) {
        dst[x, y] = p;
        return;
    }
    let sx = min(u * tw, tw - 1.0) as i32;
    let sy = min(v * th, th - 1.0) as i32;
    let q = top[sy * (tw as i32) + sx];
    let a = ((q >> 24u) & 255u) as f32 / 255.0 * opacity;
    let r = ((p & 255u) as f32) * (1.0 - a) + ((q & 255u) as f32) * a;
    let gg = (((p >> 8u) & 255u) as f32) * (1.0 - a) + (((q >> 8u) & 255u) as f32) * a;
    let b = (((p >> 16u) & 255u) as f32) * (1.0 - a) + (((q >> 16u) & 255u) as f32) * a;
    dst[x, y] = (r as u32) | ((gg as u32) << 8u) | ((b as u32) << 16u) | (255u << 24u);
}`;

/** A frame-sized output buffer, kept while the size holds. */
function outBuffer(gpu) {
    let buf = null, bytes = 0;
    return (w, h) => {
        if (bytes !== w * h * 4) { buf = gpu.createBuffer(w * h * 4); bytes = w * h * 4; }
        return buf;
    };
}

/** Words drawn into an RGBA strip `width` wide (a 2D canvas), straight alpha. */
function drawWords(text, width, fontPx, color, box) {
    const pad = Math.round(fontPx * 0.5);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = `600 ${fontPx}px sans-serif`;
    // Wrap to the width, two lines at most (a caption shows its newest words).
    const words = text.split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const w of words) {
        const next = line ? `${line} ${w}` : w;
        if (ctx.measureText(next).width > width - pad * 2 && line) { lines.push(line); line = w; } else line = next;
    }
    if (line) lines.push(line);
    const shown = lines.slice(-2);
    const lh = Math.round(fontPx * 1.3);
    const h = shown.length * lh + pad * 2;
    canvas.width = width;
    canvas.height = h;
    ctx.font = `600 ${fontPx}px sans-serif`;
    if (box) { ctx.fillStyle = 'rgba(0,0,0,0.62)'; ctx.fillRect(0, 0, width, h); }
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    shown.forEach((l, i) => ctx.fillText(l, width / 2, pad + i * lh));
    return { rgba: new Uint8Array(ctx.getImageData(0, 0, width, h).data.buffer), w: width, h };
}

const TEXT_ON_PICTURE_BLUEPRINT = {
    id: 'live.text_on_picture',
    version: '1',
    title: 'Words on Picture',
    category: 'Live',
    kind: 'stream',
    modality: 'image',
    description: 'Words drawn over a live picture: captions, a title, a label.',
    inputs: [
        { name: 'image', label: 'Picture', modality: 'image' },
        { name: 'text', label: 'Words', modality: 'text' },
    ],
    outputs: [{ name: 'image', label: 'Picture', modality: 'image', stream: true }],
    params: [
        { key: 'text', label: 'Words', type: 'text', default: '' },
        { key: 'place', label: 'Place', type: 'select', options: ['bottom', 'top', 'middle'], default: 'bottom' },
        { key: 'size', label: 'Size', type: 'range', min: 0.02, max: 0.12, step: 0.005, default: 0.045, hint: 'Letter height, as a share of the picture\'s height.' },
        { key: 'color', label: 'Colour', type: 'select', options: ['white', 'yellow', 'cyan', 'black'], default: 'white' },
        { key: 'box', label: 'Dark box behind', type: 'boolean', default: true },
    ],
    open({ gpu }) {
        if (!gpu) throw new Error('Words on Picture needs the GPU (bro.kernel).');
        if (typeof document === 'undefined') throw new Error('Words on Picture draws in the page.');
        const k = gpu.compile(OVER_BK, { file: 'overloom_over.bk' }).kernel('k_over');
        const out = outBuffer(gpu);
        let strip = null, stripKey = '', stripBuf = null, stripBytes = 0;
        return {
            tick({ inputs, params, changed }) {
                const v = inputs.image;
                if (!changed || !v || !v.payload || !v.payload.gpu) return null;
                const w = v.width, h = v.height;
                const text = (inputs.text !== undefined ? textOf(inputs.text) : String(params.text || '')).trim();
                const dst = out(w, h);
                const fontPx = Math.max(10, Math.round(h * Number(params.size || 0.045)));
                const key = `${text}|${w}|${fontPx}|${params.color}|${params.box !== false}`;
                if (key !== stripKey) {
                    stripKey = key;
                    strip = text ? drawWords(text, Math.round(w * 0.9), fontPx, params.color || 'white', params.box !== false) : null;
                    if (strip) {
                        const bytes = strip.w * strip.h * 4;
                        if (stripBytes !== bytes) { stripBuf = gpu.createBuffer(bytes); stripBytes = bytes; }
                        stripBuf.write(strip.rgba);
                    }
                }
                if (!strip) return { image: v };
                const ox = (w - strip.w) / 2;
                const margin = Math.round(h * 0.05);
                const oy = params.place === 'top' ? margin : params.place === 'middle' ? (h - strip.h) / 2 : h - strip.h - margin;
                k.dispatch([w, h], v.payload.gpu, stripBuf, dst, strip.w, strip.h, ox, oy, strip.w, strip.h, 1);
                return { image: frameValue(dst, w, h) };
            },
        };
    },
};

// ── One picture over another ─────────────────────────────────────────────────

const LAYER_BLUEPRINT = {
    id: 'live.layer',
    version: '1',
    title: 'Picture in Picture',
    category: 'Live',
    kind: 'stream',
    modality: 'image',
    description: 'One live picture laid over another: a camera in the corner of a screen, two sources side by side.',
    inputs: [
        { name: 'base', label: 'Under', modality: 'image' },
        { name: 'top', label: 'Over', modality: 'image' },
    ],
    outputs: [{ name: 'image', label: 'Picture', modality: 'image', stream: true }],
    params: [
        { key: 'size', label: 'Size', type: 'range', min: 0.1, max: 1, step: 0.01, default: 0.3, hint: 'The top picture\'s width, as a share of the one under it.' },
        { key: 'x', label: 'Across', type: 'range', min: 0, max: 1, step: 0.01, default: 0.96 },
        { key: 'y', label: 'Down', type: 'range', min: 0, max: 1, step: 0.01, default: 0.06, hint: 'Top right by default, clear of captions at the bottom.' },
        { key: 'opacity', label: 'Opacity', type: 'range', min: 0, max: 1, step: 0.01, default: 1 },
    ],
    open({ gpu }) {
        if (!gpu) throw new Error('Picture in Picture needs the GPU (bro.kernel).');
        const k = gpu.compile(OVER_BK, { file: 'overloom_over.bk' }).kernel('k_over');
        const out = outBuffer(gpu);
        return {
            tick({ inputs, params, changed }) {
                const b = inputs.base, t = inputs.top;
                if (!changed || !b || !b.payload || !b.payload.gpu) return null;
                if (!t || !t.payload || !t.payload.gpu) return { image: b };
                const w = b.width, h = b.height;
                const ow = Math.max(1, Math.round(w * Number(params.size ?? 0.3)));
                const oh = Math.max(1, Math.round(ow * t.height / t.width));
                // x, y place the top picture's own point at that share: 0 its left/top edge, 1 its right/bottom.
                const ox = (w - ow) * Number(params.x ?? 0.96);
                const oy = (h - oh) * Number(params.y ?? 0.06);
                const dst = out(w, h);
                k.dispatch([w, h], b.payload.gpu, t.payload.gpu, dst, t.width, t.height, ox, oy, ow, oh, Number(params.opacity ?? 1));
                return { image: frameValue(dst, w, h) };
            },
        };
    },
};

// ── Two sounds mixed ─────────────────────────────────────────────────────────

const MIX_RATE = 48000;

/** Chunks at one rate to another, linearly, carrying the position across chunks. */
class Resampler {
    constructor(to) { this.to = to; this.pos = 0; this.prev = 0; }
    run(s, from) {
        if (from === this.to) return s;
        const step = from / this.to;
        // Positions are in input samples; -1 is the previous chunk's last sample.
        const n = Math.max(0, Math.floor((s.length - this.pos) / step));
        const out = new Float32Array(n);
        let p = this.pos;
        for (let i = 0; i < n; i++, p += step) {
            const j = Math.floor(p), f = p - j;
            const x0 = j < 0 ? this.prev : s[j];
            const x1 = j + 1 < s.length ? s[j + 1] : s[s.length - 1];
            out[i] = x0 + (x1 - x0) * f;
        }
        this.pos = p - s.length;
        this.prev = s[s.length - 1];
        return out;
    }
}

const MIX_SOUND_BLUEPRINT = {
    id: 'live.mix_sound',
    version: '1',
    title: 'Mix Sound',
    category: 'Live',
    kind: 'stream',
    modality: 'audio',
    description: 'Two live sounds as one: a voice over what the computer plays, two microphones.',
    inputs: [
        { name: 'a', label: 'Sound A', modality: 'audio' },
        { name: 'b', label: 'Sound B', modality: 'audio' },
    ],
    outputs: [{ name: 'audio', label: 'Sound', modality: 'audio', stream: true }],
    params: [
        { key: 'gainA', label: 'A level', type: 'range', min: 0, max: 2, step: 0.01, default: 1 },
        { key: 'gainB', label: 'B level', type: 'range', min: 0, max: 2, step: 0.01, default: 1 },
    ],
    open() {
        // Each side's samples wait until the other's catch up, so the two stay in time;
        // a side that has sent nothing for 100 ms is silence. Both are brought to 48 kHz.
        const q = { a: [], b: [] };
        const rs = { a: new Resampler(MIX_RATE), b: new Resampler(MIX_RATE) };
        const len = (k) => q[k].reduce((n, s) => n + s.length, 0);
        const take = (k, n) => {
            const out = new Float32Array(n);
            let at = 0;
            while (at < n && q[k].length) {
                const s = q[k][0];
                const m = Math.min(n - at, s.length);
                out.set(s.subarray(0, m), at);
                at += m;
                if (m === s.length) q[k].shift(); else q[k][0] = s.subarray(m);
            }
            return out;
        };
        const rate = MIX_RATE;
        const seen = { a: 0, b: 0 };
        return {
            tick({ inputs, params, now }) {
                for (const k of ['a', 'b']) {
                    const v = inputs[k];
                    const s = v && v.payload && v.payload.samples;
                    if (s && s.length && v !== seen[k + 'v']) {
                        q[k].push(rs[k].run(s, v.payload.sampleRate || MIX_RATE));
                        seen[k] = now;
                        seen[k + 'v'] = v;
                    }
                }
                const la = len('a'), lb = len('b');
                const liveA = now - seen.a < 100, liveB = now - seen.b < 100;
                const n = liveA && liveB ? Math.min(la, lb) : Math.max(liveA ? la : 0, liveB ? lb : 0);
                if (!n) return null;
                const a = take('a', Math.min(n, la)), b = take('b', Math.min(n, lb));
                const ga = Number(params.gainA ?? 1), gb = Number(params.gainB ?? 1);
                const mix = new Float32Array(n);
                for (let i = 0; i < n; i++) mix[i] = (i < a.length ? a[i] * ga : 0) + (i < b.length ? b[i] * gb : 0);
                return { audio: createMediaValue('audio', { samples: mix, sampleRate: rate, live: true }, { sampleRate: rate, channels: 1, durationSec: n / rate }) };
            },
        };
    },
};

module.exports = { CAPTIONS_BLUEPRINT, TEXT_ON_PICTURE_BLUEPRINT, LAYER_BLUEPRINT, MIX_SOUND_BLUEPRINT, textOf, OVER_BK, outBuffer };
