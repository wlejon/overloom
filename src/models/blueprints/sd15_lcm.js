// Overloom Blueprint — Pure-JS SD 1.5 / LCM Synthesis Engine on bro.tensor.
// Runs CLIP-L text encoder + UNet2D + AutoencoderKL VAE entirely in JavaScript over bro.tensor,
// caches weights in WeightResidencyCache, streams live step previews, and supports cancellation.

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

const SD15_VAE_SCALE = 0.18215;

// Build SD 1.5 scaled-linear beta schedule (1000 training timesteps).
function buildAlphasCumprod(numTrainSteps = 1000, betaStart = 0.00085, betaEnd = 0.012) {
    const out = new Float64Array(numTrainSteps);
    const s0 = Math.sqrt(betaStart);
    const s1 = Math.sqrt(betaEnd);
    let prod = 1.0;
    for (let i = 0; i < numTrainSteps; i++) {
        const b = Math.pow(s0 + (s1 - s0) * (i / (numTrainSteps - 1)), 2);
        prod *= (1.0 - b);
        out[i] = prod;
    }
    return out;
}

const ALPHAS_CUMPROD = buildAlphasCumprod();

function buildLcmTimesteps(steps, origSteps = 50) {
    const k = Math.floor(1000 / origSteps);
    const orig = [];
    for (let i = 0; i < origSteps; i++) orig.push((i + 1) * k - 1);
    const out = [];
    const stride = origSteps / steps;
    for (let i = 0; i < steps; i++) {
        const idx = Math.max(0, Math.min(origSteps - 1, Math.floor((origSteps - 1) - i * stride)));
        out.push(orig[idx]);
    }
    return out;
}

