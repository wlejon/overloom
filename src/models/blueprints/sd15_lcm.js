// Overloom Blueprint — Upgraded Pure-JS SD 1.5 / LCM Synthesis Engine on bro.tensor.
// Full CLIP-L + UNet2D + AutoencoderKL (Encoder + Decoder) supporting:
//   - txt2img, img2img (with VAE Encoder + strength), and feathered mask inpainting
//   - Classifier-Free Guidance (CFG) with negative prompts
//   - Selectable schedulers: LCM, Euler, Euler-A, DDIM, DPM-Solver++ (2M)
//   - On-GPU LoRA hot-patching with clean automatic base restoration
//   - Live step-by-step latent RGB previews + cancellation + WeightResidencyCache

'use strict';

const fs = require('fs');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const {
    TensorScope,
    WeightBundle,
    linearBatched,
    conv2d,
    groupNormSilu,
    addChannelBiasNchw,
    makeSinusoidalTimestep,
    latent4ToPreviewRgba,
    chwToRgbaOutputs,
} = require('../core/nn.js');
const {
    SD15_ALPHAS,
    buildTimesteps,
    addNoiseToLatent,
    blendInpaintLatent,
    schedulerStep,
} = require('../core/schedulers.js');
const { patchWeightBundleWithLoras } = require('../core/lora.js');

const SD15_VAE_SCALE = 0.18215;

function loadSd15Weights(modelDir, deviceIndex, weightCache) {
    const cacheKey = `sd15:${modelDir}@${deviceIndex}`;
    const existing = weightCache ? weightCache.get(cacheKey) : null;
    if (existing) return existing;

    const dtype = 'fp32';
    const clipPath = path.join(modelDir, 'text_encoder', 'model.safetensors');
    const unetPath = path.join(modelDir, 'unet', 'diffusion_pytorch_model.safetensors');
    const vaePath  = path.join(modelDir, 'vae', 'diffusion_pytorch_model.safetensors');

    if (!fs.existsSync(clipPath) || !fs.existsSync(unetPath) || !fs.existsSync(vaePath)) {
        throw new Error(
            `SD 1.5 checkpoint '${modelDir}' is missing text_encoder/unet/vae safetensors`
        );
    }

    const clip = new WeightBundle('clip').loadSafetensors(clipPath, { dtype });
    const unet = new WeightBundle('unet').loadSafetensors(unetPath, { dtype });
    const vae  = new WeightBundle('vae').loadSafetensors(vaePath, { dtype });

    let tokenizer = null;
    if (typeof bro !== 'undefined' && bro.lm && typeof bro.lm.loadClipTokenizer === 'function') {
        tokenizer = bro.lm.loadClipTokenizer(modelDir);
    }

    const bundle = {
        modelDir,
        clip,
        unet,
        vae,
        tokenizer,
        totalBytes: clip.totalBytes + unet.totalBytes + vae.totalBytes,
        dispose() {
            clip.dispose();
            unet.dispose();
            vae.dispose();
        },
    };

    if (weightCache) {
        weightCache.put(cacheKey, {
            modelId: path.basename(modelDir),
            deviceIndex,
            bytes: bundle.totalBytes,
            value: bundle,
            dispose: () => bundle.dispose(),
        });
    }
    return bundle;
}

