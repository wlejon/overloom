// Overloom Blueprints — image.generate: one step for every image model bro.diffusion loads
// (SD 1.5, FLUX.1, Sana, PixArt-Sigma, Krea 2, Qwen-Image 2.1), with what each can take:
//   a starting picture (img2img at a strength; Qwen-Image's edit), a mask (repaint the
//   white: inpaint), a LoRA stack, and a ControlNet guide picture (edges, depth, a pose).
// What a model cannot take is said, not silently dropped.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const { ensureTensorInit } = require('../../fabric/hardware.js');
const { packIdForClass, openPack, installPack } = require('../packs.js');
const { renderKrea2 } = require('../families/krea2.js');
const { armQwenImage, disarmQwenImage } = require('../families/qwen_image.js');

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

function rgbaToPlanarChw3(rgba, width, height) {
    const HW = width * height;
    const out = new Float32Array(3 * HW);
    const inv = 1.0 / 255.0;
    for (let i = 0; i < HW; i++) {
        const o = i * 4;
        out[i]          = rgba[o] * inv;
        out[HW + i]     = rgba[o + 1] * inv;
        out[2 * HW + i] = rgba[o + 2] * inv;
    }
    return out;
}

/** A picture's bytes on the host: { rgba, width, height } or null. */
function pictureOf(value) {
    const p = value && value.payload;
    if (!p) return null;
    const w = value.width || p.width, h = value.height || p.height;
    if (p.rgba instanceof Uint8Array && w && h) return { rgba: p.rgba, width: w, height: h };
    if (p.tensor && !p.tensor.disposed && w && h) {
        const f = p.tensor.download();
        const rgba = new Uint8Array(w * h * 4);
        for (let i = 0; i < rgba.length && i < f.length; i++) rgba[i] = Math.max(0, Math.min(255, Math.round(f[i] * 255)));
        return { rgba, width: w, height: h };
    }
    return null;
}

function parseAspectResolution(resStr) {
    const m = String(resStr || '512x512').match(/(\d+)\s*[x×]\s*(\d+)/i);
    if (!m) return { width: 512, height: 512 };
    const w = Math.max(256, Math.min(1536, Math.round(parseInt(m[1], 10) / 32) * 32));
    const h = Math.max(256, Math.min(1536, Math.round(parseInt(m[2], 10) / 32) * 32));
    return { width: w, height: h };
}

// Krea 2 (12.9B DiT + Qwen3-VL-4B) and Qwen-Image 2.1 (7.1B + Qwen3-VL-8B) fit
// a 24 GB card only with the DiT and text encoder quantized to INT8, as their
// labs load them; the rest load as published.
function loadOptions(modelDir) {
    let cls = '';
    try { cls = String(JSON.parse(fs.readFileSync(path.join(modelDir, 'model_index.json'), 'utf8'))._class_name || ''); } catch (_) {}
    return /Krea2|QwenImage21/.test(cls) ? { quantizeWeights: true } : {};
}

/** A weights file: the path itself, or the one .safetensors in a model folder. */
function weightsFile(p) {
    try {
        if (!fs.statSync(p).isDirectory()) return p;
        const files = fs.readdirSync(p).filter((f) => /\.safetensors$/i.test(f));
        const pick = files.find((f) => /diffusion_pytorch_model|lora/i.test(f)) || files[0];
        return pick ? path.join(p, pick) : p;
    } catch (_) { return p; }
}

/** The LoRAs wired in: [{ path, strength }]. */
function lorasOf(value) {
    const a = value && value.payload && Array.isArray(value.payload.adapters) ? value.payload.adapters : [];
    return a.filter((x) => x && x.path).map((x) => ({ path: weightsFile(x.path), strength: Number(x.strength ?? 1) }));
}

const RESOLUTIONS = ['512x512', '768x768', '1024x1024', '1024x576', '576x1024', '768x512', '512x768', '1152x896', '896x1152', '1344x768', '768x1344'];

