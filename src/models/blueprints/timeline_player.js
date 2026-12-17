// Overloom Blueprints — a timeline played and rendered. Play Timeline is a stream source:
// on the stream's clock it lays each video track's picture at that time over the ones
// under it on the GPU (fitted to the frame, faded at an item's ends) and hands on the
// sound mixed for that span, so every live step after it is an effect on the edit.
// Render Video writes what reaches it to a WebM file, frame by frame, when the flow is
// rendered (the stream on its own clock, every frame, as fast as the steps go).

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const { frameValue } = require('./live_video.js');
const { OVER_BK } = require('./live_mix.js');

const RATE = 48000;

const CLEAR_BK = `@kernel @grid(1)
fn k_clear(g: grid<1>, dst: write_store<u32, 1>) {
    dst[g.x()] = 255u << 24u;
}`;

// ── Sound: the whole edit mixed once, at 48 kHz mono ─────────────────────────

const decoded = new Map(); // path -> { samples (mono), sampleRate } | null

function fileSound(file) {
    if (decoded.has(file)) return decoded.get(file);
    let s = null;
    try {
        const pcm = bro.media.decodeAudio(file);
        if (pcm && pcm.samples && pcm.samples.length) {
            const ch = pcm.channels || 1, n = Math.floor(pcm.samples.length / ch);
            const mono = new Float32Array(n);
            for (let i = 0; i < n; i++) {
                let v = 0;
                for (let c = 0; c < ch; c++) v += pcm.samples[i * ch + c];
                mono[i] = v / ch;
            }
            s = { samples: mono, sampleRate: pcm.sampleRate };
        }
    } catch (_) { s = null; }
    decoded.set(file, s);
    return s;
}

function soundOf(src) {
    const v = src.value, p = v && v.payload;
    if (!p) return null;
    if (src.kind === 'audio' && p.samples) return { samples: p.samples, sampleRate: p.sampleRate || RATE };
    if (src.kind === 'video' && p.path && typeof bro !== 'undefined' && bro.media && bro.media.decodeAudio) return fileSound(p.path);
    return null;
}

/** How much of an item shows at timeline time t: 0 outside it, ramps over `fade` at its ends. */
function presence(it, t) {
    const len = it.out - it.in;
    const u = t - it.at;
    if (u < 0 || u >= len) return 0;
    if (!(it.fade > 0)) return 1;
    return Math.max(0, Math.min(1, u / it.fade, (len - u) / it.fade));
}

function mixSound(tl) {
    const n = Math.max(1, Math.ceil(tl.duration * RATE));
    const out = new Float32Array(n);
    let any = false;
    for (const track of tl.tracks) {
        for (const it of track.items) {
            const src = tl.sources[it.source];
            const snd = src && soundOf(src);
            if (!snd) continue;
            any = true;
            const step = snd.sampleRate / RATE;
            const a = Math.round(it.at * RATE), len = Math.round((it.out - it.in) * RATE);
            const start = it.in * snd.sampleRate;
            for (let i = 0; i < len && a + i < n; i++) {
                const p = start + i * step, j = Math.floor(p);
                if (j + 1 >= snd.samples.length) break;
                const f = p - j;
                const v = snd.samples[j] * (1 - f) + snd.samples[j + 1] * f;
                out[a + i] += v * it.volume * presence(it, it.at + i / RATE);
            }
        }
    }
    return any ? out : null;
}

// ── Pictures: one layer per item showing, fitted into the frame ──────────────

/** Fit w x h inside W x H, centred. */
function fitInto(w, h, W, H) {
    const s = Math.min(W / w, H / h);
    const ow = Math.max(1, Math.round(w * s)), oh = Math.max(1, Math.round(h * s));
    return { ow, oh, ox: (W - ow) / 2, oy: (H - oh) / 2 };
}

function hostRgba(value) {
    const p = value.payload, w = value.width || p.width, h = value.height || p.height;
    if (p.rgba instanceof Uint8Array) return { rgba: p.rgba, width: w, height: h };
    if (p.tensor && !p.tensor.disposed) {
        const f = p.tensor.download();
        const rgba = new Uint8Array(w * h * 4);
        for (let i = 0; i < rgba.length && i < f.length; i++) rgba[i] = Math.max(0, Math.min(255, Math.round(f[i] * 255)));
        return { rgba, width: w, height: h };
    }
    if (p.gpu) {
        const rgba = new Uint8Array(w * h * 4);
        p.gpu.read(rgba);
        return { rgba, width: w, height: h };
    }
    return null;
}