// ── CLIP-L 12-Layer Text Encoder (77 x 768) ──────────────────────────────────
function encodeClipPrompt(bundle, promptText) {
    const t = bro.tensor;
    const scope = new TensorScope('fp32');
    try {
        const L = 77;
        const D = 768;
        const numHeads = 12;

        let tokenIds;
        if (bundle.tokenizer) {
            tokenIds = bundle.tokenizer.encode(promptText || '');
        } else {
            tokenIds = new Int32Array(L).fill(49407);
            tokenIds[0] = 49406;
        }

        const idxTen = scope.alloc(L, 1, 'int32');
        idxTen.uploadInt32(tokenIds instanceof Int32Array ? tokenIds : new Int32Array(tokenIds));

        const tokEmb = bundle.clip.get('text_model.embeddings.token_embedding.weight');
        const posEmb = bundle.clip.get('text_model.embeddings.position_embedding.weight');

        const hidden = scope.alloc(L, D, 'fp32');
        t.embeddingLookupForward(tokEmb, idxTen, L, hidden);
        const posView = posEmb.view(0, L, D);
        scope.track(posView);
        t.addInplace(hidden, posView);

        for (let i = 0; i < 12; i++) {
            const p = `text_model.encoder.layers.${i}`;
            const ln1 = scope.alloc(L, D, 'fp32');
            t.layernormForwardInferenceBatched(
                hidden,
                bundle.clip.get(`${p}.layer_norm1.weight`),
                bundle.clip.get(`${p}.layer_norm1.bias`),
                ln1,
                1e-5
            );

            const Q = linearBatched(scope, bundle.clip.get(`${p}.self_attn.q_proj.weight`), bundle.clip.get(`${p}.self_attn.q_proj.bias`), ln1);
            const K = linearBatched(scope, bundle.clip.get(`${p}.self_attn.k_proj.weight`), bundle.clip.get(`${p}.self_attn.k_proj.bias`), ln1);
            const V = linearBatched(scope, bundle.clip.get(`${p}.self_attn.v_proj.weight`), bundle.clip.get(`${p}.self_attn.v_proj.bias`), ln1);
            const attn = scope.alloc(L, D, 'fp32');
            t.flashAttentionForward(Q, K, V, null, numHeads, true, attn);
            const attnOut = linearBatched(scope, bundle.clip.get(`${p}.self_attn.out_proj.weight`), bundle.clip.get(`${p}.self_attn.out_proj.bias`), attn);
            t.addInplace(hidden, attnOut);

            const ln2 = scope.alloc(L, D, 'fp32');
            t.layernormForwardInferenceBatched(
                hidden,
                bundle.clip.get(`${p}.layer_norm2.weight`),
                bundle.clip.get(`${p}.layer_norm2.bias`),
                ln2,
                1e-5
            );
            const fc1 = linearBatched(scope, bundle.clip.get(`${p}.mlp.fc1.weight`), bundle.clip.get(`${p}.mlp.fc1.bias`), ln2);
            const scaled = fc1.clone();
            scope.track(scaled);
            t.scaleInplace(scaled, 1.702);
            const sig = scope.alloc(L, fc1.cols, 'fp32');
            t.siluForward(scaled, sig);
            t.scaleInplace(sig, 1.0 / 1.702);

            const fc2 = linearBatched(scope, bundle.clip.get(`${p}.mlp.fc2.weight`), bundle.clip.get(`${p}.mlp.fc2.bias`), sig);
            t.addInplace(hidden, fc2);
        }

        const finalOut = scope.alloc(L, D, 'fp32');
        t.layernormForwardInferenceBatched(
            hidden,
            bundle.clip.get('text_model.final_layer_norm.weight'),
            bundle.clip.get('text_model.final_layer_norm.bias'),
            finalOut,
            1e-5
        );
        return scope.keep(finalOut);
    } finally {
        scope.dispose();
    }
}

// ── Shared ResnetBlock2D & SpatialTransformer ────────────────────────────────
function runResnet(scope, wb, prefix, X, tEmb, Cin, Cout, H, W) {
    const t = scope.t;
    const h1 = groupNormSilu(scope, X, wb.get(`${prefix}.norm1.weight`), wb.get(`${prefix}.norm1.bias`), 1, Cin, H, W, 32, 1e-5, true);
    const c1 = conv2d(scope, h1, wb.get(`${prefix}.conv1.weight`), wb.get(`${prefix}.conv1.bias`), 1, Cin, H, W, Cout, 3, 3, 1, 1, 1, 1);

    let act = c1.tensor;
    if (tEmb && wb.has(`${prefix}.time_emb_proj.weight`)) {
        const tSilu = scope.alloc(tEmb.rows, tEmb.cols, 'fp32');
        t.siluForward(tEmb, tSilu);
        const proj = linearBatched(scope, wb.get(`${prefix}.time_emb_proj.weight`), wb.get(`${prefix}.time_emb_proj.bias`), tSilu);
        act = addChannelBiasNchw(scope, act, proj, Cout, H * W);
    }

    const h2 = groupNormSilu(scope, act, wb.get(`${prefix}.norm2.weight`), wb.get(`${prefix}.norm2.bias`), 1, Cout, H, W, 32, 1e-5, true);
    const c2 = conv2d(scope, h2, wb.get(`${prefix}.conv2.weight`), wb.get(`${prefix}.conv2.bias`), 1, Cout, H, W, Cout, 3, 3, 1, 1, 1, 1);

    let skip = X;
    if (wb.has(`${prefix}.conv_shortcut.weight`)) {
        skip = conv2d(scope, X, wb.get(`${prefix}.conv_shortcut.weight`), wb.get(`${prefix}.conv_shortcut.bias`), 1, Cin, H, W, Cout, 1, 1, 1, 1, 0, 0).tensor;
    }
    const out = c2.tensor.clone();
    scope.track(out);
    t.addInplace(out, skip);
    return out;
}

