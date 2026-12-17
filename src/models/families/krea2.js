// Krea 2 — applying the krea2 control pack (packs/krea2/pack.json) to a
// bro.diffusion Krea 2 pipeline. The mechanisms are krea-research's, as the
// broworkshop krea2-lab worker runs them:
//
//   directions in the fused space  loadControlDictionary once per pipeline, then
//                                  setControl({name: alpha}) under the stack budget,
//                                  baked into the state at prime
//   directions in the taps space   added to every valid token row of the raw taps
//   dial.band                      scales the deep tap layers before fusion
//   expression                     the field between the prompt with a word spliced
//                                  before its subject and with a token-aligned neutral
//   reference                      the picture's vision tokens fill free token slots
//   dial.pregate / dial.prescale   an AdaLN mod delta rebuilt every step from krea2TimeMod
//   dial.gateTxt / dial.gateImg    attention gate scales for every forward
//
// Anything but the fused directions needs the raw-taps path (krea2PrimeFromTaps).

'use strict';

const NEUTRAL_POOL = ['calm', 'neutral', 'serious', 'relaxed', 'placid', 'composed', 'expressionless',
    'unsmiling', 'stoic', 'blank', 'plain', 'quiet', 'still', 'very calm', 'quite calm',
    'calm and still', 'perfectly calm and still'];

// The total direction injection a scene absorbs before the injection is what
// gets drawn, in alpha units (krea-research: the cliff is ~13*band - 1).
function controlBudget(band) {
    const b = Math.min(Number(band) || 1.0, 1.0);
    return 0.9 * Math.max(2.0, 13 * b - 1);
}

function num(v, d) {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
}

// The active values of one directions control: { name: alpha }.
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

/** Load the pack's fused-space banks into `pipe` once. */
function ensureBanks(pipe, pack) {
    if (pipe.__overloomPack === pack.dir) return;
    let first = true;
    const seen = new Set();
    for (const c of pack.manifest.controls || []) {
        if (c.kind !== 'directions' || seen.has(c.bank)) continue;
        const desc = pack.manifest.banks[c.bank];
        if (!desc || desc.format !== 'bcd1' || desc.space !== 'fused') continue;
        seen.add(c.bank);
        pipe.loadControlDictionary(pack.bankPath(c.bank), { merge: !first });
        first = false;
    }
    pipe.__overloomPack = pack.dir;
}

function spliceAdjective(prompt, adj) {
    const head = prompt.split(',')[0];
    const re = /\b(?:of\s+)?(a|an|the)\s+/gi;
    let m, first = null, lastOf = null;
    while ((m = re.exec(head)) !== null) {
        if (!first) first = m;
        if (/^of\s/i.test(m[0])) lastOf = m;
    }
    const at = lastOf || first;
    if (!at) return `${adj} ${prompt}`;
    const i = at.index + at[0].length;
    return prompt.slice(0, i) + adj + ' ' + prompt.slice(i);
}

function masksEqual(a, b) {
    if (a.rows !== b.rows || a.data.length !== b.data.length) return false;
    for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
    return true;
}

function expressionTaps(pipe, prompt, word, alpha) {
    const te = pipe.krea2EncodePromptTaps(spliceAdjective(prompt, word));
    let tn = null;
    for (const n of NEUTRAL_POOL) {
        const cand = pipe.krea2EncodePromptTaps(spliceAdjective(prompt, n));
        if (masksEqual(cand.mask, te.mask)) { tn = cand; break; }
    }
    if (!tn) throw new Error(`Expression "${word}": no neutral word lines up with it in this prompt; try another word.`);
    const base = tn.embeds.data, ed = te.embeds.data;
    const edited = new Float32Array(base.length);
    for (let c = 0; c < base.length; c++) edited[c] = base[c] + alpha * (ed[c] - base[c]);
    return { embeds: { rows: tn.embeds.rows, cols: tn.embeds.cols, data: edited }, mask: tn.mask };
}

// Add a taps-space bank's active directions to every valid token row.
function applyTapsBank(taps, bank, c, active) {
    const json = bank.json;
    const span = json.span;
    const gain = num(c.gain, 1) * num(json.gain, 1);
    const slots = taps.mask.rows;
    for (const name of Object.keys(active)) {
        const vec = json.axes[name];
        if (!vec || vec.length !== span) continue;
        const s = active[name] * gain;
        for (let t = 0; t < slots; t++) {
            if (taps.mask.data[t] === 0) continue;
            const off = t * span;
            for (let d = 0; d < span; d++) taps.embeds.data[off + d] += s * vec[d];
        }
    }
}

function scaleBand(embeds, layers, band) {
    if (band === 1.0) return;
    const cols = embeds.cols, data = embeds.data;
    const slots = embeds.rows / 12;
    for (let t = 0; t < slots; t++) {
        for (const l of layers) {
            const off = (t * 12 + l) * cols;
            for (let c = 0; c < cols; c++) data[off + c] *= band;
        }
    }
}

