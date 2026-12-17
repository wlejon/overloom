// Overloom Blueprint — Pure-JS 28-Layer PixArt-Sigma Diffusion Transformer (DiT) + T5-XXL + VAE.
// Demonstrates pure-JS transformer diffusion on bro.tensor using non-affine fusedLayernormModulate,
// 2D sinusoidal patch embeddings, adaLN-single, FlashAttention, and T5-XXL cross-attention.

'use strict';

const fs = require('fs');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const {
    TensorScope,
    WeightBundle,
    linearBatched,
    conv2d,
    makeSinusoidalTimestep,
    latent4ToPreviewRgba,
    chwToRgbaOutputs,
} = require('../core/nn.js');
const {
    PIXART_ALPHAS,
    buildTimesteps,
    schedulerStep,
} = require('../core/schedulers.js');
const { decodeSd15Vae } = require('./sd15_lcm.js');

const PIXART_VAE_SCALE = 0.13025;
const DIT_DIM = 1152;
const DIT_HEADS = 16;
const DIT_LAYERS = 28;
const PATCH = 2;

/**
 * 2D sinusoidal positional embeddings matching diffusers PatchEmbed(interpolation_scale=2, base_size=64).
 */
function build2dSinCosPosEmbed(embedDim, gridH, gridW, baseSize = 64, interpScale = 2.0) {
    const half = embedDim >> 1;
    const quarter = half >> 1;
    const omega = new Float64Array(quarter);
    for (let i = 0; i < quarter; i++) {
        omega[i] = 1.0 / Math.pow(10000.0, i / quarter);
    }
    const out = new Float32Array(gridH * gridW * embedDim);
    for (let y = 0; y < gridH; y++) {
        const py = (y / (gridH / baseSize)) / interpScale;
        for (let x = 0; x < gridW; x++) {
            const px = (x / (gridW / baseSize)) / interpScale;
            const row = (y * gridW + x) * embedDim;
            // First half: height (y), second half: width (x)
            for (let i = 0; i < quarter; i++) {
                const ay = py * omega[i];
                const ax = px * omega[i];
                out[row + i] = Math.sin(ay);
                out[row + quarter + i] = Math.cos(ay);
                out[row + half + i] = Math.sin(ax);
                out[row + half + quarter + i] = Math.cos(ax);
            }
        }
    }
    return out;
}

function loadPixartWeights(modelDir, t5Dir, deviceIndex, weightCache) {
    const cacheKey = `pixart:${modelDir}@${deviceIndex}`;
    const existing = weightCache ? weightCache.get(cacheKey) : null;
    if (existing) return existing;

    const ditPath = path.join(modelDir, 'transformer', 'diffusion_pytorch_model.safetensors');
    const vaePath = path.join(modelDir, 'vae', 'diffusion_pytorch_model.safetensors');
    if (!fs.existsSync(ditPath) || !fs.existsSync(vaePath)) {
        throw new Error(`PixArt-Sigma directory '${modelDir}' is missing transformer/ or vae/ safetensors`);
    }

    const dit = new WeightBundle('pixart_dit').loadSafetensors(ditPath, { dtype: 'fp32' });
    const vae = new WeightBundle('pixart_vae').loadSafetensors(vaePath, {
        dtype: 'fp32',
        filter: (k) => k.startsWith('decoder.') || k.startsWith('post_quant_conv.'),
    });

    let t5 = null;
    if (t5Dir && typeof bro !== 'undefined' && bro.lm && typeof bro.lm.loadT5 === 'function') {
        const tokPath = path.join(t5Dir, 'tokenizer.json');
        const singleShard = path.join(t5Dir, 't5xxl_fp16.safetensors');
        if (fs.existsSync(tokPath) && fs.existsSync(singleShard)) {
            t5 = bro.lm.loadT5({
                tokenizerPath: tokPath,
                shards: [singleShard],
                maxLength: 120,
            });
        }
    }

    const bundle = {
        modelDir,
        dit,
        vae,
        t5,
        totalBytes: dit.totalBytes + vae.totalBytes + (t5 ? 9.1e9 : 0),
        dispose() {
            dit.dispose();
            vae.dispose();
        },
    };

    if (weightCache) {
        weightCache.put(cacheKey, {
            modelId: 'pixart-sigma',
            deviceIndex,
            bytes: bundle.totalBytes,
            value: bundle,
            dispose: () => bundle.dispose(),
        });
    }
    return bundle;
}

