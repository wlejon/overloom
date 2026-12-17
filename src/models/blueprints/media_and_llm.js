// Overloom Blueprints — LLM Creative Director, LoRA Stack, Image Loader, Upscale & Audio FX.

'use strict';

const fs = require('fs');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const { ensureTensorInit } = require('../../fabric/hardware.js');
const { readPngProvenance } = require('../../ir/adapters/png_provenance.js');
const { inspectLoraPairs } = require('../core/lora.js');
const { weightsFile } = require('./image_generate.js');

function makeGpuTensorFromRgba8(rgba8, width, height) {
    if (!ensureTensorInit() || !bro.tensor || !bro.tensor.available) return null;
    const n = width * height * 4;
    const f32 = new Float32Array(n);
    const inv = 1.0 / 255.0;
    for (let i = 0; i < n; i++) f32[i] = rgba8[i] * inv;
    const ten = bro.tensor.createTensor(width * height, 4, 'fp32');
    ten.upload(f32);
    return ten;
}

// 1. Local LLM Creative Director (runs local Qwen3 / HF / GGUF via bro.lm, or structured fallback)
const LLM_DIRECTOR_BLUEPRINT = {
    id: 'text.llm_director',
    version: '1.0.0',
    title: 'LLM Prompt Director',
    category: 'Analysis & Agents',
    kind: 'model',
    modality: 'text',
    estimatedVramBytes: 1.5 * 1024 * 1024 * 1024,
    description: 'Uses a local LLM (Qwen3 / Gemma / HF via bro.lm) to expand rough creative concepts into vivid cinematic prompts.',
    inputs: [
        { name: 'brief', label: 'Brief', modality: 'text', optional: true },
    ],
    outputs: [
        { name: 'text', label: 'Directed Prompt', modality: 'text' },
        { name: 'meta', label: 'Director Notes', modality: 'data' },
    ],
    params: [
        { key: 'model', label: 'LLM Checkpoint', type: 'model', default: 'Qwen3-0.6B' },
        { key: 'brief', label: 'Creative Brief', type: 'textarea', default: 'quiet rain-soaked courtyard in Kyoto at dusk, warm paper lantern reflection' },
        { key: 'tone', label: 'Direction Style', type: 'select', options: ['cinematic', 'architectural', 'editorial', 'painterly'], default: 'cinematic' },
        { key: 'maxTokens', label: 'Max Tokens', type: 'number', min: 16, max: 200, step: 8, default: 64 },
        { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 999999, step: 1, default: 42 },
    ],
    async run(ctx) {
        const briefInput = ctx.inputs.brief && ctx.inputs.brief.payload
            ? (ctx.inputs.brief.payload.text || String(ctx.inputs.brief.payload))
            : String(ctx.params.brief || '');
        const tone = String(ctx.params.tone || 'cinematic');
        const modelName = String(ctx.params.model || 'Qwen3-0.6B');
        const maxTokens = Math.max(16, Math.min(200, Math.round(ctx.params.maxTokens || 64)));
        const seed = Math.floor(ctx.params.seed || 42) >>> 0;

        let modelPath = ctx.store ? ctx.store.find(modelName) : null;
        // A GGUF repo installs as a folder holding the .gguf and no safetensors.
        if (modelPath && !modelPath.endsWith('.gguf')) {
            let names = [];
            try { names = fs.readdirSync(modelPath); } catch (_) {}
            const gguf = names.filter((n) => /\.gguf$/i.test(n) && !/mmproj|imatrix/i.test(n));
            if (gguf.length > 0 && !names.some((n) => /\.safetensors$/i.test(n))) modelPath = path.join(modelPath, gguf[0]);
        }
        if (modelPath && typeof bro !== 'undefined' && bro.lm && typeof bro.lm.loadHf === 'function') {
            const cacheKey = `llm:${modelPath}@${ctx.deviceIndex}`;
            let loaded = ctx.weightCache ? ctx.weightCache.get(cacheKey) : null;
            if (!loaded) {
                ctx.emitProgress(0, 2, `Loading LLM ${modelName}...`);
                if (modelPath.endsWith('.gguf') && typeof bro.lm.loadQwen === 'function') {
                    loaded = bro.lm.loadQwen(modelPath);
                } else {
                    loaded = bro.lm.loadHf(modelPath);
                }
                if (ctx.weightCache) {
                    ctx.weightCache.put(cacheKey, {
                        modelId: modelName,
                        deviceIndex: ctx.deviceIndex,
                        bytes: 1.4 * 1024 * 1024 * 1024,
                        value: loaded,
                    });
                }
            }
            ctx.checkCancelled();
            ctx.emitProgress(1, 2, 'Directing prompt (LLM)...');

            const sys = `You are a concise ${tone} art director. Expand the user's brief into a single vivid visual generation prompt (one sentence, no markdown, no preamble).`;
            const formatted = typeof loaded.tokenizer.applyChatTemplate === 'function'
                ? loaded.tokenizer.applyChatTemplate([
                    { role: 'system', content: sys },
                    { role: 'user', content: `${briefInput} /no_think` },
                ], true)
                : `${sys}\nBrief: ${briefInput}\nPrompt:`;
            const ids = loaded.tokenizer.encode(formatted);
            if (typeof loaded.model.allocateCache === 'function') {
                loaded.model.allocateCache(ids.length + maxTokens + 16);
            }
            const outIds = loaded.model.generate(ids, {
                maxNewTokens: maxTokens,
                eosId: loaded.tokenizer.imEndId || loaded.tokenizer.eosId,
                sampling: { temperature: 0.65, topK: 40, topP: 0.92, seed },
            });
            let reply = loaded.tokenizer.decode(outIds).trim();
            // Strip any closed or unclosed <think>...</think> reasoning block
            reply = reply.replace(/<think>[\s\S]*?<\/think>/gi, '')
                         .replace(/<think>[\s\S]*$/gi, '')
                         .replace(/^["'\s]+|["'\s]+$/g, '')
                         .trim();
            if (!reply) reply = `${briefInput}, ${tone} lighting, 35mm film grain`;
            ctx.emitProgress(2, 2, 'Done');
            return {
                text: createMediaValue('text', { text: reply, negative: 'blurry, low contrast, watermark' }),
                meta: createMediaValue('data', { engine: 'bro.lm', model: modelName, tokens: outIds.length }),
            };
        }

        // Deterministic studio expansion fallback if no local LLM weights are installed
        const suffixes = {
            cinematic: 'dramatic chiaroscuro key light, subtle atmospheric haze, anamorphic 35mm lens, rich film color grade',
            architectural: 'clean geometric perspective, natural afternoon raking sunlight, tactile concrete and cedar, editorial photography',
            editorial: 'crisp medium-format studio lighting, balanced negative space, fine material texture, museum print clarity',
            painterly: 'expressive impasto brushwork, luminous glazing, harmonious warm-cool contrast, gallery canvas texture',
        };
        const expanded = `${briefInput}, ${suffixes[tone] || suffixes.cinematic}`;
        return {
            text: createMediaValue('text', { text: expanded, negative: 'blurry, low contrast, watermark' }),
            meta: createMediaValue('data', { engine: 'deterministic-fallback', model: modelName }),
        };
    },
};

// 2. LoRA Adapter Stack Blueprint
const LORA_STACK_BLUEPRINT = {
    id: 'model.lora_stack',
    version: '1.0.0',
    title: 'LoRA Adapter',
    category: 'Adapters',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'control',
    description: 'Attaches a safetensors LoRA adapter (chainable) for on-GPU hot-patching into SD 1.5 or DiT synthesis.',
    inputs: [
        { name: 'chain', label: 'Prev LoRA', modality: 'control', optional: true },
    ],
    outputs: [
        { name: 'lora', label: 'LoRA Stack', modality: 'control' },
    ],
    params: [
        { key: 'path', label: 'LoRA File Path', type: 'text', default: '' },
        { key: 'strength', label: 'Strength', type: 'range', min: -1.0, max: 2.0, step: 0.05, default: 0.8 },
    ],
    async run(ctx) {
        const prev = (ctx.inputs.chain && ctx.inputs.chain.payload && Array.isArray(ctx.inputs.chain.payload.adapters))
            ? ctx.inputs.chain.payload.adapters.slice()
            : [];
        const rawPath = String(ctx.params.path || '').trim();
        const strength = Number(ctx.params.strength ?? 0.8);
        let pairCount = 0;
        if (rawPath) {
            // A model id or a folder holds the file; a path is the file.
            const found = ctx.store ? (ctx.store.find(rawPath) || rawPath) : rawPath;
            if (!fs.existsSync(found)) throw new Error(`The LoRA '${rawPath}' is not on this machine.`);
            const resolved = weightsFile(found);
            pairCount = inspectLoraPairs(resolved).length;
            prev.push({ path: resolved, strength, pairCount });
        }
        return {
            lora: createMediaValue('control', { adapters: prev, count: prev.length, pairCount }),
        };
    },
};

// 3. Load Image File Blueprint (+ Provenance Read)
const LOAD_IMAGE_BLUEPRINT = {
    id: 'image.load_file',
    version: '1.0.0',
    title: 'Load Image',
    category: 'Image',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    description: 'Loads a local PNG/JPEG/WebP image onto the GPU and extracts any embedded Overloom or external provenance.',
    inputs: [],
    outputs: [
        { name: 'image', label: 'Image', modality: 'image' },
        { name: 'provenance', label: 'Provenance', modality: 'data' },
    ],
    params: [
        { key: 'path', label: 'File Path', type: 'text', default: '' },
    ],
    async run(ctx) {
        const filePath = String(ctx.params.path || '').trim();
        if (!filePath || !fs.existsSync(filePath)) {
            throw new Error(`Image file not found: '${filePath}'`);
        }
        const dec = bro.image.decodeOriented(filePath);
        const rgba = dec.pixels || dec.data || dec;
        let prov = null;
        if (filePath.toLowerCase().endsWith('.png')) {
            try { prov = readPngProvenance(filePath); } catch (_) {}
        }
        return {
            image: createMediaValue('image', {
                width: dec.width,
                height: dec.height,
                rgba,
                tensor: makeGpuTensorFromRgba8(rgba, dec.width, dec.height),
            }, { width: dec.width, height: dec.height }),
            provenance: createMediaValue('data', prov ? { format: prov.format, provenance: prov.provenance } : { format: 'plain' }),
        };
    },
};

// 4. Upscale & Unsharp Detail Blueprint (2x Bilinear/Bicubic + Detail Sharpening)
const UPSCALE_SHARP_BLUEPRINT = {
    id: 'image.upscale_sharp',
    version: '1.0.0',
    title: 'Upscale & Sharpen',
    category: 'Color & Post',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    description: '2× studio upscaler with edge-preserving unsharp detail enhancement and GPU tensor output.',
    inputs: [
        { name: 'image', label: 'Image', modality: 'image' },
    ],
    outputs: [
        { name: 'image', label: 'Upscaled', modality: 'image' },
    ],
    params: [
        { key: 'scale', label: 'Scale Factor', type: 'select', options: ['1.5', '2'], default: '2' },
        { key: 'sharpen', label: 'Detail Sharpen', type: 'range', min: 0.0, max: 1.5, step: 0.05, default: 0.45 },
    ],
    async run(ctx) {
        const img = ctx.inputs.image;
        if (!img || !img.payload || !img.payload.rgba) throw new Error('Upscale requires an input image');
        const src = img.payload.rgba;
        const sw = img.width || img.payload.width;
        const sh = img.height || img.payload.height;
        const factor = Math.min(2, Math.max(1.25, parseFloat(ctx.params.scale || '2')));
        const dw = Math.min(2048, Math.round(sw * factor));
        const dh = Math.min(2048, Math.round(sh * factor));
        const sharp = Number(ctx.params.sharpen ?? 0.45);

        const up = new Uint8Array(dw * dh * 4);
        if (typeof bro !== 'undefined' && bro.image && typeof bro.image.resizeU8 === 'function') {
            bro.image.resizeU8(up, src, { srcW: sw, srcH: sh, dstW: dw, dstH: dh, filter: 'lanczos3' });
        } else {
            for (let y = 0; y < dh; y++) {
                const sy = Math.min(sh - 1, Math.floor((y / dh) * sh));
                for (let x = 0; x < dw; x++) {
                    const sx = Math.min(sw - 1, Math.floor((x / dw) * sw));
                    const so = (sy * sw + sx) * 4;
                    const doff = (y * dw + x) * 4;
                    up[doff] = src[so]; up[doff + 1] = src[so + 1]; up[doff + 2] = src[so + 2]; up[doff + 3] = 255;
                }
            }
        }

        const out = sharp > 0.01 ? new Uint8Array(dw * dh * 4) : up;
        if (sharp > 0.01) {
            for (let y = 0; y < dh; y++) {
                const ym = Math.max(0, y - 1), yp = Math.min(dh - 1, y + 1);
                for (let x = 0; x < dw; x++) {
                    const xm = Math.max(0, x - 1), xp = Math.min(dw - 1, x + 1);
                    const c = (y * dw + x) * 4;
                    const l = (y * dw + xm) * 4, r = (y * dw + xp) * 4;
                    const u = (ym * dw + x) * 4, d = (yp * dw + x) * 4;
                    for (let k = 0; k < 3; k++) {
                        const blur = (up[l + k] + up[r + k] + up[u + k] + up[d + k]) * 0.25;
                        const v = up[c + k] + sharp * (up[c + k] - blur);
                        out[c + k] = v <= 0 ? 0 : (v >= 255 ? 255 : Math.round(v));
                    }
                    out[c + 3] = up[c + 3];
                }
            }
        }

        return {
            image: createMediaValue('image', {
                width: dw,
                height: dh,
                rgba: out,
                tensor: makeGpuTensorFromRgba8(out, dw, dh),
            }, { width: dw, height: dh }),
        };
    },
};

// 5. Audio FX / Echo / Tone Shaper Blueprint
const AUDIO_FX_BLUEPRINT = {
    id: 'audio.mix_fx',
    version: '1.0.0',
    title: 'Audio FX & Delay',
    category: 'Audio',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'audio',
    description: 'Applies warm one-pole lowpass filtering, feedback echo delay, and soft-clip gain staging.',
    inputs: [
        { name: 'audio', label: 'Audio', modality: 'audio' },
    ],
    outputs: [
        { name: 'audio', label: 'Processed', modality: 'audio' },
    ],
    params: [
        { key: 'delayMs', label: 'Delay (ms)', type: 'range', min: 0, max: 450, step: 10, default: 180 },
        { key: 'feedback', label: 'Feedback', type: 'range', min: 0.0, max: 0.75, step: 0.05, default: 0.35 },
        { key: 'tone', label: 'Warmth Filter', type: 'range', min: 0.05, max: 1.0, step: 0.05, default: 0.65 },
        { key: 'gain', label: 'Output Gain', type: 'range', min: 0.2, max: 2.0, step: 0.05, default: 1.05 },
    ],
    async run(ctx) {
        const inp = ctx.inputs.audio;
        if (!inp || !inp.payload || !inp.payload.samples) throw new Error('Audio FX requires an Audio input');
        const src = inp.payload.samples;
        const sr = inp.sampleRate || inp.payload.sampleRate || 22050;
        const delaySamples = Math.floor((Number(ctx.params.delayMs || 0) / 1000) * sr);
        const fb = Number(ctx.params.feedback ?? 0.35);
        const alpha = Math.max(0.05, Math.min(1.0, Number(ctx.params.tone ?? 0.65)));
        const gain = Number(ctx.params.gain ?? 1.0);

        const out = new Float32Array(src.length);
        let lp = 0;
        for (let i = 0; i < src.length; i++) {
            let s = src[i];
            if (delaySamples > 0 && i >= delaySamples) s += out[i - delaySamples] * fb;
            lp = lp + alpha * (s - lp);
            out[i] = Math.tanh(lp * gain);
        }

        const bins = 96;
        const binSize = Math.max(1, Math.floor(out.length / bins));
        const peaks = new Array(bins);
        for (let b = 0; b < bins; b++) {
            let maxA = 0;
            const st = b * binSize;
            const en = Math.min(out.length, st + binSize);
            for (let i = st; i < en; i++) {
                const a = Math.abs(out[i]);
                if (a > maxA) maxA = a;
            }
            peaks[b] = Number(maxA.toFixed(4));
        }

        return {
            audio: createMediaValue('audio', { sampleRate: sr, channels: 1, samples: out, peaks }, {
                sampleRate: sr,
                channels: 1,
                durationSec: out.length / sr,
            }),
        };
    },
};

module.exports = {
    LLM_DIRECTOR_BLUEPRINT,
    LORA_STACK_BLUEPRINT,
    LOAD_IMAGE_BLUEPRINT,
    UPSCALE_SHARP_BLUEPRINT,
    AUDIO_FX_BLUEPRINT,
};
