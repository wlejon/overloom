// Overloom Models Core — Safetensors LoRA Adapter Loader & On-GPU Hot-Patcher.
// Parses Kohya / Diffusers / Comfy-style lora_up / lora_down / alpha pairs and computes
// W' = W + (strength * alpha / rank) * (up @ down) directly on GPU via bro.tensor.

'use strict';

const fs = require('fs');
const { ensureTensorInit } = require('../../fabric/hardware.js');

/**
 * Maps common LoRA tensor prefixes (lora_unet_..., lora_te_..., unet.down_blocks...)
 * to diffusers safetensors weight keys (e.g. down_blocks.0.attentions.0.transformer_blocks.0.attn1.to_q.weight).
 */
function normalizeLoraTargetKey(rawPrefix) {
    let p = rawPrefix;
    let target = 'unet';
    if (p.startsWith('lora_te_') || p.startsWith('lora_te1_') || p.startsWith('text_encoder.')) {
        target = 'clip';
        p = p.replace(/^lora_te1?_/, '').replace(/^text_encoder\./, '');
        p = p.replace(/_layers_(\d+)_/g, '.layers.$1.')
             .replace(/^text_model_/, 'text_model.')
             .replace(/_encoder\./, '.encoder.')
             .replace(/_self_attn_/, '.self_attn.')
             .replace(/_mlp_/, '.mlp.')
             .replace(/_(q_proj|k_proj|v_proj|out_proj|fc1|fc2)$/, '.$1');
    } else {
        p = p.replace(/^lora_unet_/, '').replace(/^unet\./, '').replace(/^transformer\./, '');
        // Convert Kohya underscore delimiters into diffusers dot hierarchy
        p = p.replace(/^(down_blocks|up_blocks|transformer_blocks)_(\d+)_/, '$1.$2.')
             .replace(/^mid_block_/, 'mid_block.')
             .replace(/_(resnets|attentions|downsamplers|upsamplers|transformer_blocks)_(\d+)_/g, '.$1.$2.')
             .replace(/_(attn1|attn2|ff)_/g, '.$1.')
             .replace(/_(to_q|to_k|to_v|to_out_0|proj_in|proj_out|conv1|conv2|conv_shortcut|time_emb_proj|conv)$/, '.$1')
             .replace(/\.to_out_0$/, '.to_out.0')
             .replace(/\.ff\.net_0_proj$/, '.ff.net.0.proj')
             .replace(/\.ff\.net_2$/, '.ff.net.2');
    }
    return { target, weightKey: p.endsWith('.weight') ? p : `${p}.weight` };
}

/**
 * Inspects a LoRA safetensors file and extracts paired { target, weightKey, upKey, downKey, alphaKey }.
 */
function inspectLoraPairs(loraPath) {
    ensureTensorInit();
    if (!fs.existsSync(loraPath)) throw new Error(`LoRA file not found: ${loraPath}`);
    const sf = bro.tensor.openSafetensors(loraPath);
    try {
        const hdr = sf.header();
        const groups = new Map();
        for (const k of Object.keys(hdr)) {
            if (k === '__metadata__') continue;
            let base = null, role = null;
            if (k.endsWith('.lora_up.weight')) { base = k.slice(0, -15); role = 'up'; }
            else if (k.endsWith('.lora_down.weight')) { base = k.slice(0, -17); role = 'down'; }
            else if (k.endsWith('.lora_B.weight')) { base = k.slice(0, -14); role = 'up'; }
            else if (k.endsWith('.lora_A.weight')) { base = k.slice(0, -14); role = 'down'; }
            else if (k.endsWith('.alpha')) { base = k.slice(0, -6); role = 'alpha'; }
            if (!base) continue;
            if (!groups.has(base)) groups.set(base, {});
            groups.get(base)[role] = k;
        }

        const pairs = [];
        for (const [base, g] of groups.entries()) {
            if (!g.up || !g.down) continue;
            const mapped = normalizeLoraTargetKey(base);
            pairs.push({
                rawBase: base,
                target: mapped.target,
                weightKey: mapped.weightKey,
                upKey: g.up,
                downKey: g.down,
                alphaKey: g.alpha || null,
            });
        }
        return pairs;
    } finally {
        sf.close();
    }
}

/**
 * Applies a list of LoRA adapters [{ path, strength }] onto a WeightBundle IN-PLACE on GPU,
 * returning a restore() handle that reverts every modified weight tensor cleanly (zero base corruption).
 */
function patchWeightBundleWithLoras(weightBundle, targetName, loraList = []) {
    if (!Array.isArray(loraList) || loraList.length === 0) {
        return { appliedCount: 0, restore() {} };
    }
    ensureTensorInit();
    const t = bro.tensor;
    const backups = new Map(); // weightKey -> original cloned GpuTensor
    let appliedCount = 0;

    for (const item of loraList) {
        if (!item || !item.path || !Number.isFinite(item.strength) || Math.abs(item.strength) < 1e-6) continue;
        const pairs = inspectLoraPairs(item.path);
        const sf = t.openSafetensors(item.path);
        try {
            for (const pair of pairs) {
                if (pair.target !== targetName) continue;
                if (!weightBundle.has(pair.weightKey)) continue;

                const W = weightBundle.get(pair.weightKey);
                const up = sf.get(pair.upKey, { dtype: 'fp32' });
                const down = sf.get(pair.downKey, { dtype: 'fp32' });
                let rank = down.rows;
                let alpha = rank;
                if (pair.alphaKey) {
                    const aT = sf.get(pair.alphaKey, { dtype: 'fp32', device: 'cpu' });
                    const aVal = aT.download()[0];
                    aT.dispose();
                    if (Number.isFinite(aVal) && aVal > 0) alpha = aVal;
                }

                // Flatten conv 4D LoRA (out, r, 1, 1) x (r, in, k, k) into 2D (out, r) x (r, in*k*k)
                const outDim = up.rows;
                const inFlat = Math.floor(down.size / Math.max(1, rank));
                if (outDim * inFlat !== W.size) {
                    up.dispose();
                    down.dispose();
                    continue;
                }

                if (!backups.has(pair.weightKey)) {
                    backups.set(pair.weightKey, W.clone());
                }

                up.reshape(outDim, rank);
                down.reshape(rank, inFlat);
                const delta = t.createTensor(outDim, inFlat, 'fp32');
                t.matmul(up, down, delta);
                const scale = (item.strength * alpha) / Math.max(1, rank);
                t.scaleInplace(delta, scale);

                // Match W shape & dtype
                delta.reshape(W.rows, W.cols);
                if (W.dtype() === 'fp32') {
                    t.addInplace(W, delta);
                } else {
                    const deltaCast = t.createTensor(W.rows, W.cols, W.dtype());
                    t.cast(delta, deltaCast, W.dtype());
                    t.addInplace(W, deltaCast);
                    deltaCast.dispose();
                }

                delta.dispose();
                up.dispose();
                down.dispose();
                appliedCount++;
            }
        } finally {
            sf.close();
        }
    }

    return {
        appliedCount,
        restore() {
            for (const [key, orig] of backups.entries()) {
                const cur = weightBundle.opt(key);
                if (cur && !cur.disposed && !orig.disposed) {
                    t.copyD2D(orig, 0, cur, 0, orig.size);
                }
                if (orig && !orig.disposed) orig.dispose();
            }
            backups.clear();
        },
    };
}

module.exports = {
    normalizeLoraTargetKey,
    inspectLoraPairs,
    patchWeightBundleWithLoras,
};
