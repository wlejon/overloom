// Overloom Blueprints — meters: steps that measure what another step made, so a
// sweep can chart it and a person can compare by number, not only by ear or eye.
//   meter.voice_match   how alike two voices are (cosine of Qwen3-TTS Base speaker x-vectors)
//   meter.clap          how much audio sounds like a description, against others (CLAP)
//   meter.clip          how much a picture looks like a description, against others (CLIP ViT-L/14)
//   meter.vector_cosine how alike two vectors are (cosine), in any one space
//   meter.image         a picture's brightness, contrast, saturation, colourfulness or sharpness
//
// Each outputs `measure` (modality data): { kind: 'measure', value, unit, label,
// higher: 'better'|'more', detail }. A sweep (fabric/sweep.js) reads every
// measure in the flow per variant.

'use strict';

const path = require('path');
const fs = require('fs');
const { createMediaValue, vectorValues } = require('../../ir/types.js');
const { loadQwenTts, XVECTOR_SPACE } = require('../families/qwen_tts.js');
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

function audioOf(value, what) {
    const p = value && value.payload;
    if (!p || !p.samples) throw new Error(`Connect ${what}.`);
    return { samples: p.samples, sampleRate: p.sampleRate || value.sampleRate || 24000 };
}

const VOICE_MATCH_BLUEPRINT = {
    id: 'meter.voice_match',
    version: '1.0.0',
    title: 'Voice Match',
    category: 'Meters',
    kind: 'deterministic',
    modality: 'data',
    modelFilter: 'audio',
    description: 'How alike two voices are: the cosine of their speaker x-vectors (1 is the same voice). Compare with a clip of the voice, or with a voice.',
    inputs: [
        { name: 'audio', label: 'Speech', modality: 'audio' },
        { name: 'reference', label: 'Like this clip', modality: 'audio', optional: true },
        { name: 'voice', label: 'Or this voice', modality: 'vector', space: 'qwen-tts.xvector', optional: true },
    ],
    outputs: [{ name: 'measure', label: 'Match', modality: 'data' }],
    params: [{ key: 'model', label: 'Speaker encoder', type: 'model', modalityFilter: 'audio', default: '0.6B-Base',
        hint: 'A Qwen3-TTS Base checkpoint (it has the speaker encoder).' }],
    async run(ctx) {
        const qwen = loadQwenTts(ctx, String(ctx.params.model || ''));
        if (typeof qwen.embedSpeaker !== 'function') throw new Error(`${ctx.params.model} has no speaker encoder; pick a Qwen3-TTS Base checkpoint.`);
        const a = audioOf(ctx.inputs.audio, 'the speech to measure');
        const xa = qwen.embedSpeaker(a.samples, a.sampleRate);
        let xb;
        if (ctx.inputs.voice) xb = vectorValues(ctx.inputs.voice, XVECTOR_SPACE);
        else { const b = audioOf(ctx.inputs.reference, 'a clip of the voice to compare with, or a voice'); xb = qwen.embedSpeaker(b.samples, b.sampleRate); }
        return measure(cosine(xa, xb), { label: 'voice match', higher: 'better' });
    },
};

// CLAP, once per machine (it lives with brosoundml's weights).
function clapDir(store) {
    const found = store && typeof store.find === 'function' ? store.find('clap') : null;
    if (found) return found;
    for (const d of [path.join('..', 'brosoundml', 'weights', 'clap'), path.join('brosoundml', 'weights', 'clap')]) {
        if (fs.existsSync(path.join(d, 'config.json'))) return d;
    }
    return undefined; // loadClap looks in its own places
}