function runSpatialTransformer(scope, wb, prefix, X, context, C, H, W, numHeads = 8) {
    const t = scope.t;
    const HW = H * W;
    const gn = groupNormSilu(scope, X, wb.get(`${prefix}.norm.weight`), wb.get(`${prefix}.norm.bias`), 1, C, H, W, 32, 1e-6, false);

    const pinW = wb.get(`${prefix}.proj_in.weight`).view(0, C, C);
    scope.track(pinW);
    const gnChw = gn.view(0, C, HW);
    scope.track(gnChw);
    const tokens = scope.alloc(HW, C, 'fp32');
    t.transpose2d(gnChw, tokens);
    let h = linearBatched(scope, pinW, wb.get(`${prefix}.proj_in.bias`), tokens);

    const bp = `${prefix}.transformer_blocks.0`;
    // Self-attention
    const n1 = scope.alloc(HW, C, 'fp32');
    t.layernormForwardInferenceBatched(h, wb.get(`${bp}.norm1.weight`), wb.get(`${bp}.norm1.bias`), n1, 1e-5);
    const q1 = linearBatched(scope, wb.get(`${bp}.attn1.to_q.weight`), null, n1);
    const k1 = linearBatched(scope, wb.get(`${bp}.attn1.to_k.weight`), null, n1);
    const v1 = linearBatched(scope, wb.get(`${bp}.attn1.to_v.weight`), null, n1);
    const a1 = scope.alloc(HW, C, 'fp32');
    t.flashAttentionForward(q1, k1, v1, null, numHeads, false, a1);
    const o1 = linearBatched(scope, wb.get(`${bp}.attn1.to_out.0.weight`), wb.get(`${bp}.attn1.to_out.0.bias`), a1);
    t.addInplace(h, o1);

    // Cross-attention
    const n2 = scope.alloc(HW, C, 'fp32');
    t.layernormForwardInferenceBatched(h, wb.get(`${bp}.norm2.weight`), wb.get(`${bp}.norm2.bias`), n2, 1e-5);
    const q2 = linearBatched(scope, wb.get(`${bp}.attn2.to_q.weight`), null, n2);
    const k2 = linearBatched(scope, wb.get(`${bp}.attn2.to_k.weight`), null, context);
    const v2 = linearBatched(scope, wb.get(`${bp}.attn2.to_v.weight`), null, context);
    const a2 = scope.alloc(HW, C, 'fp32');
    t.flashAttentionForward(q2, k2, v2, null, numHeads, false, a2);
    const o2 = linearBatched(scope, wb.get(`${bp}.attn2.to_out.0.weight`), wb.get(`${bp}.attn2.to_out.0.bias`), a2);
    t.addInplace(h, o2);

    // GEGLU FF
    const n3 = scope.alloc(HW, C, 'fp32');
    t.layernormForwardInferenceBatched(h, wb.get(`${bp}.norm3.weight`), wb.get(`${bp}.norm3.bias`), n3, 1e-5);
    const ff1 = linearBatched(scope, wb.get(`${bp}.ff.net.0.proj.weight`), wb.get(`${bp}.ff.net.0.proj.bias`), n3);
    const geglu = scope.alloc(HW, ff1.cols >> 1, 'fp32');
    t.gegluForward(ff1, geglu);
    const ff2 = linearBatched(scope, wb.get(`${bp}.ff.net.2.weight`), wb.get(`${bp}.ff.net.2.bias`), geglu);
    t.addInplace(h, ff2);

    const poutW = wb.get(`${prefix}.proj_out.weight`).view(0, C, C);
    scope.track(poutW);
    const projOut = linearBatched(scope, poutW, wb.get(`${prefix}.proj_out.bias`), h);
    const chwOut = scope.alloc(C, HW, 'fp32');
    t.transpose2d(projOut, chwOut);
    chwOut.reshape(1, C * HW);
    t.addInplace(chwOut, X);
    return chwOut;
}

