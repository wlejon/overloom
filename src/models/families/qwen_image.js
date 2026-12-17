// Qwen-Image 2.1 — applying the qwen-image-2.1 control pack
// (packs/qwen-image-2.1/pack.json) to a bro.diffusion pipeline, as the
// broworkshop qwen-image-lab worker does:
//
//   axes             loadControlDictionary once per pipeline, setControl at prime
//   gate.*           the four post-tanh gate multipliers over every block
//   normOut          one knob on output magnitude
//   prefixK/V        scales where the cached prompt K/V are read (free mid-denoise)
//
// The desk, schedules, gate paint, spatial paint and prefix slots are the
// lab's still.

'use strict';

function num(v, d) {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
}

function ensureBanks(pipe, pack) {
    if (pipe.__overloomPack === pack.dir) return;
    pipe.loadControlDictionary(pack.bankPath('axes'));
    pipe.__overloomPack = pack.dir;
}

/** Arm `values` on `pipe` before prime; returns the direction stack's readout. */
function armQwenImage(pipe, pack, values) {
    values = values || {};
    ensureBanks(pipe, pack);
    const layers = pipe.qwenImage21NumLayers();
    const hidden = pipe.qwenImage21HiddenSize();

    pipe.qwenImage21ClearModDeltas();
    pipe.qwenImage21ClearGateScales();
    pipe.qwenImage21ClearGateDeltas();
    pipe.qwenImage21ClearGateMasks();
    pipe.qwenImage21ClearPrefixKvScales();
    pipe.qwenImage21ClearControlSchedules();
    pipe.qwenImage21SetNormOutScaleDelta(null);

    pipe.clearControl();
    pipe.setControlBudget(num(values.budget, 0));
    const active = {};
    for (const k of Object.keys(values)) {
        if (!k.startsWith('axes:')) continue;
        const a = num(values[k], 0);
        if (a) active[k.slice(5)] = a;
    }
    if (Object.keys(active).length) pipe.setControl(active);
    const stack = pipe.controlNorm();

    const g = (id) => num(values[id], 1.0);
    const rows = { attnTxt: g('gate.attnTxt'), attnImg: g('gate.attnImg'), mlpTxt: g('gate.mlpTxt'), mlpImg: g('gate.mlpImg') };
    if (rows.attnTxt !== 1 || rows.attnImg !== 1 || rows.mlpTxt !== 1 || rows.mlpImg !== 1) {
        pipe.qwenImage21AddGateScaleRows(rows.attnTxt, rows.attnImg, rows.mlpTxt, rows.mlpImg, 0, layers);
    }
    const n = num(values.normOut, 0);
    if (n) {
        const d = new Float32Array(hidden);
        d.fill(n);
        pipe.qwenImage21SetNormOutScaleDelta({ rows: 1, cols: hidden, data: d });
    }
    const k = num(values.prefixK, 1.0), v = num(values.prefixV, 1.0);
    if (k !== 1 || v !== 1) pipe.qwenImage21AddPrefixKvScale(0, layers, k, v, null);
    return stack;
}

/** Return the pipeline to no hooks, after a render. */
function disarmQwenImage(pipe) {
    pipe.qwenImage21ClearGateScales();
    pipe.qwenImage21ClearPrefixKvScales();
    pipe.qwenImage21SetNormOutScaleDelta(null);
    pipe.clearControl();
}

const SUPPORTED = ['axes', 'gate.attnImg', 'gate.attnTxt', 'gate.mlpImg', 'gate.mlpTxt', 'normOut', 'prefixK', 'prefixV'];

module.exports = { armQwenImage, disarmQwenImage, SUPPORTED };
