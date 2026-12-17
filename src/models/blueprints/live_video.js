// Overloom Blueprints — live pictures: a camera, the screen and an app's window as streams of frames, and
// a look that works on each frame on the GPU. A frame is an image value whose payload
// holds `gpu`, an RGBA8 KernelBuffer (one u32 a pixel, r | g << 8 | b << 16 | a << 24),
// so from the upload a source makes to the Stage's present, it stays on the GPU.

'use strict';

const { createMediaValue } = require('../../ir/types.js');

function frameValue(buf, width, height) {
    return createMediaValue('image', { gpu: buf, format: 'rgba8', width, height, live: true }, { width, height });
}

function needGpu(gpu, what) {
    if (!gpu) throw new Error(`${what} needs the GPU (bro.kernel).`);
}

// Fit the picture into a size, sampling the nearest source pixel: the screen at a size
// the flow can work at, on the GPU. A 2-D store is shaped like the grid (the output's
// size), so the source, another size, is read as rows by hand.
const FIT_BK = `@kernel @grid(2)
fn k_fit(g: grid<2>, src: read_store<u32, 1>, dst: write_store<u32, 2>, sw: f32, sh: f32, dw: f32, dh: f32) {
    let x = g.x();
    let y = g.y();
    let sx = min((x as f32 + 0.5) * sw / dw, sw - 1.0) as i32;
    let sy = min((y as f32 + 0.5) * sh / dh, sh - 1.0) as i32;
    dst[x, y] = src[sy * (sw as i32) + sx] | (255u << 24u);
}`;

/** A source's frames: RGBA8 bytes uploaded once, fitted on the GPU to at most `maxSide`. */
class FrameUploader {
    constructor(gpu) {
        this.gpu = gpu;
        this.raw = null; this.rawBytes = 0;
        this.out = null; this.outBytes = 0;
        this.fit = gpu.compile(FIT_BK, { file: 'overloom_fit.bk' }).kernel('k_fit');
    }
    frame(rgba, w, h, maxSide) {
        const bytes = w * h * 4;
        if (this.rawBytes !== bytes) { this.raw = this.gpu.createBuffer(bytes); this.rawBytes = bytes; }
        this.raw.write(rgba.subarray(0, bytes));
        const s = Math.min(1, maxSide / Math.max(w, h));
        if (s >= 1) return frameValue(this.raw, w, h);
        const dw = Math.max(1, Math.round(w * s)), dh = Math.max(1, Math.round(h * s));
        if (this.outBytes !== dw * dh * 4) { this.out = this.gpu.createBuffer(dw * dh * 4); this.outBytes = dw * dh * 4; }
        this.fit.dispatch([dw, dh], this.raw, this.out, w, h, dw, dh);
        return frameValue(this.out, dw, dh);
    }
}

const SIZES = ['640', '960', '1280', '1920'];

const CAMERA_BLUEPRINT = {
    id: 'live.camera',
    version: '1',
    title: 'Camera',
    category: 'Live',
    kind: 'stream',
    modality: 'image',
    description: 'A camera, live.',
    inputs: [],
    outputs: [{ name: 'image', label: 'Picture', modality: 'image', stream: true }],
    params: [
        {
            key: 'device', label: 'Camera', type: 'select', default: 'default', options: ['default'],
            liveOptions: () => {
                try { return ['default'].concat(bro.camera.devices().map((d) => d.name)); } catch (_) { return ['default']; }
            },
        },
        { key: 'size', label: 'Size', type: 'select', options: SIZES, default: '1280' },
    ],
    open({ params, gpu }) {
        needGpu(gpu, 'Camera');
        if (typeof bro === 'undefined' || !bro.camera) throw new Error('This machine has no camera capture.');
        const devs = bro.camera.devices() || [];
        const want = String(params.device || 'default');
        const dev = want === 'default' ? null : devs.find((d) => d.name === want);
        if (want !== 'default' && !dev) throw new Error(`The camera '${want}' is not connected.`);
        if (!devs.length) throw new Error('No camera is connected.');
        const up = new FrameUploader(gpu);
        let pending = null;
        const side = Number(params.size || 1280);
        bro.camera.start({ live: true, deviceId: dev ? dev.id : 0, width: side, height: Math.round(side * 9 / 16), fps: 30, onFrame: (f) => { pending = f; } });
        return {
            tick() {
                if (!pending) return null;
                const f = pending;
                pending = null;
                return { image: up.frame(f.data, f.width, f.height, side) };
            },
            close() { bro.camera.stop(); },
        };
    },
};

