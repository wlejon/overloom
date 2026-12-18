// Overloom — YuE2 (bro.music): a song from words and a style, made in stages. Its steps
// are its own: "score" writes the ABC score it will follow; "song" sings it (or plans
// its own) to 48 kHz stereo through the YuE2 VAE, giving the score and latents too. The
// VAE folder is a model of its own, with "decode" (latents -> sound) and "encode".

'use strict';

const { createMediaValue, createVector } = require('../../ir/types.js');
const { loadCached, soundValue } = require('./util.js');

const RATE = 48000;

function vaeDirOf(store) {
    if (!store) return null;
    if (store.installed) for (const m of store.installed.values()) if (m.family === 'yue2-vae') return m.path;
    return store.find('yue2-vae');
}

function loadYue(ctx, entry) {
    if (typeof bro === 'undefined' || !bro.music || typeof bro.music.loadYuE2 !== 'function') throw new Error('bro.music is not available on this machine');
    return loadCached(ctx, `yue2:${entry.path}`, 7 * 1024 ** 3, entry.name || entry.id, () => bro.music.loadYuE2(entry.path, { arWeights: 'int8' }));
}

function loadVae(ctx, dir) {
    if (!dir) throw new Error('YuE2 sings through its VAE (a yue2-vae folder), which is not on this machine.');
    return loadCached(ctx, `yue2vae:${dir}`, 1024 ** 3, 'yue2-vae', () => bro.music.loadVae(dir));
}

/** Run one of YuE2's stages as a promise, with its progress on the step. */
function stage(ctx, fn, opts) {
    return new Promise((resolve, reject) => {
        const job = fn(Object.assign({}, opts, {
            onProgress: (p) => { ctx.emitProgress(p.done, p.total || 1, p.stage); },
            onDone: (r, info) => {
                if (info && info.cancelled) reject(Object.assign(new Error('Cancelled'), { cancelled: true }));
                else if (info && info.error) reject(new Error(info.error));
                else resolve(r);
            },
        }));
        const poll = () => { try { ctx.checkCancelled(); } catch (e) { if (job && job.cancel) job.cancel(); return; } setTimeout(poll, 100); };
        setTimeout(poll, 100);
    });
}

const SONG_INPUTS = [
    { name: 'style', label: 'Style', type: 'text', long: true, default: 'indie folk, warm acoustic guitar, female vocal, 92 bpm',
        doc: 'Genre, instruments, voice, tempo.', replacedBy: 'tags' },
    { name: 'lyrics', label: 'Words', type: 'text', long: true, default: '', doc: 'Sections like [verse] / [chorus]. Empty: no words.' },
    { name: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 1 },
];

const TAGS_SPACE = 'yue2.tags';
const TAG_WIDTH = 2048;

// A tags vector as YuE2 takes it: its rows put back on the norms they carry (a blend of
// unit-ish rows comes out shorter than any of them; YuE2 reads the length too).
function tagEmbedsOf(vec) {
    const p = vec && vec.payload;
    if (!p || !p.values) return null;
    const vals = Float32Array.from(p.values);
    if (vals.length % TAG_WIDTH) return null;
    const rows = vals.length / TAG_WIDTH;
    if (Array.isArray(p.rowNorms) && p.rowNorms.length === rows) {
        for (let r = 0; r < rows; r++) {
            const row = vals.subarray(r * TAG_WIDTH, (r + 1) * TAG_WIDTH);
            let n = 0;
            for (let i = 0; i < row.length; i++) n += row[i] * row[i];
            n = Math.sqrt(n);
            if (n > 1e-9) for (let i = 0; i < row.length; i++) row[i] *= p.rowNorms[r] / n;
        }
    }
    return vals;
}

function planned(v) {
    const o = { style: String(v.style || ''), lyrics: String(v.lyrics || ''), seed: Math.floor(v.seed || 0) >>> 0, cot: 'full' };
    const tags = v.tags ? tagEmbedsOf(v.tags) : null;
    if (tags) { o.tagEmbeds = tags; o.style = (v.tags.payload && v.tags.payload.label) || o.style; }
    // About as long as asked: past the length the end of the song grows likelier each frame
    // (25 frames a second), and it stops at half as long again.
    const secs = Math.round(Number(v.length) || 0);
    if (secs > 0) o.semanticSampling = { endBiasAfter: secs * 25, endBiasPerToken: 0.04, maxTokens: Math.round(secs * 1.5 * 25) + 200 };
    return o;
}

