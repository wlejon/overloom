// Overloom Blueprints — a sound file, and vectors: points in a model's own space (a
// voice, a style), mixed and handed to the model that understands them.
//   audio.load_file      a sound file as audio (bro.ear.load: wav, flac, mp3, ogg, opus)
//   vector.mix           a point between two vectors
//   vector.sum           a weighted sum: add a direction, subtract one, scale
//   vector.pad           four corners and a puck: their bilinear blend (a surface)
//
// A vector's space says what its numbers mean (ir/types.js createVector); the
// ops keep their inputs' space and refuse to mix two different ones.

'use strict';

const fs = require('fs');
const { createMediaValue, createVector, vectorValues, blendedRowNorms } = require('../../ir/types.js');

function peaksOf(samples, bins = 128) {
    const size = Math.max(1, Math.floor(samples.length / bins));
    const out = new Array(bins);
    for (let b = 0; b < bins; b++) {
        let mx = 0;
        for (let i = b * size, e = Math.min(samples.length, i + size); i < e; i++) mx = Math.max(mx, Math.abs(samples[i]));
        out[b] = Number(mx.toFixed(4));
    }
    return out;
}

const LOAD_AUDIO_BLUEPRINT = {
    id: 'audio.load_file',
    version: '1.0.0',
    title: 'Load Sound',
    category: 'Audio & Voice',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'audio',
    description: 'A WAV, FLAC, MP3, Ogg or Opus file as mono audio at its own sample rate.',
    inputs: [],
    outputs: [{ name: 'audio', label: 'Audio', modality: 'audio' }],
    params: [{ key: 'path', label: 'File Path', type: 'text', default: '' }],
    async run(ctx) {
        const filePath = String(ctx.params.path || '').trim();
        if (!filePath || !fs.existsSync(filePath)) throw new Error(`Sound file not found: '${filePath}'`);
        const clip = bro.ear.load(filePath);
        return {
            audio: createMediaValue('audio', {
                sampleRate: clip.sampleRate, channels: 1, samples: clip.samples, peaks: peaksOf(clip.samples),
                script: '', model: '',
            }, { sampleRate: clip.sampleRate, channels: 1, durationSec: clip.duration }),
        };
    },
};

function sameSpace(a, b) {
    if (a.space && b.space && a.space !== '*' && b.space !== '*' && a.space !== b.space) {
        throw new Error(`Cannot combine a ${a.space} vector with a ${b.space} one.`);
    }
    const va = vectorValues(a), vb = vectorValues(b);
    if (va.length !== vb.length) throw new Error(`The vectors differ in size (${va.length} and ${vb.length}).`);
    return [va, vb, a.space && a.space !== '*' ? a.space : (b.space || '*')];
}

const MIX_BLUEPRINT = {
    id: 'vector.mix',
    version: '1.0.0',
    title: 'Mix',
    category: 'Vectors',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'vector',
    description: 'A point between A and B: 0 is A, 1 is B, past either end carries on the line.',
    inputs: [
        { name: 'a', label: 'A', modality: 'vector' },
        { name: 'b', label: 'B', modality: 'vector' },
    ],
    outputs: [{ name: 'vector', label: 'Mix', modality: 'vector' }],
    params: [{ key: 'amount', label: 'Toward B', type: 'range', min: -0.5, max: 1.5, step: 0.01, default: 0.5 }],
    async run(ctx) {
        const [a, b, space] = sameSpace(ctx.inputs.a, ctx.inputs.b);
        const t = Number(ctx.params.amount ?? 0.5);
        const out = new Float32Array(a.length);
        for (let i = 0; i < a.length; i++) out[i] = a[i] + t * (b[i] - a[i]);
        const rowNorms = blendedRowNorms([ctx.inputs.a, ctx.inputs.b], [1 - t, t]);
        return { vector: createVector(space, out, { label: `mix ${t}`, rowNorms }) };
    },
};

// The pad's corners, in the order its puck weights them: bilinear, so the
// centre is a quarter of each, an edge's midpoint half of its two corners and a
// corner all of itself. A corner left unwired gives its share to the others.
const PAD_CORNERS = [
    { name: 'a', label: 'Top left', at: (x, y) => (1 - x) * (1 - y) },
    { name: 'b', label: 'Top right', at: (x, y) => x * (1 - y) },
    { name: 'c', label: 'Bottom left', at: (x, y) => (1 - x) * y },
    { name: 'd', label: 'Bottom right', at: (x, y) => x * y },
];