function loadClap(ctx) {
    if (typeof bro === 'undefined' || !bro.ear || typeof bro.ear.loadClap !== 'function') {
        throw new Error('CLAP is not available on this machine (it needs an ML build of bro).');
    }
    const key = 'clap';
    let m = ctx.weightCache ? ctx.weightCache.get(key) : null;
    if (!m) {
        m = bro.ear.loadClap(clapDir(ctx.store));
        if (ctx.weightCache) ctx.weightCache.put(key, { modelId: 'clap', deviceIndex: 0, bytes: 700 * 1024 * 1024, value: m, dispose: () => {} });
    }
    return m;
}

const CLAP_BLUEPRINT = {
    id: 'meter.clap',
    version: '1.0.0',
    title: 'Sounds Like (CLAP)',
    category: 'Meters',
    kind: 'deterministic',
    modality: 'data',
    description: 'How much audio sounds like a description: CLAP\'s similarity to it, and its share against the other descriptions given.',
    inputs: [{ name: 'audio', label: 'Audio', modality: 'audio' }],
    outputs: [{ name: 'measure', label: 'Sounds like', modality: 'data' }],
    params: [
        { key: 'prompt', label: 'Sounds like', type: 'text', default: 'a calm warm voice' },
        { key: 'against', label: 'Rather than', type: 'textarea', default: 'an angry shouting voice\na robotic synthetic voice',
            hint: 'One per line. The share is relative to these, so name what it should not be.' },
        { key: 'report', label: 'Report', type: 'select', options: ['similarity', 'share'], default: 'similarity',
            hint: 'Similarity: raw cosine, comparable across flows. Share: 0–1 against the others.' },
    ],
    async run(ctx) {
        const a = audioOf(ctx.inputs.audio, 'audio to measure');
        const clap = loadClap(ctx);
        const prompt = String(ctx.params.prompt || '').trim();
        if (!prompt) throw new Error('Describe what it should sound like.');
        const against = String(ctx.params.against || '').split('\n').map((s) => s.trim()).filter(Boolean);
        const r = clap.score({ samples: a.samples, sampleRate: a.sampleRate, channels: 1 }, [prompt, ...against]);
        const share = r.scores[0], sim = r.similarities[0];
        const report = ctx.params.report === 'share' ? 'share' : 'similarity';
        return measure(report === 'share' ? share : sim, {
            label: report === 'share' ? `"${prompt}" share` : `sounds like "${prompt}"`,
            higher: 'better',
            detail: { similarity: sim, share, best: r.best, prompts: [prompt, ...against], similarities: Array.from(r.similarities) },
        });
    },
};

