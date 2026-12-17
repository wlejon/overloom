// Overloom Blueprints — live music:
//   music.yue2_endless   YuE2's endless stream, one piece of music made 10 s at a
//                        time and steered while it plays (docs/music-endless-api.js);
//                        a stream step whose engine (start) runs on the model's machine
//                        (fabric/sessions.js) and whose open() plays it (music_stream.js)
//   music.tags           a style as YuE2's own tag embedding (a yue2.tags vector),
//                        to blend on a pad and wire into the stream's Tags input
//
// Changing the style, a knob or the wired style text while it plays steers
// it: a style is heard from the open chunk (6-16 s later; state.planned says
// when), energy within about a second, the other knobs from the open chunk.

'use strict';

const { VOCALISE_STYLES, vocaliseSheet } = require('./vocalise.js');

const STYLE_DEFAULT = 'lo-fi hip hop, mellow electric piano, soft drums, warm tape saturation';

const KNOBS = [
    { key: 'energy', label: 'Energy', min: -2, max: 1, hint: 'Louder and brighter; heard within a second.' },
    { key: 'density', label: 'Full band ↔ sparse', min: -1.5, max: 1, invert: false, hint: 'Up: full band. Down: sparse.' },
    { key: 'timbre', label: 'Warm ↔ bright', min: -1.5, max: 1 },
    { key: 'groove', label: 'Drifting ↔ tight groove', min: -1.5, max: 1 },
    { key: 'valence', label: 'Melancholic ↔ uplifting', min: -1.5, max: 1 },
    { key: 'electronic', label: 'Acoustic ↔ electronic', min: -1.5, max: 1.5 },
    { key: 'arrangement', label: 'Arrangement change', min: -2, max: 1 },
    { key: 'texture', label: 'Texture', min: -2, max: 2 },
    { key: 'percussion', label: 'Percussion', min: -6, max: 6 },
];

function knobsOf(params) {
    const out = {};
    for (const k of KNOBS) out[k.key] = Number(params[k.key]) || 0;
    return out;
}

function styleOf(params, inputs) {
    const wired = inputs && inputs.style && inputs.style.payload;
    const text = wired ? String(wired.text || '') : '';
    return (text || String(params.style || '')).trim() || STYLE_DEFAULT;
}

// A short label for a style, echoed in the stream's events.
function tagOf(style) {
    const first = style.split(',')[0].trim();
    return first.length > 32 ? `${first.slice(0, 31)}…` : first;
}

function cached(ctx, key, modelId, bytes, load) {
    let v = ctx.weightCache ? ctx.weightCache.get(key) : null;
    if (!v) {
        v = load();
        if (ctx.weightCache) {
            ctx.weightCache.put(key, {
                modelId, deviceIndex: ctx.deviceIndex, bytes, value: v,
                dispose: () => { try { if (typeof v.dispose === 'function') v.dispose(); } catch (_) {} },
            });
        }
    }
    return v;
}

function pin(ctx, keys, on) {
    if (!ctx.weightCache || typeof ctx.weightCache.pin !== 'function') return;
    for (const k of keys) ctx.weightCache.pin(k, on);
}

/** YuE2 itself, from the weight cache when a step on this machine has it loaded. */
function loadYue(ctx, modelName) {
    if (typeof bro === 'undefined' || !bro.music || typeof bro.music.loadYuE2 !== 'function') {
        throw new Error('bro.music (YuE2) is not available on this machine');
    }
    const modelDir = ctx.store ? ctx.store.find(modelName) : null;
    if (!modelDir) throw new Error(`Music model '${modelName}' is not on this machine. Add it in Servers & Models.`);
    const key = `yue2:${modelDir}@${ctx.deviceIndex || 0}`;
    const yue = cached(ctx, key, modelName, 7 * 1024 ** 3, () => bro.music.loadYuE2(modelDir, { arWeights: 'int8' }));
    return { yue, key };
}

