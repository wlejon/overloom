// Overloom Blueprints — meters: parts that measure what another part made, so a person
// can compare by number, not only by ear or eye.
//   meter.vector_cosine how alike two vectors are (cosine), in any one space
//   meter.image         a picture's brightness, contrast, saturation, colourfulness or sharpness
//
// Each outputs `measure` (modality data): { kind: 'measure', value, unit, label,
// higher: 'better'|'more', detail }.

'use strict';

const { createMediaValue, vectorValues } = require('../../ir/types.js');
const { ensureRgbaHost } = require('./synth_instruments.js');

function measure(value, { unit = '', label, higher = 'more', detail = null } = {}) {
    return { measure: createMediaValue('data', { kind: 'measure', value: Number(value), unit, label, higher, detail }) };
}

function cosine(a, b) {
    if (a.length !== b.length) throw new Error(`The two differ in size (${a.length} and ${b.length}).`);
    let ab = 0, aa = 0, bb = 0;
    for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
    return ab / (Math.sqrt(aa * bb) || 1);
}

const VECTOR_COSINE_BLUEPRINT = {
    id: 'meter.vector_cosine',
    version: '1.0.0',
    title: 'Vector Match',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'data',
    description: 'How alike two vectors of one space are: their cosine (1 the same direction, 0 unrelated, −1 opposite).',
    inputs: [
        { name: 'a', label: 'A', modality: 'vector' },
        { name: 'b', label: 'B', modality: 'vector' },
    ],
    outputs: [{ name: 'measure', label: 'Match', modality: 'data' }],
    params: [],
    async run(ctx) {
        const a = ctx.inputs.a, b = ctx.inputs.b;
        if (!a || !b) throw new Error('Connect two vectors.');
        if (a.space && b.space && a.space !== '*' && b.space !== '*' && a.space !== b.space) {
            throw new Error(`Cannot compare a ${a.space} vector with a ${b.space} one.`);
        }
        return measure(cosine(vectorValues(a), vectorValues(b)), { label: 'vector match' });
    },
};

const IMAGE_STATS = {
    brightness: 'mean luminance (0–1)',
    contrast: 'luminance standard deviation',
    saturation: 'mean saturation (0–1)',
    colourfulness: 'Hasler–Süsstrunk colourfulness',
    sharpness: 'mean gradient of luminance',
};

/** A picture's statistics from its RGBA bytes. */
function imageStats(rgba, width, height) {
    const n = width * height;
    let sl = 0, sl2 = 0, ss = 0, srg = 0, srg2 = 0, syb = 0, syb2 = 0, grad = 0;
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const r = rgba[4 * i] / 255, g = rgba[4 * i + 1] / 255, b = rgba[4 * i + 2] / 255;
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        lum[i] = l; sl += l; sl2 += l * l;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        ss += mx > 0 ? (mx - mn) / mx : 0;
        const rg = r - g, yb = 0.5 * (r + g) - b;
        srg += rg; srg2 += rg * rg; syb += yb; syb2 += yb * yb;
    }
    for (let y = 0; y < height - 1; y++) {
        for (let x = 0; x < width - 1; x++) {
            const i = y * width + x;
            grad += Math.abs(lum[i + 1] - lum[i]) + Math.abs(lum[i + width] - lum[i]);
        }
    }
    const mean = sl / n;
    const sdRg = Math.sqrt(Math.max(0, srg2 / n - (srg / n) ** 2)), sdYb = Math.sqrt(Math.max(0, syb2 / n - (syb / n) ** 2));
    return {
        brightness: mean,
        contrast: Math.sqrt(Math.max(0, sl2 / n - mean * mean)),
        saturation: ss / n,
        colourfulness: Math.hypot(sdRg, sdYb) + 0.3 * Math.hypot(srg / n, syb / n),
        sharpness: grad / Math.max(1, (width - 1) * (height - 1)),
    };
}

const IMAGE_METER_BLUEPRINT = {
    id: 'meter.image',
    version: '1.0.0',
    title: 'Picture Meter',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'data',
    description: 'One number about a picture: its brightness, contrast, saturation, colourfulness or sharpness (all of them in the detail).',
    inputs: [{ name: 'image', label: 'Picture', modality: 'image' }],
    outputs: [{ name: 'measure', label: 'Measure', modality: 'data' }],
    params: [{ key: 'stat', label: 'Measure', type: 'select', options: Object.keys(IMAGE_STATS), default: 'brightness' }],
    async run(ctx) {
        const pic = ensureRgbaHost(ctx.inputs.image);
        if (!pic || !pic.width || !pic.height) throw new Error('Connect a picture.');
        const stats = imageStats(pic.rgba, pic.width, pic.height);
        const stat = IMAGE_STATS[ctx.params.stat] ? ctx.params.stat : 'brightness';
        return measure(stats[stat], { label: stat, detail: stats });
    },
};

module.exports = { VECTOR_COSINE_BLUEPRINT, IMAGE_METER_BLUEPRINT, imageStats, cosine };
