// Overloom Blueprints — music.yue2_songs: whole songs (YuE2's song stream,
// docs/music-api.js YuE2Stream), one after another in the station's style,
// crossfaded, as a stream step. The next song is built while one plays, so a Skip
// event is instant once it is ready; a More event puts a new take of the playing
// song's request next. A change of style, voice or words is taken by the songs
// queued from then: the ones waiting are dropped and made again. Energy is heard
// on the playing song within a second; the other knobs from the next.
//
// start() is the engine, on the machine with the model (fabric/sessions.js); open()
// plays it in the page (music_stream.js). Outputs: the music, live; the song on air,
// whole once it is built (for Keep); its name.

'use strict';

const { createMediaValue } = require('../../ir/types.js');
const { VOCALISE_STYLES, songSheet } = require('./vocalise.js');
const { KNOBS, loadYue, TAGS_SPACE, tagEmbedsOf } = require('./live_music.js');
const { openEngineStream } = require('./music_stream.js');

// Wired tags (a pad's or map's blend) as the station in place of the style text:
// the embeds, a label for the songs' tags, and a signature that spots a new blend.
function tagsOf(inputs) {
    const v = inputs && inputs.tags;
    const e = v ? tagEmbedsOf(v) : null;
    if (!e) return null;
    let sig = 0;
    for (let i = 0; i < e.length; i += 97) sig = (sig * 31 + Math.round(e[i] * 1e5)) | 0;
    return { embeds: e, label: String(v.payload.label || 'tags'), sig };
}

const STYLE_DEFAULT = 'lo-fi hip hop, mellow electric piano, soft drums, warm tape saturation';
const RATE = 48000;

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

function findVae(store) {
    if (store.installed.size === 0) store.scanInstalled();
    for (const m of store.installed.values()) if (m.family === 'yue2-vae') return m.path;
    return store.find('yue2-vae');
}

// What the stream holds now, for the Stage: each song as a stretch of the
// program (seconds), the one on air, and the ones waiting.
function stateOf(st, voiceName) {
    const s = st.stats;
    const songs = (s.songs || []).map((g) => ({
        index: g.index, tag: g.tag, onAir: g.onAir, built: g.built, ready: g.ready,
        start: g.start >= 0 ? g.start / RATE : null, end: g.end >= 0 ? g.end / RATE : null,
        seconds: (g.estimateFrames || g.semanticFrames || 0) / 25,
    }));
    const onAir = songs.find((g) => g.onAir);
    return {
        kind: 'songs',
        onAirWhole: Boolean(onAir && onAir.built),
        playhead: s.playhead,
        tag: onAir ? onAir.tag : '',
        voice: voiceName,
        songs,
        segments: songs.filter((g) => g.start != null).map((g) => ({ tag: g.tag, start: g.start, end: g.end, how: g.built ? '' : 'being made' })),
        ahead: s.ahead || 0,
        readyAhead: s.readyAhead || 0,
        worstGapSeconds: s.worstGapSeconds || 0,
    };
}

// The song list for the step's status widget: on air, ready, being made.
function songLines(state) {
    if (!state) return { lines: [] };
    const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
    const lines = (state.songs || []).map((g) => ({
        text: `${g.tag}${g.seconds ? ` · ${mmss(g.seconds)}` : ''}`,
        kind: g.onAir ? 'on' : (g.built || g.ready ? 'ready' : 'making'),
        what: g.onAir ? 'On air' : (g.built || g.ready ? 'Ready' : 'Being made'),
    }));
    return { lines };
}