const LENGTH_INPUT = { name: 'length', label: 'Length (s)', type: 'number', min: 0, max: 360, step: 5, default: 0,
    doc: 'About how long, in seconds; 0 = as long as the song wants.' };

const TAGS_INPUT = { name: 'tags', label: 'Style (blend)', type: 'vector', space: TAGS_SPACE,
    doc: 'A style as YuE2 reads it (its style step, or a blend of them): in place of the style words.' };

function planarAudio(audio) {
    const frames = audio.frames || (audio.samples.length / 2);
    const ch = audio.channels || 2;
    const out = [];
    for (let c = 0; c < ch; c++) out.push(audio.samples.subarray(c * frames, (c + 1) * frames));
    return out;
}

function yueSteps(entry, store) {
    return [
        {
            key: 'style', title: 'style', doc: 'Style words as YuE2 reads them: a point to blend with others (a pad) and sing from.',
            inputs: [SONG_INPUTS[0]],
            outputs: [{ name: 'tags', label: 'Style', type: 'vector', space: TAGS_SPACE }],
            run: (ctx, v) => {
                const yue = loadYue(ctx, entry);
                const text = String(v.style || '');
                const vals = yue.embedTags(text, 12);
                const rowNorms = [];
                for (let r = 0; r < 12; r++) {
                    let n = 0;
                    for (let i = r * TAG_WIDTH; i < (r + 1) * TAG_WIDTH; i++) n += vals[i] * vals[i];
                    rowNorms.push(Math.sqrt(n));
                }
                return { tags: createVector(TAGS_SPACE, vals, { label: text, rowNorms }) };
            },
        },
        {
            key: 'score', title: 'score', doc: 'The ABC score YuE2 writes before singing: edit it, then sing it.',
            inputs: [...SONG_INPUTS, TAGS_INPUT],
            outputs: [{ name: 'score', label: 'Score', type: 'text' }],
            bytes: 7 * 1024 ** 3,
            run: async (ctx, v) => {
                const yue = loadYue(ctx, entry);
                const r = await stage(ctx, (o) => yue.plan(o), planned(v));
                return { score: createMediaValue('text', { text: r.plan.abc }) };
            },
        },
        {
            key: 'song', title: 'song', doc: 'A whole song: the style and words, sung to a score it writes (or the one wired in).',
            inputs: [...SONG_INPUTS, TAGS_INPUT, LENGTH_INPUT,
                { name: 'score', label: 'Score', type: 'text', doc: 'An ABC score to sing (skips writing one).' }],
            outputs: [
                { name: 'sound', label: 'Song', type: 'audio' },
                { name: 'score', label: 'Score', type: 'text' },
            ],
            bytes: 8 * 1024 ** 3,
            run: async (ctx, v) => {
                const yue = loadYue(ctx, entry);
                const vae = loadVae(ctx, vaeDirOf(ctx.store));
                const opts = Object.assign(planned(v), { vae });
                const score = v.score && v.score.payload ? String(v.score.payload.text || '') : '';
                if (score) opts.abc = score;
                let abc = score;
                if (!score) opts.onAbc = (t) => { abc += t; };
                const r = await stage(ctx, (o) => yue.generate(o), opts);
                if (!r.audio) throw new Error('YuE2 gave no sound.');
                return {
                    sound: soundValue(planarAudio(r.audio), r.audio.sampleRate || RATE, { tag: opts.style }),
                    score: createMediaValue('text', { text: (r.plan && r.plan.abc) || abc }),
                };
            },
        },
    ];
}

function vaeSteps(entry) {
    return [{
        key: 'encode', title: 'encode', doc: 'A sound as YuE2 latents (25 frames a second, 64 numbers each).',
        inputs: [{ name: 'sound', label: 'Sound', type: 'audio' }],
        outputs: [{ name: 'latents', label: 'Latents', type: 'latent', space: 'yue2' }],
        run: (ctx, v) => {
            const s = v.sound && v.sound.payload;
            if (!s || !s.samples) throw new Error('Wire a sound in.');
            const vae = loadCached(ctx, `yue2vae-full:${entry.path}`, 1024 ** 3, 'yue2-vae', () => bro.music.loadVae(entry.path));
            const r = vae.encode({ samples: s.samples, channels: 1, sampleRate: s.sampleRate || RATE });
            return { latents: createMediaValue('latent', r, { space: 'yue2' }) };
        },
    }];
}

module.exports = {
    id: 'yue2',
    version: '1',
    matches: (e) => e.family === 'yue2' || e.family === 'yue2-vae',
    steps: (e, store) => (e.family === 'yue2' ? yueSteps(e, store) : vaeSteps(e)),
};