function projectT5Caption(bundle, promptText) {
    const t = bro.tensor;
    const scope = new TensorScope('fp32');
    try {
        let rawHost, L, D;
        if (bundle.t5) {
            const enc = bundle.t5.encode(promptText || '');
            rawHost = enc.data;
            L = enc.length;
            D = enc.dim;
        } else {
            L = 32;
            D = 4096;
            rawHost = new Float32Array(L * D);
        }
        const rawTen = scope.alloc(L, D, 'fp32');
        rawTen.upload(rawHost);

        const h1 = linearBatched(scope, bundle.dit.get('caption_projection.linear_1.weight'), bundle.dit.get('caption_projection.linear_1.bias'), rawTen);
        const h1Act = scope.alloc(L, DIT_DIM, 'fp32');
        t.geluForward(h1, h1Act);
        const out = linearBatched(scope, bundle.dit.get('caption_projection.linear_2.weight'), bundle.dit.get('caption_projection.linear_2.bias'), h1Act);
        return scope.keep(out);
    } finally {
        scope.dispose();
    }
}

function runPixartDitStep(bundle, latent, timestep, captionProj, latH, latW) {
    const wb = bundle.dit;
    const t = bro.tensor;
    const scope = new TensorScope('fp32');
    try {
        const pH = latH >> 1;
        const pW = latW >> 1;
        const nTok = pH * pW;

        // 1. Patchify conv (4 -> 1152, 2x2 stride 2) + 2D sincos positional embedding
        const patched = conv2d(
            scope, latent,
            wb.get('pos_embed.proj.weight'), wb.get('pos_embed.proj.bias'),
            1, 4, latH, latW, DIT_DIM, PATCH, PATCH, PATCH, PATCH, 0, 0
        ).tensor;
        const pChw = patched.view(0, DIT_DIM, nTok);
        scope.track(pChw);
        const x = scope.alloc(nTok, DIT_DIM, 'fp32');
        t.transpose2d(pChw, x);

        const posTen = scope.alloc(nTok, DIT_DIM, 'fp32');
        posTen.upload(build2dSinCosPosEmbed(DIT_DIM, pH, pW, 64, 2.0));
        t.addInplace(x, posTen);

        // 2. adaLN-single timestep modulation: 256 -> 1152 -> silu -> 1152 -> silu -> 6*1152
        const tSin = scope.alloc(1, 256, 'fp32');
        tSin.upload(makeSinusoidalTimestep(timestep, 256, true, 0));
        const te1 = linearBatched(scope, wb.get('adaln_single.emb.timestep_embedder.linear_1.weight'), wb.get('adaln_single.emb.timestep_embedder.linear_1.bias'), tSin);
        const te1Act = scope.alloc(1, DIT_DIM, 'fp32');
        t.siluForward(te1, te1Act);
        const embT = linearBatched(scope, wb.get('adaln_single.emb.timestep_embedder.linear_2.weight'), wb.get('adaln_single.emb.timestep_embedder.linear_2.bias'), te1Act);

        const embTSilu = scope.alloc(1, DIT_DIM, 'fp32');
        t.siluForward(embT, embTSilu);
        const globalMod = linearBatched(scope, wb.get('adaln_single.linear.weight'), wb.get('adaln_single.linear.bias'), embTSilu);
        globalMod.reshape(6, DIT_DIM);

        // 3. 28 DiT Transformer Blocks
        for (let i = 0; i < DIT_LAYERS; i++) {
            const bp = `transformer_blocks.${i}`;
            const blkMod = globalMod.clone();
            scope.track(blkMod);
            t.addInplace(blkMod, wb.get(`${bp}.scale_shift_table`));

            const shiftMsa = blkMod.view(0 * DIT_DIM, DIT_DIM, 1);
            const scaleMsa = blkMod.view(1 * DIT_DIM, DIT_DIM, 1);
            const gateMsa  = blkMod.view(2 * DIT_DIM, 1, DIT_DIM);
            const shiftMlp = blkMod.view(3 * DIT_DIM, DIT_DIM, 1);
            const scaleMlp = blkMod.view(4 * DIT_DIM, DIT_DIM, 1);
            const gateMlp  = blkMod.view(5 * DIT_DIM, 1, DIT_DIM);
            scope.track(shiftMsa); scope.track(scaleMsa); scope.track(gateMsa);
            scope.track(shiftMlp); scope.track(scaleMlp); scope.track(gateMlp);

            // Non-affine LayerNorm + adaLN modulation -> Self-Attention
            const n1 = scope.alloc(nTok, DIT_DIM, 'fp32');
            t.fusedLayernormModulate(x, null, null, scaleMsa, shiftMsa, 1e-6, n1);

            const q1 = linearBatched(scope, wb.get(`${bp}.attn1.to_q.weight`), wb.get(`${bp}.attn1.to_q.bias`), n1);
            const k1 = linearBatched(scope, wb.get(`${bp}.attn1.to_k.weight`), wb.get(`${bp}.attn1.to_k.bias`), n1);
            const v1 = linearBatched(scope, wb.get(`${bp}.attn1.to_v.weight`), wb.get(`${bp}.attn1.to_v.bias`), n1);
            const a1 = scope.alloc(nTok, DIT_DIM, 'fp32');
            t.flashAttentionForward(q1, k1, v1, null, DIT_HEADS, false, a1);
            const o1 = linearBatched(scope, wb.get(`${bp}.attn1.to_out.0.weight`), wb.get(`${bp}.attn1.to_out.0.bias`), a1);
            const g1 = scope.alloc(nTok, DIT_DIM, 'fp32');
            t.broadcastBinary(o1, gateMsa, 2, g1); // 2 = mul
            t.addInplace(x, g1);

            // Cross-Attention to T5-XXL projected caption tokens
            const q2 = linearBatched(scope, wb.get(`${bp}.attn2.to_q.weight`), wb.get(`${bp}.attn2.to_q.bias`), x);
            const k2 = linearBatched(scope, wb.get(`${bp}.attn2.to_k.weight`), wb.get(`${bp}.attn2.to_k.bias`), captionProj);
            const v2 = linearBatched(scope, wb.get(`${bp}.attn2.to_v.weight`), wb.get(`${bp}.attn2.to_v.bias`), captionProj);
            const a2 = scope.alloc(nTok, DIT_DIM, 'fp32');
            t.flashAttentionForward(q2, k2, v2, null, DIT_HEADS, false, a2);
            const o2 = linearBatched(scope, wb.get(`${bp}.attn2.to_out.0.weight`), wb.get(`${bp}.attn2.to_out.0.bias`), a2);
            t.addInplace(x, o2);

            // Non-affine LayerNorm + adaLN modulation -> GELU MLP
            const n2 = scope.alloc(nTok, DIT_DIM, 'fp32');
            t.fusedLayernormModulate(x, null, null, scaleMlp, shiftMlp, 1e-6, n2);
            const ff1 = linearBatched(scope, wb.get(`${bp}.ff.net.0.proj.weight`), wb.get(`${bp}.ff.net.0.proj.bias`), n2);
            const ffAct = scope.alloc(nTok, ff1.cols, 'fp32');
            t.geluForward(ff1, ffAct);
            const ff2 = linearBatched(scope, wb.get(`${bp}.ff.net.2.weight`), wb.get(`${bp}.ff.net.2.bias`), ffAct);
            const g2 = scope.alloc(nTok, DIT_DIM, 'fp32');
            t.broadcastBinary(ff2, gateMlp, 2, g2);
            t.addInplace(x, g2);
        }

        // 4. Final output norm + modulation + linear projection (1152 -> 32 = 2*2*8)
        const outTable = wb.get('scale_shift_table').clone();
        scope.track(outTable);
        const embPair = scope.alloc(2, DIT_DIM, 'fp32');
        t.copyD2D(embT, 0, embPair, 0, DIT_DIM);
        t.copyD2D(embT, 0, embPair, DIT_DIM, DIT_DIM);
        t.addInplace(outTable, embPair);

        const shiftOut = outTable.view(0, DIT_DIM, 1);
        const scaleOut = outTable.view(DIT_DIM, DIT_DIM, 1);
        scope.track(shiftOut); scope.track(scaleOut);

        const xNorm = scope.alloc(nTok, DIT_DIM, 'fp32');
        t.fusedLayernormModulate(x, null, null, scaleOut, shiftOut, 1e-6, xNorm);
        const proj = linearBatched(scope, wb.get('proj_out.weight'), wb.get('proj_out.bias'), xNorm);

        // 5. Unpatchify (pH, pW, p=2, p=2, outC=8) -> extract first 4 channels (eps) in NCHW (4, latH, latW)
        const projHost = proj.download();
        const epsHost = new Float32Array(4 * latH * latW);
        const HW = latH * latW;
        for (let py = 0; py < pH; py++) {
            for (let px = 0; px < pW; px++) {
                const tokBase = (py * pW + px) * 32;
                for (let dy = 0; dy < 2; dy++) {
                    for (let dx = 0; dx < 2; dx++) {
                        const y = py * 2 + dy;
                        const xPos = px * 2 + dx;
                        const patchOff = tokBase + (dy * 2 + dx) * 8;
                        for (let c = 0; c < 4; c++) {
                            epsHost[c * HW + y * latW + xPos] = projHost[patchOff + c];
                        }
                    }
                }
            }
        }
        return epsHost;
    } finally {
        scope.dispose();
    }
}