function loadSd15Weights(modelDir, deviceIndex, weightCache) {
    const cacheKey = `sd15:${modelDir}@${deviceIndex}`;
    const existing = weightCache ? weightCache.get(cacheKey) : null;
    if (existing) return existing;

    const dtype = 'fp32'; // Use FP32 for rock-solid parity across Vulkan/CUDA/CPU
    const clipPath = path.join(modelDir, 'text_encoder', 'model.safetensors');
    const unetPath = path.join(modelDir, 'unet', 'diffusion_pytorch_model.safetensors');
    const vaePath  = path.join(modelDir, 'vae', 'diffusion_pytorch_model.safetensors');

    if (!fs.existsSync(clipPath) || !fs.existsSync(unetPath) || !fs.existsSync(vaePath)) {
        throw new Error(
            `SD 1.5 checkpoint directory '${modelDir}' is missing text_encoder/unet/vae safetensors`
        );
    }

    const clip = new WeightBundle('clip').loadSafetensors(clipPath, { dtype });
    const unet = new WeightBundle('unet').loadSafetensors(unetPath, { dtype });
    const vae  = new WeightBundle('vae').loadSafetensors(vaePath, {
        dtype,
        filter: (k) => k.startsWith('decoder.') || k.startsWith('post_quant_conv.'),
    });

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

        // QuickGELU helper: x * sigmoid(1.702 * x) via exact GELU/silu (CLIP quick_gelu)
        const causal = true;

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
            t.flashAttentionForward(Q, K, V, null, numHeads, causal, attn);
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
            // QuickGELU: x * sigmoid(1.702 * x)
            const scaled = fc1.clone();
            scope.track(scaled);
            t.scaleInplace(scaled, 1.702);
            const sig = scope.alloc(L, fc1.cols, 'fp32');
            t.siluForward(scaled, sig); // silu(1.702*x) = 1.702 * x * sigmoid(1.702*x)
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

// ── SD 1.5 ResnetBlock2D ─────────────────────────────────────────────────────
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

// ── SD 1.5 SpatialTransformer (Self-Attn + Cross-Attn + GEGLU FF) ───────────
function runSpatialTransformer(scope, wb, prefix, X, context, C, H, W, numHeads = 8) {
    const t = scope.t;
    const HW = H * W;
    const gn = groupNormSilu(scope, X, wb.get(`${prefix}.norm.weight`), wb.get(`${prefix}.norm.bias`), 1, C, H, W, 32, 1e-6, false);

    // proj_in: 1x1 conv or linear
    const pinW = wb.get(`${prefix}.proj_in.weight`);
    const pinB = wb.get(`${prefix}.proj_in.bias`);
    const gnChw = gn.view(0, C, HW);
    scope.track(gnChw);
    const tokens = scope.alloc(HW, C, 'fp32');
    t.transpose2d(gnChw, tokens);

    const pinW2d = pinW.view(0, C, C);
    scope.track(pinW2d);
    let h = linearBatched(scope, pinW2d, pinB, tokens);

    const bp = `${prefix}.transformer_blocks.0`;
    // 1. Self-attention
    const n1 = scope.alloc(HW, C, 'fp32');
    t.layernormForwardInferenceBatched(h, wb.get(`${bp}.norm1.weight`), wb.get(`${bp}.norm1.bias`), n1, 1e-5);
    const q1 = linearBatched(scope, wb.get(`${bp}.attn1.to_q.weight`), null, n1);
    const k1 = linearBatched(scope, wb.get(`${bp}.attn1.to_k.weight`), null, n1);
    const v1 = linearBatched(scope, wb.get(`${bp}.attn1.to_v.weight`), null, n1);
    const a1 = scope.alloc(HW, C, 'fp32');
    t.flashAttentionForward(q1, k1, v1, null, numHeads, false, a1);
    const o1 = linearBatched(scope, wb.get(`${bp}.attn1.to_out.0.weight`), wb.get(`${bp}.attn1.to_out.0.bias`), a1);
    t.addInplace(h, o1);

    // 2. Cross-attention to CLIP context
    const n2 = scope.alloc(HW, C, 'fp32');
    t.layernormForwardInferenceBatched(h, wb.get(`${bp}.norm2.weight`), wb.get(`${bp}.norm2.bias`), n2, 1e-5);
    const q2 = linearBatched(scope, wb.get(`${bp}.attn2.to_q.weight`), null, n2);
    const k2 = linearBatched(scope, wb.get(`${bp}.attn2.to_k.weight`), null, context);
    const v2 = linearBatched(scope, wb.get(`${bp}.attn2.to_v.weight`), null, context);
    const a2 = scope.alloc(HW, C, 'fp32');
    t.flashAttentionForward(q2, k2, v2, null, numHeads, false, a2);
    const o2 = linearBatched(scope, wb.get(`${bp}.attn2.to_out.0.weight`), wb.get(`${bp}.attn2.to_out.0.bias`), a2);
    t.addInplace(h, o2);

    // 3. GEGLU feed-forward
    const n3 = scope.alloc(HW, C, 'fp32');
    t.layernormForwardInferenceBatched(h, wb.get(`${bp}.norm3.weight`), wb.get(`${bp}.norm3.bias`), n3, 1e-5);
    const ff1 = linearBatched(scope, wb.get(`${bp}.ff.net.0.proj.weight`), wb.get(`${bp}.ff.net.0.proj.bias`), n3);
    const geglu = scope.alloc(HW, ff1.cols >> 1, 'fp32');
    t.gegluForward(ff1, geglu);
    const ff2 = linearBatched(scope, wb.get(`${bp}.ff.net.2.weight`), wb.get(`${bp}.ff.net.2.bias`), geglu);
    t.addInplace(h, ff2);

    // proj_out + residual
    const poutW = wb.get(`${prefix}.proj_out.weight`).view(0, C, C);
    scope.track(poutW);
    const projOut = linearBatched(scope, poutW, wb.get(`${prefix}.proj_out.bias`), h);
    const chwOut = scope.alloc(C, HW, 'fp32');
    t.transpose2d(projOut, chwOut);
    chwOut.reshape(1, C * HW);
    t.addInplace(chwOut, X);
    return chwOut;
}

// ── SD 1.5 UNet2D Forward (single noise prediction step) ─────────────────────
function runSd15UnetStep(bundle, latent, timestep, context, H, W) {
    const wb = bundle.unet;
    const t = bro.tensor;
    const scope = new TensorScope('fp32');
    try {
        // Timestep embedding: 320 -> 1280 -> silu -> 1280
        const tSin = scope.alloc(1, 320, 'fp32');
        tSin.upload(makeSinusoidalTimestep(timestep, 320, true, 0));
        const te1 = linearBatched(scope, wb.get('time_embedding.linear_1.weight'), wb.get('time_embedding.linear_1.bias'), tSin);
        const te1Act = scope.alloc(1, 1280, 'fp32');
        t.siluForward(te1, te1Act);
        const tEmb = linearBatched(scope, wb.get('time_embedding.linear_2.weight'), wb.get('time_embedding.linear_2.bias'), te1Act);

        // Input conv: 4 -> 320
        let cur = conv2d(scope, latent, wb.get('conv_in.weight'), wb.get('conv_in.bias'), 1, 4, H, W, 320, 3, 3, 1, 1, 1, 1).tensor;
        let curC = 320, curH = H, curW = W;
        const skips = [{ tensor: cur, C: curC, H: curH, W: curW }];

        // Down blocks: [320 (attn), 640 (attn), 1280 (attn), 1280 (no attn)]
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
                if (cfg.hasAttn) {
                    cur = runSpatialTransformer(scope, wb, `down_blocks.${b}.attentions.${r}`, cur, context, curC, curH, curW, 8);
                }
                skips.push({ tensor: cur, C: curC, H: curH, W: curW });
            }
            if (cfg.hasDown) {
                const ds = conv2d(scope, cur, wb.get(`down_blocks.${b}.downsamplers.0.conv.weight`), wb.get(`down_blocks.${b}.downsamplers.0.conv.bias`),
                    1, curC, curH, curW, curC, 3, 3, 2, 2, 1, 1);
                cur = ds.tensor;
                curH = ds.H;
                curW = ds.W;
                skips.push({ tensor: cur, C: curC, H: curH, W: curW });
            }
        }

        // Mid block
        cur = runResnet(scope, wb, 'mid_block.resnets.0', cur, tEmb, 1280, 1280, curH, curW);
        cur = runSpatialTransformer(scope, wb, 'mid_block.attentions.0', cur, context, 1280, curH, curW, 8);
        cur = runResnet(scope, wb, 'mid_block.resnets.1', cur, tEmb, 1280, 1280, curH, curW);

        // Up blocks: [1280 (no attn), 1280 (attn), 640 (attn), 320 (attn)]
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
                if (cfg.hasAttn) {
                    cur = runSpatialTransformer(scope, wb, `up_blocks.${b}.attentions.${r}`, cur, context, curC, curH, curW, 8);
                }
            }
            if (cfg.hasUp) {
                const upH = curH * 2, upW = curW * 2;
                const up = scope.alloc(1, curC * upH * upW, 'fp32');
                t.upsampleNearest2xForward(cur, 1, curC, curH, curW, up);
                const c = conv2d(scope, up, wb.get(`up_blocks.${b}.upsamplers.0.conv.weight`), wb.get(`up_blocks.${b}.upsamplers.0.conv.bias`),
                    1, curC, upH, upW, curC, 3, 3, 1, 1, 1, 1);
                cur = c.tensor;
                curH = upH;
                curW = upW;
            }
        }

        // Output norm + silu + conv_out (320 -> 4)
        const outAct = groupNormSilu(scope, cur, wb.get('conv_norm_out.weight'), wb.get('conv_norm_out.bias'), 1, 320, curH, curW, 32, 1e-5, true);
        const eps = conv2d(scope, outAct, wb.get('conv_out.weight'), wb.get('conv_out.bias'), 1, 320, curH, curW, 4, 3, 3, 1, 1, 1, 1).tensor;
        return scope.keep(eps);
    } finally {
        scope.dispose();
    }
}

