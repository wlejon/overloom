// Overloom IR — First-class multi-modal value types and port compatibility.
// Zero DOM, zero GPU dependency. Runs identically in Main, Worker, and bro-server.

'use strict';

const MODALITIES = Object.freeze({
    image:     { id: 'image',     label: 'Image',     badge: 'IMG', color: '#38bdf8' },
    clip:      { id: 'clip',      label: 'Clip',      badge: 'VID', color: '#a78bfa' },
    audio:     { id: 'audio',     label: 'Audio',     badge: 'AUD', color: '#34d399' },
    scene3d:   { id: 'scene3d',   label: 'Scene 3D',  badge: '3D',  color: '#f59e0b' },
    text:      { id: 'text',      label: 'Text',      badge: 'TXT', color: '#94a3b8' },
    number:    { id: 'number',    label: 'Number',    badge: 'NUM', color: '#e2e8f0' },
    latent:    { id: 'latent',    label: 'Latent',    badge: 'LAT', color: '#fb7185' },
    condition: { id: 'condition', label: 'Condition', badge: 'CND', color: '#f472b6' },
    mask:      { id: 'mask',      label: 'Mask',      badge: 'MSK', color: '#e2e8f0' },
    control:   { id: 'control',   label: 'Control',   badge: 'CTL', color: '#facc15' },
    vector:    { id: 'vector',    label: 'Vector',    badge: 'VEC', color: '#c084fc' },
    data:      { id: 'data',      label: 'Data',      badge: 'DAT', color: '#64748b' },
    list:      { id: 'list',      label: 'List',      badge: 'LST', color: '#2dd4bf' },
    timeline:  { id: 'timeline',  label: 'Timeline',  badge: 'TL',  color: '#fb923c' },
    // Something happened (a button pressed): payload { count }, the times so far, so a
    // step that reads it once a tick misses none.
    event:     { id: 'event',     label: 'Event',     badge: 'EVT', color: '#f97316' },
});

const MODALITY_LIST = Object.freeze(Object.keys(MODALITIES));

function isModality(name) {
    return typeof name === 'string' && Object.prototype.hasOwnProperty.call(MODALITIES, name);
}

function getModalityInfo(name) {
    return MODALITIES[name] || MODALITIES.data;
}

/**
 * Checks whether an output port can wire into an input port.
 * Enforces modality compatibility and optional latent/condition space tags
 * (e.g. space 'sd15' vs 'flux'; '*' or omitted matches any space).
 */
function canConnectPorts(outPort, inPort) {
    if (!outPort || !inPort) return { ok: false, reason: 'Missing port descriptor' };
    // A list's items connect as one of them would: a list into a port for one item runs
    // the step once per item; one item into a list port is a list of one.

    const outType = outPort.modality || 'data';
    const inTypes = Array.isArray(inPort.accepts)
        ? inPort.accepts
        : [inPort.modality || 'data'];

    // An output of any modality ('*': a list's item picked by name) wires anywhere; the step
    // that takes it checks what arrives.
    const modalityMatch = outType === '*' || inTypes.includes('*') || inTypes.includes(outType) ||
        (outType === 'mask' && inTypes.includes('image')) ||
        (outType === 'scene3d' && inTypes.includes('image') && inPort.acceptsDepthRender === true);

    if (!modalityMatch) {
        return {
            ok: false,
            reason: `Modality mismatch: ${outType} cannot connect to ${inTypes.join('|')}`,
        };
    }

    const outSpace = outPort.space || '*';
    const inSpace = inPort.space || '*';
    if (outSpace !== '*' && inSpace !== '*' && outSpace !== inSpace) {
        return {
            ok: false,
            reason: `Space mismatch: ${outType}:${outSpace} is incompatible with ${outType}:${inSpace}`,
        };
    }

    return { ok: true, reason: '' };
}

/**
 * Wraps a runtime output in a typed multi-modal envelope with metadata & provenance.
 */