const DIT_PIXART_BLUEPRINT = {
    id: 'image.dit_pixart',
    version: '1.0.0',
    title: 'PixArt-Sigma DiT (T5-XXL)',
    category: 'Synthesis',
    kind: 'model',
    modality: 'image',
    estimatedVramBytes: 6.5 * 1024 * 1024 * 1024,
    description: 'Pure-JS 28-layer Diffusion Transformer (DiT) with T5-XXL text conditioning, non-affine adaLN, and AutoencoderKL VAE.',
    inputs: [
        { name: 'prompt', label: 'Prompt', modality: 'text', optional: true },
    ],
    outputs: [
        { name: 'image', label: 'Image', modality: 'image' },
        { name: 'latent', label: 'Latent', modality: 'latent', space: 'pixart' },
    ],
    params: [
        { key: 'model', label: 'DiT Checkpoint', type: 'model', default: 'pixart-sigma' },
        { key: 't5Model', label: 'T5-XXL Encoder', type: 'model', default: 't5-xxl' },
        { key: 'prompt', label: 'Prompt', type: 'textarea', default: 'cinematic photograph of an alpine observatory under a crystal-clear indigo sky, warm interior lantern glow, crisp architectural lines' },
        { key: 'negative', label: 'Negative', type: 'text', default: '' },
        { key: 'scheduler', label: 'Scheduler', type: 'select', options: ['dpmpp_2m', 'ddim', 'euler', 'euler_a'], default: 'dpmpp_2m' },
        { key: 'width', label: 'Width', type: 'number', min: 256, max: 1024, step: 64, default: 512 },
        { key: 'height', label: 'Height', type: 'number', min: 256, max: 1024, step: 64, default: 512 },
        { key: 'steps', label: 'Steps', type: 'number', min: 1, max: 30, step: 1, default: 8 },
        { key: 'cfg', label: 'Guidance (CFG)', type: 'range', min: 1.0, max: 10.0, step: 0.25, default: 4.5 },
        { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42 },
    ],

    async run(ctx) {
        const t = bro.tensor;
        if (!t || !t.available) throw new Error('bro.tensor is not available');

        const modelName = String(ctx.params.model || 'pixart-sigma');
        const t5Name = String(ctx.params.t5Model || 't5-xxl');
        const modelDir = ctx.store ? ctx.store.find(modelName) : null;
        if (!modelDir) {
            throw new Error(`PixArt-Sigma weights '${modelName}' is not on this machine or any connected server. Download it or add a server in Servers & Models.`);
        }
        const t5Dir = ctx.store ? ctx.store.find(t5Name) : null;

        const promptPayload = ctx.inputs.prompt && ctx.inputs.prompt.payload;
        const promptText = promptPayload ? (promptPayload.text || String(promptPayload)) : String(ctx.params.prompt || '');
        const negText = (promptPayload && promptPayload.negative) || String(ctx.params.negative || '');
        const schedulerName = String(ctx.params.scheduler || 'dpmpp_2m');
        const width = Math.max(256, Math.round((ctx.params.width || 512) / 64) * 64);
        const height = Math.max(256, Math.round((ctx.params.height || 512) / 64) * 64);
        const steps = Math.max(1, Math.min(30, Math.round(ctx.params.steps || 8)));
        const cfg = Math.max(1.0, Number(ctx.params.cfg ?? 4.5));
        const seed = Math.floor(ctx.params.seed || 42) >>> 0;

        const latH = height >> 3;
        const latW = width >> 3;
        const HW = latH * latW;

        ctx.emitProgress(0, steps + 2, 'Loading PixArt-Sigma DiT + T5-XXL...');
        const bundle = loadPixartWeights(modelDir, t5Dir, ctx.deviceIndex, ctx.weightCache);
        ctx.checkCancelled();

        let capCond = null;
        let capUncond = null;
        try {
            ctx.emitProgress(1, steps + 2, 'Encoding caption (T5-XXL)...');
            capCond = projectT5Caption(bundle, promptText);
            if (cfg > 1.01) capUncond = projectT5Caption(bundle, negText);

            const timesteps = buildTimesteps(schedulerName, steps, { maxTrainStep: 999 });
            const latent = t.randnTorch(1, 4 * HW, seed, 'fp32');
            let schedState = {};

            for (let s = 0; s < timesteps.length; s++) {
                ctx.checkCancelled();
                const ts = timesteps[s];
                ctx.emitProgress(s + 1, steps + 2, `DiT ${schedulerName.toUpperCase()} ${s + 1}/${timesteps.length} (t=${ts})`);

                let epsHost = runPixartDitStep(bundle, latent, ts, capCond, latH, latW);
                if (cfg > 1.01 && capUncond) {
                    const uncondHost = runPixartDitStep(bundle, latent, ts, capUncond, latH, latW);
                    for (let i = 0; i < epsHost.length; i++) {
                        epsHost[i] = uncondHost[i] + cfg * (epsHost[i] - uncondHost[i]);
                    }
                }

                const latHost = latent.download();
                const stepRes = schedulerStep(schedulerName, latHost, epsHost, s, timesteps, {
                    alphas: PIXART_ALPHAS,
                    state: schedState,
                    noiseFn: (offset) => {
                        const nt = t.randnTorch(1, 4 * HW, (seed + offset) >>> 0, 'fp32');
                        const nh = nt.download();
                        nt.dispose();
                        return nh;
                    },
                });
                schedState = stepRes.state;

                ctx.emitPreview({
                    step: s + 1,
                    totalSteps: timesteps.length,
                    width: latW,
                    height: latH,
                    rgba: latent4ToPreviewRgba(stepRes.x0Pred, latH, latW),
                });
                latent.upload(stepRes.nextLatent);
            }

            ctx.checkCancelled();
            ctx.emitProgress(steps + 1, steps + 2, 'Decoding VAE...');
            const rgbChw = decodeSd15Vae(bundle.vae, latent, latH, latW, PIXART_VAE_SCALE);
            const chwHost = rgbChw.download();
            rgbChw.dispose();

            const { rgba, tensor } = chwToRgbaOutputs(chwHost, height, width, true);
            ctx.emitProgress(steps + 2, steps + 2, 'Done');

            return {
                image: createMediaValue('image', { width, height, rgba, tensor }, {
                    width,
                    height,
                    format: 'rgba32f',
                    colorSpace: 'srgb',
                }),
                latent: createMediaValue('latent', { width: latW, height: latH, channels: 4, tensor: latent }, {
                    width: latW,
                    height: latH,
                    space: 'pixart',
                }),
            };
        } finally {
            if (capCond && !capCond.disposed) capCond.dispose();
            if (capUncond && !capUncond.disposed) capUncond.dispose();
        }
    },
};

module.exports = {
    DIT_PIXART_BLUEPRINT,
    build2dSinCosPosEmbed,
};