// ── SD 1.5 UNet2D Forward ────────────────────────────────────────────────────
function runSd15UnetStep(bundle, latent, timestep, context, H, W) {
    const wb = bundle.unet;
    const t = bro.tensor;
    const scope = new TensorScope('fp32');
    try {
        const tSin = scope.alloc(1, 320, 'fp32');
        tSin.upload(makeSinusoidalTimestep(timestep, 320, true, 0));
        const te1 = linearBatched(scope, wb.get('time_embedding.linear_1.weight'), wb.get('time_embedding.linear_1.bias'), tSin);
        const te1Act = scope.alloc(1, 1280, 'fp32');
        t.siluForward(te1, te1Act);
        const tEmb = linearBatched(scope, wb.get('time_embedding.linear_2.weight'), wb.get('time_embedding.linear_2.bias'), te1Act);

        let cur = conv2d(scope, latent, wb.get('conv_in.weight'), wb.get('conv_in.bias'), 1, 4, H, W, 320, 3, 3, 1, 1, 1, 1).tensor;
        let curC = 320, curH = H, curW = W;
        const skips = [{ tensor: cur, C: curC, H: curH, W: curW }];

        const downCfg = [
            { outC: 320, hasAttn: true,  hasDown: true  },
            { outC: 640, hasAttn: true,  hasDown: true  },
            { outC: 1280, hasAttn: true, hasDown: true  },
            { outC: 1280, hasAttn: false, hasDown: false },
        ];
        for (let b = 0; b < 4; b++) {
            const cfg = downCfg[b];
            for (let r = 0; r < 2; r++) {
                cur = runResnet(scope, wb, `down_blocks.${b}.resnets.${r}`, cur, tEmb, curC, cfg.outC, curH, curW);
                curC = cfg.outC;
                if (cfg.hasAttn) cur = runSpatialTransformer(scope, wb, `down_blocks.${b}.attentions.${r}`, cur, context, curC, curH, curW, 8);
                skips.push({ tensor: cur, C: curC, H: curH, W: curW });
            }
            if (cfg.hasDown) {
                const ds = conv2d(scope, cur, wb.get(`down_blocks.${b}.downsamplers.0.conv.weight`), wb.get(`down_blocks.${b}.downsamplers.0.conv.bias`),
                    1, curC, curH, curW, curC, 3, 3, 2, 2, 1, 1);
                cur = ds.tensor; curH = ds.H; curW = ds.W;
                skips.push({ tensor: cur, C: curC, H: curH, W: curW });
            }
        }

        cur = runResnet(scope, wb, 'mid_block.resnets.0', cur, tEmb, 1280, 1280, curH, curW);
        cur = runSpatialTransformer(scope, wb, 'mid_block.attentions.0', cur, context, 1280, curH, curW, 8);
        cur = runResnet(scope, wb, 'mid_block.resnets.1', cur, tEmb, 1280, 1280, curH, curW);

        const upCfg = [
            { outC: 1280, hasAttn: false, hasUp: true  },
            { outC: 1280, hasAttn: true,  hasUp: true  },
            { outC: 640,  hasAttn: true,  hasUp: true  },
            { outC: 320,  hasAttn: true,  hasUp: false },
        ];
        for (let b = 0; b < 4; b++) {
            const cfg = upCfg[b];
            for (let r = 0; r < 3; r++) {
                const sk = skips.pop();
                const catC = curC + sk.C;
                const cat = scope.alloc(1, catC * curH * curW, 'fp32');
                t.concatNchwChannels([cur, sk.tensor], 1, curH, curW, [curC, sk.C], cat);
                cur = runResnet(scope, wb, `up_blocks.${b}.resnets.${r}`, cat, tEmb, catC, cfg.outC, curH, curW);
                curC = cfg.outC;
                if (cfg.hasAttn) cur = runSpatialTransformer(scope, wb, `up_blocks.${b}.attentions.${r}`, cur, context, curC, curH, curW, 8);
            }
            if (cfg.hasUp) {
                const upH = curH * 2, upW = curW * 2;
                const up = scope.alloc(1, curC * upH * upW, 'fp32');
                t.upsampleNearest2xForward(cur, 1, curC, curH, curW, up);
                cur = conv2d(scope, up, wb.get(`up_blocks.${b}.upsamplers.0.conv.weight`), wb.get(`up_blocks.${b}.upsamplers.0.conv.bias`),
                    1, curC, upH, upW, curC, 3, 3, 1, 1, 1, 1).tensor;
                curH = upH; curW = upW;
            }
        }

        const outAct = groupNormSilu(scope, cur, wb.get('conv_norm_out.weight'), wb.get('conv_norm_out.bias'), 1, 320, curH, curW, 32, 1e-5, true);
        const eps = conv2d(scope, outAct, wb.get('conv_out.weight'), wb.get('conv_out.bias'), 1, 320, curH, curW, 4, 3, 3, 1, 1, 1, 1).tensor;
        return scope.keep(eps);
    } finally {
        scope.dispose();
    }
}