const VECTOR_COSINE_BLUEPRINT = {
    id: 'meter.vector_cosine',
    version: '1.0.0',
    title: 'Vector Match',
    category: 'Meters',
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

// CLIP ViT-L/14 (bro.lm), once per machine: weights from a clip-vit-l-14 folder, the
// tokenizer beside them or from SD 1.5's (the same one).
function loadClipScorer(ctx) {
    if (typeof bro === 'undefined' || !bro.lm || typeof bro.lm.loadClip !== 'function') {
        throw new Error('CLIP is not available on this machine (it needs an ML build of bro).');
    }
    const key = 'clip-vit-l-14';
    let m = ctx.weightCache ? ctx.weightCache.get(key) : null;
    if (m) return m;
    const find = (id) => (ctx.store && typeof ctx.store.find === 'function' ? ctx.store.find(id) : null);
    const dir = find('clip-vit-l-14') || find('openai/clip-vit-large-patch14');
    if (!dir) throw new Error('Looks Like needs CLIP ViT-L/14 (a clip-vit-l-14 folder with model.safetensors) on this machine.');
    let tok = dir;
    if (!fs.existsSync(path.join(tok, 'vocab.json'))) {
        const sd = find('sd15') || find('stable-diffusion-v1-5');
        tok = sd && fs.existsSync(path.join(sd, 'tokenizer', 'vocab.json')) ? path.join(sd, 'tokenizer') : null;
        if (!tok) throw new Error('CLIP needs its tokenizer (vocab.json and merges.txt) beside its weights, or SD 1.5 on this machine to borrow it from.');
    }
    m = bro.lm.loadClip({ vocabPath: path.join(tok, 'vocab.json'), mergesPath: path.join(tok, 'merges.txt'), weightsPath: path.join(dir, 'model.safetensors') });
    if (ctx.weightCache) ctx.weightCache.put(key, { modelId: 'clip-vit-l-14', deviceIndex: 0, bytes: 1.7 * 1024 * 1024 * 1024, value: m, dispose: () => {} });
    return m;
}

/** The centred square of a picture, as ImageData-like RGBA (CLIP squashes to a square). */
function centreSquare(pic) {
    const s = Math.min(pic.width, pic.height);
    const x0 = (pic.width - s) >> 1, y0 = (pic.height - s) >> 1;
    const data = new Uint8ClampedArray(s * s * 4);
    for (let y = 0; y < s; y++) data.set(pic.rgba.subarray(((y + y0) * pic.width + x0) * 4, ((y + y0) * pic.width + x0 + s) * 4), y * s * 4);
    return { data, width: s, height: s };
}

const CLIP_LOGIT_SCALE = 100;

const CLIP_BLUEPRINT = {
    id: 'meter.clip',
    version: '1.0.0',
    title: 'Looks Like (CLIP)',
    category: 'Meters',
    kind: 'deterministic',
    modality: 'data',
    description: 'How much a picture looks like a description: CLIP\'s similarity to it, and its share against the other descriptions given.',
    inputs: [{ name: 'image', label: 'Image', modality: 'image' }],
    outputs: [{ name: 'measure', label: 'Looks like', modality: 'data' }],
    params: [
        { key: 'prompt', label: 'Looks like', type: 'text', default: 'a watercolor painting' },
        { key: 'against', label: 'Rather than', type: 'textarea', default: 'a photograph\na 3D render',
            hint: 'One per line. The share is relative to these, so name what it should not be.' },
        { key: 'report', label: 'Report', type: 'select', options: ['similarity', 'share'], default: 'similarity',
            hint: 'Similarity: raw cosine, comparable across flows. Share: 0–1 against the others.' },
    ],
    async run(ctx) {
        const pic = ensureRgbaHost(ctx.inputs.image);
        if (!pic || !pic.width) throw new Error('Connect a picture.');
        const prompt = String(ctx.params.prompt || '').trim();
        if (!prompt) throw new Error('Describe what it should look like.');
        const against = String(ctx.params.against || '').split('\n').map((s) => s.trim()).filter(Boolean);
        const clip = loadClipScorer(ctx);
        const img = clip.encodeImage(centreSquare(pic));
        const texts = clip.encodeText([prompt, ...against]);
        const sims = texts.map((t) => cosine(img, t));
        const mx = Math.max(...sims);
        const ex = sims.map((s) => Math.exp(CLIP_LOGIT_SCALE * (s - mx)));
        const tot = ex.reduce((a, b) => a + b, 0);
        const share = ex[0] / tot, sim = sims[0];
        const report = ctx.params.report === 'share' ? 'share' : 'similarity';
        const prompts = [prompt, ...against];
        return measure(report === 'share' ? share : sim, {
            label: report === 'share' ? `"${prompt}" share` : `looks like "${prompt}"`,
            higher: 'better',
            detail: { similarity: sim, share, best: prompts[sims.indexOf(mx)], prompts, similarities: sims },
        });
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
    category: 'Meters',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'data',
    description: 'One number about a picture: its brightness, contrast, saturation, colourfulness or sharpness (all of them in the detail).',
    inputs: [{ name: 'image', label: 'Image', modality: 'image' }],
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

module.exports = {
    VOICE_MATCH_BLUEPRINT,
    CLAP_BLUEPRINT,
    VECTOR_COSINE_BLUEPRINT,
    IMAGE_METER_BLUEPRINT,
    CLIP_BLUEPRINT,
    imageStats,
    cosine,
    loadClap,
    clapDir,
};
