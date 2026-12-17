// Overloom Blueprints — live music: steps that keep playing once started
// (fabric/sessions.js).
//   music.yue2_endless   YuE2's endless stream, one piece of music made 10 s at a
//                        time and steered while it plays (docs/music-endless-api.js)
//
// Changing the style, a knob or the wired style text while it plays steers
// it: a style is heard from the open chunk (6-16 s later; state.planned says
// when), energy within about a second, the other knobs from the open chunk.

'use strict';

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

const YUE2_ENDLESS_BLUEPRINT = {
    id: 'music.yue2_endless',
    version: '1.0.0',
    title: 'Endless Music (YuE2)',
    category: 'Music',
    kind: 'session',
    modality: 'audio',
    modelFilter: 'music',
    estimatedVramBytes: 9 * 1024 * 1024 * 1024,
    description: 'An endless instrumental stream that goes where it is steered: change the style or a knob while it plays.',
    inputs: [{ name: 'style', label: 'Style', modality: 'text', optional: true }],
    outputs: [{ name: 'music', label: 'Music', modality: 'audio', stream: true }],
    streams: [{ port: 'music', kind: 'audio', sampleRate: 48000, channels: 2 }],
    params: [
        { key: 'model', label: 'Music Model', type: 'model', modalityFilter: 'music', default: 'YuE2-3B' },
        { key: 'style', label: 'Style', type: 'textarea', default: STYLE_DEFAULT,
            hint: 'Genre, instruments and mood. A change is heard 6–16 s later, at the next chunk it can still change.' },
        ...KNOBS.map((k) => ({ key: k.key, label: k.label, type: 'range', min: k.min, max: k.max, step: 0.05, default: 0, hint: k.hint })),
        { key: 'seed', label: 'Seed', type: 'number', min: 1, max: 1000000, step: 1, default: 1, hint: 'Taken when it starts.' },
    ],

    async start(ctx) {
        if (typeof bro === 'undefined' || !bro.music || typeof bro.music.loadYuE2 !== 'function') {
            throw new Error('bro.music (YuE2) is not available on this machine');
        }
        const modelName = String(ctx.params.model || 'YuE2-3B');
        const modelDir = ctx.store ? ctx.store.find(modelName) : null;
        if (!modelDir) throw new Error(`Music model '${modelName}' is not on this machine. Add it in Servers & Models.`);
        const vaeDir = findVae(ctx.store);
        if (!vaeDir) throw new Error('YuE2 decodes through its VAE (yue2-vae), which is not on this machine. Add it in Servers & Models.');

        const yueKey = `yue2:${modelDir}@${ctx.deviceIndex}`;
        const vaeKey = `yue2vae:${vaeDir}@${ctx.deviceIndex}`;
        ctx.emitProgress(0, 2, `Loading ${modelName}...`);
        const yue = cached(ctx, yueKey, modelName, 7 * 1024 ** 3, () => bro.music.loadYuE2(modelDir, { arWeights: 'int8' }));
        ctx.emitProgress(1, 2, 'Loading its VAE...');
        const vae = cached(ctx, vaeKey, 'yue2-vae', 1024 ** 3, () => bro.music.loadVae(vaeDir, { decoderOnly: true }));
        pin(ctx, [yueKey, vaeKey], true);

        let style = styleOf(ctx.params, ctx.inputs);
        let knobs = knobsOf(ctx.params);
        const planned = new Map(); // tag -> { tag, chunk, seconds }
        let st = null;
        let lastState = 0;
        const pushState = (force) => {
            const now = Date.now();
            if (!st || (!force && now - lastState < 250)) return;
            lastState = now;
            ctx.emitState(stateOf(st, planned));
        };

        st = yue.endless({
            vae,
            seed: Math.max(1, Math.floor(Number(ctx.params.seed) || 1)),
            target: { style, tag: tagOf(style), knobs },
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
                    e.kind === 'styleChange' || e.kind === 'committed' || e.kind === 'branch' || e.kind === 'error') {
                    ctx.emitEvent({ kind: e.kind, chunk: e.chunk, branch: e.branch, tag: e.tag, sample: e.sample,
                        seconds: e.seconds, value: e.value, text: e.text || '' });
                    pushState(true);
                }
            },
            onDone: (d) => {
                pin(ctx, [yueKey, vaeKey], false);
                ctx.end(d && d.error ? new Error(d.error) : null);
            },
        });
        ctx.emitProgress(2, 2, 'Playing');
        pushState(true);

        return {
            update({ params, inputs }) {
                const nextStyle = styleOf(params, inputs);
                if (nextStyle !== style) {
                    style = nextStyle;
                    st.setTarget({ style, tag: tagOf(style) });
                }
                const nextKnobs = knobsOf(params);
                const moved = {};
                for (const k of Object.keys(nextKnobs)) if (nextKnobs[k] !== knobs[k]) moved[k] = nextKnobs[k];
                knobs = nextKnobs;
                if (Object.keys(moved).length) st.setKnobs(moved);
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

module.exports = { YUE2_ENDLESS_BLUEPRINT, KNOBS };