const SCREEN_BLUEPRINT = {
    id: 'live.screen',
    version: '1',
    title: 'Screen',
    category: 'Live',
    kind: 'stream',
    modality: 'image',
    description: 'A display, live: what is on it, every app\'s windows included.',
    inputs: [],
    outputs: [{ name: 'image', label: 'Picture', modality: 'image', stream: true }],
    params: [
        {
            key: 'display', label: 'Display', type: 'select', default: 'primary', options: ['primary'],
            liveOptions: () => {
                try { return ['primary'].concat(bro.window.captureDisplays().map((d) => d.name)); } catch (_) { return ['primary']; }
            },
        },
        { key: 'size', label: 'Size', type: 'select', options: SIZES, default: '1280', hint: 'The longest side the flow works at.' },
    ],
    open({ params, gpu }) {
        needGpu(gpu, 'Screen');
        if (typeof bro === 'undefined' || !bro.window || typeof bro.window.captureScreen !== 'function') {
            throw new Error('This machine cannot capture its screen.');
        }
        const want = String(params.display || 'primary');
        let display = 'primary';
        if (want !== 'primary') {
            const d = (bro.window.captureDisplays() || []).find((x) => x.name === want);
            if (!d) throw new Error(`The display '${want}' is not connected.`);
            display = d.index;
        }
        const up = new FrameUploader(gpu);
        let inFlight = false, pending = null, failed = null, closed = false;
        const grab = () => {
            if (inFlight || closed) return;
            inFlight = true;
            bro.window.captureScreen({ display, pixels: true }).then((r) => { inFlight = false; pending = r; }, (e) => { inFlight = false; failed = e; });
        };
        grab();
        return {
            tick({ params: p }) {
                if (failed) throw failed;
                grab();
                if (!pending || !pending.pixels) return null;
                const r = pending;
                pending = null;
                return { image: up.frame(r.pixels, r.width, r.height, Number(p.size || 1280)) };
            },
            close() { closed = true; },
        };
    },
};

// A window named in a flow: "app · title". Titles change (a browser's follows its tab), so
// a name finds its window by the whole name, else by the app alone.
function windowName(w) { return `${w.app || 'window'} · ${w.title}`; }
function findWindow(name) {
    const list = (bro.window.captureWindows() || []).filter((w) => !w.minimized);
    const exact = list.find((w) => windowName(w) === name);
    if (exact) return exact;
    const app = String(name).split(' · ')[0];
    return list.find((w) => w.app === app) || null;
}

const WINDOW_BLUEPRINT = {
    id: 'live.window',
    version: '1',
    title: 'App Window',
    category: 'Live',
    kind: 'stream',
    modality: 'image',
    description: 'One app\'s window, live: its own picture, even with other windows over it.',
    inputs: [],
    outputs: [{ name: 'image', label: 'Picture', modality: 'image', stream: true }],
    params: [
        {
            key: 'window', label: 'Window', type: 'select', default: '', options: [''],
            liveOptions: () => {
                try { return bro.window.captureWindows().filter((w) => !w.minimized).map(windowName); } catch (_) { return []; }
            },
            hint: 'The windows open now; a window keeps its place in the flow by its app when its title changes.',
        },
        { key: 'size', label: 'Size', type: 'select', options: SIZES, default: '1280', hint: 'The longest side the flow works at.' },
    ],
    open({ params, gpu }) {
        needGpu(gpu, 'App Window');
        if (typeof bro === 'undefined' || !bro.window || typeof bro.window.captureWindows !== 'function') {
            throw new Error('This machine cannot capture other apps\' windows.');
        }
        const name = String(params.window || '');
        if (!name) throw new Error('Choose a window in App Window\'s settings.');
        let win = findWindow(name);
        if (!win) throw new Error(`No window '${name}' is open.`);
        const up = new FrameUploader(gpu);
        let inFlight = false, pending = null, failed = null, closed = false, misses = 0;
        const grab = () => {
            if (inFlight || closed) return;
            inFlight = true;
            bro.window.captureScreen({ window: win.id, pixels: true }).then(
                (r) => { inFlight = false; pending = r; misses = 0; },
                (e) => {
                    inFlight = false;
                    // Closed or minimized: look for it again by name before giving up.
                    const again = findWindow(name);
                    if (again && again.id !== win.id) { win = again; return; }
                    if (++misses > 30) failed = e;
                });
        };
        grab();
        return {
            tick({ params: p }) {
                if (failed) throw failed;
                grab();
                if (!pending || !pending.pixels) return null;
                const r = pending;
                pending = null;
                return { image: up.frame(r.pixels, r.width, r.height, Number(p.size || 1280)) };
            },
            close() { closed = true; },
        };
    },
};

