// Overloom Blueprints — small picture operations around generation: Edges (a ControlNet
// guide: thin white edges on black, found by gradient and two thresholds), Resize (by a
// factor or to a size, smooth), and Mask from Picture (one channel of a picture as a
// repaint mask: its alpha, its brightness, or a colour channel).

'use strict';

const { createMediaValue } = require('../../ir/types.js');
const { pictureOf, makeGpuTensorFromRgba8 } = require('../arch/diffusion.js');

function imageValue(rgba, width, height, modality = 'image') {
    return createMediaValue(modality, { width, height, rgba, tensor: makeGpuTensorFromRgba8(rgba, width, height) }, { width, height });
}

function needPicture(value, what) {
    const p = pictureOf(value);
    if (!p) throw new Error(`${what} needs a picture wired in.`);
    return p;
}

/** Brightness, blurred a little (a 5-tap binomial each way). */
function smoothLuma(p) {
    const { rgba, width: w, height: h } = p;
    const l = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) l[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    const k = [1, 4, 6, 4, 1];
    const tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let s = 0;
        for (let j = -2; j <= 2; j++) s += k[j + 2] * l[y * w + Math.min(w - 1, Math.max(0, x + j))];
        tmp[y * w + x] = s / 16;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let s = 0;
        for (let j = -2; j <= 2; j++) s += k[j + 2] * tmp[Math.min(h - 1, Math.max(0, y + j)) * w + x];
        l[y * w + x] = s / 16;
    }
    return l;
}

/** Edges as Canny finds them: gradient, thinned to its ridge, kept where strong or joined to strong. */
function edges(p, low, high) {
    const w = p.width, h = p.height, l = smoothLuma(p);
    const mag = new Float32Array(w * h), dir = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const gx = -l[i - w - 1] - 2 * l[i - 1] - l[i + w - 1] + l[i - w + 1] + 2 * l[i + 1] + l[i + w + 1];
        const gy = -l[i - w - 1] - 2 * l[i - w] - l[i - w + 1] + l[i + w - 1] + 2 * l[i + w] + l[i + w + 1];
        mag[i] = Math.hypot(gx, gy) / 4;
        const a = (Math.atan2(gy, gx) * 180 / Math.PI + 180) % 180;
        dir[i] = a < 22.5 || a >= 157.5 ? 0 : a < 67.5 ? 1 : a < 112.5 ? 2 : 3;
    }
    const thin = new Float32Array(w * h);
    const off = [[1, 0], [1, 1], [0, 1], [-1, 1]];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x, [dx, dy] = off[dir[i]];
        const m = mag[i];
        if (m >= mag[i + dy * w + dx] && m >= mag[i - dy * w - dx]) thin[i] = m;
    }
    const out = new Uint8Array(w * h);
    const stack = [];
    for (let i = 0; i < w * h; i++) if (thin[i] >= high) { out[i] = 255; stack.push(i); }
    while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i / w) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const j = ny * w + nx;
            if (!out[j] && thin[j] >= low) { out[j] = 255; stack.push(j); }
        }
    }
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = out[i]; rgba[i * 4 + 3] = 255; }
    return rgba;
}

const EDGES_BLUEPRINT = {
    id: 'image.edges',
    version: '1',
    title: 'Edges',
    category: 'Image',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    description: 'A picture\'s edges, white on black: a guide for a ControlNet that reads edges.',
    inputs: [{ name: 'image', label: 'Picture', modality: 'image' }],
    outputs: [{ name: 'image', label: 'Edges', modality: 'image' }],
    params: [
        { key: 'low', label: 'Faint edges from', type: 'range', min: 1, max: 255, step: 1, default: 100, hint: 'Edges this strong are kept where they join stronger ones.' },
        { key: 'high', label: 'Strong edges from', type: 'range', min: 1, max: 255, step: 1, default: 200 },
    ],
    async run(ctx) {
        const p = needPicture(ctx.inputs.image, 'Edges');
        const low = Number(ctx.params.low ?? 100), high = Math.max(low, Number(ctx.params.high ?? 200));
        return { image: imageValue(edges(p, low, high), p.width, p.height) };
    },
};