// ── Shared AutoencoderKL VAE Mid-Block Attention ─────────────────────────────
function runVaeMidAttention(scope, wb, ap, cur, curH, curW) {
    const t = scope.t;
    const HW = curH * curW;
    const gn = groupNormSilu(scope, cur, wb.get(`${ap}.group_norm.weight`), wb.get(`${ap}.group_norm.bias`), 1, 512, curH, curW, 32, 1e-6, false);
    const gnChw = gn.view(0, 512, HW);
    scope.track(gnChw);
    const tok = scope.alloc(HW, 512, 'fp32');
    t.transpose2d(gnChw, tok);

    const qK = wb.has(`${ap}.to_q.weight`) ? 'to_q' : 'query';
    const kK = wb.has(`${ap}.to_k.weight`) ? 'to_k' : 'key';
    const vK = wb.has(`${ap}.to_v.weight`) ? 'to_v' : 'value';
    const oK = wb.has(`${ap}.to_out.0.weight`) ? 'to_out.0' : 'proj_attn';

    const Q = linearBatched(scope, wb.get(`${ap}.${qK}.weight`), wb.get(`${ap}.${qK}.bias`), tok);
    const K = linearBatched(scope, wb.get(`${ap}.${kK}.weight`), wb.get(`${ap}.${kK}.bias`), tok);
    const V = linearBatched(scope, wb.get(`${ap}.${vK}.weight`), wb.get(`${ap}.${vK}.bias`), tok);
    const A = scope.alloc(HW, 512, 'fp32');
    t.flashAttentionForward(Q, K, V, null, 1, false, A);
    const O = linearBatched(scope, wb.get(`${ap}.${oK}.weight`), wb.get(`${ap}.${oK}.bias`), A);
    const outChw = scope.alloc(512, HW, 'fp32');
    t.transpose2d(O, outChw);
    outChw.reshape(1, 512 * HW);
    t.addInplace(outChw, cur);
    return outChw;
}

// ── AutoencoderKL VAE Encoder (3xHxW -> 4x(H/8)x(W/8) scaled mean) ──────────
function encodeSd15Vae(vaeBundle, rgba8, srcW, srcH, targetW, targetH) {
    const wb = vaeBundle;
    const t = bro.tensor;
    const scope = new TensorScope('fp32');
    try {
        const HW = targetH * targetW;
        const chw = new Float32Array(3 * HW);
        for (let y = 0; y < targetH; y++) {
            const sy = Math.min(srcH - 1, Math.floor((y / targetH) * srcH));
            for (let x = 0; x < targetW; x++) {
                const sx = Math.min(srcW - 1, Math.floor((x / targetW) * srcW));
                const so = (sy * srcW + sx) * 4;
                const idx = y * targetW + x;
                chw[idx]          = (rgba8[so] / 255.0) * 2.0 - 1.0;
                chw[HW + idx]     = (rgba8[so + 1] / 255.0) * 2.0 - 1.0;
                chw[2 * HW + idx] = (rgba8[so + 2] / 255.0) * 2.0 - 1.0;
            }
        }
        const xIn = scope.alloc(1, 3 * HW, 'fp32');
        xIn.upload(chw);

        let cur = conv2d(scope, xIn, wb.get('encoder.conv_in.weight'), wb.get('encoder.conv_in.bias'), 1, 3, targetH, targetW, 128, 3, 3, 1, 1, 1, 1).tensor;
        let curC = 128, curH = targetH, curW = targetW;
        const downCh = [128, 256, 512, 512];
        for (let b = 0; b < 4; b++) {
            const outC = downCh[b];
            for (let r = 0; r < 2; r++) {
                cur = runResnet(scope, wb, `encoder.down_blocks.${b}.resnets.${r}`, cur, null, curC, outC, curH, curW);
                curC = outC;
            }
            if (b < 3) {
                const ds = conv2d(scope, cur, wb.get(`encoder.down_blocks.${b}.downsamplers.0.conv.weight`),
                    wb.get(`encoder.down_blocks.${b}.downsamplers.0.conv.bias`), 1, curC, curH, curW, curC, 3, 3, 2, 2, 1, 1);
                cur = ds.tensor; curH = ds.H; curW = ds.W;
            }
        }

        cur = runResnet(scope, wb, 'encoder.mid_block.resnets.0', cur, null, 512, 512, curH, curW);
        cur = runVaeMidAttention(scope, wb, 'encoder.mid_block.attentions.0', cur, curH, curW);
        cur = runResnet(scope, wb, 'encoder.mid_block.resnets.1', cur, null, 512, 512, curH, curW);

        const act = groupNormSilu(scope, cur, wb.get('encoder.conv_norm_out.weight'), wb.get('encoder.conv_norm_out.bias'), 1, 512, curH, curW, 32, 1e-6, true);
        const moments = conv2d(scope, act, wb.get('encoder.conv_out.weight'), wb.get('encoder.conv_out.bias'), 1, 512, curH, curW, 8, 3, 3, 1, 1, 1, 1).tensor;
        const quant = conv2d(scope, moments, wb.get('quant_conv.weight'), wb.get('quant_conv.bias'), 1, 8, curH, curW, 8, 1, 1, 1, 1, 0, 0).tensor;

        // First 4 channels are the mean; multiply by SD15_VAE_SCALE
        const qHost = quant.download();
        const latSize = 4 * curH * curW;
        const mean = new Float32Array(latSize);
        for (let i = 0; i < latSize; i++) mean[i] = qHost[i] * SD15_VAE_SCALE;
        return mean;
    } finally {
        scope.dispose();
    }
}

