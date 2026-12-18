// Overloom IR — reading a ComfyUI workflow file and building the same work out of
// Overloom's own steps. Nothing of that tool is kept: its nodes are read for what they
// mean (which model, which words, which picture to start from, how many steps) and the
// flow is made the way Overloom makes it. Each sampling pass becomes the picture step of
// the image model here that stands for its checkpoint, with each LoRA's own step, a
// ControlNet's guide step, the starting picture and the mask wired in where that model
// takes them; a pass that starts from another's upscaled result (a second, finer pass)
// or its leftover noise (a refiner) starts from that picture at the matching strength.
//
// importWorkflow(json, { models: [{ id, family }], blueprints, imageDir }) ->
//   { graph, notes: [string], unsupported: [type], counts: { nodes, translated } }
// Both file shapes are read: the API form ({ id: { class_type, inputs } }) and the
// editor's saved form ({ nodes: [...], links: [...] }).

'use strict';

const path = require('path');
const { FlowGraph } = require('../graph.js');

// The editor's saved form keeps settings as a list in each node type's own order.
const WIDGETS = {
    CheckpointLoaderSimple: ['ckpt_name'],
    CheckpointLoader: ['config_name', 'ckpt_name'],
    unCLIPCheckpointLoader: ['ckpt_name'],
    UNETLoader: ['unet_name', 'weight_dtype'],
    DualCLIPLoader: ['clip_name1', 'clip_name2', 'type'],
    CLIPLoader: ['clip_name', 'type'],
    VAELoader: ['vae_name'],
    CLIPTextEncode: ['text'],
    CLIPTextEncodeFlux: ['clip_l', 't5xxl', 'guidance'],
    CLIPSetLastLayer: ['stop_at_clip_layer'],
    EmptyLatentImage: ['width', 'height', 'batch_size'],
    EmptySD3LatentImage: ['width', 'height', 'batch_size'],
    KSampler: ['seed', 'control_after_generate', 'steps', 'cfg', 'sampler_name', 'scheduler', 'denoise'],
    KSamplerAdvanced: ['add_noise', 'noise_seed', 'control_after_generate', 'steps', 'cfg', 'sampler_name', 'scheduler', 'start_at_step', 'end_at_step', 'return_with_leftover_noise'],
    RandomNoise: ['noise_seed', 'control_after_generate'],
    KSamplerSelect: ['sampler_name'],
    BasicScheduler: ['scheduler', 'steps', 'denoise'],
    CFGGuider: ['cfg'],
    FluxGuidance: ['guidance'],
    LoraLoader: ['lora_name', 'strength_model', 'strength_clip'],
    LoraLoaderModelOnly: ['lora_name', 'strength_model'],
    LoadImage: ['image', 'upload'],
    LoadImageMask: ['image', 'channel', 'upload'],
    ControlNetLoader: ['control_net_name'],
    ControlNetApply: ['strength'],
    ControlNetApplyAdvanced: ['strength', 'start_percent', 'end_percent'],
    Canny: ['low_threshold', 'high_threshold'],
    LatentUpscale: ['upscale_method', 'width', 'height', 'crop'],
    LatentUpscaleBy: ['upscale_method', 'scale_by'],
    ImageScale: ['upscale_method', 'width', 'height', 'crop'],
    ImageScaleBy: ['upscale_method', 'scale_by'],
    UpscaleModelLoader: ['model_name'],
    VAEEncodeForInpaint: ['grow_mask_by'],
    InvertMask: [],
    SaveImage: ['filename_prefix'],
    PreviewImage: [],
    ModelSamplingFlux: ['max_shift', 'base_shift', 'width', 'height'],
    ModelSamplingSD3: ['shift'],
};