function createMediaValue(modality, payload, meta = {}) {
    if (!isModality(modality)) {
        throw new TypeError(`Unknown Overloom modality: ${modality}`);
    }
    return {
        __overloomValue: true,
        modality,
        space: meta.space || '*',
        width: meta.width || 0,
        height: meta.height || 0,
        frames: meta.frames || 0,
        fps: meta.fps || 0,
        sampleRate: meta.sampleRate || 0,
        channels: meta.channels || 0,
        durationSec: meta.durationSec || 0,
        colorSpace: meta.colorSpace || (modality === 'image' || modality === 'clip' ? 'srgb' : ''),
        format: meta.format || '',
        contentHash: meta.contentHash || '',
        provenance: meta.provenance || null,
        payload,
    };
}

function isMediaValue(v) {
    return Boolean(v && typeof v === 'object' && v.__overloomValue === true);
}

/**
 * A point in a model's own space: a voice's x-vector, a language row. The
 * space names what the numbers mean ('qwen-tts.xvector'); a port that takes a
 * vector names the space it understands. The values are a plain array, so a
 * vector crosses to a Worker or a server as it is.
 */
// A vector may carry `rowNorms`: the norms of its equal rows, for a space whose
// consumer keeps each row on a shell (YuE2's tag slots). A convex blend of such
// vectors carries the same blend of their norms (blendedRowNorms), since the
// blend itself comes out shorter than what it was made from.
function createVector(space, values, meta = {}) {
    const arr = Array.from(values, Number);
    const payload = { values: arr, dim: arr.length, label: meta.label || '' };
    if (Array.isArray(meta.rowNorms)) payload.rowNorms = meta.rowNorms.slice();
    const rest = Object.assign({}, meta);
    delete rest.rowNorms;
    return createMediaValue('vector', payload, Object.assign(rest, { space }));
}

/** The weighted blend of vectors' rowNorms, or null unless every one has them. */
function blendedRowNorms(vectors, weights) {
    const norms = vectors.map((v) => v && v.payload && v.payload.rowNorms);
    if (!norms.length || norms.some((n) => !Array.isArray(n) || n.length !== norms[0].length)) return null;
    let total = 0;
    for (const w of weights) total += Math.abs(w);
    if (total <= 0) return null;
    return norms[0].map((_, r) => norms.reduce((s, n, i) => s + Math.abs(weights[i]) * n[r], 0) / total);
}

/** A vector value's numbers as a Float32Array, checked against `space` (when given). */
function vectorValues(v, space) {
    if (!isMediaValue(v) || v.modality !== 'vector' || !v.payload || !Array.isArray(v.payload.values)) {
        throw new TypeError('Expected a vector');
    }
    if (space && v.space && v.space !== '*' && v.space !== space) {
        throw new TypeError(`A ${v.space} vector cannot stand for a ${space} one`);
    }
    return Float32Array.from(v.payload.values);
}

/**
 * A list of values of one modality (`of`), each under a stable key: a script's row id,
 * carried through every step that runs per item, so an item keeps its own takes and
 * settings while others change. A port that takes a whole list says `list: true`
 * beside the modality of its items.
 */
function createList(of, items, keys = null, meta = {}) {
    const arr = Array.from(items || []);
    const ks = keys ? Array.from(keys, String) : arr.map((_, i) => String(i));
    if (ks.length !== arr.length) throw new TypeError('createList: one key per item');
    return createMediaValue('list', { of, items: arr, keys: ks }, meta);
}

function isListValue(v) {
    return isMediaValue(v) && v.modality === 'list' && v.payload && Array.isArray(v.payload.items);
}

module.exports = {
    createList,
    isListValue,
    MODALITIES,
    MODALITY_LIST,
    isModality,
    getModalityInfo,
    canConnectPorts,
    createMediaValue,
    isMediaValue,
    createVector,
    vectorValues,
    blendedRowNorms,
};
