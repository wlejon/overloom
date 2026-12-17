// Qwen3-TTS — applying the qwen-tts control pack (packs/qwen-tts/pack.json) as
// synthesis options. The mechanisms are audio-research's, as the broworkshop
// qwen-tts-lab runs them:
//
//   voice    a point in the voice basis: mean + sum(coord * std * comp), an x-vector
//   emotion, mascFem   directions added in x-vector space
//            Base: folded into the x-vector, which is the voice
//            CustomVoice: the designed voice replaces the preset (speakerVector)
//            and the directions ride on it as voiceSteer
//   accent   { language, amount }: the language row moved from English toward
//            another language's row; speaks the words with that accent
//   clone    Base: embedSpeaker on a clip; the x-vector becomes the voice
//
// VoiceDesign checkpoints take only the instruction; the rest do not apply.

'use strict';

function num(v, d) {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
}

function activeDirections(values, controlId) {
    const out = {};
    const prefix = `${controlId}:`;
    for (const k of Object.keys(values || {})) {
        if (!k.startsWith(prefix)) continue;
        const a = num(values[k], 0);
        if (a) out[k.slice(prefix.length)] = a;
    }
    return out;
}

/** The x-vector at `coords` (sigma units) in a pca-basis. */
function xvectorAt(basis, coords) {
    const x = new Float32Array(basis.dim);
    for (let d = 0; d < basis.dim; d++) x[d] = basis.mean[d];
    for (let i = 0; i < basis.k; i++) {
        const c = num(coords[i], 0) * basis.std[i];
        if (!c) continue;
        const v = basis.comps[i];
        for (let d = 0; d < basis.dim; d++) x[d] += c * v[d];
    }
    return x;
}

// Sum of the active emotion and masculine/feminine directions, or null.
function steerVector(pack, values, dim) {
    let out = null;
    for (const id of ['emotion', 'mascFem']) {
        const c = pack.control(id);
        if (!c) continue;
        const active = activeDirections(values, id);
        const names = Object.keys(active);
        if (!names.length) continue;
        const full = pack.bank(c.bank).json.full || {};
        for (const n of names) {
            const f = full[n];
            if (!f) continue;
            if (!out) out = new Float32Array(dim || f.length);
            const m = Math.min(out.length, f.length);
            for (let d = 0; d < m; d++) out[d] += active[n] * f[d];
        }
    }
    return out;
}

function addInto(x, v) {
    if (!v) return x;
    const out = Float32Array.from(x);
    const m = Math.min(out.length, v.length);
    for (let d = 0; d < m; d++) out[d] += v[d];
    return out;
}

/**
 * Synthesis options for `values` on `qwen` (a loaded Qwen3-TTS model).
 * job.cloneClip: { samples, sampleRate } for the clone control, when wired.
 * @returns {object} options to merge into qwen.synthesize's opts
 */
function qwenTtsOptions(qwen, pack, values, job = {}) {
    values = values || {};
    const variant = String(qwen.variant || '');
    const opts = {};

    const accent = values.accent && typeof values.accent === 'object' ? values.accent : null;
    if (accent && accent.language && typeof qwen.languageEmbedding === 'function') {
        const home = (pack.control('accent') || {}).home || 'english';
        const amount = num(accent.amount, 1);
        if (accent.language !== home || amount !== 1) {
            const h = qwen.languageEmbedding(home);
            const p = qwen.languageEmbedding(String(accent.language));
            const v = new Float32Array(h.length);
            for (let d = 0; d < h.length; d++) v[d] = h[d] + amount * (p[d] - h[d]);
            opts.languageVector = v;
        }
    }

    if (variant === 'voicedesign') return opts;

    const voiceCtl = pack.control('voice');
    const basis = voiceCtl ? pack.bank(voiceCtl.bank).json : null;
    const coords = Array.isArray(values.voice) ? values.voice : null;
    let designed = null;
    if (variant === 'base' && job.cloneClip && job.cloneClip.samples && typeof qwen.embedSpeaker === 'function') {
        designed = qwen.embedSpeaker(job.cloneClip.samples, job.cloneClip.sampleRate);
    } else if (basis && (coords || variant === 'base')) {
        designed = xvectorAt(basis, coords || []);
    }
    const steer = steerVector(pack, values, basis ? basis.dim : 0);

    if (variant === 'base') {
        if (designed) opts.xvector = addInto(designed, steer);
    } else if (variant === 'customvoice') {
        if (designed && coords) opts.speakerVector = designed;
        if (steer) opts.voiceSteer = steer;
    }
    return opts;
}

const SUPPORTED = ['voice', 'emotion', 'mascFem', 'accent', 'clone'];

module.exports = { qwenTtsOptions, xvectorAt, SUPPORTED };