// Types read only for what they lead to (a sampler's model, its prompts), or with
// nothing to carry over.
const PASS_THROUGH = new Set(['VAEDecode', 'VAEDecodeTiled', 'VAELoader', 'CLIPSetLastLayer', 'ModelSamplingFlux',
    'ModelSamplingSD3', 'ModelSamplingDiscrete', 'DualCLIPLoader', 'CLIPLoader', 'ConditioningZeroOut',
    'Note', 'MarkdownNote', 'Reroute', 'PrimitiveNode', 'KSamplerSelect', 'BasicScheduler', 'RandomNoise',
    'BasicGuider', 'CFGGuider', 'UpscaleModelLoader', 'ControlNetLoader', 'SetLatentNoiseMask',
    'VAEEncode', 'VAEEncodeForInpaint', 'EmptyLatentImage', 'EmptySD3LatentImage', 'LatentUpscale', 'LatentUpscaleBy',
    'CheckpointLoaderSimple', 'CheckpointLoader', 'UNETLoader', 'LoraLoader', 'LoraLoaderModelOnly',
    'CLIPTextEncode', 'CLIPTextEncodeFlux', 'FluxGuidance', 'ControlNetApply', 'ControlNetApplyAdvanced',
    'SaveImage', 'PreviewImage', 'InvertMask', 'ImageInvert']);

const SAMPLERS = new Set(['KSampler', 'KSamplerAdvanced', 'SamplerCustomAdvanced', 'SamplerCustom']);

// ── Reading the file ────────────────────────────────────────────────────────

/** Either form, as { id: { type, inputs: { name: literal | { from, slot } }, pos } }. */
function normalize(json) {
    const nodes = new Map();
    if (json && Array.isArray(json.nodes) && Array.isArray(json.links)) {
        const linkFrom = new Map();
        for (const l of json.links) {
            const [id, from, slot] = Array.isArray(l) ? l : [l.id, l.origin_id, l.origin_slot];
            linkFrom.set(id, { from: String(from), slot: Number(slot) });
        }
        for (const n of json.nodes) {
            const inputs = {};
            const names = WIDGETS[n.type] || [];
            const vals = Array.isArray(n.widgets_values) ? n.widgets_values : [];
            names.forEach((name, i) => { if (i < vals.length) inputs[name] = vals[i]; });
            if (n.widgets_values && !Array.isArray(n.widgets_values)) Object.assign(inputs, n.widgets_values);
            for (const inp of n.inputs || []) {
                if (inp.link != null && linkFrom.has(inp.link)) inputs[inp.name] = linkFrom.get(inp.link);
            }
            nodes.set(String(n.id), { type: n.type, inputs, pos: Array.isArray(n.pos) ? n.pos : (n.pos ? [n.pos[0], n.pos[1]] : null), title: n.title || '' });
        }
        return nodes;
    }
    for (const [id, n] of Object.entries(json || {})) {
        if (!n || typeof n !== 'object' || !n.class_type) continue;
        const inputs = {};
        for (const [k, v] of Object.entries(n.inputs || {})) {
            inputs[k] = Array.isArray(v) && v.length === 2 && (typeof v[0] === 'string' || typeof v[0] === 'number') && Number.isInteger(v[1])
                ? { from: String(v[0]), slot: v[1] } : v;
        }
        nodes.set(String(id), { type: n.class_type, inputs, pos: null, title: (n._meta && n._meta.title) || '' });
    }
    return nodes;
}

const isRef = (v) => v && typeof v === 'object' && typeof v.from === 'string';

// ── Choosing our model for theirs ───────────────────────────────────────────

const FAMILY_OF_NAME = [
    [/flux/i, 'flux'], [/qwen[-_]?image/i, 'qwen-image'], [/krea/i, 'krea2'], [/sana/i, 'sana'], [/pixart/i, 'pixart'],
    [/sd_?xl|sdxl|xl[-_]?(base|refiner)|refiner|juggernaut.?xl|pony/i, 'sdxl'],
    [/sd3|stable.?diffusion.?3/i, 'sd3'],
    [/v1[-_.]?5|sd[-_]?1[-_.]?5|sd15|dreamshaper|realistic|deliberate|anything|counterfeit|epic/i, 'sd15'],
];
// What stands in for a family with no model here: SD 1.5 takes everything such a pass can be given.
const STANDS_IN = { sdxl: ['sd15'], sd3: ['flux', 'sd15'], sd15: ['sd15'], flux: ['flux', 'sd15'] };