/** Bilinear resize of RGBA8. */
function resize(p, W, H) {
    const { rgba, width: w, height: h } = p;
    const out = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
        const sy = Math.max(0, Math.min(h - 1, (y + 0.5) * h / H - 0.5));
        const y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
        for (let x = 0; x < W; x++) {
            const sx = Math.max(0, Math.min(w - 1, (x + 0.5) * w / W - 0.5));
            const x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), fx = sx - x0;
            for (let c = 0; c < 4; c++) {
                const a = rgba[(y0 * w + x0) * 4 + c] * (1 - fx) + rgba[(y0 * w + x1) * 4 + c] * fx;
                const b = rgba[(y1 * w + x0) * 4 + c] * (1 - fx) + rgba[(y1 * w + x1) * 4 + c] * fx;
                out[(y * W + x) * 4 + c] = Math.round(a * (1 - fy) + b * fy);
            }
        }
    }
    return out;
}

const RESIZE_BLUEPRINT = {
    id: 'image.resize',
    version: '1',
    title: 'Resize',
    category: 'Image',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    description: 'A picture made larger or smaller, by a factor or to a size (one side alone keeps its shape).',
    inputs: [{ name: 'image', label: 'Picture', modality: 'image' }],
    outputs: [{ name: 'image', label: 'Picture', modality: 'image' }],
    params: [
        { key: 'scale', label: 'Scale', type: 'range', min: 0.25, max: 4, step: 0.05, default: 1.5 },
        { key: 'width', label: 'Width', type: 'number', default: 0, hint: 'A width in pixels instead of the scale (0: by scale).' },
        { key: 'height', label: 'Height', type: 'number', default: 0 },
    ],
    async run(ctx) {
        const p = needPicture(ctx.inputs.image, 'Resize');
        let W = Math.round(Number(ctx.params.width) || 0), H = Math.round(Number(ctx.params.height) || 0);
        if (W && !H) H = Math.round(p.height * W / p.width);
        else if (H && !W) W = Math.round(p.width * H / p.height);
        else if (!W && !H) { const s = Number(ctx.params.scale) || 1; W = Math.round(p.width * s); H = Math.round(p.height * s); }
        W = Math.max(8, Math.min(4096, W)); H = Math.max(8, Math.min(4096, H));
        return { image: imageValue(resize(p, W, H), W, H) };
    },
};

const MASK_FROM_PICTURE_BLUEPRINT = {
    id: 'mask.from_picture',
    version: '1',
    title: 'Mask from Picture',
    category: 'Image',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'mask',
    description: 'One channel of a picture as a mask: white is repainted, black kept.',
    inputs: [{ name: 'image', label: 'Picture', modality: 'image' }],
    outputs: [{ name: 'mask', label: 'Mask', modality: 'mask' }],
    params: [
        { key: 'channel', label: 'From', type: 'select', options: ['brightness', 'alpha', 'red', 'green', 'blue'], default: 'brightness' },
        { key: 'invert', label: 'Invert', type: 'boolean', default: false },
    ],
    async run(ctx) {
        const p = needPicture(ctx.inputs.image, 'Mask from Picture');
        const ch = String(ctx.params.channel || 'brightness');
        const inv = Boolean(ctx.params.invert);
        const n = p.width * p.height, out = new Uint8Array(n * 4);
        for (let i = 0; i < n; i++) {
            const o = i * 4;
            let v = ch === 'alpha' ? p.rgba[o + 3] : ch === 'red' ? p.rgba[o] : ch === 'green' ? p.rgba[o + 1] : ch === 'blue' ? p.rgba[o + 2]
                : Math.round(0.299 * p.rgba[o] + 0.587 * p.rgba[o + 1] + 0.114 * p.rgba[o + 2]);
            if (inv) v = 255 - v;
            out[o] = out[o + 1] = out[o + 2] = v; out[o + 3] = 255;
        }
        return { mask: imageValue(out, p.width, p.height, 'mask') };
    },
};

module.exports = { EDGES_BLUEPRINT, RESIZE_BLUEPRINT, MASK_FROM_PICTURE_BLUEPRINT, edges, resize };