const LOOK_BK = `@kernel @grid(2)
fn k_look(g: grid<2>, src: read_store<u32, 2>, dst: write_store<u32, 2>, exposure: f32, contrast: f32, saturation: f32, mode: f32, w: f32, h: f32) {
    let x = g.x();
    let y = g.y();
    let p = src[x, y];
    var r = (p & 255u) as f32 / 255.0;
    var gr = ((p >> 8u) & 255u) as f32 / 255.0;
    var b = ((p >> 16u) & 255u) as f32 / 255.0;
    if (mode > 0.5 && mode < 1.5) {
        // Edges: how far this pixel's brightness is from its right and lower neighbours'.
        let xr = min(x + 1, (w as i32) - 1);
        let yd = min(y + 1, (h as i32) - 1);
        let q = src[xr, y];
        let s = src[x, yd];
        let l0 = r * 0.3 + gr * 0.59 + b * 0.11;
        let l1 = ((q & 255u) as f32 * 0.3 + ((q >> 8u) & 255u) as f32 * 0.59 + ((q >> 16u) & 255u) as f32 * 0.11) / 255.0;
        let l2 = ((s & 255u) as f32 * 0.3 + ((s >> 8u) & 255u) as f32 * 0.59 + ((s >> 16u) & 255u) as f32 * 0.11) / 255.0;
        let e = clamp((abs(l0 - l1) + abs(l0 - l2)) * 4.0, 0.0, 1.0);
        r = e; gr = e; b = e;
    }
    let gain = pow(2.0, exposure);
    r = (r * gain - 0.5) * contrast + 0.5;
    gr = (gr * gain - 0.5) * contrast + 0.5;
    b = (b * gain - 0.5) * contrast + 0.5;
    let luma = r * 0.2126 + gr * 0.7152 + b * 0.0722;
    r = luma + (r - luma) * saturation;
    gr = luma + (gr - luma) * saturation;
    b = luma + (b - luma) * saturation;
    if (mode > 1.5 && mode < 2.5) {
        // Posterize: four levels a channel.
        r = floor(clamp(r, 0.0, 1.0) * 3.99) / 3.0;
        gr = floor(clamp(gr, 0.0, 1.0) * 3.99) / 3.0;
        b = floor(clamp(b, 0.0, 1.0) * 3.99) / 3.0;
    }
    if (mode > 2.5 && mode < 3.5) {
        r = 1.0 - r; gr = 1.0 - gr; b = 1.0 - b;
    }
    if (mode > 3.5) {
        // Heat: brightness on a black, red, yellow, white ramp.
        let t = clamp(luma, 0.0, 1.0);
        r = clamp(t * 3.0, 0.0, 1.0);
        gr = clamp(t * 3.0 - 1.0, 0.0, 1.0);
        b = clamp(t * 3.0 - 2.0, 0.0, 1.0);
    }
    let ri = (clamp(r, 0.0, 1.0) * 255.0) as u32;
    let gi = (clamp(gr, 0.0, 1.0) * 255.0) as u32;
    let bi = (clamp(b, 0.0, 1.0) * 255.0) as u32;
    dst[x, y] = ri | (gi << 8u) | (bi << 16u) | (255u << 24u);
}`;

const LOOK_MODES = ['none', 'edges', 'posterize', 'invert', 'heat'];

const LIVE_LOOK_BLUEPRINT = {
    id: 'live.look',
    version: '1',
    title: 'Live Look',
    category: 'Live',
    kind: 'stream',
    modality: 'image',
    description: 'Exposure, contrast, saturation and an effect on each live frame, on the GPU.',
    inputs: [{ name: 'image', label: 'Picture', modality: 'image' }],
    outputs: [{ name: 'image', label: 'Picture', modality: 'image', stream: true }],
    params: [
        { key: 'effect', label: 'Effect', type: 'select', options: LOOK_MODES, default: 'none' },
        { key: 'exposure', label: 'Exposure (EV)', type: 'range', min: -2, max: 2, step: 0.05, default: 0 },
        { key: 'contrast', label: 'Contrast', type: 'range', min: 0.4, max: 1.8, step: 0.02, default: 1 },
        { key: 'saturation', label: 'Saturation', type: 'range', min: 0, max: 2, step: 0.02, default: 1 },
    ],
    open({ gpu }) {
        needGpu(gpu, 'Live Look');
        const k = gpu.compile(LOOK_BK, { file: 'overloom_look.bk' }).kernel('k_look');
        let out = null, outBytes = 0;
        return {
            tick({ inputs, params, changed }) {
                const v = inputs.image;
                if (!changed || !v || !v.payload || !v.payload.gpu) return null;
                const w = v.width, h = v.height;
                if (outBytes !== w * h * 4) { out = gpu.createBuffer(w * h * 4); outBytes = w * h * 4; }
                k.dispatch([w, h], v.payload.gpu, out,
                    Number(params.exposure || 0), Number(params.contrast ?? 1), Number(params.saturation ?? 1),
                    Math.max(0, LOOK_MODES.indexOf(params.effect)), w, h);
                return { image: frameValue(out, w, h) };
            },
        };
    },
};

module.exports = { CAMERA_BLUEPRINT, SCREEN_BLUEPRINT, WINDOW_BLUEPRINT, LIVE_LOOK_BLUEPRINT, FrameUploader, frameValue };