/** One item's pictures, on the GPU at the size it is shown: keeps its reader and last frame. */
class Layer {
    constructor(gpu, src, W, H) {
        this.gpu = gpu; this.src = src; this.W = W; this.H = H;
        this.buf = null; this.bytes = 0; this.shownKey = null;
        this.reader = null; this.into = null;
    }
    _upload(rgba, w, h) {
        if (this.bytes !== w * h * 4) { this.buf = this.gpu.createBuffer(w * h * 4); this.bytes = w * h * 4; }
        this.buf.write(rgba.subarray(0, w * h * 4));
        this.w = w; this.h = h;
    }
    /** The picture at source time st, uploaded; false when it has none. */
    at(st) {
        const v = this.src.value, p = v.payload;
        if (this.src.kind === 'video' && p.path) {
            if (!this.reader) {
                this.reader = bro.media.openVideo(p.path);
                const f = fitInto(this.reader.width, this.reader.height, this.W, this.H);
                this.fw = f.ow; this.fh = f.oh;
                this.into = new Uint8Array(this.fw * this.fh * 4);
            }
            const fr = this.reader.frameAt(st, { width: this.fw, height: this.fh, into: this.into });
            if (!fr) return Boolean(this.buf);
            if (this.shownKey !== fr.time) { this._upload(this.into, fr.width, fr.height); this.shownKey = fr.time; }
            return true;
        }
        if (this.src.kind === 'video' && Array.isArray(p.frames) && p.frames.length) {
            const fps = p.fps || v.fps || 12;
            const k = Math.max(0, Math.min(p.frames.length - 1, Math.floor(st * fps)));
            if (this.shownKey !== k) { const f = p.frames[k]; this._upload(f.rgba, f.width, f.height); this.shownKey = k; }
            return true;
        }
        if (this.src.kind === 'image') {
            if (this.shownKey !== 'still') {
                const r = hostRgba(v);
                if (!r) return false;
                this._upload(r.rgba, r.width, r.height);
                this.shownKey = 'still';
            }
            return true;
        }
        return false;
    }
}

function timelineOf(value) {
    return value && value.modality === 'timeline' && value.payload && Array.isArray(value.payload.tracks) ? value.payload : null;
}

const PLAY_TIMELINE_BLUEPRINT = {
    id: 'video.play_timeline',
    version: '1',
    title: 'Play Timeline',
    category: 'Video',
    kind: 'stream',
    modality: 'image',
    description: 'A timeline played: its pictures and sound, live, for effects after it, a look on the Stage, or a render.',
    inputs: [{ name: 'timeline', label: 'Timeline', modality: 'timeline' }],
    outputs: [
        { name: 'image', label: 'Picture', modality: 'image', stream: true },
        { name: 'audio', label: 'Sound', modality: 'audio', stream: true },
    ],
    params: [
        { key: 'loop', label: 'Loop while live', type: 'boolean', default: true, hint: 'Start again at the end (a render always plays once).' },
    ],
    open({ gpu, inputs }) {
        if (!gpu) throw new Error('Play Timeline needs the GPU (bro.kernel).');
        const over = gpu.compile(OVER_BK, { file: 'overloom_over.bk' }).kernel('k_over');
        const clear = gpu.compile(CLEAR_BK, { file: 'overloom_clear.bk' }).kernel('k_clear');
        let tlValue = null, tl = null, layers = new Map(), sound = null;
        let bufs = null, bytes = 0, lastT = null;
        const load = (value) => {
            if (value === tlValue) return;
            tlValue = value;
            tl = timelineOf(value);
            layers = new Map();
            sound = tl ? mixSound(tl) : null;
            lastT = null;
        };
        load(inputs && inputs.timeline);
        const handle = {
            get length() { return tl ? tl.duration : 0; },
            tick({ inputs: ins, params, time, rendering }) {
                load(ins.timeline);
                if (!tl || !(tl.duration > 0)) return null;
                const W = tl.width, H = tl.height;
                const t = rendering ? time : (params.loop === false ? Math.min(time, tl.duration - 1e-6) : time % tl.duration);
                if (bytes !== W * H * 4) { bufs = [gpu.createBuffer(W * H * 4), gpu.createBuffer(W * H * 4)]; bytes = W * H * 4; }
                let cur = 0;
                clear.dispatch([W * H], bufs[cur]);
                for (const track of tl.tracks) {
                    if (track.kind !== 'video') continue;
                    for (const it of track.items) {
                        const a = presence(it, t);
                        if (a <= 0) continue;
                        const src = tl.sources[it.source];
                        if (!src || src.kind === 'audio') continue;
                        let layer = layers.get(it.id);
                        if (!layer) { layer = new Layer(gpu, src, W, H); layers.set(it.id, layer); }
                        if (!layer.at(it.in + (t - it.at))) continue;
                        const f = fitInto(layer.w, layer.h, W, H);
                        over.dispatch([W, H], bufs[cur], layer.buf, bufs[1 - cur], layer.w, layer.h, f.ox, f.oy, f.ow, f.oh, a);
                        cur = 1 - cur;
                    }
                }
                const out = { image: frameValue(bufs[cur], W, H) };
                // The sound since the last tick (from the start of the edit after a jump back).
                if (sound) {
                    const from = lastT === null || t < lastT ? Math.round(t * RATE) : Math.round(lastT * RATE);
                    const to = Math.min(sound.length, Math.round(t * RATE));
                    if (to > from) out.audio = createMediaValue('audio', { samples: sound.subarray(from, to), sampleRate: RATE, live: true }, { sampleRate: RATE, channels: 1 });
                }
                lastT = t;
                return out;
            },
            close() { layers = new Map(); },
        };
        return handle;
    },
};

