// Overloom Blueprints — Modern SOTA Models (image generation is image_generate.js):
//   - audio.qwen_tts: Qwen3-TTS 1.7B VoiceDesign & CustomVoice neural speech synthesis
//   - scene3d.triposplat: TripoSplat single-image to 3D Gaussian Splat (.ply / .splat)

'use strict';

const fs = require('fs');
const path = require('path');
const { createMediaValue, vectorValues } = require('../../ir/types.js');
const { plainSplatCloud } = require('../../ir/splat_cloud.js');
const { openPack, installPack } = require('../packs.js');
const { qwenTtsOptions, loadQwenTts, XVECTOR_SPACE } = require('../families/qwen_tts.js');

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
        { name: 'voice', label: 'Voice', modality: 'vector', space: XVECTOR_SPACE, optional: true },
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
        const modelName = String(ctx.params.model || 'qwen3-tts-1.7b-voicedesign');

        const scriptInput = ctx.inputs.script && ctx.inputs.script.payload
            ? (ctx.inputs.script.payload.text || String(ctx.inputs.script.payload))
            : String(ctx.params.script || '');
        const instruct = String(ctx.params.instruct || '');
        const language = String(ctx.params.language || 'english');
        const temperature = Number(ctx.params.temperature ?? 0.55);
        const seed = Math.floor(ctx.params.seed || 42) >>> 0;

        const qwen = loadQwenTts(ctx, modelName);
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
        const voice = ctx.inputs.voice ? vectorValues(ctx.inputs.voice, XVECTOR_SPACE) : null;
        // A Base checkpoint has no preset voice: it always speaks with a designed one.
        if (ctx.store && (Object.keys(values).length > 0 || clip || voice || qwen.variant === 'base')) {
            let pack = openPack(ctx.store, 'qwen-tts');
            if (!pack) {
                await installPack(ctx.store, 'qwen-tts');
                pack = openPack(ctx.store, 'qwen-tts');
            }
            const cloneClip = clip && clip.samples ? { samples: clip.samples, sampleRate: clip.sampleRate || 24000 } : null;
            const extra = qwenTtsOptions(qwen, pack, values, { cloneClip, voice });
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
    QWEN_TTS_BLUEPRINT,
    TRIPOSPLAT_BLUEPRINT,
};