// ── SD 1.5 AutoencoderKL VAE Decoder (4xHxW -> 3x8Hx8W) ──────────────────────
function decodeSd15Vae(bundle, latent, H, W) {
    const wb = bundle.vae;
    const t = bro.tensor;
    const scope = new TensorScope('fp32');
    try {
        const z = latent.clone();
        scope.track(z);
        t.scaleInplace(z, 1.0 / SD15_VAE_SCALE);

        let cur = conv2d(scope, z, wb.get('post_quant_conv.weight'), wb.get('post_quant_conv.bias'), 1, 4, H, W, 4, 1, 1, 1, 1, 0, 0).tensor;
        cur = conv2d(scope, cur, wb.get('decoder.conv_in.weight'), wb.get('decoder.conv_in.bias'), 1, 4, H, W, 512, 3, 3, 1, 1, 1, 1).tensor;
        let curC = 512, curH = H, curW = W;

        // Mid block: resnet0 -> single-head attention -> resnet1
        cur = runResnet(scope, wb, 'decoder.mid_block.resnets.0', cur, null, 512, 512, curH, curW);
        {
            const HW = curH * curW;
            const gn = groupNormSilu(scope, cur, wb.get('decoder.mid_block.attentions.0.group_norm.weight'),
                wb.get('decoder.mid_block.attentions.0.group_norm.bias'), 1, 512, curH, curW, 32, 1e-6, false);
            const gnChw = gn.view(0, 512, HW);
            scope.track(gnChw);
            const tok = scope.alloc(HW, 512, 'fp32');
            t.transpose2d(gnChw, tok);

            const qK = wb.has('decoder.mid_block.attentions.0.to_q.weight') ? 'to_q' : 'query';
            const kK = wb.has('decoder.mid_block.attentions.0.to_k.weight') ? 'to_k' : 'key';
            const vK = wb.has('decoder.mid_block.attentions.0.to_v.weight') ? 'to_v' : 'value';
            const oK = wb.has('decoder.mid_block.attentions.0.to_out.0.weight') ? 'to_out.0' : 'proj_attn';
            const ap = 'decoder.mid_block.attentions.0';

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
            cur = outChw;
        }
        cur = runResnet(scope, wb, 'decoder.mid_block.resnets.1', cur, null, 512, 512, curH, curW);

        // 4 up blocks: [512, 512, 256, 128]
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
                const c = conv2d(scope, up, wb.get(`decoder.up_blocks.${b}.upsamplers.0.conv.weight`),
                    wb.get(`decoder.up_blocks.${b}.upsamplers.0.conv.bias`), 1, curC, upH, upW, curC, 3, 3, 1, 1, 1, 1);
                cur = c.tensor;
                curH = upH;
                curW = upW;
            }
        }

        const act = groupNormSilu(scope, cur, wb.get('decoder.conv_norm_out.weight'), wb.get('decoder.conv_norm_out.bias'), 1, 128, curH, curW, 32, 1e-6, true);
        const rgb = conv2d(scope, act, wb.get('decoder.conv_out.weight'), wb.get('decoder.conv_out.bias'), 1, 128, curH, curW, 3, 3, 3, 1, 1, 1, 1).tensor;
        return scope.keep(rgb);
    } finally {
        scope.dispose();
    }
}

