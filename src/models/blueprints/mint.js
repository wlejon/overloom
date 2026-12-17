// Overloom Blueprints — minting: a direction made from examples, kept by name so
// any flow can use it again.
//   vector.mint    the direction from A to B (B − A): raw, unit length, or at the
//                  examples' own length; with a name, it is kept on the machine
//   vector.saved   a kept vector, by name
//
// A kept vector is <models>/.vectors/<name>.json:
//   { format: 'overloom-vector/1', name, space, label, values, rowNorms?, made: { at, from, to, mode } }
// on the machine that ran the step (a server's own models folder for a run there).

'use strict';

const fs = require('fs');
const path = require('path');
const { createVector, vectorValues } = require('../../ir/types.js');

const FORMAT = 'overloom-vector/1';

function vectorsDir(store) {
    if (!store || typeof store.getPrimaryInstallDir !== 'function') throw new Error('No models folder to keep vectors in.');
    return path.join(store.getPrimaryInstallDir(), '.vectors');
}

/** A name as a file name: letters, digits, dot, dash and underscore. */
function slug(name) {
    const s = String(name || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    if (!s) throw new Error('Give the vector a name.');
    return s;
}

function saveVector(store, name, value, made = {}) {
    const dir = vectorsDir(store);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${slug(name)}.json`);
    const doc = {
        format: FORMAT,
        name: String(name).trim(),
        space: value.space || '*',
        label: (value.payload && value.payload.label) || String(name).trim(),
        values: Array.from(vectorValues(value)),
        made: Object.assign({ at: new Date().toISOString() }, made),
    };
    if (value.payload && Array.isArray(value.payload.rowNorms)) doc.rowNorms = value.payload.rowNorms;
    fs.writeFileSync(file, JSON.stringify(doc));
    return file;
}

/** The kept vectors on this machine: [{ name, space, dim, file }], optionally of one space. */
function listVectors(store, space = null) {
    let dir;
    try { dir = vectorsDir(store); } catch (_) { return []; }
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.json')) continue;
        try {
            const doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
            if (doc.format !== FORMAT) continue;
            if (space && doc.space !== space && doc.space !== '*') continue;
            out.push({ name: doc.name, space: doc.space, dim: doc.values.length, file: path.join(dir, f) });
        } catch (_) { /* not one of ours */ }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

function loadVector(store, name) {
    const file = path.join(vectorsDir(store), `${slug(name)}.json`);
    if (!fs.existsSync(file)) {
        const have = listVectors(store).map((v) => v.name);
        throw new Error(`No kept vector named '${name}'${have.length ? ` (kept here: ${have.join(', ')})` : ''}.`);
    }
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    return createVector(doc.space, doc.values, { label: doc.label || doc.name, rowNorms: doc.rowNorms });
}

function norm(v) { let s = 0; for (let i = 0; i < v.length; i++) s += v[i] * v[i]; return Math.sqrt(s); }

/** B − A, as `mode`: 'raw', 'unit' (length 1) or 'match' (the mean length of A and B). */
function mintDirection(a, b, mode = 'raw') {
    if (a.length !== b.length) throw new Error(`A and B differ in size (${a.length} and ${b.length}).`);
    const d = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) d[i] = b[i] - a[i];
    if (mode === 'raw') return d;
    const n = norm(d);
    if (n === 0) throw new Error('A and B are the same, so there is no direction between them.');
    const to = mode === 'match' ? (norm(a) + norm(b)) / 2 : 1;
    for (let i = 0; i < d.length; i++) d[i] *= to / n;
    return d;
}

const MINT_BLUEPRINT = {
    id: 'vector.mint',
    version: '1.0.0',
    title: 'Mint Direction',
    category: 'Vectors',
    kind: 'deterministic',
    modality: 'vector',
    description: 'The direction from A to B (B − A): add it to another vector with Weighted Sum to move that one the same way. Name it to keep it.',
    inputs: [
        { name: 'a', label: 'From (A)', modality: 'vector' },
        { name: 'b', label: 'To (B)', modality: 'vector' },
    ],
    outputs: [{ name: 'direction', label: 'Direction', modality: 'vector' }],
    params: [
        { key: 'mode', label: 'Length', type: 'select', options: ['raw', 'unit', 'match'], default: 'raw',
            hint: 'Raw: B − A as it is. Unit: length 1. Match: as long as A and B themselves.' },
        { key: 'name', label: 'Keep as', type: 'text', default: '',
            hint: 'Give it a name to keep it on this machine; a Saved Vector step brings it back.' },
    ],
    async run(ctx) {
        const A = ctx.inputs.a, B = ctx.inputs.b;
        if (!A || !B) throw new Error('Connect the two examples: where the direction starts (A) and where it goes (B).');
        if (A.space && B.space && A.space !== '*' && B.space !== '*' && A.space !== B.space) {
            throw new Error(`A is a ${A.space} vector and B a ${B.space} one.`);
        }
        const space = A.space && A.space !== '*' ? A.space : B.space;
        const mode = ['raw', 'unit', 'match'].includes(ctx.params.mode) ? ctx.params.mode : 'raw';
        const la = (A.payload && A.payload.label) || 'A', lb = (B.payload && B.payload.label) || 'B';
        const name = String(ctx.params.name || '').trim();
        const direction = createVector(space, mintDirection(vectorValues(A), vectorValues(B), mode), { label: name || `${la} → ${lb}` });
        if (name) saveVector(ctx.store, name, direction, { from: la, to: lb, mode });
        return { direction };
    },
};

const SAVED_BLUEPRINT = {
    id: 'vector.saved',
    version: '1.0.0',
    title: 'Saved Vector',
    category: 'Vectors',
    kind: 'deterministic',
    modality: 'vector',
    description: 'A vector kept on this machine by name (a minted direction).',
    inputs: [],
    outputs: [{ name: 'vector', label: 'Vector', modality: 'vector' }],
    params: [{ key: 'name', label: 'Name', type: 'text', default: '', hint: 'The name it was kept as.' }],
    async run(ctx) {
        const name = String(ctx.params.name || '').trim();
        if (!name) {
            const have = listVectors(ctx.store).map((v) => v.name);
            throw new Error(have.length ? `Pick a kept vector: ${have.join(', ')}.` : 'No vectors are kept on this machine yet; name one in a Mint Direction step.');
        }
        return { vector: loadVector(ctx.store, name) };
    },
};

module.exports = { MINT_BLUEPRINT, SAVED_BLUEPRINT, mintDirection, saveVector, loadVector, listVectors };
