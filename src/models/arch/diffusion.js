// Overloom — image models bro.diffusion runs (a diffusers folder: SD 1.5, FLUX.1, Sana,
// PixArt-Sigma, Krea 2, Qwen-Image 2.1). One step, "picture", whose inputs are what this
// model's class takes: every model takes words; SD 1.5 and FLUX.1 also start from a
// picture, SD 1.5 repaints a mask and follows a ControlNet guide, SD 1.5 and Krea 2 take
// LoRAs, Qwen-Image edits from pictures. Defaults are the model's own (a distilled
// model's few steps). Its control pack's sliders are inputs too.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const { ensureTensorInit } = require('../../fabric/hardware.js');
const { packIdForClass, openPack, installPack } = require('../packs.js');
const { renderKrea2 } = require('../families/krea2.js');
const { armQwenImage, disarmQwenImage } = require('../families/qwen_image.js');
const { packInputs, packValues } = require('./pack_inputs.js');

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } }

// model_index.json's pipeline class -> the class bro reports, and what it takes.
const CLASSES = {
    StableDiffusionPipeline: { cls: 'StableDiffusion', start: 'init', mask: true, guide: true, loras: true, negative: true, size: 512, steps: 25, guidance: 7.5 },
    FluxPipeline: { cls: 'Flux', start: 'init', size: 1024, steps: 28, guidance: 3.5 },
    SanaPipeline: { cls: 'Sana', negative: true, size: 1024, steps: 20, guidance: 4.5 },
    SanaSprintPipeline: { cls: 'Sana', size: 1024, steps: 2, guidance: 4.5 },
    PixArtSigmaPipeline: { cls: 'PixArt', negative: true, size: 1024, steps: 20, guidance: 4.5 },
    Krea2Pipeline: { cls: 'Krea2', loras: true, size: 1024, steps: 28, guidance: 4.5, quantize: true },
    QwenImage21Pipeline: { cls: 'QwenImage21', start: 'edit', negative: true, size: 1024, steps: 30, guidance: 4.0, quantize: true },
};

function classOf(dir) {
    const idx = readJson(path.join(dir, 'model_index.json'));
    const c = idx && CLASSES[idx._class_name];
    if (!c) return null;
    const out = Object.assign({}, c);
    // A distilled checkpoint runs in a few steps without guidance.
    const name = path.basename(dir).toLowerCase();
    if (/schnell|turbo|lightning/.test(name)) Object.assign(out, { steps: 4, guidance: 1 });
    if (/schnell/.test(name)) out.guidance = 0;
    return out;
}

const SIZES = ['512x512', '768x768', '1024x1024', '1024x576', '576x1024', '768x512', '512x768', '1344x768', '768x1344'];

function steps(entry, store) {
    const c = classOf(entry.path);
    if (!c) return [];
    const sq = `${c.size}x${c.size}`;
    const inputs = [
        { name: 'prompt', label: 'Words', type: 'text', long: true, default: '' },
    ];
    if (c.negative) inputs.push({ name: 'negative', label: 'Not this', type: 'text', default: '' });
    if (c.start === 'init') {
        inputs.push({ name: 'start', label: 'Start from', type: 'image' });
        inputs.push({ name: 'strength', label: 'How far from it', type: 'number', min: 0.05, max: 1, step: 0.01, default: 0.7, after: 'start' });
    }
    if (c.start === 'edit') inputs.push({ name: 'start', label: 'Picture to edit', type: 'image' });
    if (c.mask) inputs.push({ name: 'mask', label: 'Repaint where white', type: 'mask' });
    if (c.guide) inputs.push({ name: 'guide', label: 'Follow', type: 'guide', doc: 'A ControlNet reading a picture.' });
    if (c.loras) inputs.push({ name: 'loras', label: 'LoRAs', type: 'list' });
    inputs.push({ name: 'size', label: 'Size', type: 'choice', options: SIZES.includes(sq) ? SIZES : [sq, ...SIZES], default: sq });
    inputs.push({ name: 'steps', label: 'Steps', type: 'number', min: 1, max: 80, step: 1, default: c.steps, more: true });
    inputs.push({ name: 'guidance', label: 'Guidance', type: 'number', min: 0, max: 12, step: 0.25, default: c.guidance, more: true });
    inputs.push({ name: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42, more: true });
    const pack = packIdForClass(c.cls);
    const controls = packInputs(store, pack);
    for (const p of controls) inputs.push(p);
    return [{
        key: 'picture', title: 'picture', doc: `A picture from words${c.start === 'init' ? ', or from a start picture' : ''}${c.start === 'edit' ? ', or an edit of a picture' : ''}.`,
        inputs, outputs: [{ name: 'image', label: 'Picture', type: 'image' }],
        bytes: (c.quantize ? 14 : 6) * 1024 ** 3,
        run: (ctx, v) => picture(ctx, entry, c, v, controls),
    }];
}