const IMAGE_GENERATE_BLUEPRINT = {
    id: 'image.generate',
    version: '1.0.0',
    title: 'Image Generator',
    category: 'Synthesis',
    kind: 'model',
    modality: 'image',
    modelFilter: 'image',
    estimatedVramBytes: 6.0 * 1024 * 1024 * 1024,
    description: 'Pictures from words with any image model here (SD 1.5, FLUX.1, Sana, PixArt-Sigma, Krea 2, Qwen-Image 2.1), from a starting picture, repainting a masked part, with LoRAs or a ControlNet guide.',
    inputs: [
        { name: 'prompt', label: 'Prompt', modality: 'text', optional: true },
        { name: 'referenceImage', label: 'Start / Edit Image', modality: 'image', optional: true },
        { name: 'mask', label: 'Repaint Mask', modality: 'mask', optional: true },
        { name: 'lora', label: 'LoRAs', modality: 'control', optional: true },
        { name: 'guide', label: 'ControlNet Guide', modality: 'image', optional: true },
    ],
    outputs: [
        { name: 'image', label: 'Image', modality: 'image' },
    ],
    params: [
        { key: 'model', label: 'Model', type: 'model', modalityFilter: 'image', default: 'sana-600m' },
        { key: 'prompt', label: 'Prompt', type: 'textarea', default: 'minimalist cedar and concrete courtyard in Kyoto at golden hour, dramatic sunlight, crisp architectural photography, 35mm film' },
        { key: 'negative', label: 'Negative Prompt', type: 'text', default: '' },
        { key: 'resolution', label: 'Resolution', type: 'select', options: RESOLUTIONS, default: '512x512' },
        { key: 'steps', label: 'Steps', type: 'number', min: 1, max: 80, step: 1, default: 12 },
        { key: 'guidance', label: 'Guidance', type: 'range', min: 1.0, max: 12.0, step: 0.25, default: 4.5 },
        { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42 },
        { key: 'strength', label: 'Change', type: 'range', min: 0.05, max: 1, step: 0.01, default: 0.72,
            hint: 'With a starting picture: how far from it to go (1 = start over).' },
        { key: 'guideModel', label: 'ControlNet', type: 'model', modalityFilter: 'control', default: 'controlnet-canny',
            hint: 'The ControlNet that reads the guide picture (SD 1.5).' },
        { key: 'guideScale', label: 'Guide strength', type: 'range', min: 0, max: 2, step: 0.05, default: 1 },
        { key: 'guideEnd', label: 'Guide until', type: 'range', min: 0.1, max: 1, step: 0.05, default: 1,
            hint: 'The share of the steps the guide holds; the rest finish freely.' },
        { key: 'controls', label: 'Model controls', type: 'controls', modelParam: 'model', default: {} },
    ],

    async run(ctx) {
        if (typeof bro === 'undefined' || !bro.diffusion || !bro.diffusion.available) {
            throw new Error('bro.diffusion is not available on this node');
        }
        const modelName = String(ctx.params.model || 'sana-600m');
        const modelDir = ctx.store ? ctx.store.find(modelName) : null;
        if (!modelDir) {
            throw new Error(`Model '${modelName}' is not on this machine or any connected server. Add it with Add a model… (a Hugging Face repo or a folder), or connect a GPU server that has it.`);
        }
        const promptPayload = ctx.inputs.prompt && ctx.inputs.prompt.payload;
        const promptText = promptPayload ? (promptPayload.text || String(promptPayload)) : String(ctx.params.prompt || '');
        const negativePrompt = (promptPayload && promptPayload.negative) || String(ctx.params.negative || '');
        const { width, height } = parseAspectResolution(ctx.params.resolution || '512x512');
        const steps = Math.max(1, Math.min(80, Math.round(ctx.params.steps || 12)));
        const guidanceScale = Math.max(1.0, Number(ctx.params.guidance ?? 4.5));
        const seed = Math.floor(ctx.params.seed || 42) >>> 0;
        const loras = lorasOf(ctx.inputs.lora);

        // SD 1.5 merges a LoRA into its weights for good: a pipeline per LoRA set.
        const loraSig = loras.map((l) => `${l.path}*${l.strength}`).join('|');
        let pipe = null;
        const cacheFor = (sig) => `brodiff:${modelDir}@${ctx.deviceIndex}${sig ? `+${sig}` : ''}`;
        const load = (sig) => {
            const key = cacheFor(sig);
            let p = ctx.weightCache ? ctx.weightCache.get(key) : null;
            if (p) return p;
            ctx.emitProgress(0, steps + 2, `Loading ${modelName}...`);
            p = bro.diffusion.loadModel(modelDir, loadOptions(modelDir));
            if (!p || p.cancelled) throw Object.assign(new Error('Loading cancelled'), { cancelled: true });
            if (ctx.weightCache) {
                ctx.weightCache.put(key, {
                    modelId: modelName, deviceIndex: ctx.deviceIndex, bytes: 6 * 1024 * 1024 * 1024, value: p,
                    dispose: () => { try { if (typeof p.dispose === 'function') p.dispose(); } catch (_) {} },
                });
            }
            return p;
        };
        pipe = load('');
        const cfg = typeof pipe.config === 'function' ? pipe.config() : {};
        const modelClass = String(cfg.modelClass || '');
        if (loras.length && modelClass === 'StableDiffusion') {
            pipe = load(loraSig);
            if (!pipe.__loraSig) {
                for (const l of loras) pipe.applyLora(l.path, l.strength);
                pipe.__loraSig = loraSig;
            }
        } else if (loras.length && modelClass !== 'Krea2') {
            throw new Error(`${modelName} (${modelClass}) takes no LoRA here; SD 1.5 and Krea 2 do.`);
        }
        ctx.checkCancelled();

        const genOpts = { width, height, steps, guidanceScale, negativePrompt, seed };
        const temps = [];
        const tempPng = (pic, tag) => {
            const p = path.join(os.tmpdir(), `overloom_${tag}_${process.pid}_${Date.now()}_${temps.length}.png`);
            bro.image.encodePngFile(p, pic.rgba, pic.width, pic.height, 4);
            temps.push(p);
            return p;
        };

        // A starting picture: Qwen-Image edits from it; SD 1.5 and FLUX start from it.
        const ref = pictureOf(ctx.inputs.referenceImage);
        const strength = Math.max(0.05, Math.min(1, Number(ctx.params.strength ?? 0.72)));
        if (ref) {
            if (modelClass === 'QwenImage21') {
                genOpts.conditionImages = [{ pixels: rgbaToPlanarChw3(ref.rgba, ref.width, ref.height), width: ref.width, height: ref.height, channels: 3 }];
            } else if (modelClass === 'Flux' || modelClass === 'StableDiffusion') {
                genOpts.initImagePath = tempPng(ref, 'init');
                genOpts.strength = strength;
            } else {
                throw new Error(`${modelName} (${modelClass}) cannot start from a picture; SD 1.5, FLUX.1 and Qwen-Image can.`);
            }
        }
        const mask = pictureOf(ctx.inputs.mask);
        if (mask) {
            if (modelClass !== 'StableDiffusion') throw new Error(`${modelName} (${modelClass}) cannot repaint a masked part; SD 1.5 can.`);
            if (!ref) throw new Error('A repaint mask needs the picture to repaint (Start Image).');
            genOpts.maskImagePath = tempPng(mask, 'mask');
        }
        const guide = pictureOf(ctx.inputs.guide);
        if (guide) {
            if (modelClass !== 'StableDiffusion') throw new Error(`${modelName} (${modelClass}) takes no ControlNet; SD 1.5 does.`);
            const netName = String(ctx.params.guideModel || 'controlnet-canny');
            const netDir = ctx.store ? ctx.store.find(netName) : null;
            const netPath = netDir ? weightsFile(netDir) : null;
            if (!netPath) throw new Error(`The ControlNet '${netName}' is not on this machine. Add it with Add a model….`);
            pipe.__nets = pipe.__nets || new Map();
            if (!pipe.__nets.has(netPath)) {
                // One net at a time: a pipeline keeps the nets it was given.
                if (pipe.__nets.size) { pipe.clearControlNets(); pipe.__nets.clear(); }
                pipe.__nets.set(netPath, pipe.addControlNet(netPath));
            }
            genOpts.controls = [{ imagePath: tempPng(guide, 'guide'), scale: Number(ctx.params.guideScale ?? 1), startStep: 0, endStep: Number(ctx.params.guideEnd ?? 1) }];
        } else if (pipe.__nets && pipe.__nets.size) {
            genOpts.controls = [{ imagePath: tempPng({ rgba: new Uint8Array(width * height * 4), width, height }, 'none'), scale: 0 }];
        }

        // The model's control pack (packs/), when the node turns any of its controls.
        const values = ctx.params.controls && typeof ctx.params.controls === 'object' ? ctx.params.controls : {};
        const packId = packIdForClass(modelClass);
        let pack = packId && ctx.store ? openPack(ctx.store, packId) : null;
        if (!pack && packId && ctx.store && Object.keys(values).length > 0) {
            ctx.emitProgress(0, steps + 2, `Fetching the ${packId} controls...`);
            await installPack(ctx.store, packId);
            pack = openPack(ctx.store, packId);
        }
        const usePack = pack && Object.keys(values).length > 0;

        const previewEvery = Math.max(2, Math.floor(steps / 3));
        const onStep = (st) => {
            ctx.checkCancelled();
            const cur = st.stepIndex || 0;
            ctx.emitProgress(cur + 1, steps + 2, `${modelName} step ${cur}/${steps}`);
            if (cur < steps && cur % previewEvery === 0 && typeof st.decode === 'function') {
                try {
                    const pv = st.decode();
                    if (pv && pv.data) {
                        ctx.emitPreview({ step: cur, totalSteps: steps, width: pv.width, height: pv.height,
                            rgba: new Uint8Array(pv.data.buffer, pv.data.byteOffset, pv.data.byteLength) });
                    }
                } catch (_) {}
            }
        };

        let stack = null;
        let kreaLoras = false;
        try {
            if (loras.length && modelClass === 'Krea2') {
                pipe.clearLoras();
                for (const l of loras) pipe.applyLora(l.path, l.strength);
                kreaLoras = true;
            }
            let imgRes;
            // img2img, inpaint and ControlNet run as one call; the step-wise loop is for plain runs.
            const oneShot = Boolean(genOpts.initImagePath || genOpts.controls);
            if (usePack && modelClass === 'Krea2') {
                ctx.emitProgress(1, steps + 2, `Priming ${modelName} with its controls...`);
                let reference = null;
                if (ref) reference = { pixels: rgbaToPlanarChw3(ref.rgba, ref.width, ref.height), width: ref.width, height: ref.height, key: `${ref.width}x${ref.height}:${ref.rgba.length}` };
                const r = renderKrea2(pipe, pack, values, { prompt: promptText, opts: genOpts, reference, onStep });
                stack = r.stack;
                ctx.emitProgress(steps + 1, steps + 2, 'Decoding image...');
                imgRes = r.image;
            } else if (!oneShot && typeof pipe.prime === 'function') {
                ctx.emitProgress(1, steps + 2, `Priming ${modelName} (${modelClass || 'DiT'})...`);
                if (usePack && modelClass === 'QwenImage21') stack = armQwenImage(pipe, pack, values);
                let st;
                try {
                    st = pipe.prime(promptText, genOpts);
                    while (!st.done) {
                        ctx.checkCancelled();
                        st.stepOnce();
                        onStep(st);
                    }
                } finally {
                    if (usePack && modelClass === 'QwenImage21') disarmQwenImage(pipe);
                }
                ctx.emitProgress(steps + 1, steps + 2, 'Decoding image...');
                imgRes = st.decode();
            } else {
                ctx.emitProgress(1, 2, `Generating with ${modelName}...`);
                imgRes = pipe.generate(promptText, genOpts);
            }
            if (!imgRes || imgRes.cancelled) throw Object.assign(new Error('Generation cancelled'), { cancelled: true });

            const rgba = new Uint8Array(imgRes.data.buffer, imgRes.data.byteOffset, imgRes.data.byteLength);
            const tensor = makeGpuTensorFromRgba8(rgba, imgRes.width, imgRes.height);
            ctx.emitProgress(steps + 2, steps + 2, 'Done');
            return {
                image: createMediaValue('image', {
                    width: imgRes.width, height: imgRes.height, rgba, tensor, model: modelName, modelClass, controlStack: stack,
                }, { width: imgRes.width, height: imgRes.height, format: 'rgba32f', colorSpace: 'srgb' }),
            };
        } finally {
            if (kreaLoras) { try { pipe.clearLoras(); } catch (_) {} }
            for (const p of temps) { try { fs.unlinkSync(p); } catch (_) {} }
        }
    },
};

module.exports = { IMAGE_GENERATE_BLUEPRINT, pictureOf, makeGpuTensorFromRgba8, weightsFile };