// ── Render Video ─────────────────────────────────────────────────────────────

function defaultRenderPath() {
    const base = (typeof bro !== 'undefined' && bro.app && bro.app.dataDir)
        ? path.join(bro.app.dataDir, 'exports') : path.join(os.tmpdir(), 'overloom-exports');
    fs.mkdirSync(base, { recursive: true });
    const d = new Date();
    const stamp = [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join('');
    return path.join(base, `edit-${stamp}.webm`);
}

const RENDER_VIDEO_BLUEPRINT = {
    id: 'video.render',
    version: '1',
    title: 'Render Video',
    category: 'Video',
    kind: 'stream',
    modality: 'image',
    description: 'Writes the picture and sound reaching it to a video file when you press Render. While live it shows what it would write.',
    inputs: [
        { name: 'image', label: 'Picture', modality: 'image', stream: true },
        { name: 'audio', label: 'Sound', modality: 'audio', stream: true },
    ],
    outputs: [{ name: 'image', label: 'Picture', modality: 'image', stream: true }],
    params: [
        { key: 'render', label: 'Render', type: 'action', hint: 'Plays the flow once on its own clock, every frame, and writes the file.' },
        { key: 'path', label: 'File', type: 'text', default: '', hint: 'Where the .webm goes (empty: Overloom\'s exports folder).' },
        { key: 'fps', label: 'Frames a second', type: 'select', options: ['24', '25', '30', '60'], default: '30' },
        { key: 'quality', label: 'Quality', type: 'select', options: ['good', 'best', 'realtime'], default: 'good' },
    ],
    actions: { render: 'render' },
    open({ render, params }) {
        if (!render) {
            return { tick({ inputs, changed }) { return changed && inputs.image ? { image: inputs.image } : null; } };
        }
        const file = String(params.path || '').trim() || defaultRenderPath();
        let enc = null, px = null, lastPic = null, lastSound = null, frames = 0, samples = 0;
        const quality = params.quality || 'good';
        return {
            file,
            tick({ inputs }) {
                const pic = inputs.image;
                if (pic && pic.payload && pic.payload.gpu) {
                    if (!enc) {
                        enc = new VideoEncoder({ path: file, width: pic.width, height: pic.height, fps: render.fps, quality, audioSampleRate: RATE, audioChannels: 1 });
                        px = new Uint8Array(pic.width * pic.height * 4);
                    }
                    if (pic !== lastPic && pic.width * pic.height * 4 === px.length) { pic.payload.gpu.read(px); lastPic = pic; }
                }
                if (!enc) return null;
                enc.addFrameRGBA(px);
                frames++;
                const snd = inputs.audio;
                if (snd && snd !== lastSound && snd.payload && snd.payload.samples) {
                    lastSound = snd;
                    const s = snd.payload.samples;
                    enc.addAudioFramesPCM(s instanceof Float32Array ? s : Float32Array.from(s));
                    samples += s.length;
                }
                return lastPic ? { image: lastPic } : null;
            },
            async finish() {
                if (!enc) throw new Error('Render Video got no picture: wire a picture into it.');
                // Sound to the end of the last frame (silence where the flow had none).
                const want = Math.round(frames / render.fps * RATE);
                if (want > samples) enc.addAudioFramesPCM(new Float32Array(want - samples));
                enc.finish();
                if (enc.lastError) throw new Error(`Render Video: ${enc.lastError}`);
                this.written = { path: file, frames, seconds: frames / render.fps };
            },
            close() {},
        };
    },
};

module.exports = { PLAY_TIMELINE_BLUEPRINT, RENDER_VIDEO_BLUEPRINT, mixSound, presence, fitInto };
