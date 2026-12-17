// Overloom Blueprints — Modern SOTA Models:
//   - image.generate: Qwen-Image 2.1 (txt2img + image edit), Sana 1.6B/600M, FLUX.1, Krea 2, PixArt-Sigma
//   - audio.qwen_tts: Qwen3-TTS 1.7B VoiceDesign & CustomVoice neural speech synthesis
//   - scene3d.triposplat: TripoSplat single-image to 3D Gaussian Splat (.ply / .splat)

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const { plainSplatCloud } = require('../../ir/splat_cloud.js');
const { ensureTensorInit } = require('../../fabric/hardware.js');
const { packIdForClass, openPack, installPack } = require('../packs.js');
const { renderKrea2 } = require('../families/krea2.js');
const { armQwenImage, disarmQwenImage } = require('../families/qwen_image.js');
const { qwenTtsOptions } = require('../families/qwen_tts.js');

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

// 1. Unified Modern Image Generator (Qwen-Image 2.1, Sana 1.6B/600M, FLUX.1, Krea 2, PixArt-Sigma)
const MODERN_IMAGE_BLUEPRINT = {
    id: 'image.generate',
    version: '1.0.0',
    title: 'Image Generator',
    category: 'Synthesis',
    kind: 'model',
    modality: 'image',
    modelFilter: 'image',
    estimatedVramBytes: 6.0 * 1024 * 1024 * 1024,
    description: 'Modern DiT image generation and editing supporting Qwen-Image 2.1, Sana 1.6B/600M, FLUX.1, Krea 2, and PixArt-Sigma.',
    inputs: [
        { name: 'prompt', label: 'Prompt', modality: 'text', optional: true },
        { name: 'referenceImage', label: 'Edit / Ref Image', modality: 'image', optional: true },
    ],
    outputs: [
        { name: 'image', label: 'Image', modality: 'image' },
    ],
    params: [
        { key: 'model', label: 'Model', type: 'model', modalityFilter: 'image', default: 'sana-600m' },
        { key: 'prompt', label: 'Prompt', type: 'textarea', default: 'minimalist cedar and concrete courtyard in Kyoto at golden hour, dramatic sunlight, crisp architectural photography, 35mm film' },
        { key: 'negative', label: 'Negative Prompt', type: 'text', default: '' },
        { key: 'resolution', label: 'Resolution', type: 'select', options: ['512x512', '768x768', '1024x1024', '1024x576', '576x1024'], default: '512x512' },
        { key: 'steps', label: 'Steps', type: 'number', min: 1, max: 50, step: 1, default: 12 },
        { key: 'guidance', label: 'Guidance', type: 'range', min: 1.0, max: 12.0, step: 0.25, default: 4.5 },
        { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42 },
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
        const steps = Math.max(1, Math.min(50, Math.round(ctx.params.steps || 12)));
        const guidanceScale = Math.max(1.0, Number(ctx.params.guidance ?? 4.5));
        const seed = Math.floor(ctx.params.seed || 42) >>> 0;

        const cacheKey = `brodiff:${modelDir}@${ctx.deviceIndex}`;
        let pipe = ctx.weightCache ? ctx.weightCache.get(cacheKey) : null;
        if (!pipe) {
            ctx.emitProgress(0, steps + 2, `Loading ${modelName}...`);
            pipe = bro.diffusion.loadModel(modelDir, loadOptions(modelDir));
            if (!pipe || pipe.cancelled) throw Object.assign(new Error('Loading cancelled'), { cancelled: true });
            if (ctx.weightCache) {
                ctx.weightCache.put(cacheKey, {
                    modelId: modelName,
                    deviceIndex: ctx.deviceIndex,
                    bytes: 6 * 1024 * 1024 * 1024,
                    value: pipe,
                    dispose: () => { try { if (typeof pipe.dispose === 'function') pipe.dispose(); } catch (_) {} },
                });
            }
        }
        ctx.checkCancelled();

        const cfg = typeof pipe.config === 'function' ? pipe.config() : {};
        const modelClass = String(cfg.modelClass || '');
        const genOpts = {
            width,
            height,
            steps,
            guidanceScale,
            negativePrompt,
            seed,
        };

        // Wire reference/edit image for Qwen-Image 2.1 editing or Flux img2img
        let tmpInitPath = null;
        const refImg = ctx.inputs.referenceImage;
        if (refImg && refImg.payload && refImg.payload.rgba) {
            const rw = refImg.width || refImg.payload.width;
            const rh = refImg.height || refImg.payload.height;
            if (modelClass === 'QwenImage21') {
                genOpts.conditionImages = [{
                    pixels: rgbaToPlanarChw3(refImg.payload.rgba, rw, rh),
                    width: rw,
                    height: rh,
                    channels: 3,
                }];
            } else if (modelClass === 'Flux' || modelClass === 'StableDiffusion') {
                tmpInitPath = path.join(os.tmpdir(), `overloom_init_${Date.now()}.png`);
                bro.image.encodePngFile(tmpInitPath, refImg.payload.rgba, rw, rh, 4);
                genOpts.initImagePath = tmpInitPath;
                genOpts.strength = 0.72;
            }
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
                        ctx.emitPreview({
                            step: cur,
                            totalSteps: steps,
                            width: pv.width,
                            height: pv.height,
                            rgba: new Uint8Array(pv.data.buffer, pv.data.byteOffset, pv.data.byteLength),
                        });
                    }
                } catch (_) {}
            }
        };

        let stack = null;
        try {
            let imgRes;
            if (usePack && modelClass === 'Krea2') {
                ctx.emitProgress(1, steps + 2, `Priming ${modelName} with its controls...`);
                let reference = null;
                if (refImg && refImg.payload && refImg.payload.rgba) {
                    const rw = refImg.width || refImg.payload.width;
                    const rh = refImg.height || refImg.payload.height;
                    reference = { pixels: rgbaToPlanarChw3(refImg.payload.rgba, rw, rh), width: rw, height: rh,
                        key: refImg.contentHash || `${rw}x${rh}:${refImg.payload.rgba.length}` };
                }
                const r = renderKrea2(pipe, pack, values, { prompt: promptText, opts: genOpts, reference, onStep });
                stack = r.stack;
                ctx.emitProgress(steps + 1, steps + 2, 'Decoding image...');
                imgRes = r.image;
            } else if (typeof pipe.prime === 'function') {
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

            if (!imgRes || imgRes.cancelled) {
                const err = new Error('Generation cancelled');
                err.cancelled = true;
                throw err;
            }

            const rgba = new Uint8Array(imgRes.data.buffer, imgRes.data.byteOffset, imgRes.data.byteLength);
            const tensor = makeGpuTensorFromRgba8(rgba, imgRes.width, imgRes.height);
            ctx.emitProgress(steps + 2, steps + 2, 'Done');

            return {
                image: createMediaValue('image', {
                    width: imgRes.width,
                    height: imgRes.height,
                    rgba,
                    tensor,
                    model: modelName,
                    modelClass,
                    controlStack: stack,
                }, {
                    width: imgRes.width,
                    height: imgRes.height,
                    format: 'rgba32f',
                    colorSpace: 'srgb',
                }),
            };
        } finally {
            if (tmpInitPath) {
                try { fs.unlinkSync(tmpInitPath); } catch (_) {}
            }
        }
    },
};

