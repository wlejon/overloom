// Overloom — models describe themselves. Each model on a machine enters a flow as its own
// steps, read from the model: what each step takes, what it gives, and what can be
// turned. An architecture adapter (one per architecture bro runs, never per use) reads a
// model's folder and answers its steps; a control pack (data) adds the controls research
// found. A new model of a known architecture, or new pack data, needs no code here.
//
//   archOf(entry)                       the adapter for a store entry, or null
//   modelSteps(entry, store)            [step]: { key, title, doc, inputs, outputs, kind, run|open }
//   addModelBlueprints(registry, models, store)   one blueprint per model step
//
// A step's input: { name, label, type, default?, min?, max?, step?, options?, space?,
// doc?, after? }. type is a value kind (text, number, choice, toggle, image, mask, audio,
// clip, list, event, or a model's own: latent, voice, ...). An input with a default is
// set on the node itself until something is wired into it. `after: '<input>'` shows it
// only once that input is wired (a picture's "how far to go" needs the picture).

'use strict';

const ADAPTERS = [
    require('./diffusion.js'),
    require('./yue2.js'),
    require('./qwen_tts.js'),
    require('./lm.js'),
    require('./triposplat.js'),
    require('./parakeet.js'),
];

function archOf(entry) {
    if (!entry) return null;
    for (const a of ADAPTERS) {
        try { if (a.matches(entry)) return a; } catch (_) {}
    }
    return null;
}

function modelSteps(entry, store) {
    const a = archOf(entry);
    if (!a) return [];
    try { return a.steps(entry, store) || []; } catch (e) { return []; }
}

// The kinds a value of the IR carries (types.js modalities).
const MODALITY_OF = {
    text: 'text', number: 'number', choice: 'text', toggle: 'number', image: 'image', mask: 'mask',
    audio: 'audio', clip: 'clip', list: 'list', event: 'event', scene3d: 'scene3d', guide: 'control',
};
const INLINE = new Set(['text', 'number', 'choice', 'toggle']);

function portOf(p) {
    const modality = MODALITY_OF[p.type] || (p.space ? 'vector' : 'data');
    const port = { name: p.name, label: p.label || p.name, modality, optional: true };
    if (p.space) port.space = p.space;
    if (p.doc) port.doc = p.doc;
    if (p.stream) port.stream = true;
    return port;
}

function paramOf(p) {
    const type = p.type === 'number' ? 'range' : p.type === 'choice' ? 'select' : p.type === 'toggle' ? 'toggle' :
        p.long ? 'textarea' : 'text';
    const out = { key: p.name, label: p.label || p.name, type, default: p.default };
    for (const k of ['min', 'max', 'step', 'options', 'doc', 'after', 'more', 'group', 'replacedBy']) if (p[k] !== undefined) out[k] = p[k];
    return out;
}

/** The value of input `p`: what is wired in, else what the node holds. */
function valueOf(ctx, p) {
    const v = ctx.inputs[p.name];
    if (v !== undefined && v !== null) {
        if (!INLINE.has(p.type)) return v;
        const pl = v.payload !== undefined ? v.payload : v;
        if (p.type === 'text' || p.type === 'choice') return typeof pl === 'string' ? pl : String(pl.text ?? pl.value ?? '');
        const n = typeof pl === 'number' ? pl : Number(pl.value ?? pl);
        return Number.isFinite(n) ? n : p.default;
    }
    const held = ctx.params[p.name];
    return held === undefined ? (INLINE.has(p.type) ? p.default : null) : held;
}

function stepBlueprint(entry, adapter, step) {
    const inputs = step.inputs || [];
    return {
        id: `model:${entry.id}:${step.key}`,
        version: `${adapter.version || '1'}.${step.version || '1'}`,
        title: `${entry.name || entry.id} · ${step.title}`,
        category: 'Models',
        kind: step.kind || 'model',
        modality: (step.outputs && step.outputs[0] && MODALITY_OF[step.outputs[0].type]) || 'data',
        model: { id: entry.id, name: entry.name || entry.id, arch: adapter.id, step: step.key },
        estimatedVramBytes: step.bytes || 0,
        description: step.doc || '',
        inputs: inputs.map(portOf),
        outputs: (step.outputs || []).map(portOf),
        params: inputs.filter((p) => INLINE.has(p.type)).map(paramOf),
        // ctx.modelId names what it loads in the weight cache, so a router can send the next
        // run of this model where it is already loaded.
        run: step.run ? (ctx) => inTurn(entry.path || entry.id, () => step.run(Object.assign(ctx, { modelId: entry.id }), readAll(ctx, inputs), entry)) : undefined,
        open: step.open ? (ctx) => step.open(ctx, (name) => valueOf(ctx, inputs.find((p) => p.name === name)), entry) : undefined,
        start: step.start,
    };
}

// Runs of one model on this machine take turns: a model holds one set of weights and its
// state on the GPU, and two flows (a queue making the next song while an edit remakes
// another) would otherwise ask it for two things at once.
const turns = new Map();
function inTurn(key, fn) {
    const prev = turns.get(key) || Promise.resolve();
    const run = prev.then(() => fn(), () => fn());
    const tail = run.catch(() => {});
    turns.set(key, tail);
    tail.then(() => { if (turns.get(key) === tail) turns.delete(key); });
    return run;
}

function readAll(ctx, inputs) {
    const v = {};
    for (const p of inputs) v[p.name] = valueOf(ctx, p);
    return v;
}

/** Register a blueprint for every step of every model `models` lists (store catalog entries). */
function addModelBlueprints(registry, models, store) {
    for (const bp of registry.list()) if (bp.id.startsWith('model:')) registry.map.delete(bp.id);
    // One folder is one model, however many catalog entries reach it (a known id, a linked path).
    // Of those, the one with a name of its own is kept, not one whose id is its path.
    const byPlace = new Map();
    const isPath = (id) => /[\\/]/.test(String(id || ''));
    for (const entry of models || []) {
        if (!entry || entry.installed === false) continue;
        const where = String(entry.path || entry.id).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        const had = byPlace.get(where);
        if (!had || (isPath(had.id) && !isPath(entry.id))) byPlace.set(where, entry);
    }
    for (const entry of byPlace.values()) {
        const a = archOf(entry);
        if (!a) continue;
        for (const step of modelSteps(entry, store)) registry.register(stepBlueprint(entry, a, step));
    }
}

module.exports = { archOf, modelSteps, addModelBlueprints, stepBlueprint, valueOf, ADAPTERS };