const SD15_LCM_BLUEPRINT = {
    id: 'image.sd15_lcm',
    version: '1.0.0',
    title: 'SD 1.5 / LCM Synthesis',
    category: 'Synthesis',
    kind: 'model',
    modality: 'image',
    estimatedVramBytes: 3.4 * 1024 * 1024 * 1024,
    description: 'Pure-JS CLIP-L + UNet2D + AutoencoderKL running on bro.tensor with live step previews and exact PyTorch seeds.',
    inputs: [
        { name: 'prompt', label: 'Prompt', modality: 'text', optional: true },
        { name: 'initImage', label: 'Guide Image', modality: 'image', optional: true },
    ],
    outputs: [
        { name: 'image', label: 'Image', modality: 'image' },
        { name: 'latent', label: 'Latent', modality: 'latent', space: 'sd15' },
    ],
    params: [
        { key: 'model', label: 'Checkpoint', type: 'model', default: 'lcm-dreamshaper' },
        { key: 'prompt', label: 'Prompt', type: 'textarea', default: 'minimalist architectural courtyard bathed in warm afternoon sunlight, concrete and cedar, dramatic shadows, 35mm film' },
        { key: 'width', label: 'Width', type: 'number', min: 128, max: 1024, step: 64, default: 512 },
        { key: 'height', label: 'Height', type: 'number', min: 128, max: 1024, step: 64, default: 512 },
        { key: 'steps', label: 'Steps', type: 'number', min: 1, max: 20, step: 1, default: 4 },
        { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42 },
    ],

    async run(ctx) {
        const t = bro.tensor;
        if (!t || !t.available) throw new Error('bro.tensor is not available');

        const modelName = String(ctx.params.model || 'lcm-dreamshaper');
        const modelDir = ctx.store ? ctx.store.find(modelName) : null;
        if (!modelDir) {
            throw new Error(
                `Model '${modelName}' is not installed yet. Open Compute & Models to auto-provision '${modelName}', or switch to Procedural Field.`
            );
        }

        const promptInput = ctx.inputs.prompt && ctx.inputs.prompt.payload
            ? (ctx.inputs.prompt.payload.text || String(ctx.inputs.prompt.payload))
            : String(ctx.params.prompt || '');
        const width = Math.max(128, Math.round((ctx.params.width || 512) / 64) * 64);
        const height = Math.max(128, Math.round((ctx.params.height || 512) / 64) * 64);
        const steps = Math.max(1, Math.min(20, Math.round(ctx.params.steps || 4)));
        const seed = Math.floor(ctx.params.seed || 42) >>> 0;

        const latH = height >> 3;
        const latW = width >> 3;

        ctx.emitProgress(0, steps + 2, `Loading ${modelName} weights...`);
        const bundle = loadSd15Weights(modelDir, ctx.deviceIndex, ctx.weightCache);
        ctx.checkCancelled();

        ctx.emitProgress(1, steps + 2, 'Encoding prompt (CLIP-L)...');
        const context = encodeClipPrompt(bundle, promptInput);

        // Initial Gaussian noise using exact PyTorch CPU MT19937 Box-Muller RNG
        let latent = t.randnTorch(1, 4 * latH * latW, seed, 'fp32');
        const timesteps = buildLcmTimesteps(steps, 50);

        try {
            for (let s = 0; s < timesteps.length; s++) {
                ctx.checkCancelled();
                const ts = timesteps[s];
                ctx.emitProgress(s + 1, steps + 2, `Denoising step ${s + 1}/${steps} (t=${ts})...`);

                const eps = runSd15UnetStep(bundle, latent, ts, context, latH, latW);
                const alphaProd = ALPHAS_CUMPROD[ts];
                const sqrtAlpha = Math.sqrt(alphaProd);
                const sqrtOneMinusAlpha = Math.sqrt(1.0 - alphaProd);

                // x0 prediction: (x_t - sqrt(1-a) * eps) / sqrt(a)
                const latHost = latent.download();
                const epsHost = eps.download();
                eps.dispose();

                const x0 = new Float32Array(latHost.length);
                for (let i = 0; i < latHost.length; i++) {
                    x0[i] = (latHost[i] - sqrtOneMinusAlpha * epsHost[i]) / sqrtAlpha;
                }

                // Live step preview (<0.5 ms latent RGB projection)
                const previewRgba = latent4ToPreviewRgba(x0, latH, latW);
                ctx.emitPreview({
                    step: s + 1,
                    totalSteps: steps,
                    width: latW,
                    height: latH,
                    rgba: previewRgba,
                });

                if (s < timesteps.length - 1) {
                    const nextTs = timesteps[s + 1];
                    const alphaNext = ALPHAS_CUMPROD[nextTs];
                    const sqrtAlphaNext = Math.sqrt(alphaNext);
                    const sqrtOneMinusNext = Math.sqrt(1.0 - alphaNext);
                    const noiseT = t.randnTorch(1, 4 * latH * latW, (seed + s + 1) >>> 0, 'fp32');
                    const noiseHost = noiseT.download();
                    noiseT.dispose();
                    const nextLat = new Float32Array(latHost.length);
                    for (let i = 0; i < latHost.length; i++) {
                        nextLat[i] = sqrtAlphaNext * x0[i] + sqrtOneMinusNext * noiseHost[i];
                    }
                    latent.upload(nextLat);
                } else {
                    latent.upload(x0);
                }
            }

            ctx.checkCancelled();
            ctx.emitProgress(steps + 1, steps + 2, 'Decoding VAE...');
            const rgbChw = decodeSd15Vae(bundle, latent, latH, latW);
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
                    space: 'sd15',
                }),
            };
        } finally {
            if (context && !context.disposed) context.dispose();
        }
    },
};

module.exports = {
    SD15_LCM_BLUEPRINT,
    loadSd15Weights,
    buildLcmTimesteps,
};