// 2. Real Neural Voice & Speech Synthesis (Qwen3-TTS 1.7B VoiceDesign & CustomVoice)
const QWEN_TTS_BLUEPRINT = {
    id: 'audio.qwen_tts',
    version: '1.0.0',
    title: 'Voice & Speech (Qwen3-TTS)',
    category: 'Audio & Voice',
    kind: 'model',
    modality: 'audio',
    modelFilter: 'audio',
    estimatedVramBytes: 4.2 * 1024 * 1024 * 1024,
    description: 'Neural speech synthesis and natural-language voice design via Qwen3-TTS 1.7B / 0.6B.',
    inputs: [
        { name: 'script', label: 'Script Text', modality: 'text', optional: true },
        { name: 'voiceClip', label: 'Voice to Clone', modality: 'audio', optional: true },
    ],
    outputs: [
        { name: 'audio', label: 'Speech Audio', modality: 'audio' },
    ],
    params: [
        { key: 'model', label: 'Voice Model', type: 'model', modalityFilter: 'audio', default: 'qwen3-tts-1.7b-voicedesign' },
        { key: 'script', label: 'Script', type: 'textarea', default: 'Welcome to Overloom. Every model runs on the best available hardware, locally or across your network.' },
        { key: 'instruct', label: 'Voice Design', type: 'textarea', default: 'A warm, articulate studio narrator speaking calmly with clear diction.' },
        { key: 'language', label: 'Language', type: 'select', options: ['english', 'chinese', 'japanese', 'korean', 'french', 'german', 'spanish'], default: 'english' },
        { key: 'temperature', label: 'Expressiveness', type: 'range', min: 0.1, max: 1.2, step: 0.05, default: 0.55 },
        { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42 },
        { key: 'controls', label: 'Voice controls', type: 'controls', modelParam: 'model', default: {} },
    ],

    async run(ctx) {
        if (typeof bro === 'undefined' || !bro.tts || typeof bro.tts.loadQwen !== 'function') {
            throw new Error('bro.tts (Qwen3-TTS) is not available on this node');
        }

        const modelName = String(ctx.params.model || 'qwen3-tts-1.7b-voicedesign');
        const modelDir = ctx.store ? ctx.store.find(modelName) : null;
        if (!modelDir) {
            throw new Error(`Voice model '${modelName}' is not on this machine or any connected server. Add a GPU server that has it in Servers & Models.`);
        }

        const scriptInput = ctx.inputs.script && ctx.inputs.script.payload
            ? (ctx.inputs.script.payload.text || String(ctx.inputs.script.payload))
            : String(ctx.params.script || '');
        const instruct = String(ctx.params.instruct || '');
        const language = String(ctx.params.language || 'english');
        const temperature = Number(ctx.params.temperature ?? 0.55);
        const seed = Math.floor(ctx.params.seed || 42) >>> 0;

        const cacheKey = `qwentts:${modelDir}@${ctx.deviceIndex}`;
        let qwen = ctx.weightCache ? ctx.weightCache.get(cacheKey) : null;
        if (!qwen) {
            ctx.emitProgress(0, 2, `Loading ${modelName}...`);
            qwen = bro.tts.loadQwen(modelDir);
            if (ctx.weightCache) {
                ctx.weightCache.put(cacheKey, {
                    modelId: modelName,
                    deviceIndex: ctx.deviceIndex,
                    bytes: 4.2 * 1024 * 1024 * 1024,
                    value: qwen,
                });
            }
        }
        ctx.checkCancelled();
        ctx.emitProgress(1, 2, 'Synthesizing neural speech...');

        const synthOpts = { language, temperature, seed };
        if (qwen.variant === 'customvoice' && typeof qwen.speakers === 'function') {
            const spk = qwen.speakers();
            if (Array.isArray(spk) && spk.length > 0) synthOpts.speaker = spk[0];
        }
        if (instruct) synthOpts.instruct = instruct;

        // The qwen-tts control pack: the voice map, emotion, masculine/feminine,
        // accent and cloning (models/families/qwen_tts.js).
        const values = ctx.params.controls && typeof ctx.params.controls === 'object' ? ctx.params.controls : {};
        const clip = ctx.inputs.voiceClip && ctx.inputs.voiceClip.payload;
        // A Base checkpoint has no preset voice: it always speaks with a designed one.
        if (ctx.store && (Object.keys(values).length > 0 || clip || qwen.variant === 'base')) {
            let pack = openPack(ctx.store, 'qwen-tts');
            if (!pack) {
                await installPack(ctx.store, 'qwen-tts');
                pack = openPack(ctx.store, 'qwen-tts');
            }
            const cloneClip = clip && clip.samples ? { samples: clip.samples, sampleRate: clip.sampleRate || 24000 } : null;
            const extra = qwenTtsOptions(qwen, pack, values, { cloneClip });
            if (extra.speakerVector) delete synthOpts.speaker;
            Object.assign(synthOpts, extra);
        }

        const take = qwen.synthesize(scriptInput, synthOpts);
        const samples = take.samples instanceof Float32Array ? take.samples : new Float32Array(take.samples || []);
        const sr = take.sampleRate || qwen.sampleRate || 24000;

        const bins = 128;
        const binSize = Math.max(1, Math.floor(samples.length / bins));
        const peaks = new Array(bins);
        for (let b = 0; b < bins; b++) {
            let mx = 0;
            const s = b * binSize;
            const e = Math.min(samples.length, s + binSize);
            for (let i = s; i < e; i++) {
                const a = Math.abs(samples[i]);
                if (a > mx) mx = a;
            }
            peaks[b] = Number(mx.toFixed(4));
        }
        ctx.emitProgress(2, 2, 'Done');

        return {
            audio: createMediaValue('audio', {
                sampleRate: sr,
                channels: 1,
                samples,
                peaks,
                model: modelName,
                script: scriptInput,
            }, {
                sampleRate: sr,
                channels: 1,
                durationSec: samples.length / Math.max(1, sr),
            }),
        };
    },
};