// YuE2's [Tags] slot as a vector: 12 rows of its 2048-wide token embeddings.
const TAGS_SPACE = 'yue2.tags';
const TAG_SLOTS = 12;
const TAG_WIDTH = 2048;

/**
 * A tags vector as YuE2 takes it: each slot row scaled back to the RMS of the
 * rows it was blended from, so a mix stays on the model's embedding shell
 * (the vector carries `rowNorms` from its makers; otherwise the row's own).
 */
function tagEmbedsOf(vec) {
    const p = vec && vec.payload;
    if (!p || !p.values || p.values.length !== TAG_SLOTS * TAG_WIDTH) return null;
    const out = Float32Array.from(p.values);
    const want = Array.isArray(p.rowNorms) && p.rowNorms.length === TAG_SLOTS ? p.rowNorms : null;
    if (want) {
        for (let r = 0; r < TAG_SLOTS; r++) {
            let ss = 0;
            for (let j = 0; j < TAG_WIDTH; j++) ss += out[r * TAG_WIDTH + j] ** 2;
            const cur = Math.sqrt(ss);
            if (cur > 1e-8) for (let j = 0; j < TAG_WIDTH; j++) out[r * TAG_WIDTH + j] *= want[r] / cur;
        }
    }
    return out;
}

function rowNormsOf(values) {
    const out = [];
    for (let r = 0; r < TAG_SLOTS; r++) {
        let ss = 0;
        for (let j = 0; j < TAG_WIDTH; j++) ss += values[r * TAG_WIDTH + j] ** 2;
        out.push(Math.sqrt(ss));
    }
    return out;
}

const MUSIC_TAGS_BLUEPRINT = {
    id: 'music.tags',
    version: '1.0.0',
    title: 'Music Tags (YuE2)',
    category: 'Music',
    kind: 'deterministic',
    modality: 'vector',
    modelFilter: 'music',
    description: 'A style as YuE2 hears it: words turned into its own tag embedding, to blend with others on a pad or map.',
    inputs: [],
    outputs: [{ name: 'tags', label: 'Tags', modality: 'vector', space: TAGS_SPACE }],
    params: [
        { key: 'model', label: 'Music Model', type: 'model', modalityFilter: 'music', default: 'YuE2-3B' },
        { key: 'text', label: 'Style', type: 'text', default: 'lo-fi hip hop' },
    ],
    async run(ctx) {
        const { createVector } = require('../../ir/types.js');
        const { yue } = loadYue(ctx, String(ctx.params.model || 'YuE2-3B'));
        const text = String(ctx.params.text || '').trim() || 'instrumental';
        const values = yue.embedTags(text, TAG_SLOTS);
        const v = createVector(TAGS_SPACE, values, { label: text });
        v.payload.rowNorms = rowNormsOf(values);
        return { tags: v };
    },
};

// The two paces: steady 10 s parts (the stream's defaults), or the radio's quick
// 5 s parts that retarget the open part, for pads and maps dragged as it plays.
const PACES = {
    steady: {},
    quick: {
        chunkFrames: 125, memory: 150, changeMemory: 12, lookahead: 25, narLeft: 350,
        changeMode: 'auto', odeSteps: 20, aheadSeconds: 5.0, retarget: true,
    },
};

/** The installed YuE2 VAE: a model folder of family yue2-vae. */
function findVae(store) {
    if (store.installed.size === 0) store.scanInstalled();
    for (const m of store.installed.values()) if (m.family === 'yue2-vae') return m.path;
    return store.find('yue2-vae');
}

