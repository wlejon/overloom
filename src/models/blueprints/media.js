// Overloom Blueprints — a picture from a file (with any flow it carries), upscale and
// sharpen, and a sound effect (echo, warmth, gain).

'use strict';

const fs = require('fs');
const { createMediaValue } = require('../../ir/types.js');
const { readPngProvenance } = require('../../ir/adapters/png_provenance.js');
const { makeGpuTensorFromRgba8 } = require('../arch/diffusion.js');

const LOAD_IMAGE_BLUEPRINT = {
    id: 'image.load_file',
    version: '1.0.0',
    title: 'Picture File',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    description: 'A picture from a PNG, JPEG or WebP file, and any flow saved in it.',
    inputs: [],
    outputs: [
        { name: 'image', label: 'Picture', modality: 'image' },
        { name: 'provenance', label: 'Made by', modality: 'data' },
    ],
    params: [
        { key: 'path', label: 'File', type: 'text', default: '' },
    ],
    async run(ctx) {
        const filePath = String(ctx.params.path || '').trim();
        if (!filePath || !fs.existsSync(filePath)) throw new Error(`No picture at '${filePath}'`);
        const dec = bro.image.decodeOriented(filePath);
        const rgba = dec.pixels || dec.data || dec;
        let prov = null;
        if (filePath.toLowerCase().endsWith('.png')) {
            try { prov = readPngProvenance(filePath); } catch (_) {}
        }
        return {
            image: createMediaValue('image', { width: dec.width, height: dec.height, rgba, tensor: makeGpuTensorFromRgba8(rgba, dec.width, dec.height) },
                { width: dec.width, height: dec.height }),
            provenance: createMediaValue('data', prov ? { format: prov.format, provenance: prov.provenance } : { format: 'plain' }),
        };
    },
};

const UPSCALE_SHARP_BLUEPRINT = {
    id: 'image.upscale_sharp',
    version: '1.0.0',
    title: 'Upscale & Sharpen',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    description: 'A picture made larger (Lanczos), its detail sharpened.',
    inputs: [{ name: 'image', label: 'Picture', modality: 'image' }],
    outputs: [{ name: 'image', label: 'Larger', modality: 'image' }],
    params: [
        { key: 'scale', label: 'Scale', type: 'select', options: ['1.5', '2'], default: '2' },
        { key: 'sharpen', label: 'Sharpen', type: 'range', min: 0.0, max: 1.5, step: 0.05, default: 0.45 },
    ],
    async run(ctx) {
        const img = ctx.inputs.image;
        if (!img || !img.payload || !img.payload.rgba) throw new Error('Wire a picture in.');
        const src = img.payload.rgba;
        const sw = img.width || img.payload.width;
        const sh = img.height || img.payload.height;
        const factor = Math.min(2, Math.max(1.25, parseFloat(ctx.params.scale || '2')));
        const dw = Math.min(2048, Math.round(sw * factor));
        const dh = Math.min(2048, Math.round(sh * factor));
        const sharp = Number(ctx.params.sharpen ?? 0.45);
        const up = new Uint8Array(dw * dh * 4);
        bro.image.resizeU8(up, src, { srcW: sw, srcH: sh, dstW: dw, dstH: dh, filter: 'lanczos3' });
        const out = sharp > 0.01 ? new Uint8Array(dw * dh * 4) : up;
        if (sharp > 0.01) {
            for (let y = 0; y < dh; y++) {
                const ym = Math.max(0, y - 1), yp = Math.min(dh - 1, y + 1);
                for (let x = 0; x < dw; x++) {
                    const xm = Math.max(0, x - 1), xp = Math.min(dw - 1, x + 1);
                    const c = (y * dw + x) * 4;
                    const l = (y * dw + xm) * 4, r = (y * dw + xp) * 4, u = (ym * dw + x) * 4, d = (yp * dw + x) * 4;
                    for (let k = 0; k < 3; k++) {
                        const v = up[c + k] + sharp * (up[c + k] - (up[l + k] + up[r + k] + up[u + k] + up[d + k]) * 0.25);
                        out[c + k] = v <= 0 ? 0 : (v >= 255 ? 255 : Math.round(v));
                    }
                    out[c + 3] = up[c + 3];
                }
            }
        }
        return { image: createMediaValue('image', { width: dw, height: dh, rgba: out, tensor: makeGpuTensorFromRgba8(out, dw, dh) }, { width: dw, height: dh }) };
    },
};

const AUDIO_FX_BLUEPRINT = {
    id: 'audio.mix_fx',
    version: '1.0.0',
    title: 'Echo & Warmth',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'audio',
    description: 'A sound with an echo, a warm low-pass and soft-clipped gain.',
    inputs: [{ name: 'audio', label: 'Sound', modality: 'audio' }],
    outputs: [{ name: 'audio', label: 'Sound', modality: 'audio' }],
    params: [
        { key: 'delayMs', label: 'Echo (ms)', type: 'range', min: 0, max: 450, step: 10, default: 180 },
        { key: 'feedback', label: 'Echo again', type: 'range', min: 0.0, max: 0.75, step: 0.05, default: 0.35 },
        { key: 'tone', label: 'Warmth', type: 'range', min: 0.05, max: 1.0, step: 0.05, default: 0.65 },
        { key: 'gain', label: 'Gain', type: 'range', min: 0.2, max: 2.0, step: 0.05, default: 1.05 },
    ],
    async run(ctx) {
        const inp = ctx.inputs.audio;
        if (!inp || !inp.payload || !inp.payload.samples) throw new Error('Wire a sound in.');
        const src = inp.payload.samples;
        const sr = inp.sampleRate || inp.payload.sampleRate || 22050;
        const delay = Math.floor((Number(ctx.params.delayMs || 0) / 1000) * sr);
        const fb = Number(ctx.params.feedback ?? 0.35);
        const alpha = Math.max(0.05, Math.min(1.0, Number(ctx.params.tone ?? 0.65)));
        const gain = Number(ctx.params.gain ?? 1.0);
        const out = new Float32Array(src.length);
        let lp = 0;
        for (let i = 0; i < src.length; i++) {
            let s = src[i];
            if (delay > 0 && i >= delay) s += out[i - delay] * fb;
            lp += alpha * (s - lp);
            out[i] = Math.tanh(lp * gain);
        }
        return { audio: createMediaValue('audio', { sampleRate: sr, channels: 1, samples: out }, { sampleRate: sr, channels: 1, durationSec: out.length / sr }) };
    },
};

module.exports = { LOAD_IMAGE_BLUEPRINT, UPSCALE_SHARP_BLUEPRINT, AUDIO_FX_BLUEPRINT };