// 3. Real Image-to-3D Gaussian Splat (TripoSplat)
const TRIPOSPLAT_BLUEPRINT = {
    id: 'scene3d.triposplat',
    version: '1.0.0',
    title: 'Image to 3D (TripoSplat)',
    category: 'Scene 3D',
    kind: 'model',
    modality: 'scene3d',
    modelFilter: 'scene3d',
    estimatedVramBytes: 6.0 * 1024 * 1024 * 1024,
    description: 'Reconstructs an explicit 3D Gaussian Splat (.ply / .splat) from a single image via TripoSplat.',
    inputs: [
        { name: 'image', label: 'Subject Image', modality: 'image' },
    ],
    outputs: [
        { name: 'scene', label: '3D Splat', modality: 'scene3d' },
    ],
    params: [
        { key: 'model', label: '3D Model', type: 'model', modalityFilter: 'scene3d', default: 'triposplat' },
        { key: 'steps', label: 'Detail Steps', type: 'range', min: 4, max: 30, step: 2, default: 12,
          hint: 'More steps give finer shape; time grows with them.' },
        { key: 'numGaussians', label: 'Point Count', type: 'select', options: ['32768', '65536', '131072', '262144'], default: '131072',
          optionLabels: { '32768': '33k', '65536': '66k', '131072': '131k', '262144': '262k' },
          hint: 'How many points make up the model: more is finer and slower to build and view.' },
        { key: 'removeBackground', label: 'Remove Background', type: 'boolean', default: true,
          hint: 'Cut the object out of its backdrop first, so only the object is built.' },
    ],

    async run(ctx) {
        if (typeof bro === 'undefined' || !bro.triposplat || typeof bro.triposplat.load !== 'function') {
            throw new Error('bro.triposplat is not available on this node');
        }
        const img = ctx.inputs.image;
        if (!img || !img.payload || !img.payload.rgba) {
            throw new Error('TripoSplat requires an input Subject Image');
        }
        const modelName = String(ctx.params.model || 'triposplat');
        const modelDir = ctx.store ? ctx.store.find(modelName) : null;
        if (!modelDir) {
            throw new Error(`3D model '${modelName}' is not on this machine or any connected server. Add a GPU server that has it in Servers & Models.`);
        }

        // BiRefNet (when installed on this node) lets generate() cut the subject from its backdrop.
        const birefDir = ctx.store ? ctx.store.find('birefnet') : null;
        const birefFile = birefDir
            ? (fs.existsSync(path.join(birefDir, 'model.safetensors')) ? path.join(birefDir, 'model.safetensors') : birefDir)
            : null;

        const cacheKey = `triposplat:${modelDir}:${birefFile || 'nomatte'}@${ctx.deviceIndex}`;
        let ts = ctx.weightCache ? ctx.weightCache.get(cacheKey) : null;
        if (!ts) {
            ctx.emitProgress(0, 2, 'Loading TripoSplat');
            const paths = {
                dinov3: path.join(modelDir, 'clip_vision', 'dino_v3_vit_h.safetensors'),
                vae: path.join(modelDir, 'vae', 'flux2-vae.safetensors'),
                flow: path.join(modelDir, 'diffusion_models', 'triposplat_fp16.safetensors'),
                decoder: path.join(modelDir, 'vae', 'triposplat_vae_decoder_fp16.safetensors'),
            };
            if (birefFile) paths.birefnet = birefFile;
            ts = bro.triposplat.load(paths);
            if (ctx.weightCache) {
                ctx.weightCache.put(cacheKey, {
                    modelId: modelName,
                    deviceIndex: ctx.deviceIndex,
                    bytes: 6.0 * 1024 * 1024 * 1024,
                    value: ts,
                });
            }
        }
        ctx.checkCancelled();
        const removeBackground = ctx.params.removeBackground !== false && Boolean(ts.backgroundRemoval);
        ctx.emitProgress(1, 2, removeBackground ? 'Cutting out the subject and building the 3D model' : 'Building the 3D model');

        const w = img.width || img.payload.width;
        const h = img.height || img.payload.height;
        const cloud = ts.generate({ data: img.payload.rgba, width: w, height: h }, {
            steps: Math.max(4, Math.round(ctx.params.steps || 12)),
            numGaussians: parseInt(ctx.params.numGaussians || '131072', 10),
            removeBackground,
        });
        if (!cloud || cloud.cancelled) {
            const err = new Error('Run cancelled');
            err.cancelled = true;
            throw err;
        }
        ctx.emitProgress(2, 2, 'Done');

        return {
            scene: createMediaValue('scene3d', {
                width: w,
                height: h,
                rgba: img.payload.rgba,
                splatCount: cloud.count || 0,
                backgroundRemoved: removeBackground,
                cloud: plainSplatCloud(cloud),
                objects: [`TripoSplat (${cloud.count || 0} points)`],
            }, { width: w, height: h }),
        };
    },
};

module.exports = {
    MODERN_IMAGE_BLUEPRINT,
    QWEN_TTS_BLUEPRINT,
    TRIPOSPLAT_BLUEPRINT,
};