// ── AutoencoderKL VAE Decoder (4xHxW -> 3x8Hx8W) ────────────────────────────
function decodeSd15Vae(vaeBundle, latent, H, W, vaeScale = SD15_VAE_SCALE) {
    const wb = vaeBundle;
    const t = bro.tensor;
    const scope = new TensorScope('fp32');
    try {
        const z = latent.clone();
        scope.track(z);
        t.scaleInplace(z, 1.0 / vaeScale);

        let cur = conv2d(scope, z, wb.get('post_quant_conv.weight'), wb.get('post_quant_conv.bias'), 1, 4, H, W, 4, 1, 1, 1, 1, 0, 0).tensor;
        cur = conv2d(scope, cur, wb.get('decoder.conv_in.weight'), wb.get('decoder.conv_in.bias'), 1, 4, H, W, 512, 3, 3, 1, 1, 1, 1).tensor;
        let curC = 512, curH = H, curW = W;

        cur = runResnet(scope, wb, 'decoder.mid_block.resnets.0', cur, null, 512, 512, curH, curW);
        cur = runVaeMidAttention(scope, wb, 'decoder.mid_block.attentions.0', cur, curH, curW);
        cur = runResnet(scope, wb, 'decoder.mid_block.resnets.1', cur, null, 512, 512, curH, curW);

        const upChannels = [512, 512, 256, 128];
        for (let b = 0; b < 4; b++) {
            const outC = upChannels[b];
            for (let r = 0; r < 3; r++) {
                cur = runResnet(scope, wb, `decoder.up_blocks.${b}.resnets.${r}`, cur, null, curC, outC, curH, curW);
                curC = outC;
            }
            if (b < 3) {
                const upH = curH * 2, upW = curW * 2;
                const up = scope.alloc(1, curC * upH * upW, 'fp32');
                t.upsampleNearest2xForward(cur, 1, curC, curH, curW, up);
                cur = conv2d(scope, up, wb.get(`decoder.up_blocks.${b}.upsamplers.0.conv.weight`),
                    wb.get(`decoder.up_blocks.${b}.upsamplers.0.conv.bias`), 1, curC, upH, upW, curC, 3, 3, 1, 1, 1, 1).tensor;
                curH = upH; curW = upW;
            }
        }

        const act = groupNormSilu(scope, cur, wb.get('decoder.conv_norm_out.weight'), wb.get('decoder.conv_norm_out.bias'), 1, 128, curH, curW, 32, 1e-6, true);
        const rgb = conv2d(scope, act, wb.get('decoder.conv_out.weight'), wb.get('decoder.conv_out.bias'), 1, 128, curH, curW, 3, 3, 3, 1, 1, 1, 1).tensor;
        return scope.keep(rgb);
    } finally {
        scope.dispose();
    }
}

function downsampleMaskToLatent(maskVal, latW, latH) {
    if (!maskVal || !maskVal.payload || !maskVal.payload.rgba) return null;
    const rgba = maskVal.payload.rgba;
    const srcW = maskVal.width || maskVal.payload.width;
    const srcH = maskVal.height || maskVal.payload.height;
    const out = new Float32Array(latW * latH);
    for (let y = 0; y < latH; y++) {
        const sy = Math.min(srcH - 1, Math.floor(((y + 0.5) / latH) * srcH));
        for (let x = 0; x < latW; x++) {
            const sx = Math.min(srcW - 1, Math.floor(((x + 0.5) / latW) * srcW));
            out[y * latW + x] = rgba[(sy * srcW + sx) * 4] / 255.0;
        }
    }
    return out;
}