const YUE2_SONGS_BLUEPRINT = {
    id: 'music.yue2_songs',
    version: '2.0.0',
    title: 'Songs (YuE2)',
    category: 'Music',
    kind: 'stream',
    modality: 'audio',
    modelFilter: 'music',
    estimatedVramBytes: 9 * 1024 * 1024 * 1024,
    description: 'Whole songs one after another in a station\'s style, while the flow streams. Wire Buttons to Skip and More.',
    inputs: [
        { name: 'style', label: 'Style', modality: 'text', optional: true },
        { name: 'tags', label: 'Tags', modality: 'vector', space: TAGS_SPACE, optional: true },
        { name: 'skip', label: 'Skip', modality: 'event', optional: true, action: 'skip' },
        { name: 'more', label: 'More like this', modality: 'event', optional: true, action: 'more' },
    ],
    outputs: [
        { name: 'music', label: 'Music', modality: 'audio', stream: true },
        { name: 'song', label: 'Song on air', modality: 'audio', stream: true },
        { name: 'now', label: 'Its name', modality: 'text', stream: true },
    ],
    streams: [{ port: 'music', kind: 'audio', sampleRate: RATE, channels: 2 }],
    params: [
        { key: 'songs', label: 'Songs', type: 'status' },
        { key: 'model', label: 'Music Model', type: 'model', modalityFilter: 'music', default: 'YuE2-3B' },
        { key: 'style', label: 'Station', type: 'textarea', default: STYLE_DEFAULT,
            hint: 'Genre, instruments and mood. Songs queued after a change take it; the one playing finishes.' },
        { key: 'voice', label: 'Voice', type: 'select', options: ['none', 'auto', ...VOCALISE_STYLES], default: 'none',
            optionLabels: { none: 'None (instrumental)', auto: 'Auto (suits the style)', ethereal: 'Ethereal (ooh, ah)',
                humming: 'Humming (mm, hmm)', rhythmic: 'Rhythmic scat (da, ba, la)', choir: 'Choir', hybrid: 'Hybrid (a hook on the chorus)' },
            hint: 'A wordless voice sung as an instrument. Words of your own (below) take its place.' },
        { key: 'lyrics', label: 'Words', type: 'textarea', default: '',
            hint: 'Lyrics to sing, in sections: [Verse], [Chorus], [Bridge]. Empty: the voice above, or none.' },
        ...KNOBS.map((k) => ({ key: k.key, label: k.label, type: 'range', min: k.min, max: k.max, step: 0.05, default: 0, hint: k.hint })),
        { key: 'seed', label: 'Seed', type: 'number', min: 1, max: 1000000, step: 1, default: 1, hint: 'The first song\'s; each next song takes the next.' },
    ],

    /** The page side: plays the songs, and hands out the one on air whole once it is built. */
    open(ctx) {
        let tag = '';
        let arrived = null;  // the song on air, whole, not yet handed out
        let asked = -1;      // the song asked for
        return openEngineStream(ctx, YUE2_SONGS_BLUEPRINT, {
            rate: RATE,
            status: songLines,
            name: () => tag,
            outputs(state, link) {
                const out = {};
                const onAir = state && (state.songs || []).find((g) => g.onAir);
                if (onAir && onAir.tag !== tag) {
                    tag = onAir.tag;
                    out.now = createMediaValue('text', { text: tag });
                }
                // The song on air, whole (its own audio, no crossfades), once it is built.
                if (ctx.wired.has('song') && onAir && onAir.built && onAir.index !== asked) {
                    asked = onAir.index;
                    link.act('song', { song: onAir.index }).then((a) => {
                        if (!a) return;
                        const n = a.left.length;
                        const mono = new Float32Array(n);
                        for (let i = 0; i < n; i++) mono[i] = 0.5 * (a.left[i] + a.right[i]);
                        arrived = createMediaValue('audio', { samples: mono, channels: [a.left, a.right], sampleRate: a.sampleRate, tag: a.tag },
                            { sampleRate: a.sampleRate, channels: 2, durationSec: n / a.sampleRate });
                    }, () => { asked = -1; });
                }
                if (arrived) { out.song = arrived; arrived = null; }
                return out;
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
        let vae = ctx.weightCache ? ctx.weightCache.get(vaeKey) : null;
        if (!vae) {
            vae = bro.music.loadVae(vaeDir, { decoderOnly: true });
            if (ctx.weightCache) ctx.weightCache.put(vaeKey, { modelId: 'yue2-vae', deviceIndex: ctx.deviceIndex, bytes: 1024 ** 3, value: vae, dispose: () => {} });
        }
        const pin = (on) => { if (ctx.weightCache && ctx.weightCache.pin) for (const k of [yueKey, vaeKey]) ctx.weightCache.pin(k, on); };
        pin(true);

        let params = ctx.params;
        let inputs = ctx.inputs;
        let seed = Math.max(1, Math.floor(Number(params.seed) || 1));
        let count = 0;
        let voiceName = '';
        const requests = new Map(); // song index (queue order) -> its request, for More like this
        let queued = 0;             // songs enqueued: the next one's index
        // A song as the station stands now: its style, its sheet, its seed.
        const songNow = (seedOf) => {
            const style = styleOf(params, inputs);
            const tags = tagsOf(inputs);
            const sheet = songSheet(String(params.voice || 'none'), tags ? tags.label : style, seedOf, String(params.lyrics || ''));
            voiceName = sheet.name;
            count += 1;
            // A blend's label reads "jazz trio 62% · ambient 38%": its lead style names the song.
            const first = (tags ? tags.label.split(' · ')[0] : style).split(',')[0].trim();
            const tag = `${first.length > 28 ? `${first.slice(0, 27)}…` : first}${sheet.name ? ` · ${sheet.name}` : ''} #${count}`;
            const song = { style, lyrics: sheet.sheet, cot: 'full', seed: seedOf, tag };
            if (tags) song.tagEmbeds = tags.embeds;
            return song;
        };
        let st = null;
        const enqueue = (song, next) => {
            requests.set(queued++, song);
            if (next) st.enqueueNext(song); else st.enqueue(song);
        };
        let lastState = 0;
        const pushState = (force) => {
            const now = Date.now();
            if (!st || (!force && now - lastState < 250)) return;
            lastState = now;
            ctx.emitState(stateOf(st, voiceName));
        };

        const firstSong = songNow(seed);
        requests.set(queued++, firstSong);
        st = yue.stream({
            vae,
            songs: [firstSong],
            radio: false,          // each want is answered here, from the station as it stands
            aheadSongs: 1,
            keepPlayed: 2,
            knobs: knobsOf(params),
            emitLeadSeconds: 1.5,
            onAudio: (a) => {
                const n = a.frames;
                const channels = [];
                for (let c = 0; c < a.channels; c++) channels.push(a.samples.slice(c * n, (c + 1) * n));
                ctx.emitStream('music', { channels, sampleRate: a.sampleRate, sample0: a.sample0 });
                pushState(false);
            },
            onEvent: (e) => {
                if (e.kind === 'want') {
                    for (let i = 0; i < Math.max(1, e.value || 1); i++) enqueue(songNow(++seed), false);
                }
                if (e.kind === 'songStart' || e.kind === 'songEnd' || e.kind === 'built' || e.kind === 'dropped' || e.kind === 'error' || e.kind === 'saved') {
                    ctx.emitEvent({ kind: e.kind, song: e.song, tag: e.tag, sample: e.sample, seconds: e.seconds, value: e.value, text: e.text || '' });
                    pushState(true);
                }
            },
            onDone: (d) => {
                pin(false);
                ctx.end(d && d.error ? new Error(d.error) : null);
            },
        });
        ctx.emitProgress(2, 2, 'Playing');
        pushState(true);

        let knobs = knobsOf(params);
        const stationOf = (p, i) => {
            const t = tagsOf(i);
            return `${t ? `tags:${t.sig}` : styleOf(p, i)}\n${p.voice || 'none'}\n${p.lyrics || ''}`;
        };
        let station = stationOf(params, inputs);

        return {
            update(next) {
                params = next.params;
                inputs = next.inputs;
                const nextKnobs = knobsOf(params);
                const moved = {};
                for (const k of Object.keys(nextKnobs)) if (nextKnobs[k] !== knobs[k]) moved[k] = nextKnobs[k];
                knobs = nextKnobs;
                if (moved.energy !== undefined) st.setLiveEnergy(moved.energy);
                if (Object.keys(moved).length) st.setKnobs(moved);
                const nextStation = stationOf(params, inputs);
                // A new station: the waiting songs were made for the old one; drop them, and
                // the want that follows is answered with the new one.
                if (nextStation !== station) { station = nextStation; st.flushQueue(); }
                else if (Object.keys(moved).some((k) => k !== 'energy')) st.flushQueue();
                pushState(true);
            },
            setPlayhead(samples) {
                st.setPlayhead(samples);
            },
            act(action, args) {
                if (action === 'skip') { st.skip(); return true; }
                if (action === 'skipTo') { st.skipTo(Number(args.song)); return true; }
                if (action === 'more') {
                    // The song on air, again with the next seed: its style and words, a new take.
                    const s = st.stats.songs.find((g) => g.onAir);
                    const like = s ? requests.get(s.index) : null;
                    if (!like) return false;
                    count += 1;
                    enqueue(Object.assign({}, like, { seed: ++seed, tag: `${like.tag.replace(/ #\d+$/, '')} #${count}` }), true);
                    pushState(true);
                    return true;
                }
                if (action === 'song') {
                    // The song on air (or args.song), whole: its own audio, no crossfades.
                    const songs = st.stats.songs || [];
                    const s = args.song != null ? songs.find((g) => g.index === Number(args.song)) : songs.find((g) => g.onAir);
                    if (!s) throw new Error('No song is playing.');
                    if (!s.built) throw new Error('This song is still being made; keep it once the deck says it is whole.');
                    const a = st.getAudio(s.index);
                    if (!a) throw new Error('This song\'s audio is no longer held.');
                    const n = a.frames;
                    return { left: a.samples.slice(0, n), right: a.samples.slice(n, 2 * n), sampleRate: a.sampleRate, tag: s.tag };
                }
                if (action === 'stats') return st.stats;
                throw new Error(`Song radio has no action '${action}'.`);
            },
            stop() {
                if (st && st.running) st.stop();
            },
        };
    },
};

module.exports = { YUE2_SONGS_BLUEPRINT };