// Copy an even spread of the reference picture's valid vision tokens into the
// carrier's free slots: `share` of the picture's own tokens ride.
function mergeReference(taps, ref, share) {
    const slots = taps.mask.rows;
    const span = (taps.embeds.rows / slots) * taps.embeds.cols;
    const refSpan = (ref.embeds.rows / ref.mask.rows) * ref.embeds.cols;
    if (refSpan !== span) throw new Error('The reference picture\'s tokens do not match this prompt\'s.');
    taps.mask = { rows: taps.mask.rows, cols: taps.mask.cols, data: taps.mask.data.slice() };
    const free = [], src = [];
    for (let t = 0; t < slots; t++) if (taps.mask.data[t] === 0) free.push(t);
    for (let t = 0; t < ref.mask.rows; t++) if (ref.mask.data[t] !== 0) src.push(t);
    if (!src.length || !free.length) return 0;
    const take = Math.min(Math.max(1, Math.round(share * src.length)), src.length, free.length);
    for (let i = 0; i < take; i++) {
        const s = src[Math.floor(i * src.length / take)];
        const d = free[i];
        taps.embeds.data.set(ref.embeds.data.subarray(s * span, (s + 1) * span), d * span);
        taps.mask.data[d] = 1;
    }
    return take;
}

function referenceTaps(pipe, image) {
    const key = image.key || '';
    if (pipe.__overloomRef && pipe.__overloomRef.key === key) return pipe.__overloomRef.taps;
    const taps = pipe.krea2EncodeImagePrompt(image.pixels, image.height, image.width);
    pipe.__overloomRef = { key, taps };
    return taps;
}

/**
 * Render one image with `values` ({ controlKey: value }) applied.
 * job: { prompt, opts (width, height, steps, guidanceScale, negativePrompt, seed),
 *        reference?: { pixels (CHW fp32), width, height, key }, onStep?(state) }
 * @returns {{ image, stack }} the decoded image and the direction stack's
 *          { norm, budget, clamped, scale }.
 */
function renderKrea2(pipe, pack, values, job) {
    values = values || {};
    ensureBanks(pipe, pack);
    const numLayers = pipe.krea2NumLayers();
    const hidden = pipe.krea2HiddenSize();
    const ctl = (id) => pack.control(id) || {};

    const band = num(values['dial.band'], 1.0);
    const bandLayers = ctl('dial.band').layers || [7, 8, 9, 10];

    // Fused-space directions, summed over the controls that share the space.
    const fused = {};
    const tapsBanks = [];
    for (const c of pack.manifest.controls || []) {
        if (c.kind !== 'directions') continue;
        const active = activeDirections(values, c.id);
        if (!Object.keys(active).length) continue;
        const desc = pack.manifest.banks[c.bank] || {};
        if (desc.space === 'taps') tapsBanks.push({ c, active });
        else for (const n of Object.keys(active)) fused[n] = (fused[n] || 0) + active[n];
    }

    // Gates hold for every forward of this render.
    pipe.krea2SetGateScale(num(values['dial.gateTxt'], 1.0), num(values['dial.gateImg'], 1.0), 0, numLayers);
    pipe.krea2SetGateMask(null, 0, numLayers);

    pipe.clearControl();
    pipe.setControlBudget(controlBudget(band));
    if (Object.keys(fused).length) pipe.setControl(fused);
    const stack = pipe.controlNorm();

    const expr = values.expression && typeof values.expression === 'object' ? values.expression : null;
    const exprOn = expr && expr.word && num(expr.alpha, 0);
    const refShare = num(values.reference, 0);
    const refOn = refShare > 0 && job.reference;
    let state;
    if (exprOn || tapsBanks.length || band !== 1.0 || refOn) {
        const taps = exprOn
            ? expressionTaps(pipe, job.prompt, String(expr.word), num(expr.alpha, 0))
            : pipe.krea2EncodePromptTaps(job.prompt);
        if (refOn) mergeReference(taps, referenceTaps(pipe, job.reference), Math.min(1, refShare));
        for (const { c, active } of tapsBanks) applyTapsBank(taps, pack.bank(c.bank), c, active);
        scaleBand(taps.embeds, bandLayers, band);
        state = pipe.krea2PrimeFromTaps(taps.embeds, taps.mask, job.opts);
    } else {
        state = pipe.prime(job.prompt, job.opts);
    }
    pipe.clearControl();

    // The AdaLN dial: chunk 0 is prescale, chunk 2 pregate, as fractions of
    // this step's own modulation.
    const pregate = num(values['dial.pregate'], 1.0);
    const prescale = num(values['dial.prescale'], 1.0);
    const blocks = ctl('dial.pregate').blocks || [19, 28];
    const dial = pregate !== 1.0 || prescale !== 1.0;
    try {
        while (!state.done) {
            if (dial) {
                const mod = pipe.krea2TimeMod(state.krea2StepTimestep()).mod.data;
                const d = new Float32Array(6 * hidden);
                for (let h = 0; h < hidden; h++) {
                    d[h] = (prescale - 1.0) * mod[h];
                    d[2 * hidden + h] = (pregate - 1.0) * mod[2 * hidden + h];
                }
                pipe.krea2SetModDelta({ rows: 1, cols: 6 * hidden, data: d }, blocks[0], blocks[1]);
            }
            state.stepOnce();
            if (job.onStep) job.onStep(state);
        }
    } finally {
        if (dial) pipe.krea2SetModDelta(null, blocks[0], blocks[1]);
        pipe.krea2SetGateScale(1.0, 1.0, 0, numLayers);
    }
    return { image: state.decode({}), stack };
}

// The pack's controls this runner applies; the inspector shows only these.
const SUPPORTED = ['dial.pregate', 'dial.prescale', 'dial.band', 'dial.gateTxt', 'dial.gateImg',
    'axes', 'deck', 'atoms', 'spectrum', 'mouth', 'expression', 'reference'];

module.exports = { renderKrea2, controlBudget, spliceAdjective, SUPPORTED };