function makeGpuTensorFromRgba8(rgba8, width, height) {
    if (!ensureTensorInit() || !bro.tensor || !bro.tensor.available) return null;
    const n = width * height * 4;
    const f32 = new Float32Array(n);
    for (let i = 0; i < n; i++) f32[i] = rgba8[i] / 255;
    const ten = bro.tensor.createTensor(width * height, 4, 'fp32');
    ten.upload(f32);
    return ten;
}

function rgbaToPlanarChw3(rgba, width, height) {
    const HW = width * height;
    const out = new Float32Array(3 * HW);
    for (let i = 0; i < HW; i++) {
        out[i] = rgba[i * 4] / 255; out[HW + i] = rgba[i * 4 + 1] / 255; out[2 * HW + i] = rgba[i * 4 + 2] / 255;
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

/** A weights file: the path itself, or the one .safetensors in a model folder. */
function weightsFile(p) {
    try {
        if (!fs.statSync(p).isDirectory()) return p;
        const files = fs.readdirSync(p).filter((f) => /\.safetensors$/i.test(f));
        const pick = files.find((f) => /diffusion_pytorch_model|lora/i.test(f)) || files[0];
        return pick ? path.join(p, pick) : p;
    } catch (_) { return p; }
}

/** The LoRAs wired in: [{ path, strength }] from a list of LoRA values or a LoRA stack. */
function lorasOf(value) {
    if (!value) return [];
    const p = value.payload || {};
    const items = Array.isArray(p.adapters) ? p.adapters : Array.isArray(p.items) ? p.items.map((x) => (x && x.payload) || x) : [p];
    return items.filter((x) => x && x.path).map((x) => ({ path: weightsFile(x.path), strength: Number(x.strength ?? 1) }));
}

function sizeOf(s) {
    const m = String(s || '512x512').match(/(\d+)\s*[x×]\s*(\d+)/i);
    const r = (x) => Math.max(256, Math.min(1536, Math.round(parseInt(x, 10) / 32) * 32));
    return m ? { width: r(m[1]), height: r(m[2]) } : { width: 512, height: 512 };
}

async function picture(ctx, entry, c, v, controls) {
    if (typeof bro === 'undefined' || !bro.diffusion || !bro.diffusion.available) throw new Error('bro.diffusion is not available on this machine');
    const name = entry.name || entry.id;
    const dir = entry.path;
    const { width, height } = sizeOf(v.size);
    const nSteps = Math.max(1, Math.min(80, Math.round(v.steps || c.steps)));
    const loras = c.loras ? lorasOf(v.loras) : [];
    const sig = c.cls === 'StableDiffusion' ? loras.map((l) => `${l.path}*${l.strength}`).join('|') : '';
    const key = `brodiff:${dir}${sig ? `+${sig}` : ''}`;
    let pipe = ctx.weightCache ? ctx.weightCache.get(`${key}@${ctx.deviceIndex}`) : null;
    if (!pipe) {
        ctx.emitProgress(0, nSteps + 2, `Loading ${name}...`);
        pipe = bro.diffusion.loadModel(dir, c.quantize ? { quantizeWeights: true } : {});
        if (!pipe || pipe.cancelled) throw Object.assign(new Error('Loading cancelled'), { cancelled: true });
        if (sig) for (const l of loras) pipe.applyLora(l.path, l.strength);
        const p = pipe;
        if (ctx.weightCache) ctx.weightCache.put(`${key}@${ctx.deviceIndex}`, { modelId: name, deviceIndex: ctx.deviceIndex, bytes: (c.quantize ? 14 : 6) * 1024 ** 3, value: p,
            dispose: () => { try { p.dispose(); } catch (_) {} } });
    }
    ctx.checkCancelled();

    const opts = { width, height, steps: nSteps, guidanceScale: Number(v.guidance ?? c.guidance), negativePrompt: String(v.negative || ''), seed: Math.floor(v.seed || 0) >>> 0 };
    const temps = [];
    const tempPng = (pic, tag) => {
        const p = path.join(os.tmpdir(), `overloom_${tag}_${process.pid}_${Date.now()}_${temps.length}.png`);
        bro.image.encodePngFile(p, pic.rgba, pic.width, pic.height, 4);
        temps.push(p);
        return p;
    };
    const start = pictureOf(v.start);
    if (start && c.start === 'edit') opts.conditionImages = [{ pixels: rgbaToPlanarChw3(start.rgba, start.width, start.height), width: start.width, height: start.height, channels: 3 }];
    if (start && c.start === 'init') { opts.initImagePath = tempPng(start, 'init'); opts.strength = Math.max(0.05, Math.min(1, Number(v.strength ?? 0.7))); }
    const mask = c.mask ? pictureOf(v.mask) : null;
    if (mask) {
        if (!start) throw new Error('Repainting needs the picture to repaint: wire one into Start from.');
        opts.maskImagePath = tempPng(mask, 'mask');
    }
    const g = c.guide && v.guide && v.guide.payload;
    const guide = g ? pictureOf(g.picture) : null;
    if (guide) {
        const netPath = weightsFile(g.net);
        pipe.__nets = pipe.__nets || new Map();
        if (!pipe.__nets.has(netPath)) {
            if (pipe.__nets.size) { pipe.clearControlNets(); pipe.__nets.clear(); }
            pipe.__nets.set(netPath, pipe.addControlNet(netPath));
        }
        opts.controls = [{ imagePath: tempPng(guide, 'guide'), scale: Number(g.strength ?? 1), startStep: 0, endStep: Number(g.until ?? 1) }];
    } else if (pipe.__nets && pipe.__nets.size) {
        opts.controls = [{ imagePath: tempPng({ rgba: new Uint8Array(width * height * 4), width, height }, 'none'), scale: 0 }];
    }

    const values = packValues(v, controls);
    const packId = packIdForClass(c.cls);
    let pack = Object.keys(values).length && packId ? openPack(ctx.store, packId) : null;
    if (!pack && Object.keys(values).length && packId) { await installPack(ctx.store, packId); pack = openPack(ctx.store, packId); }

    const every = Math.max(2, Math.floor(nSteps / 3));
    const onStep = (st) => {
        ctx.checkCancelled();
        const cur = st.stepIndex || 0;
        ctx.emitProgress(cur + 1, nSteps + 2, `step ${cur}/${nSteps}`);
        if (cur < nSteps && cur % every === 0 && typeof st.decode === 'function') {
            try {
                const pv = st.decode();
                if (pv && pv.data) ctx.emitPreview({ step: cur, totalSteps: nSteps, width: pv.width, height: pv.height, rgba: new Uint8Array(pv.data.buffer, pv.data.byteOffset, pv.data.byteLength) });
            } catch (_) {}
        }
    };
    let krea = false;
    try {
        if (loras.length && c.cls === 'Krea2') { pipe.clearLoras(); for (const l of loras) pipe.applyLora(l.path, l.strength); krea = true; }
        let img;
        if (pack && c.cls === 'Krea2') {
            const reference = start ? { pixels: rgbaToPlanarChw3(start.rgba, start.width, start.height), width: start.width, height: start.height, key: `${start.width}x${start.height}:${start.rgba.length}` } : null;
            img = renderKrea2(pipe, pack, values, { prompt: String(v.prompt || ''), opts, reference, onStep }).image;
        } else if (!opts.initImagePath && !opts.controls && typeof pipe.prime === 'function') {
            if (pack && c.cls === 'QwenImage21') armQwenImage(pipe, pack, values);
            try {
                const st = pipe.prime(String(v.prompt || ''), opts);
                while (!st.done) { ctx.checkCancelled(); st.stepOnce(); onStep(st); }
                img = st.decode();
            } finally {
                if (pack && c.cls === 'QwenImage21') disarmQwenImage(pipe);
            }
        } else {
            img = pipe.generate(String(v.prompt || ''), opts);
        }
        if (!img || img.cancelled) throw Object.assign(new Error('Cancelled'), { cancelled: true });
        const rgba = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
        ctx.emitProgress(nSteps + 2, nSteps + 2, 'Done');
        return {
            image: createMediaValue('image', { width: img.width, height: img.height, rgba, tensor: makeGpuTensorFromRgba8(rgba, img.width, img.height), model: name, modelClass: c.cls },
                { width: img.width, height: img.height, format: 'rgba32f', colorSpace: 'srgb' }),
        };
    } finally {
        if (krea) { try { pipe.clearLoras(); } catch (_) {} }
        for (const p of temps) { try { fs.unlinkSync(p); } catch (_) {} }
    }
}

// A LoRA folder or file is a model too: its step hands itself on at a strength.
function loraSteps(entry) {
    return [{
        key: 'lora', title: 'LoRA', doc: 'This LoRA, at a strength, for an image model that takes LoRAs.',
        inputs: [
            { name: 'with', label: 'With', type: 'list', doc: 'LoRAs to go with it (another LoRA step).' },
            { name: 'strength', label: 'Strength', type: 'number', min: -2, max: 2, step: 0.05, default: 1 },
        ],
        outputs: [{ name: 'lora', label: 'LoRA', type: 'list' }],
        kind: 'deterministic',
        run: (ctx, v) => ({ lora: createMediaValue('list', { adapters: [...lorasOf(v.with), { path: entry.path, strength: Number(v.strength ?? 1), name: entry.name || entry.id }] }) }),
    }];
}

// A ControlNet reads a picture (edges, depth, a pose) for an image model to follow.
function controlNetSteps(entry) {
    return [{
        key: 'guide', title: 'guide', doc: 'A picture for an image model to follow, read by this ControlNet.',
        inputs: [
            { name: 'picture', label: 'Picture', type: 'image' },
            { name: 'strength', label: 'Strength', type: 'number', min: 0, max: 2, step: 0.05, default: 1 },
            { name: 'until', label: 'Until', type: 'number', min: 0.1, max: 1, step: 0.05, default: 1, doc: 'The share of the steps it holds.' },
        ],
        outputs: [{ name: 'guide', label: 'Guide', type: 'guide' }],
        kind: 'deterministic',
        run: (ctx, v) => {
            if (!v.picture) throw new Error('Wire a picture in for the ControlNet to read.');
            return { guide: createMediaValue('control', { net: entry.path, picture: v.picture, strength: v.strength, until: v.until }) };
        },
    }];
}

module.exports = {
    id: 'diffusion',
    version: '1',
    matches: (e) => e.family === 'lora' || e.family === 'controlnet' || Boolean(e.path && classOf(e.path)),
    steps: (e, store) => (e.family === 'lora' ? loraSteps(e) : e.family === 'controlnet' ? controlNetSteps(e) : steps(e, store)),
    pictureOf, makeGpuTensorFromRgba8, weightsFile, rgbaToPlanarChw3,
};