/** The pad's weights at puck {x, y} (0..1, y down), over the wired corners. */
function padWeights(puck, wired) {
    const x = Math.max(0, Math.min(1, Number(puck && puck.x))), y = Math.max(0, Math.min(1, Number(puck && puck.y)));
    const w = PAD_CORNERS.map((c, i) => (wired[i] ? c.at(Number.isFinite(x) ? x : 0.5, Number.isFinite(y) ? y : 0.5) : 0));
    const total = w.reduce((s, v) => s + v, 0);
    if (total <= 1e-9) {
        const n = wired.filter(Boolean).length;
        return wired.map((on) => (on ? 1 / n : 0));
    }
    return w.map((v) => v / total);
}

const PAD_BLUEPRINT = {
    id: 'vector.pad',
    version: '1.0.0',
    title: 'Corner Pad',
    category: 'Vectors',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'vector',
    description: 'Four vectors on the corners of a square and a puck whose position is their blend: drag it on the Stage.',
    inputs: PAD_CORNERS.map((c, i) => ({ name: c.name, label: c.label, modality: 'vector', optional: i >= 2 })),
    outputs: [{ name: 'vector', label: 'Blend', modality: 'vector' }],
    params: [{ key: 'puck', label: 'Puck', type: 'pad', default: { x: 0.5, y: 0.5 }, corners: PAD_CORNERS.map((c) => c.name) }],
    async run(ctx) {
        const ins = PAD_CORNERS.map((c) => ctx.inputs[c.name] || null);
        const wired = ins.map(Boolean);
        const first = ins.find(Boolean);
        if (!first) throw new Error('Wire at least two corners of the pad.');
        const w = padWeights(ctx.params.puck, wired);
        let space = '*', out = null;
        for (let i = 0; i < ins.length; i++) {
            if (!ins[i]) continue;
            const [, v, s] = sameSpace(first, ins[i]); // refuses mixed spaces and sizes
            if (s !== '*') space = s;
            if (!out) out = new Float32Array(v.length);
            for (let j = 0; j < v.length; j++) out[j] += w[i] * v[j];
        }
        const used = ins.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
        const rowNorms = blendedRowNorms(used.map((i) => ins[i]), used.map((i) => w[i]));
        const label = used.filter((i) => w[i] >= 0.05).sort((p, q) => w[q] - w[p])
            .map((i) => `${String(ins[i].payload.label || PAD_CORNERS[i].label).split(',')[0].trim()} ${Math.round(w[i] * 100)}%`).join(' · ');
        return { vector: createVector(space, out, { label, rowNorms }) };
    },
};

const SUM_BLUEPRINT = {
    id: 'vector.sum',
    version: '1.0.0',
    title: 'Weighted Sum',
    category: 'Vectors',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'vector',
    description: 'A × its weight + B × its weight: add a direction, take one away, or scale a vector alone.',
    inputs: [
        { name: 'a', label: 'A', modality: 'vector' },
        { name: 'b', label: 'B', modality: 'vector', optional: true },
    ],
    outputs: [{ name: 'vector', label: 'Sum', modality: 'vector' }],
    params: [
        { key: 'weightA', label: 'Weight of A', type: 'range', min: -2, max: 2, step: 0.01, default: 1 },
        { key: 'weightB', label: 'Weight of B', type: 'range', min: -4, max: 4, step: 0.01, default: 1 },
    ],
    async run(ctx) {
        const wa = Number(ctx.params.weightA ?? 1), wb = Number(ctx.params.weightB ?? 1);
        if (!ctx.inputs.b) {
            const a = vectorValues(ctx.inputs.a);
            return { vector: createVector(ctx.inputs.a.space, a.map((v) => v * wa)) };
        }
        const [a, b, space] = sameSpace(ctx.inputs.a, ctx.inputs.b);
        const out = new Float32Array(a.length);
        for (let i = 0; i < a.length; i++) out[i] = wa * a[i] + wb * b[i];
        return { vector: createVector(space, out) };
    },
};

module.exports = {
    LOAD_AUDIO_BLUEPRINT,
    MIX_BLUEPRINT,
    SUM_BLUEPRINT,
    PAD_BLUEPRINT,
    padWeights,
};