// What the stream's state is now, for the Stage: what plays, what is coming.
function stateOf(st, planned) {
    const s = st.stats;
    const chunks = (s.chunks || []).map((c) => ({ index: c.index, tag: c.tag, how: c.how, change: c.change, rendered: c.rendered }));
    return {
        playing: s.playing,
        playhead: s.playhead,
        openChunk: s.openChunk,
        openSample: s.openSample,
        aheadSeconds: s.aheadSeconds,
        style: (s.target && s.target.style) || '',
        tag: (s.target && s.target.tag) || '',
        chunks,
        planned: Array.from(planned.values()),
        branches: s.branches || [],
        worstGapSeconds: s.worstGapSeconds || 0,
        costSeconds: s.costSeconds || null,
    };
}

// What plays and the changes on their way, for the step's status widget.
function endlessLines(state) {
    if (!state) return { lines: [] };
    const lines = [];
    if (state.tag) lines.push({ text: state.tag, kind: 'on', what: 'Playing' });
    for (const p of state.planned || []) {
        lines.push({ text: p.tag, kind: 'making', what: p.seconds != null ? `In ${Math.max(0, Math.round(p.seconds))} s` : 'Coming' });
    }
    return { lines };
}

const YUE2_ENDLESS_BLUEPRINT = {
    id: 'music.yue2_endless',
    version: '2.0.0',
    title: 'Endless Music (YuE2)',
    category: 'Music',
    kind: 'stream',
    modality: 'audio',
    modelFilter: 'music',
    estimatedVramBytes: 9 * 1024 * 1024 * 1024,
    description: 'One endless piece that goes where it is steered while the flow streams: change the style, the tags (a pad, a map) or a knob as it plays.',
    inputs: [
        { name: 'style', label: 'Style', modality: 'text', optional: true },
        { name: 'tags', label: 'Tags', modality: 'vector', space: TAGS_SPACE, optional: true },
    ],
    outputs: [
        { name: 'music', label: 'Music', modality: 'audio', stream: true },
        { name: 'now', label: 'What plays', modality: 'text', stream: true },
    ],
    streams: [{ port: 'music', kind: 'audio', sampleRate: 48000, channels: 2 }],
    params: [
        { key: 'playing', label: 'Playing', type: 'status' },
        { key: 'model', label: 'Music Model', type: 'model', modalityFilter: 'music', default: 'YuE2-3B' },
        { key: 'style', label: 'Style', type: 'textarea', default: STYLE_DEFAULT,
            hint: 'Genre, instruments and mood. A change is heard 6–16 s later, at the next chunk it can still change.' },
        ...KNOBS.map((k) => ({ key: k.key, label: k.label, type: 'range', min: k.min, max: k.max, step: 0.05, default: 0, hint: k.hint })),
        { key: 'pace', label: 'Pace', type: 'select', options: ['steady', 'quick'], default: 'steady',
            hint: 'Steady: 10 s parts. Quick: 5 s parts that turn mid-part, for a pad dragged as it plays. Taken when it starts.' },
        { key: 'seed', label: 'Seed', type: 'number', min: 1, max: 1000000, step: 1, default: 1, hint: 'Taken when it starts.' },
        { key: 'voice', label: 'Voice', type: 'select', options: ['none', 'auto', ...VOCALISE_STYLES], default: 'none',
            optionLabels: { none: 'None (instrumental)', auto: 'Auto (suits the style)', ethereal: 'Ethereal (ooh, ah)',
                humming: 'Humming (mm, hmm)', rhythmic: 'Rhythmic scat (da, ba, la)', choir: 'Choir', hybrid: 'Hybrid (a hook on the chorus)' },
            hint: 'A wordless voice sung as an instrument: syllables, no words. Auto picks one to suit the style.' },
        { key: 'score', label: 'Score (ABC)', type: 'textarea', default: '',
            hint: 'An ABC score to lock to: its Q: is the tempo, and style changes bridge on its beat. Empty: free tempo.' },
    ],

    /** The page side: plays it (music_stream.js), and names what plays. */
    open(ctx) {
        const { openEngineStream } = require('./music_stream.js');
        const { createMediaValue } = require('../../ir/types.js');
        let tag = '';
        return openEngineStream(ctx, YUE2_ENDLESS_BLUEPRINT, {
            rate: 48000,
            status: endlessLines,
            name: () => tag,
            outputs(state) {
                if (!state || !state.tag || state.tag === tag) return {};
                tag = state.tag;
                return { now: createMediaValue('text', { text: tag }) };
            },
        });
    },

    async start(ctx) {
        const modelName = String(ctx.params.model || 'YuE2-3B');
        const vaeDir = findVae(ctx.store);
        if (!vaeDir) throw new Error('YuE2 decodes through its VAE (yue2-vae), which is not on this machine. Add it in Servers & Models.');
        ctx.emitProgress(0, 2, `Loading ${modelName}...`);
        const { yue, key: yueKey } = loadYue(ctx, modelName);
        const vaeKey = `yue2vae:${vaeDir}@${ctx.deviceIndex}`;
        ctx.emitProgress(1, 2, 'Loading its VAE...');
        const vae = cached(ctx, vaeKey, 'yue2-vae', 1024 ** 3, () => bro.music.loadVae(vaeDir, { decoderOnly: true }));
        pin(ctx, [yueKey, vaeKey], true);

        let style = styleOf(ctx.params, ctx.inputs);
        let knobs = knobsOf(ctx.params);
        const scoreOf = (params) => String(params.score || '').trim() || null;
        let score = scoreOf(ctx.params);
        // The wordless voice: its sheet is made again (a new hook) when the voice or the style changes.
        const seed0 = Math.max(1, Math.floor(Number(ctx.params.seed) || 1));
        let voiceSeed = seed0;
        const voiceOf = (params, styleText) => vocaliseSheet(String(params.voice || 'none'), styleText, voiceSeed);
        let voice = String(ctx.params.voice || 'none');
        let vocal = voiceOf(ctx.params, style);
        const tagWith = (tag) => (vocal ? `${tag} · ${vocal.name}` : tag);
        // Wired tags steer it in place of the style text; `sig` spots a new blend.
        const tagsOf = (inputs) => {
            const v = inputs && inputs.tags;
            const e = v ? tagEmbedsOf(v) : null;
            if (!e) return null;
            let sig = 0;
            for (let i = 0; i < e.length; i += 97) sig = (sig * 31 + Math.round(e[i] * 1e5)) | 0;
            const label = String(v.payload.label || 'tags');
            return { embeds: e, tag: label.length > 60 ? `${label.slice(0, 59)}…` : label, sig };
        };
        let tags = tagsOf(ctx.inputs);
        const pace = PACES[ctx.params.pace] ? String(ctx.params.pace) : 'steady';
        const chunkSeconds = (PACES[pace].chunkFrames || 250) / 25;
        const planned = new Map(); // tag -> { tag, chunk, seconds }
        let st = null;
        let lastState = 0;
        const pushState = (force) => {
            const now = Date.now();
            if (!st || (!force && now - lastState < 250)) return;
            lastState = now;
            ctx.emitState(Object.assign(stateOf(st, planned), { chunkSeconds, scoreLocked: Boolean(score) }));
        };

        st = yue.endless(Object.assign({}, PACES[pace], {
            vae,
            seed: Math.max(1, Math.floor(Number(ctx.params.seed) || 1)),
            target: Object.assign(tags ? { tagEmbeds: tags.embeds, tag: tagWith(tags.tag), knobs } : { style, tag: tagWith(tagOf(style)), knobs },
                score ? { score } : {}, vocal ? { vocalise: vocal.sheet } : {}),
            keepSeconds: 120,
            // Handed out this far ahead of the playhead the studio reports: past a
            // worker hop, a 100 ms tick and any layout or GC on the page thread.
            emitLeadSeconds: 1.5,
            decodeLeadSeconds: 2.5,
            onAudio: (a) => {
                const n = a.frames;
                const channels = [];
                for (let c = 0; c < a.channels; c++) channels.push(a.samples.slice(c * n, (c + 1) * n));
                ctx.emitStream('music', { channels, sampleRate: a.sampleRate, sample0: a.sample0 });
                pushState(false);
            },
            onEvent: (e) => {
                if (e.kind === 'planned') planned.set(e.tag, { tag: e.tag, chunk: e.chunk, seconds: e.seconds });
                if (e.kind === 'chunkStart' || e.kind === 'built') {
                    for (const [tag, p] of planned) if (e.chunk >= p.chunk && e.kind === 'chunkStart') planned.delete(tag);
                }
                if (e.kind === 'sampled' || e.kind === 'built' || e.kind === 'chunkStart' || e.kind === 'planned' ||
                    e.kind === 'styleChange' || e.kind === 'committed' || e.kind === 'discarded' || e.kind === 'branch' || e.kind === 'error') {
                    ctx.emitEvent({ kind: e.kind, chunk: e.chunk, branch: e.branch, tag: e.tag, sample: e.sample,
                        seconds: e.seconds, value: e.value, text: e.text || '' });
                    pushState(true);
                }
            },
            onDone: (d) => {
                pin(ctx, [yueKey, vaeKey], false);
                ctx.end(d && d.error ? new Error(d.error) : null);
            },
        }));
        ctx.emitProgress(2, 2, 'Playing');
        pushState(true);

        return {
            update({ params, inputs }) {
                const nextTags = tagsOf(inputs);
                const nextStyle = styleOf(params, inputs);
                const nextVoice = String(params.voice || 'none');
                const voiceMoved = nextVoice !== voice || (nextVoice === 'auto' && nextStyle !== style);
                if (voiceMoved) {
                    voice = nextVoice;
                    voiceSeed += 1;
                    vocal = voiceOf(params, nextStyle);
                }
                const voicePart = voiceMoved ? { vocalise: vocal ? vocal.sheet : null } : {};
                if (nextTags) {
                    if (!tags || nextTags.sig !== tags.sig || voiceMoved) {
                        st.setTarget(Object.assign({ tagEmbeds: nextTags.embeds, tag: tagWith(nextTags.tag) }, voicePart));
                    }
                } else if (nextStyle !== style || tags || voiceMoved) {
                    st.setTarget(Object.assign({ style: nextStyle, tagEmbeds: null, tag: tagWith(tagOf(nextStyle)) }, voicePart));
                }
                tags = nextTags;
                style = nextStyle;
                const nextKnobs = knobsOf(params);
                const moved = {};
                for (const k of Object.keys(nextKnobs)) if (nextKnobs[k] !== knobs[k]) moved[k] = nextKnobs[k];
                knobs = nextKnobs;
                if (Object.keys(moved).length) st.setKnobs(moved);
                const nextScore = scoreOf(params);
                if (nextScore !== score) { score = nextScore; st.setScore(score); }
                pushState(true);
            },
            setPlayhead(samples) {
                st.setPlayhead(samples);
            },
            act(action, args) {
                if (action === 'branch') {
                    const s = String(args.style || style);
                    return st.branch({ style: s, tag: tagOf(s) });
                }
                if (action === 'stats') return st.stats;
                if (action === 'commit') return st.commitBranch(Number(args.id));
                if (action === 'discard') return st.discardBranch(Number(args.id));
                if (action === 'save') return st.saveClip(Number(args.seconds) || 30, String(args.path));
                if (action === 'path') {
                    st.setPath((args.targets || []).map((t) => ({ style: String(t.style), tag: tagOf(String(t.style)), at: Number(t.at) })));
                    return true;
                }
                throw new Error(`Endless music has no action '${action}'.`);
            },
            stop() {
                if (st && st.running) st.stop();
            },
        };
    },
};

module.exports = { YUE2_ENDLESS_BLUEPRINT, MUSIC_TAGS_BLUEPRINT, KNOBS, TAGS_SPACE, tagEmbedsOf, loadYue };