const SD15_LCM_BLUEPRINT = {
    id: 'image.sd15_lcm',
    version: '2.0.0',
    title: 'SD 1.5 / LCM Synthesis',
    category: 'Synthesis',
    kind: 'model',
    modality: 'image',
    estimatedVramBytes: 3.4 * 1024 * 1024 * 1024,
    description: 'Pure-JS CLIP-L + UNet2D + AutoencoderKL supporting txt2img, img2img, inpainting, CFG, LoRA hot-patching, and 5 schedulers.',
    inputs: [
        { name: 'prompt', label: 'Prompt', modality: 'text', optional: true },
        { name: 'initImage', label: 'Guide Image', modality: 'image', optional: true },
        { name: 'mask', label: 'Inpaint Mask', modality: 'mask', optional: true },
        { name: 'lora', label: 'LoRA Stack', modality: 'control', optional: true },
    ],
    outputs: [
        { name: 'image', label: 'Image', modality: 'image' },
        { name: 'latent', label: 'Latent', modality: 'latent', space: 'sd15' },
    ],
    params: [
        { key: 'model', label: 'Checkpoint', type: 'model', default: 'lcm-dreamshaper' },
        { key: 'prompt', label: 'Prompt', type: 'textarea', default: 'minimalist architectural courtyard bathed in warm afternoon sunlight, concrete and cedar, dramatic shadows, 35mm film' },
        { key: 'negative', label: 'Negative', type: 'text', default: 'blurry, low contrast, watermark' },
        { key: 'scheduler', label: 'Scheduler', type: 'select', options: ['lcm', 'dpmpp_2m', 'euler', 'euler_a', 'ddim'], default: 'lcm' },
        { key: 'width', label: 'Width', type: 'number', min: 128, max: 1024, step: 64, default: 512 },
        { key: 'height', label: 'Height', type: 'number', min: 128, max: 1024, step: 64, default: 512 },
        { key: 'steps', label: 'Steps', type: 'number', min: 1, max: 30, step: 1, default: 4 },
        { key: 'cfg', label: 'Guidance (CFG)', type: 'range', min: 1.0, max: 12.0, step: 0.25, default: 1.0 },
        { key: 'strength', label: 'Denoise Strength', type: 'range', min: 0.1, max: 1.0, step: 0.05, default: 0.75 },
        { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42 },
    ],

    async run(ctx) {
        const t = bro.tensor;
        if (!t || !t.available) throw new Error('bro.tensor is not available');

        const modelName = String(ctx.params.model || 'lcm-dreamshaper');
        const modelDir = ctx.store ? ctx.store.find(modelName) : null;
        if (!modelDir) {
            throw new Error(`Model '${modelName}' is not on this machine or any connected server. Download it or add a server in Servers & Models.`);
        }

        const promptPayload = ctx.inputs.prompt && ctx.inputs.prompt.payload;
        const promptText = promptPayload ? (promptPayload.text || String(promptPayload)) : String(ctx.params.prompt || '');
        const negText = (promptPayload && promptPayload.negative) || String(ctx.params.negative || '');
        const schedulerName = String(ctx.params.scheduler || 'lcm');
        const width = Math.max(128, Math.round((ctx.params.width || 512) / 64) * 64);
        const height = Math.max(128, Math.round((ctx.params.height || 512) / 64) * 64);
        const steps = Math.max(1, Math.min(30, Math.round(ctx.params.steps || 4)));
        const cfg = Math.max(1.0, Number(ctx.params.cfg ?? 1.0));
        const seed = Math.floor(ctx.params.seed || 42) >>> 0;

        const hasInitImage = Boolean(ctx.inputs.initImage && ctx.inputs.initImage.payload && ctx.inputs.initImage.payload.rgba);
        const strength = hasInitImage ? Math.max(0.1, Math.min(1.0, Number(ctx.params.strength ?? 0.75))) : 1.0;

        const latH = height >> 3;
        const latW = width >> 3;
        const HW = latH * latW;

        ctx.emitProgress(0, steps + 2, `Loading ${modelName}...`);
        const bundle = loadSd15Weights(modelDir, ctx.deviceIndex, ctx.weightCache);
        ctx.checkCancelled();

        // Optional LoRA stack hot-patch on GPU (automatically restored in finally!)
        const loraStack = (ctx.inputs.lora && ctx.inputs.lora.payload && Array.isArray(ctx.inputs.lora.payload.adapters))
            ? ctx.inputs.lora.payload.adapters
            : [];
        const unetPatch = patchWeightBundleWithLoras(bundle.unet, 'unet', loraStack);
        const clipPatch = patchWeightBundleWithLoras(bundle.clip, 'clip', loraStack);

        let context = null;
        let uncondContext = null;
        let latent = null;

        try {
            ctx.emitProgress(1, steps + 2, 'Encoding prompt (CLIP-L)...');
            context = encodeClipPrompt(bundle, promptText);
            if (cfg > 1.01) {
                uncondContext = encodeClipPrompt(bundle, negText);
            }

            const timesteps = buildTimesteps(schedulerName, steps, { strength });
            const baseNoiseTen = t.randnTorch(1, 4 * HW, seed, 'fp32');
            const baseNoiseHost = baseNoiseTen.download();
            baseNoiseTen.dispose();

            let cleanOrigLatent = null;
            const maskLatent = hasInitImage ? downsampleMaskToLatent(ctx.inputs.mask, latW, latH) : null;

            latent = t.createTensor(1, 4 * HW, 'fp32');
            if (hasInitImage) {
                ctx.emitProgress(1, steps + 2, 'Encoding guide image (VAE)...');
                const src = ctx.inputs.initImage;
                cleanOrigLatent = encodeSd15Vae(bundle.vae, src.payload.rgba, src.width || src.payload.width, src.height || src.payload.height, width, height);
                const initNoisy = addNoiseToLatent(cleanOrigLatent, baseNoiseHost, timesteps[0], SD15_ALPHAS);
                latent.upload(initNoisy);
            } else {
                latent.upload(baseNoiseHost);
            }

            let schedState = {};
            for (let s = 0; s < timesteps.length; s++) {
                ctx.checkCancelled();
                const ts = timesteps[s];
                ctx.emitProgress(s + 1, steps + 2, `${schedulerName.toUpperCase()} step ${s + 1}/${timesteps.length} (t=${ts})`);

                const epsCondTen = runSd15UnetStep(bundle, latent, ts, context, latH, latW);
                let epsHost = epsCondTen.download();
                epsCondTen.dispose();

                if (cfg > 1.01 && uncondContext) {
                    const epsUncondTen = runSd15UnetStep(bundle, latent, ts, uncondContext, latH, latW);
                    const uncondHost = epsUncondTen.download();
                    epsUncondTen.dispose();
                    for (let i = 0; i < epsHost.length; i++) {
                        epsHost[i] = uncondHost[i] + cfg * (epsHost[i] - uncondHost[i]);
                    }
                }

                const latHost = latent.download();
                const stepRes = schedulerStep(schedulerName, latHost, epsHost, s, timesteps, {
                    alphas: SD15_ALPHAS,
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

                let nextHost = stepRes.nextLatent;
                if (maskLatent && cleanOrigLatent && s < timesteps.length - 1) {
                    const nt = t.randnTorch(1, 4 * HW, (seed + 1000 + s) >>> 0, 'fp32');
                    const nh = nt.download();
                    nt.dispose();
                    nextHost = blendInpaintLatent(nextHost, cleanOrigLatent, nh, maskLatent, timesteps[s + 1], 4, HW, SD15_ALPHAS);
                }
                latent.upload(nextHost);
            }

            ctx.checkCancelled();
            ctx.emitProgress(steps + 1, steps + 2, 'Decoding VAE...');
            const rgbChw = decodeSd15Vae(bundle.vae, latent, latH, latW, SD15_VAE_SCALE);
            const chwHost = rgbChw.download();
            rgbChw.dispose();

            const { rgba, tensor } = chwToRgbaOutputs(chwHost, height, width, true);
            ctx.emitProgress(steps + 2, steps + 2, 'Done');

            return {
                image: createMediaValue('image', {
                    width,
                    height,
                    rgba,
                    tensor,
                    lorasApplied: unetPatch.appliedCount + clipPatch.appliedCount,
                }, {
                    width,
                    height,
                    format: 'rgba32f',
                    colorSpace: 'srgb',
                }),
                latent: createMediaValue('latent', { width: latW, height: latH, channels: 4, tensor: latent }, {
                    width: latW,
                    height: latH,
                    space: 'sd15',
                }),
            };
        } finally {
            unetPatch.restore();
            clipPatch.restore();
            if (context && !context.disposed) context.dispose();
            if (uncondContext && !uncondContext.disposed) uncondContext.dispose();
        }
    },
};

module.exports = {
    SD15_LCM_BLUEPRINT,
    loadSd15Weights,
    decodeSd15Vae,
    encodeSd15Vae,
    SD15_VAE_SCALE,
};