function pickModel(name, models, notes) {
    const fam = (FAMILY_OF_NAME.find(([re]) => re.test(name)) || [null, 'sd15'])[1];
    const ours = (f) => {
        const famIds = { sd15: ['sd15'], flux: ['flux'], 'qwen-image': ['qwen-image'], krea2: ['krea2'], sana: ['sana'], pixart: ['pixart'] }[f] || [];
        const have = models.filter((m) => famIds.includes(m.family));
        // A distilled checkpoint (LCM) samples differently: the plain one when both are here.
        return (have.find((m) => !/lcm|turbo|sprint/i.test(m.id)) || have[0] || null);
    };
    let m = ours(fam);
    if (!m) {
        for (const alt of STANDS_IN[fam] || ['sd15']) { m = ours(alt); if (m) break; }
        if (m) notes.push(`${name}: no ${fam.toUpperCase()} model here; ${m.id} stands in.`);
    }
    return m ? m.id : (fam === 'flux' ? 'flux-schnell' : 'sd15');
}

function pickByName(name, models, family) {
    const base = String(name || '').replace(/\.[a-z0-9]+$/i, '').toLowerCase();
    const of = models.filter((m) => !family || m.family === family);
    return of.find((m) => m.id.toLowerCase() === base) ||
        of.find((m) => base.includes(m.id.toLowerCase()) || m.id.toLowerCase().includes(base)) || null;
}

// ── Building the flow ───────────────────────────────────────────────────────

