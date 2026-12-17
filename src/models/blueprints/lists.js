// Overloom Blueprints — lists: a script of rows, values collected under names, one picked
// by name, sounds joined end to end. A list wired where a step takes one item runs that
// step once per item (fabric/executor.js), so these few parts make a cast read a script:
// Script's speakers pick each line's voice from the collected voices, a voice step speaks
// each line, and Join Audio lays the lines end to end. Each row keeps its id, so a line
// retaken or edited is the only one that runs again.

'use strict';

const { createMediaValue, createList, isListValue, isMediaValue } = require('../../ir/types.js');

function textOf(v) {
    if (!v) return '';
    if (isMediaValue(v)) {
        const p = v.payload;
        return p && typeof p === 'object' ? String(p.text ?? '') : String(p ?? '');
    }
    return String(v);
}

const nameKey = (s) => String(s || '').trim().toLowerCase();

/** A table param's rows with their ids, the blank ones left out. */
function scriptRows(rows) {
    return (Array.isArray(rows) ? rows : [])
        .filter((r) => r && String(r.line || '').trim())
        .map((r, i) => ({ id: String(r.id || `row${i}`), speaker: String(r.speaker || '').trim(), line: String(r.line).trim() }));
}

const SCRIPT_BLUEPRINT = {
    id: 'list.script',
    version: '1',
    title: 'Script',
    category: 'Lists',
    kind: 'deterministic',
    modality: 'text',
    description: 'Lines and who says them, one row each. Its lines and speakers are lists: wired into a step that takes one, that step runs once per line.',
    inputs: [],
    outputs: [
        { name: 'lines', label: 'Lines', modality: 'text', list: true },
        { name: 'speakers', label: 'Speakers', modality: 'text', list: true },
    ],
    params: [
        {
            key: 'rows', label: 'Script', type: 'table',
            columns: [{ key: 'speaker', label: 'Speaker', width: 0.28 }, { key: 'line', label: 'Line' }],
            default: [
                { id: 'r1', speaker: 'Mara', line: 'Did you hear that?' },
                { id: 'r2', speaker: 'Ode', line: 'Only the wind. Go back to sleep.' },
                { id: 'r3', speaker: 'Mara', line: 'The wind does not knock twice.' },
            ],
        },
    ],
    async run(ctx) {
        const rows = scriptRows(ctx.params.rows);
        const ids = rows.map((r) => r.id);
        const text = (t) => createMediaValue('text', { text: t });
        return {
            lines: createList('text', rows.map((r) => text(r.line)), ids),
            speakers: createList('text', rows.map((r) => text(r.speaker)), ids),
        };
    },
};

const COLLECT_PORTS = ['a', 'b', 'c', 'd', 'e', 'f'];

const COLLECT_BLUEPRINT = {
    id: 'list.collect',
    version: '1',
    title: 'Collect',
    category: 'Lists',
    kind: 'deterministic',
    modality: 'list',
    description: 'Values wired in, gathered into one list under names (a cast: each speaker\'s voice under the speaker\'s name).',
    inputs: COLLECT_PORTS.map((name) => ({ name, label: name.toUpperCase(), accepts: ['*'], optional: true })),
    outputs: [{ name: 'list', label: 'List', modality: '*', list: true }],
    params: [
        { key: 'names', label: 'Names', type: 'text', default: 'Mara, Ode', hint: 'One name per input, in order (A, B, ...).' },
    ],
    async run(ctx) {
        const names = String(ctx.params.names || '').split(',').map((s) => s.trim());
        const items = [];
        const keys = [];
        COLLECT_PORTS.forEach((port, i) => {
            const v = ctx.inputs[port];
            if (v === undefined) return;
            items.push(v);
            keys.push(names[i] || port.toUpperCase());
        });
        const of = items.length ? items[0].modality : 'data';
        return { list: createList(of, items, keys) };
    },
};

const PICK_BLUEPRINT = {
    id: 'list.pick',
    version: '1',
    title: 'Pick',
    category: 'Lists',
    kind: 'deterministic',
    modality: '*',
    description: 'The item of a list under a name. Wire a list of names (a script\'s speakers) and it picks one per name.',
    inputs: [
        { name: 'from', label: 'From', accepts: ['*'], list: true },
        { name: 'name', label: 'Name', modality: 'text' },
    ],
    outputs: [{ name: 'item', label: 'Item', modality: '*' }],
    params: [],
    async run(ctx) {
        const from = ctx.inputs.from;
        if (!isListValue(from)) throw new Error('Pick needs a list wired into From.');
        const want = nameKey(textOf(ctx.inputs.name));
        const i = from.payload.keys.findIndex((k) => nameKey(k) === want);
        if (i < 0) throw new Error(`Nothing named '${textOf(ctx.inputs.name)}' (there is ${from.payload.keys.join(', ') || 'nothing'}).`);
        return { item: from.payload.items[i] };
    },
};

const JOIN_AUDIO_BLUEPRINT = {
    id: 'audio.join',
    version: '1',
    title: 'Join Audio',
    category: 'Audio & Voice',
    kind: 'deterministic',
    modality: 'audio',
    description: 'Sounds laid end to end, with a pause between them.',
    inputs: [{ name: 'parts', label: 'Sounds', modality: 'audio', list: true }],
    outputs: [{ name: 'audio', label: 'Audio', modality: 'audio' }],
    params: [
        { key: 'gap', label: 'Pause', type: 'range', min: 0, max: 2, step: 0.05, default: 0.35, hint: 'Seconds between sounds.' },
    ],
    async run(ctx) {
        const parts = (ctx.inputs.parts && ctx.inputs.parts.payload.items || []).map((v) => v && v.payload).filter((p) => p && p.samples);
        if (!parts.length) throw new Error('Join Audio has no sounds wired in.');
        const sr = parts[0].sampleRate || 24000;
        const gap = Math.round(Math.max(0, Number(ctx.params.gap ?? 0.35)) * sr);
        let n = 0;
        for (const p of parts) n += Math.round(p.samples.length * sr / (p.sampleRate || sr));
        n += gap * (parts.length - 1);
        const out = new Float32Array(n);
        const starts = [];
        let at = 0;
        for (const p of parts) {
            starts.push(at / sr);
            const ratio = (p.sampleRate || sr) / sr;
            const len = Math.round(p.samples.length / ratio);
            for (let i = 0; i < len; i++) out[at + i] = p.samples[Math.min(p.samples.length - 1, Math.floor(i * ratio))];
            at += len + gap;
        }
        return {
            audio: createMediaValue('audio', { sampleRate: sr, channels: 1, samples: out, starts }, { sampleRate: sr, channels: 1, durationSec: n / sr }),
        };
    },
};

module.exports = {
    SCRIPT_BLUEPRINT,
    COLLECT_BLUEPRINT,
    PICK_BLUEPRINT,
    JOIN_AUDIO_BLUEPRINT,
    scriptRows,
};
