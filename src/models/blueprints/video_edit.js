// Overloom Blueprints — video editing: a video file as a clip, and a Timeline that lays
// clips, sounds and pictures on tracks. The timeline is a value (modality 'timeline'):
// what plays when, from which source and which part of it. Play Timeline
// (timeline_player.js) turns it into live pictures and sound, so every live step is an
// effect on an edit, and Render Video writes it to a file.
//
// A timeline value's payload:
//   { width, height, duration,
//     sources: { key: { kind: 'video'|'audio'|'image', title, duration, value } },
//     tracks: [ { id, kind: 'video'|'audio', items: [ { id, source, at, in, out, fade, volume } ] } ] }
// An item plays source time [in, out) starting at timeline time `at`; `fade` seconds of
// fade at each end (two overlapping items crossfade); later tracks lie over earlier ones.

'use strict';

const { createMediaValue, isListValue } = require('../../ir/types.js');

const STILL_SECONDS = 3;

const VIDEO_FILE_BLUEPRINT = {
    id: 'video.file',
    version: '1',
    title: 'Video File',
    category: 'Video',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'clip',
    description: 'A video file on this machine as a clip: its pictures and its sound.',
    inputs: [],
    outputs: [{ name: 'clip', label: 'Clip', modality: 'clip' }],
    params: [{ key: 'path', label: 'File', type: 'text', default: '', hint: 'A .webm video on this machine.' }],
    async run(ctx) {
        const file = String(ctx.params.path || '').trim();
        if (!file) throw new Error('Choose a video file in Video File\'s settings.');
        if (typeof bro === 'undefined' || !bro.media || typeof bro.media.openVideo !== 'function') {
            throw new Error('This machine cannot read video files.');
        }
        const r = bro.media.openVideo(file);
        const name = file.split(/[\\/]/).pop();
        return {
            clip: createMediaValue('clip', { path: file, title: name }, {
                width: r.width, height: r.height, fps: r.frameRate || 30, durationSec: r.duration,
            }),
        };
    },
};

/** What a value placed on a timeline is: its kind, length and name. */
function sourceOf(value, key) {
    if (!value || !value.payload) return null;
    // Named as it was collected ("sunrise"), else as the file or step named it.
    const p = Object.assign({}, value.payload, /^\d+$/.test(key) ? {} : { title: key });
    if (value.modality === 'clip') {
        const frames = Array.isArray(p.frames) ? p.frames.length : 0;
        const fps = p.fps || value.fps;
        const duration = value.durationSec || (frames && fps ? frames / fps : 0);
        return { kind: 'video', title: p.title || key, duration: duration || STILL_SECONDS, value };
    }
    if (value.modality === 'audio' && p.samples) {
        return { kind: 'audio', title: p.title || key, duration: p.samples.length / (p.sampleRate || 48000), value };
    }
    if (value.modality === 'image') return { kind: 'image', title: p.title || key, duration: STILL_SECONDS, value };
    return null;
}

/** Every value in what is wired into a Timeline, as sources under their names. */
function sourcesOf(list) {
    const sources = {};
    if (!list) return sources;
    const items = isListValue(list) ? list.payload.items : [list];
    const keys = isListValue(list) ? list.payload.keys : ['0'];
    items.forEach((v, i) => {
        const s = sourceOf(v, keys[i]);
        if (s) sources[keys[i]] = s;
    });
    return sources;
}

/**
 * The edit: the tracks saved in the Timeline's settings, with every source not yet on
 * them added at the end of the first track of its kind (so wiring clips in gives a
 * playable edit at once), and items whose source is gone left out.
 */
function layoutTracks(saved, sources) {
    const tracks = (saved && Array.isArray(saved.tracks) ? saved.tracks : []).map((t) => ({
        id: String(t.id),
        kind: t.kind === 'audio' ? 'audio' : 'video',
        items: (t.items || []).filter((it) => sources[it.source]).map((it) => ({
            id: String(it.id || `${it.source}@${it.at}`),
            source: String(it.source),
            at: Math.max(0, Number(it.at) || 0),
            in: Math.max(0, Number(it.in) || 0),
            out: Math.max(0, Number(it.out) || 0),
            fade: Math.max(0, Number(it.fade) || 0),
            volume: it.volume === undefined ? 1 : Math.max(0, Number(it.volume)),
        })).filter((it) => it.out > it.in),
    }));
    // A source deleted from the edit stays out while it stays wired.
    const placed = new Set(saved && Array.isArray(saved.removed) ? saved.removed : []);
    for (const t of tracks) for (const it of t.items) placed.add(it.source);
    const first = (kind) => {
        let t = tracks.find((x) => x.kind === kind);
        if (!t) { t = { id: kind === 'audio' ? 'a1' : 'v1', kind, items: [] }; tracks.push(t); }
        return t;
    };
    for (const [key, s] of Object.entries(sources)) {
        if (placed.has(key)) continue;
        const t = first(s.kind === 'audio' ? 'audio' : 'video');
        const end = t.items.reduce((e, it) => Math.max(e, it.at + (it.out - it.in)), 0);
        t.items.push({ id: `${key}@${end.toFixed(3)}`, source: key, at: end, in: 0, out: s.duration, fade: 0, volume: 1 });
    }
    // Video tracks first (bottom to top), then sound.
    tracks.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'video' ? -1 : 1));
    return tracks;
}

const SIZES = { '640x360': [640, 360], '1280x720': [1280, 720], '1920x1080': [1920, 1080], '1080x1080': [1080, 1080], '1080x1920': [1080, 1920] };

const TIMELINE_BLUEPRINT = {
    id: 'video.timeline',
    version: '1',
    title: 'Timeline',
    category: 'Video',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'timeline',
    description: 'Clips, sounds and pictures laid on tracks: what plays when. Edit it on the Stage.',
    inputs: [{ name: 'clips', label: 'Clips', modality: '*', list: true }],
    outputs: [{ name: 'timeline', label: 'Timeline', modality: 'timeline' }],
    params: [
        { key: 'size', label: 'Frame', type: 'select', options: Object.keys(SIZES), default: '1280x720' },
        { key: 'edit', label: 'Edit', type: 'timeline', input: 'clips', default: null },
    ],
    async run(ctx) {
        const sources = sourcesOf(ctx.inputs.clips);
        const tracks = layoutTracks(ctx.params.edit, sources);
        let duration = 0;
        for (const t of tracks) for (const it of t.items) duration = Math.max(duration, it.at + (it.out - it.in));
        const [width, height] = SIZES[ctx.params.size] || SIZES['1280x720'];
        return {
            timeline: createMediaValue('timeline', { width, height, duration, sources, tracks }, { width, height, durationSec: duration }),
        };
    },
};

module.exports = { VIDEO_FILE_BLUEPRINT, TIMELINE_BLUEPRINT, layoutTracks, sourceOf, sourcesOf };