function importWorkflow(json, opts = {}) {
    const imageDir = opts.imageDir || '';
    const bps = opts.blueprints || null;
    const blueprintOf = (id) => (!bps ? null : bps instanceof Map ? bps.get(id) || null : bps.find((b) => b.id === id) || null);
    // With the machines' steps known, an image model is one that has a picture step.
    const models = (opts.models || []).filter((m) => !bps || m.family === 'lora' || m.family === 'controlnet' || blueprintOf(`model:${m.id}:picture`));
    const src = normalize(json);
    const notes = [];
    const unsupported = new Set();
    const g = new FlowGraph({ name: opts.name || 'Imported workflow' });
    const made = new Map();      // `${srcId}:${slot}` -> { node, port } of ours
    let col = 0;
    const place = (id) => {
        const n = src.get(id);
        if (n && n.pos) return { x: Math.round(n.pos[0] * 0.8), y: Math.round(n.pos[1] * 0.8) };
        return { x: 60 + (col % 4) * 300, y: 60 + Math.floor(col++ / 4) * 220 };
    };
    const add = (spec, srcId) => g.addNode(Object.assign(place(srcId), spec));
    const node = (ref) => (isRef(ref) ? src.get(ref.from) : null);
    const get = (n, k, d) => (n && n.inputs[k] !== undefined && !isRef(n.inputs[k]) ? n.inputs[k] : d);

    for (const [, n] of src) {
        if (!WIDGETS[n.type] && !PASS_THROUGH.has(n.type) && !SAMPLERS.has(n.type) && !OTHERS[n.type] && !/^ModelSampling/.test(n.type)) unsupported.add(n.type);
    }

    // Follow a model wire back to the checkpoint, gathering LoRAs on the way.
    function modelChain(ref) {
        const loras = [];
        let n = node(ref), guard = 0;
        while (n && guard++ < 50) {
            if (n.type === 'LoraLoader' || n.type === 'LoraLoaderModelOnly') {
                loras.unshift({ name: get(n, 'lora_name', ''), strength: Number(get(n, 'strength_model', 1)) });
                n = node(n.inputs.model);
            } else if (/^ModelSampling/.test(n.type)) n = node(n.inputs.model);
            else break;
        }
        const name = n ? String(get(n, 'ckpt_name', get(n, 'unet_name', ''))) : '';
        return { name, loras };
    }

    // Words: a text encoder's text; ControlNets applied on the way are gathered.
    function conditioning(ref, into) {
        let n = node(ref), guard = 0;
        while (n && guard++ < 50) {
            if (n.type === 'ControlNetApply' || n.type === 'ControlNetApplyAdvanced') {
                into.controls.push({ image: n.inputs.image, net: node(n.inputs.control_net), strength: Number(get(n, 'strength', 1)), end: Number(get(n, 'end_percent', 1)) });
                n = node(n.inputs.conditioning || n.inputs.positive);
            } else if (n.type === 'FluxGuidance') {
                into.guidance = Number(get(n, 'guidance', 3.5));
                n = node(n.inputs.conditioning);
            } else if (n.type === 'ConditioningZeroOut') return '';
            else if (n.type === 'CLIPTextEncodeFlux') { into.guidance = Number(get(n, 'guidance', 3.5)); return String(get(n, 't5xxl', get(n, 'clip_l', ''))); }
            else if (n.type === 'CLIPTextEncode') {
                const t = n.inputs.text;
                if (isRef(t)) { const p = node(t); return p ? String(get(p, 'value', get(p, 'text', ''))) : ''; }
                return String(t || '');
            } else break;
        }
        return '';
    }

    // A picture of theirs as a step of ours: { node, port }.
    function picture(ref) {
        if (!isRef(ref)) return null;
        const key = `${ref.from}:${ref.slot}`;
        if (made.has(key)) return made.get(key);
        const n = src.get(ref.from);
        if (!n) return null;
        let out = null;
        if (n.type === 'LoadImage' || n.type === 'LoadImageMask') {
            const file = String(get(n, 'image', ''));
            let load = made.get(`${ref.from}:load`);
            if (!load) {
                const ln = add({ blueprint: 'image.load_file', title: `Load ${file}`, params: { path: imageDir && file ? path.join(imageDir, file) : file } }, ref.from);
                if (!imageDir) notes.push(`Load ${file}: point it at the file on this machine.`);
                load = { id: ln.id };
                made.set(`${ref.from}:load`, load);
            }
            const wantsMask = (n.type === 'LoadImage' && ref.slot === 1) || n.type === 'LoadImageMask';
            if (wantsMask) {
                const ch = n.type === 'LoadImageMask' ? String(get(n, 'channel', 'alpha')) : 'alpha';
                const m = add({ blueprint: 'mask.from_picture', title: 'Mask', params: { channel: ch === 'alpha' ? 'alpha' : ch, invert: ch === 'alpha' } }, null);
                g.addEdge({ fromNode: load.id, fromPort: 'image', toNode: m.id, toPort: 'image' });
                out = { node: m.id, port: 'mask' };
            } else out = { node: load.id, port: 'image' };
        } else if (n.type === 'VAEDecode' || n.type === 'VAEDecodeTiled') {
            out = latentPicture(n.inputs.samples);
        } else if (n.type === 'Canny') {
            const from = picture(n.inputs.image);
            const e = add({ blueprint: 'image.edges', title: 'Edges', params: { low: Math.round(Number(get(n, 'low_threshold', 0.4)) * 255), high: Math.round(Number(get(n, 'high_threshold', 0.8)) * 255) } }, ref.from);
            if (from) g.addEdge({ fromNode: from.node, fromPort: from.port, toNode: e.id, toPort: 'image' });
            out = { node: e.id, port: 'image' };
        } else if (n.type === 'ImageScale' || n.type === 'ImageScaleBy' || n.type === 'ImageUpscaleWithModel') {
            const from = picture(n.inputs.image || n.inputs.pixels);
            let params;
            if (n.type === 'ImageScaleBy') params = { scale: Number(get(n, 'scale_by', 2)) };
            else if (n.type === 'ImageScale') params = { width: Number(get(n, 'width', 0)), height: Number(get(n, 'height', 0)) };
            else {
                const um = node(n.inputs.upscale_model);
                const name = String(get(um, 'model_name', ''));
                const f = Number((name.match(/(\d)x|x(\d)/i) || [])[1] || (name.match(/x(\d)/i) || [])[1] || 4);
                params = { scale: f };
                notes.push(`${name || 'An upscale model'}: resized ${f}x smoothly (no upscaling model here).`);
            }
            const r = add({ blueprint: 'image.resize', title: 'Resize', params }, ref.from);
            if (from) g.addEdge({ fromNode: from.node, fromPort: from.port, toNode: r.id, toPort: 'image' });
            out = { node: r.id, port: 'image' };
        } else if (n.type === 'InvertMask' || n.type === 'ImageInvert') {
            out = picture(n.inputs.mask || n.inputs.image);
            notes.push('An inverted mask was read as it is; set Invert on its Mask step if the wrong part changes.');
        } else unsupported.add(n.type);
        if (out) made.set(key, out);
        return out;
    }

    // What a latent wire holds, as a picture of ours (a sampler's result, or one it starts from).
    function latentPicture(ref) {
        const n = node(ref);
        if (!n) return null;
        if (SAMPLERS.has(n.type)) return sampler(ref.from);
        if (n.type === 'VAEEncode' || n.type === 'VAEEncodeForInpaint') return picture(n.inputs.pixels);
        if (n.type === 'LatentUpscale' || n.type === 'LatentUpscaleBy') {
            const from = latentPicture(n.inputs.samples);
            const params = n.type === 'LatentUpscaleBy' ? { scale: Number(get(n, 'scale_by', 1.5)) } : { width: Number(get(n, 'width', 0)), height: Number(get(n, 'height', 0)) };
            const r = add({ blueprint: 'image.resize', title: 'Upscale', params }, ref.from);
            if (from) g.addEdge({ fromNode: from.node, fromPort: from.port, toNode: r.id, toPort: 'image' });
            return { node: r.id, port: 'image' };
        }
        if (n.type === 'SetLatentNoiseMask') return latentPicture(n.inputs.samples);
        unsupported.add(n.type);
        return null;
    }

    /** The size a latent wire will be, in pixels, as far as it can be told. */
    function latentSize(ref) {
        const n = node(ref);
        if (!n) return null;
        if (n.type === 'EmptyLatentImage' || n.type === 'EmptySD3LatentImage') return { w: Number(get(n, 'width', 512)), h: Number(get(n, 'height', 512)) };
        if (n.type === 'LatentUpscale') return { w: Number(get(n, 'width', 512)), h: Number(get(n, 'height', 512)) };
        if (n.type === 'LatentUpscaleBy') { const s = latentSize(n.inputs.samples); const k = Number(get(n, 'scale_by', 1.5)); return s && { w: Math.round(s.w * k), h: Math.round(s.h * k) }; }
        if (SAMPLERS.has(n.type)) return latentSize(n.inputs.latent_image);
        if (n.type === 'SetLatentNoiseMask') return latentSize(n.inputs.samples);
        return null;
    }

    function sampler(id) {
        const key = `${id}:0`;
        if (made.has(key)) return made.get(key);
        const n = src.get(id);
        const c = { controls: [], guidance: null };
        let modelRef = n.inputs.model, posRef = n.inputs.positive, negRef = n.inputs.negative;
        let seed = get(n, 'seed', get(n, 'noise_seed', 42)), steps = Number(get(n, 'steps', 20)), cfg = Number(get(n, 'cfg', 7));
        let denoise = Number(get(n, 'denoise', 1));
        const latentRef = n.inputs.latent_image;
        if (n.type === 'SamplerCustomAdvanced' || n.type === 'SamplerCustom') {
            const guider = node(n.inputs.guider);
            if (guider) { modelRef = guider.inputs.model; posRef = guider.inputs.conditioning || guider.inputs.positive; negRef = guider.inputs.negative; cfg = Number(get(guider, 'cfg', 1)); }
            const noise = node(n.inputs.noise);
            if (noise) seed = get(noise, 'noise_seed', seed);
            const sig = node(n.inputs.sigmas);
            if (sig) { steps = Number(get(sig, 'steps', steps)); denoise = Number(get(sig, 'denoise', 1)); if (!modelRef) modelRef = sig.inputs.model; }
            if (n.type === 'SamplerCustom') { modelRef = n.inputs.model; posRef = n.inputs.positive; negRef = n.inputs.negative; cfg = Number(get(n, 'cfg', cfg)); seed = get(n, 'noise_seed', seed); }
        }
        const mc = modelChain(modelRef);
        const model = pickModel(mc.name, models, notes);
        const prompt = conditioning(posRef, c);
        const negative = negRef ? conditioning(negRef, { controls: [], guidance: null }) : '';
        const size = latentSize(latentRef) || { w: 512, h: 512 };
        const stepId = `model:${model}:picture`;
        const bp = blueprintOf(stepId);
        // What this model's step takes (all of it when the steps are not known here).
        const has = (name) => !bp || (bp.inputs || []).some((p) => p.name === name);
        const title = String(mc.name || model).replace(/\.[a-z0-9]+$/i, '');
        const params = {
            prompt,
            size: `${Math.round(size.w / 8) * 8}x${Math.round(size.h / 8) * 8}`,
            steps: Math.max(1, Math.round(steps)),
            guidance: c.guidance != null ? c.guidance : cfg,
            seed: Number(seed) >>> 0,
        };
        if (negative && has('negative')) params.negative = negative;
        else if (negative) notes.push(`${title}: ${model} takes no "not this" words; they were left out.`);
        const gen = add({ blueprint: stepId, params }, id);
        const out = { node: gen.id, port: 'image' };
        made.set(key, out);
        const sname = get(n, 'sampler_name', null);
        if (sname) notes.push(`${title}: ${sname}/${get(n, 'scheduler', '')} sampling → the model's own schedule.`);

        // LoRAs: each LoRA's own step, chained, into the model.
        let prev = null;
        for (const l of mc.loras) {
            const hit = pickByName(l.name, models, 'lora');
            if (!hit) { notes.push(`LoRA ${l.name}: not on this machine; add it, then wire its step in.`); continue; }
            const s = add({ blueprint: `model:${hit.id}:lora`, params: { strength: l.strength } }, null);
            if (prev) g.addEdge({ fromNode: prev, fromPort: 'lora', toNode: s.id, toPort: 'with' });
            prev = s.id;
        }
        if (prev && has('loras')) g.addEdge({ fromNode: prev, fromPort: 'lora', toNode: gen.id, toPort: 'loras' });
        else if (prev) notes.push(`${title}: ${model} takes no LoRAs; their steps are left beside it.`);

        // A ControlNet: its own step reading the picture, guiding the model (the first; a pass here reads one).
        if (c.controls.length) {
            const ctl = c.controls[0];
            if (c.controls.length > 1) notes.push(`${title}: ${c.controls.length} ControlNets; the first guides it.`);
            const netName = String(get(ctl.net, 'control_net_name', ''));
            const hit = pickByName(netName, models, 'controlnet') || models.find((m) => m.family === 'controlnet');
            if (!hit) notes.push(`ControlNet ${netName}: none here.`);
            else {
                const cn = add({ blueprint: `model:${hit.id}:guide`, params: { strength: ctl.strength, until: Math.max(0.1, ctl.end) } }, null);
                const gp = picture(ctl.image);
                if (gp) g.addEdge({ fromNode: gp.node, fromPort: gp.port, toNode: cn.id, toPort: 'picture' });
                if (has('guide')) g.addEdge({ fromNode: cn.id, fromPort: 'guide', toNode: gen.id, toPort: 'guide' });
                else notes.push(`${title}: ${model} follows no ControlNet; its guide step is left beside it.`);
            }
        }

        // Where it starts: nothing (an empty latent), a picture, another pass's result.
        const ln = node(latentRef);
        let start = null, strength = denoise;
        if (ln && (ln.type === 'VAEEncode' || ln.type === 'VAEEncodeForInpaint' || ln.type === 'SetLatentNoiseMask' || ln.type === 'LatentUpscale' || ln.type === 'LatentUpscaleBy' || SAMPLERS.has(ln.type))) {
            start = latentPicture(latentRef);
            let maskRef = ln.type === 'VAEEncodeForInpaint' ? ln.inputs.mask : (ln.type === 'SetLatentNoiseMask' ? ln.inputs.mask : null);
            if (maskRef) {
                const mp = picture(maskRef);
                if (mp && has('mask')) g.addEdge({ fromNode: mp.node, fromPort: mp.port, toNode: gen.id, toPort: 'mask' });
                else if (mp) notes.push(`${title}: ${model} repaints no masked part; the mask is left beside it.`);
                if (ln.type === 'VAEEncodeForInpaint') strength = 1;
            }
            if (n.type === 'KSamplerAdvanced') {
                const from = Number(get(n, 'start_at_step', 0)), total = Number(get(n, 'steps', steps));
                if (from > 0) strength = Math.max(0.05, (total - from) / total);
            }
        }
        if (n.type === 'KSamplerAdvanced') {
            const end = Number(get(n, 'end_at_step', 10000)), total = Number(get(n, 'steps', steps));
            if (end < total && !start) notes.push(`${title}: stops at step ${end} of ${total} for the pass after it, which here starts from its picture.`);
        }
        if (start && has('start')) {
            g.addEdge({ fromNode: start.node, fromPort: start.port, toNode: gen.id, toPort: 'start' });
            if (has('strength')) gen.params.strength = Math.round(Math.min(1, strength) * 100) / 100;
        } else if (start) notes.push(`${title}: ${model} starts from no picture; it makes its own.`);
        return out;
    }

    // Start from what is kept: every saved or previewed picture.
    const outputs = [...src.entries()].filter(([, n]) => n.type === 'SaveImage' || n.type === 'PreviewImage');
    let primary = null;
    for (const [, n] of outputs) {
        const p = picture(n.inputs.images);
        if (p) primary = p.node;
    }
    if (!outputs.length) for (const [id, n] of src) if (SAMPLERS.has(n.type)) primary = sampler(id).node;
    if (primary) g.stage.primaryNodeId = primary;
    for (const t of unsupported) notes.push(`${t}: nothing here does this yet.`);
    return {
        graph: g,
        notes: [...new Set(notes)],
        unsupported: [...unsupported],
        counts: { nodes: src.size, steps: g.nodes.size },
    };
}

// Types the importer reads beyond the widget table (inputs only).
const OTHERS = { VAEDecode: 1, VAEDecodeTiled: 1, ImageUpscaleWithModel: 1, SetLatentNoiseMask: 1, ConditioningZeroOut: 1, BasicGuider: 1, SamplerCustomAdvanced: 1, SamplerCustom: 1, Note: 1, MarkdownNote: 1, Reroute: 1, PrimitiveNode: 1, VAEEncode: 1 };

/** Whether a parsed JSON looks like a ComfyUI workflow (either form). */
function isWorkflow(json) {
    if (!json || typeof json !== 'object') return false;
    if (Array.isArray(json.nodes) && Array.isArray(json.links)) return json.nodes.some((n) => n && typeof n.type === 'string');
    return Object.values(json).some((n) => n && typeof n === 'object' && typeof n.class_type === 'string');
}

module.exports = { importWorkflow, isWorkflow, normalize };
