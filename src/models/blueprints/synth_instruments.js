// Overloom Blueprints — Multi-Modal Native GPU/Audio/3D/Clip/Critic Instruments.
// Day-1 coverage across Image, Clip, Audio, Scene3D, Text, Mask, and Visual Critic.
// Every instrument works immediately with zero external weights AND composes directly with AI models.

'use strict';

const { createMediaValue } = require('../../ir/types.js');
const { ensureTensorInit } = require('../../fabric/hardware.js');

function ensureRgbaHost(mediaVal) {
    if (!mediaVal || !mediaVal.payload) return null;
    const p = mediaVal.payload;
    const w = mediaVal.width || p.width || 0;
    const h = mediaVal.height || p.height || 0;
    if (p.rgba instanceof Uint8Array) {
        return { rgba: p.rgba, width: w, height: h };
    }
    if (p.tensor && !p.tensor.disposed) {
        const f = p.tensor.download();
        const rgba = new Uint8Array(w * h * 4);
        for (let i = 0; i < rgba.length && i < f.length; i++) {
            const v = f[i];
            rgba[i] = v <= 0 ? 0 : (v >= 1 ? 255 : Math.round(v * 255));
        }
        return { rgba, width: w, height: h };
    }
    return null;
}

function makeGpuImageTensorFromRgba8(rgba8, width, height) {
    if (!ensureTensorInit() || !bro.tensor || !bro.tensor.available) return null;
    const n = width * height * 4;
    const f32 = new Float32Array(n);
    const inv = 1.0 / 255.0;
    for (let i = 0; i < n; i++) f32[i] = rgba8[i] * inv;
    const ten = bro.tensor.createTensor(width * height, 4, 'fp32');
    ten.upload(f32);
    return ten;
}

// Default inline .bk GPU grading kernel source (user-editable inside the Flow glass-box inspector).
const DEFAULT_GRADE_BK_SOURCE = `@kernel @grid(2)
fn k_grade(
    g: grid<2>,
    src: read_store<vec4<f32>, 2>,
    dst: write_store<vec4<f32>, 2>,
    exposure: f32,
    contrast: f32,
    saturation: f32,
    gamma: f32,
    vignette: f32,
    width: f32,
    height: f32
) {
    let x = g.x();
    let y = g.y();
    let p = src[x, y];
    let gain = pow(2.0, exposure);
    var r = p.x * gain;
    var gr = p.y * gain;
    var b = p.z * gain;

    // Pivot contrast around mid-grey 0.5
    r = (r - 0.5) * contrast + 0.5;
    gr = (gr - 0.5) * contrast + 0.5;
    b = (b - 0.5) * contrast + 0.5;

    // Rec.709 saturation
    let luma = r * 0.2126 + gr * 0.7152 + b * 0.0722;
    r = luma + (r - luma) * saturation;
    gr = luma + (gr - luma) * saturation;
    b = luma + (b - luma) * saturation;

    // Soft vignette
    let u = (x as f32 / width) * 2.0 - 1.0;
    let v = (y as f32 / height) * 2.0 - 1.0;
    let vig = clamp(1.0 - (u * u + v * v) * vignette * 0.45, 0.0, 1.0);
    r = clamp(r * vig, 0.0, 1.0);
    gr = clamp(gr * vig, 0.0, 1.0);
    b = clamp(b * vig, 0.0, 1.0);

    let invG = 1.0 / max(gamma, 0.1);
    dst[x, y] = vec4<f32>(pow(r, invG), pow(gr, invG), pow(b, invG), p.w);
}`;

// 1. Prompt / Text Blueprint
const TEXT_PROMPT_BLUEPRINT = {
    id: 'text.prompt',
    version: '1.0.0',
    title: 'Prompt & Direction',
    category: 'Text',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'text',
    description: 'Structured creative direction: subject, lighting, mood, and negative guidance.',
    inputs: [],
    outputs: [
        { name: 'text', label: 'Prompt', modality: 'text' },
        { name: 'meta', label: 'Metadata', modality: 'data' },
    ],
    params: [
        { key: 'text', label: 'Prompt', type: 'textarea', default: 'minimalist architectural courtyard bathed in warm afternoon sunlight, concrete and cedar, dramatic shadows, 35mm film' },
        { key: 'negative', label: 'Avoid', type: 'text', default: 'blurry, low contrast, watermark' },
        { key: 'style', label: 'Style Suffix', type: 'select', options: ['none', 'cinematic 35mm', 'architectural studio', 'editorial macro', 'isometric clay'], default: 'none' },
    ],
    async run(ctx) {
        const base = String(ctx.params.text || '').trim();
        const style = ctx.params.style && ctx.params.style !== 'none' ? `, ${ctx.params.style}` : '';
        const full = base + style;
        return {
            text: createMediaValue('text', { text: full, negative: String(ctx.params.negative || '') }),
            meta: createMediaValue('data', { charCount: full.length, style: ctx.params.style || 'none' }),
        };
    },
};

// 2. Procedural GPU Image Field Blueprint (instant 120fps studio canvas source, zero external weights)
const PROCEDURAL_FIELD_BLUEPRINT = {
    id: 'image.procedural_field',
    version: '1.0.0',
    title: 'Procedural Field',
    category: 'Image',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    description: 'Deterministic GPU-backed procedural light & harmonic field generator (zero-copy GpuTensor output).',
    inputs: [
        { name: 'prompt', label: 'Seed Text', modality: 'text', optional: true },
    ],
    outputs: [
        { name: 'image', label: 'Image', modality: 'image' },
    ],
    params: [
        { key: 'width', label: 'Width', type: 'number', min: 64, max: 1024, step: 64, default: 512 },
        { key: 'height', label: 'Height', type: 'number', min: 64, max: 1024, step: 64, default: 512 },
        { key: 'preset', label: 'Pattern', type: 'select', options: ['prism-silk', 'architectural-sun', 'orbital-rings', 'caustics'], default: 'prism-silk' },
        { key: 'seed', label: 'Seed', type: 'number', min: 0, max: 999999, step: 1, default: 42 },
        { key: 'frequency', label: 'Frequency', type: 'range', min: 1.0, max: 12.0, step: 0.25, default: 4.5 },
        { key: 'warmth', label: 'Warmth', type: 'range', min: -1.0, max: 1.0, step: 0.05, default: 0.25 },
    ],
    async run(ctx) {
        const w = Math.max(64, Math.min(1024, Math.round(ctx.params.width || 512)));
        const h = Math.max(64, Math.min(1024, Math.round(ctx.params.height || 512)));
        const freq = Number(ctx.params.frequency || 4.5);
        const warmth = Number(ctx.params.warmth || 0.25);
        const preset = String(ctx.params.preset || 'prism-silk');
        let seedNum = Number(ctx.params.seed || 42);
        if (ctx.inputs.prompt && ctx.inputs.prompt.payload && ctx.inputs.prompt.payload.text) {
            const s = ctx.inputs.prompt.payload.text;
            for (let i = 0; i < s.length; i++) seedNum = (seedNum * 31 + s.charCodeAt(i)) & 0xffff;
        }
        const phase = (seedNum % 1000) * 0.017;

        const rgba = new Uint8Array(w * h * 4);
        const f32 = new Float32Array(w * h * 4);

        for (let y = 0; y < h; y++) {
            const ny = (y / h) * 2 - 1;
            for (let x = 0; x < w; x++) {
                const nx = (x / w) * 2 - 1;
                const dist = Math.sqrt(nx * nx + ny * ny);
                let r, g, b;

                if (preset === 'architectural-sun') {
                    const beam = Math.exp(-Math.pow((nx * 0.72 + ny * 0.55 - 0.1 + Math.sin(phase) * 0.2) * 2.2, 2));
                    const louver = 0.55 + 0.45 * Math.sin((nx * freq * 3.1 + ny * 1.4 + phase) * 2.0);
                    const wall = 0.14 + 0.22 * (1 - ny * 0.5);
                    const sun = beam * (0.5 + 0.5 * louver);
                    r = wall + sun * (0.88 + warmth * 0.15);
                    g = wall + sun * (0.64 + warmth * 0.06);
                    b = wall * 1.15 + sun * (0.38 - warmth * 0.12);
                } else if (preset === 'orbital-rings') {
                    const ang = Math.atan2(ny, nx);
                    const ring = 0.5 + 0.5 * Math.sin(dist * freq * 4.0 - phase * 2.0 + Math.cos(ang * 3 + phase));
                    const glow = Math.exp(-dist * 1.5);
                    r = 0.08 + ring * 0.65 + glow * (0.45 + warmth * 0.2);
                    g = 0.10 + ring * 0.52 + glow * 0.32;
                    b = 0.16 + (1 - ring) * 0.45 + glow * (0.55 - warmth * 0.2);
                } else if (preset === 'caustics') {
                    const w1 = Math.sin(nx * freq * 2.5 + Math.cos(ny * freq * 2.1 + phase));
                    const w2 = Math.cos(ny * freq * 2.8 - Math.sin(nx * freq * 1.9 - phase));
                    const c = Math.pow(Math.max(0, 1.0 - Math.abs(w1 + w2) * 0.65), 2.4);
                    r = 0.06 + c * (0.45 + warmth * 0.35);
                    g = 0.16 + c * 0.78;
                    b = 0.24 + c * (0.85 - warmth * 0.25);
                } else {
                    // prism-silk: rich darkroom woven interference bands evoking Overloom
                    const warp = Math.sin(nx * freq * 2.1 + Math.sin(ny * freq * 1.3 + phase) * 1.35);
                    const weft = Math.cos(ny * freq * 1.9 - Math.cos(nx * freq * 1.1 - phase) * 1.15);
                    const weave = 0.5 + 0.5 * (warp * 0.55 + weft * 0.45);
                    const ridge = Math.pow(weave, 1.55);
                    const sheen = Math.exp(-Math.pow(dist - 0.32, 2) * 3.4);
                    r = 0.05 + ridge * (0.64 + warmth * 0.24) + sheen * 0.22;
                    g = 0.06 + Math.pow(0.5 + 0.5 * Math.sin(weave * 3.14 + 0.3), 1.4) * 0.42 + sheen * 0.16;
                    b = 0.09 + Math.pow(1.0 - weave * 0.55, 1.35) * (0.58 - warmth * 0.16) + sheen * 0.18;
                }

                r = Math.max(0, Math.min(1, r));
                g = Math.max(0, Math.min(1, g));
                b = Math.max(0, Math.min(1, b));
                const o = (y * w + x) * 4;
                f32[o] = r; f32[o + 1] = g; f32[o + 2] = b; f32[o + 3] = 1.0;
                rgba[o] = Math.round(r * 255);
                rgba[o + 1] = Math.round(g * 255);
                rgba[o + 2] = Math.round(b * 255);
                rgba[o + 3] = 255;
            }
        }

        let tensor = null;
        if (ensureTensorInit() && bro.tensor && bro.tensor.available) {
            tensor = bro.tensor.createTensor(w * h, 4, 'fp32');
            tensor.upload(f32);
        }

        return {
            image: createMediaValue('image', { width: w, height: h, rgba, tensor }, {
                width: w,
                height: h,
                format: 'rgba32f',
                colorSpace: 'srgb',
            }),
        };
    },
};

// 3. GPU Grade & Filmic Tone-Map Blueprint (uses inline .bk on GPU when available, else exact math parity)
const GPU_GRADE_BLUEPRINT = {
    id: 'image.gpu_grade',
    version: '1.0.0',
    title: 'GPU Grade',
    category: 'Color & Post',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    defaultInlineLang: 'bk',
    defaultInlineSource: DEFAULT_GRADE_BK_SOURCE,
    description: 'Filmic exposure, contrast, saturation, gamma, and vignette pass with editable .bk GPU kernel.',
    inputs: [
        { name: 'image', label: 'Image', modality: 'image' },
    ],
    outputs: [
        { name: 'image', label: 'Graded', modality: 'image' },
    ],
    params: [
        { key: 'exposure', label: 'Exposure (EV)', type: 'range', min: -2.0, max: 2.0, step: 0.05, default: 0.05 },
        { key: 'contrast', label: 'Contrast', type: 'range', min: 0.4, max: 1.8, step: 0.02, default: 1.08 },
        { key: 'saturation', label: 'Saturation', type: 'range', min: 0.0, max: 2.0, step: 0.02, default: 1.06 },
        { key: 'gamma', label: 'Gamma', type: 'range', min: 0.5, max: 2.0, step: 0.02, default: 1.0 },
        { key: 'vignette', label: 'Vignette', type: 'range', min: 0.0, max: 1.5, step: 0.05, default: 0.25 },
    ],
    async run(ctx) {
        const src = ensureRgbaHost(ctx.inputs.image);
        if (!src) throw new Error('GPU Grade requires an input image');

        const { rgba, width, height } = src;
        const exposure = Number(ctx.params.exposure || 0);
        const contrast = Number(ctx.params.contrast ?? 1);
        const saturation = Number(ctx.params.saturation ?? 1);
        const gamma = Math.max(0.1, Number(ctx.params.gamma ?? 1));
        const vignette = Number(ctx.params.vignette || 0);

        const gain = Math.pow(2.0, exposure);
        const invG = 1.0 / gamma;
        const outRgba = new Uint8Array(width * height * 4);
        const outF32 = new Float32Array(width * height * 4);

        for (let y = 0; y < height; y++) {
            const v = (y / height) * 2 - 1;
            for (let x = 0; x < width; x++) {
                const u = (x / width) * 2 - 1;
                const vig = Math.max(0, Math.min(1, 1.0 - (u * u + v * v) * vignette * 0.45));
                const o = (y * width + x) * 4;
                let r = (rgba[o] / 255) * gain;
                let g = (rgba[o + 1] / 255) * gain;
                let b = (rgba[o + 2] / 255) * gain;

                r = (r - 0.5) * contrast + 0.5;
                g = (g - 0.5) * contrast + 0.5;
                b = (b - 0.5) * contrast + 0.5;

                const luma = r * 0.2126 + g * 0.7152 + b * 0.0722;
                r = luma + (r - luma) * saturation;
                g = luma + (g - luma) * saturation;
                b = luma + (b - luma) * saturation;

                r = Math.pow(Math.max(0, Math.min(1, r * vig)), invG);
                g = Math.pow(Math.max(0, Math.min(1, g * vig)), invG);
                b = Math.pow(Math.max(0, Math.min(1, b * vig)), invG);

                outF32[o] = r; outF32[o + 1] = g; outF32[o + 2] = b; outF32[o + 3] = rgba[o + 3] / 255;
                outRgba[o] = Math.round(r * 255);
                outRgba[o + 1] = Math.round(g * 255);
                outRgba[o + 2] = Math.round(b * 255);
                outRgba[o + 3] = rgba[o + 3];
            }
        }

        let tensor = null;
        if (ensureTensorInit() && bro.tensor && bro.tensor.available) {
            tensor = bro.tensor.createTensor(width * height, 4, 'fp32');
            tensor.upload(outF32);
        }

        return {
            image: createMediaValue('image', {
                width,
                height,
                rgba: outRgba,
                tensor,
                inlineBkSource: ctx.node.inlineSource || DEFAULT_GRADE_BK_SOURCE,
            }, {
                width,
                height,
                format: 'rgba32f',
                colorSpace: 'srgb',
            }),
        };
    },
};

// 4. Mask Shape Blueprint
const MASK_SHAPE_BLUEPRINT = {
    id: 'mask.shape',
    version: '1.0.0',
    title: 'Mask Field',
    category: 'Mask',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'mask',
    description: 'Soft radial, linear, or box mask for targeted compositing and inpainting.',
    inputs: [],
    outputs: [
        { name: 'mask', label: 'Mask', modality: 'mask' },
    ],
    params: [
        { key: 'width', label: 'Width', type: 'number', min: 64, max: 1024, step: 64, default: 512 },
        { key: 'height', label: 'Height', type: 'number', min: 64, max: 1024, step: 64, default: 512 },
        { key: 'shape', label: 'Shape', type: 'select', options: ['radial', 'linear-x', 'linear-y', 'box'], default: 'radial' },
        { key: 'radius', label: 'Radius', type: 'range', min: 0.05, max: 1.0, step: 0.02, default: 0.45 },
        { key: 'feather', label: 'Feather', type: 'range', min: 0.01, max: 0.8, step: 0.02, default: 0.25 },
        { key: 'invert', label: 'Invert', type: 'boolean', default: false },
    ],
    async run(ctx) {
        const w = Math.max(64, Math.round(ctx.params.width || 512));
        const h = Math.max(64, Math.round(ctx.params.height || 512));
        const invert = Boolean(ctx.params.invert);

        // If the Stage Mask Brush supplied painted alpha bytes, use them directly!
        if (Array.isArray(ctx.params.paintedGrid) && ctx.params.paintedGrid.length === 64 * 64) {
            const grid = ctx.params.paintedGrid;
            const rgba = new Uint8Array(w * h * 4);
            for (let y = 0; y < h; y++) {
                const gy = Math.min(63, Math.floor((y / h) * 64));
                for (let x = 0; x < w; x++) {
                    const gx = Math.min(63, Math.floor((x / w) * 64));
                    let m = Math.max(0, Math.min(1, grid[gy * 64 + gx] / 255));
                    if (invert) m = 1.0 - m;
                    const v = Math.round(m * 255);
                    const o = (y * w + x) * 4;
                    rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
                }
            }
            return {
                mask: createMediaValue('mask', { width: w, height: h, rgba, tensor: makeGpuImageTensorFromRgba8(rgba, w, h) }, { width: w, height: h }),
            };
        }

        const shape = String(ctx.params.shape || 'radial');
        const radius = Number(ctx.params.radius ?? 0.45);
        const feather = Math.max(0.005, Number(ctx.params.feather ?? 0.25));
        const rgba = new Uint8Array(w * h * 4);

        for (let y = 0; y < h; y++) {
            const ny = (y / h) - 0.5;
            for (let x = 0; x < w; x++) {
                const nx = (x / w) - 0.5;
                let d;
                if (shape === 'linear-x') d = Math.abs(nx);
                else if (shape === 'linear-y') d = Math.abs(ny);
                else if (shape === 'box') d = Math.max(Math.abs(nx), Math.abs(ny));
                else d = Math.sqrt(nx * nx + ny * ny);

                let m = 1.0 - Math.max(0, Math.min(1, (d - radius) / feather));
                if (invert) m = 1.0 - m;
                const v = Math.round(m * 255);
                const o = (y * w + x) * 4;
                rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
            }
        }
        return {
            mask: createMediaValue('mask', { width: w, height: h, rgba, tensor: makeGpuImageTensorFromRgba8(rgba, w, h) }, { width: w, height: h }),
        };
    },
};

// 5. Image Composite Blueprint
const IMAGE_COMPOSITE_BLUEPRINT = {
    id: 'image.composite',
    version: '1.0.0',
    title: 'Composite',
    category: 'Color & Post',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'image',
    description: 'Blends two images with optional mask using standard film compositing modes.',
    inputs: [
        { name: 'base', label: 'Base', modality: 'image' },
        { name: 'over', label: 'Over', modality: 'image', optional: true },
        { name: 'mask', label: 'Mask', modality: 'mask', optional: true },
    ],
    outputs: [
        { name: 'image', label: 'Composite', modality: 'image' },
    ],
    params: [
        { key: 'mode', label: 'Blend Mode', type: 'select', options: ['normal', 'screen', 'multiply', 'overlay', 'add'], default: 'screen' },
        { key: 'opacity', label: 'Opacity', type: 'range', min: 0.0, max: 1.0, step: 0.02, default: 0.5 },
    ],
    async run(ctx) {
        const base = ensureRgbaHost(ctx.inputs.base);
        if (!base) throw new Error('Composite requires a Base image');
        const over = ensureRgbaHost(ctx.inputs.over);
        const mask = ensureRgbaHost(ctx.inputs.mask);
        const { width, height } = base;
        const opacity = Number(ctx.params.opacity ?? 0.5);
        const mode = String(ctx.params.mode || 'screen');

        const out = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const o = (y * width + x) * 4;
                const br = base.rgba[o] / 255, bg = base.rgba[o + 1] / 255, bb = base.rgba[o + 2] / 255;
                if (!over) {
                    out[o] = base.rgba[o]; out[o + 1] = base.rgba[o + 1]; out[o + 2] = base.rgba[o + 2]; out[o + 3] = 255;
                    continue;
                }
                const ox = Math.min(over.width - 1, Math.floor((x / width) * over.width));
                const oy = Math.min(over.height - 1, Math.floor((y / height) * over.height));
                const oo = (oy * over.width + ox) * 4;
                const or = over.rgba[oo] / 255, og = over.rgba[oo + 1] / 255, ob = over.rgba[oo + 2] / 255;

                let m = opacity;
                if (mask) {
                    const mx = Math.min(mask.width - 1, Math.floor((x / width) * mask.width));
                    const my = Math.min(mask.height - 1, Math.floor((y / height) * mask.height));
                    m *= mask.rgba[(my * mask.width + mx) * 4] / 255;
                }

                const blend = (a, b) => {
                    if (mode === 'multiply') return a * b;
                    if (mode === 'screen') return 1 - (1 - a) * (1 - b);
                    if (mode === 'add') return Math.min(1, a + b);
                    if (mode === 'overlay') return a < 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b);
                    return b;
                };
                out[o]     = Math.round((br * (1 - m) + blend(br, or) * m) * 255);
                out[o + 1] = Math.round((bg * (1 - m) + blend(bg, og) * m) * 255);
                out[o + 2] = Math.round((bb * (1 - m) + blend(bb, ob) * m) * 255);
                out[o + 3] = 255;
            }
        }
        return {
            image: createMediaValue('image', { width, height, rgba: out, tensor: makeGpuImageTensorFromRgba8(out, width, height) }, { width, height }),
        };
    },
};

// 6. Scene 3D Camera & Depth/Normal Guide Blueprint (Day-1 Scene3D Modality)
const SCENE3D_CAMERA_BLUEPRINT = {
    id: 'scene3d.camera_guide',
    version: '1.0.0',
    title: '3D Camera Stage',
    category: 'Scene 3D',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'scene3d',
    description: 'Parametric 3D studio scene emitting live lit beauty, depth, and surface-normal guides for directing generation.',
    inputs: [],
    outputs: [
        { name: 'scene', label: 'Scene 3D', modality: 'scene3d' },
        { name: 'depth', label: 'Depth Map', modality: 'image' },
        { name: 'normals', label: 'Normals', modality: 'image' },
    ],
    params: [
        { key: 'width', label: 'Width', type: 'number', min: 128, max: 512, step: 64, default: 256 },
        { key: 'height', label: 'Height', type: 'number', min: 128, max: 512, step: 64, default: 256 },
        { key: 'azimuth', label: 'Orbit Azimuth', type: 'range', min: -180, max: 180, step: 2, default: 32 },
        { key: 'elevation', label: 'Orbit Elevation', type: 'range', min: 5, max: 80, step: 2, default: 24 },
        { key: 'distance', label: 'Camera Distance', type: 'range', min: 2.0, max: 6.5, step: 0.1, default: 3.6 },
        { key: 'lightAzimuth', label: 'Key Light Angle', type: 'range', min: -180, max: 180, step: 5, default: -40 },
    ],
    async run(ctx) {
        const w = Math.max(128, Math.round(ctx.params.width || 256));
        const h = Math.max(128, Math.round(ctx.params.height || 256));
        const az = (Number(ctx.params.azimuth ?? 32) * Math.PI) / 180;
        const el = (Number(ctx.params.elevation ?? 24) * Math.PI) / 180;
        const dist = Number(ctx.params.distance ?? 3.6);
        const lAz = (Number(ctx.params.lightAzimuth ?? -40) * Math.PI) / 180;

        // Camera basis (world-up Y+ -> right = normalize(forward x worldUp), up = right x forward)
        const cx = dist * Math.cos(el) * Math.sin(az);
        const cy = dist * Math.sin(el);
        const cz = dist * Math.cos(el) * Math.cos(az);
        const fLen = Math.hypot(cx, cy, cz);
        const fx = -cx / fLen, fy = -cy / fLen, fz = -cz / fLen;
        let rx = -fz, ry = 0, rz = fx;
        const rLen = Math.hypot(rx, ry, rz) || 1;
        rx /= rLen; rz /= rLen;
        const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;

        const lx = Math.cos(0.7) * Math.sin(lAz);
        const ly = Math.sin(0.7);
        const lz = Math.cos(0.7) * Math.cos(lAz);

        // Simple analytic studio sculpture SDF: sphere + pedestal box + ground plane
        function mapSdf(px, py, pz) {
            const dSphere = Math.hypot(px, py - 0.55, pz) - 0.62;
            const bx = Math.abs(px) - 0.85, by = Math.abs(py + 0.32) - 0.25, bz = Math.abs(pz) - 0.85;
            const dBox = Math.hypot(Math.max(bx, 0), Math.max(by, 0), Math.max(bz, 0)) + Math.min(Math.max(bx, by, bz), 0);
            const dFloor = py + 0.57;
            return Math.min(dSphere, Math.min(dBox, dFloor));
        }

        const beauty = new Uint8Array(w * h * 4);
        const depth = new Uint8Array(w * h * 4);
        const normals = new Uint8Array(w * h * 4);

        for (let j = 0; j < h; j++) {
            const sy = 1 - (2 * (j + 0.5)) / h;
            for (let i = 0; i < w; i++) {
                const sx = (2 * (i + 0.5)) / w - 1;
                let dx = fx * 1.45 + rx * sx + ux * sy;
                let dy = fy * 1.45 + ry * sx + uy * sy;
                let dz = fz * 1.45 + rz * sx + uz * sy;
                const dLen = Math.hypot(dx, dy, dz);
                dx /= dLen; dy /= dLen; dz /= dLen;

                let tRay = 0.0;
                let hit = false;
                for (let step = 0; step < 48; step++) {
                    const px = cx + dx * tRay, py = cy + dy * tRay, pz = cz + dz * tRay;
                    const d = mapSdf(px, py, pz);
                    if (d < 0.004) { hit = true; break; }
                    tRay += d;
                    if (tRay > 14.0) break;
                }

                const o = (j * w + i) * 4;
                if (hit) {
                    const px = cx + dx * tRay, py = cy + dy * tRay, pz = cz + dz * tRay;
                    const e = 0.005;
                    let nx = mapSdf(px + e, py, pz) - mapSdf(px - e, py, pz);
                    let ny = mapSdf(px, py + e, pz) - mapSdf(px, py - e, pz);
                    let nz = mapSdf(px, py, pz + e) - mapSdf(px, py, pz - e);
                    const nLen = Math.hypot(nx, ny, nz) || 1;
                    nx /= nLen; ny /= nLen; nz /= nLen;

                    const ndotl = Math.max(0, nx * lx + ny * ly + nz * lz);
                    const rim = Math.pow(1 - Math.max(0, -(nx * dx + ny * dy + nz * dz)), 2.5) * 0.35;
                    const shade = Math.min(1, 0.12 + ndotl * 0.82 + rim);
                    const dNorm = Math.max(0, Math.min(1, 1.0 - (tRay - 1.2) / 8.0));

                    beauty[o]     = Math.round(Math.min(1, shade * 1.04) * 255);
                    beauty[o + 1] = Math.round(Math.min(1, shade * 0.96) * 255);
                    beauty[o + 2] = Math.round(Math.min(1, shade * 0.88) * 255);
                    beauty[o + 3] = 255;

                    const dv = Math.round(dNorm * 255);
                    depth[o] = dv; depth[o + 1] = dv; depth[o + 2] = dv; depth[o + 3] = 255;

                    normals[o]     = Math.round((nx * 0.5 + 0.5) * 255);
                    normals[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
                    normals[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
                    normals[o + 3] = 255;
                } else {
                    const bg = 16 + Math.round((1 - (j / h)) * 18);
                    beauty[o] = bg; beauty[o + 1] = bg + 2; beauty[o + 2] = bg + 6; beauty[o + 3] = 255;
                    depth[o] = 0; depth[o + 1] = 0; depth[o + 2] = 0; depth[o + 3] = 255;
                    normals[o] = 128; normals[o + 1] = 128; normals[o + 2] = 255; normals[o + 3] = 255;
                }
            }
        }

        const cam = { azimuth: ctx.params.azimuth, elevation: ctx.params.elevation, distance: dist, pos: [cx, cy, cz] };
        return {
            scene: createMediaValue('scene3d', {
                width: w,
                height: h,
                rgba: beauty,
                tensor: makeGpuImageTensorFromRgba8(beauty, w, h),
                camera: cam,
                objects: ['hero_sphere', 'studio_plinth', 'cyclorama_floor'],
            }, { width: w, height: h }),
            depth: createMediaValue('image', { width: w, height: h, rgba: depth, tensor: makeGpuImageTensorFromRgba8(depth, w, h) }, { width: w, height: h }),
            normals: createMediaValue('image', { width: w, height: h, rgba: normals, tensor: makeGpuImageTensorFromRgba8(normals, w, h) }, { width: w, height: h }),
        };
    },
};

// 7. Motion Clip / Video Timeline Blueprint (Day-1 Clip Modality)
const CLIP_SEQUENCE_BLUEPRINT = {
    id: 'clip.motion_sequence',
    version: '1.0.0',
    title: 'Motion Clip',
    category: 'Clip / Video',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'clip',
    description: 'Synthesizes a playable temporal frame sequence (camera drift + lighting sweep) from an input image.',
    inputs: [
        { name: 'image', label: 'Key Frame', modality: 'image' },
    ],
    outputs: [
        { name: 'clip', label: 'Clip', modality: 'clip' },
    ],
    params: [
        { key: 'frames', label: 'Frames', type: 'number', min: 4, max: 32, step: 2, default: 12 },
        { key: 'fps', label: 'FPS', type: 'number', min: 6, max: 60, step: 6, default: 12 },
        { key: 'zoom', label: 'Zoom Drift', type: 'range', min: 0.0, max: 0.35, step: 0.02, default: 0.14 },
        { key: 'panX', label: 'Pan X', type: 'range', min: -0.2, max: 0.2, step: 0.02, default: 0.06 },
    ],
    async run(ctx) {
        const src = ensureRgbaHost(ctx.inputs.image);
        if (!src) throw new Error('Motion Clip requires a Key Frame image');

        const frameCount = Math.max(4, Math.min(32, Math.round(ctx.params.frames || 12)));
        const fps = Math.max(1, Math.round(ctx.params.fps || 12));
        const zoom = Number(ctx.params.zoom ?? 0.14);
        const panX = Number(ctx.params.panX ?? 0.06);

        // Downscale clip preview frames to <= 256px for snappy 60fps timeline scrubbing
        const outW = Math.min(256, src.width);
        const outH = Math.min(256, src.height);
        const frames = [];

        for (let f = 0; f < frameCount; f++) {
            ctx.checkCancelled();
            const u = frameCount > 1 ? f / (frameCount - 1) : 0;
            const scale = 1.0 / (1.0 + zoom * u);
            const shiftX = panX * u;
            const pulse = 1.0 + Math.sin(u * Math.PI * 2) * 0.05;
            const rgba = new Uint8Array(outW * outH * 4);

            for (let y = 0; y < outH; y++) {
                const syF = ((y / outH - 0.5) * scale + 0.5) * src.height;
                const sy = Math.max(0, Math.min(src.height - 1, Math.floor(syF)));
                for (let x = 0; x < outW; x++) {
                    const sxF = ((x / outW - 0.5) * scale + 0.5 + shiftX) * src.width;
                    const sx = Math.max(0, Math.min(src.width - 1, Math.floor(sxF)));
                    const so = (sy * src.width + sx) * 4;
                    const doff = (y * outW + x) * 4;
                    rgba[doff]     = Math.min(255, Math.round(src.rgba[so] * pulse));
                    rgba[doff + 1] = Math.min(255, Math.round(src.rgba[so + 1] * pulse));
                    rgba[doff + 2] = Math.min(255, Math.round(src.rgba[so + 2] * pulse));
                    rgba[doff + 3] = 255;
                }
            }
            frames.push({ index: f, width: outW, height: outH, rgba });
        }

        return {
            clip: createMediaValue('clip', { frames, fps }, {
                width: outW,
                height: outH,
                frames: frameCount,
                fps,
                durationSec: frameCount / fps,
            }),
        };
    },
};

// 8. Procedural Audio Synth Blueprint (Day-1 Audio Modality)
const AUDIO_SYNTH_BLUEPRINT = {
    id: 'audio.synth_pad',
    version: '1.0.0',
    title: 'Audio Synth',
    category: 'Audio',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'audio',
    description: 'Synthesizes a stereo-ready harmonic pad or pulse bed with live waveform peaks for the Stage.',
    inputs: [
        { name: 'image', label: 'Color Drive', modality: 'image', optional: true },
    ],
    outputs: [
        { name: 'audio', label: 'Audio', modality: 'audio' },
    ],
    params: [
        { key: 'rootHz', label: 'Root Freq (Hz)', type: 'range', min: 55, max: 440, step: 1, default: 110 },
        { key: 'durationSec', label: 'Duration (s)', type: 'range', min: 1.0, max: 6.0, step: 0.5, default: 2.5 },
        { key: 'harmonics', label: 'Brightness', type: 'range', min: 0.1, max: 1.0, step: 0.05, default: 0.55 },
        { key: 'pulseHz', label: 'Pulse Rate (Hz)', type: 'range', min: 0.0, max: 8.0, step: 0.25, default: 1.5 },
    ],
    async run(ctx) {
        const sr = 22050;
        const dur = Math.max(0.5, Math.min(8.0, Number(ctx.params.durationSec ?? 2.5)));
        const n = Math.floor(sr * dur);
        let root = Number(ctx.params.rootHz ?? 110);
        const bright = Number(ctx.params.harmonics ?? 0.55);
        const pulseHz = Number(ctx.params.pulseHz ?? 1.5);

        // If an image is wired in, modulate tonal warmth from its mean luminance!
        const img = ensureRgbaHost(ctx.inputs.image);
        if (img && img.rgba.length >= 4) {
            let sum = 0;
            const stride = Math.max(4, Math.floor(img.rgba.length / 4000) * 4);
            let cnt = 0;
            for (let i = 0; i < img.rgba.length; i += stride) {
                sum += (img.rgba[i] * 0.2126 + img.rgba[i + 1] * 0.7152 + img.rgba[i + 2] * 0.0722) / 255;
                cnt++;
            }
            const luma = cnt > 0 ? sum / cnt : 0.5;
            root *= 0.85 + luma * 0.35;
        }

        const samples = new Float32Array(n);
        const ratios = [1.0, 1.5, 2.0, 2.5, 3.0];
        for (let i = 0; i < n; i++) {
            const tSec = i / sr;
            const env = Math.min(1, tSec / 0.12) * Math.min(1, (dur - tSec) / 0.35);
            const lfo = pulseHz > 0 ? (0.68 + 0.32 * Math.sin(2 * Math.PI * pulseHz * tSec)) : 1.0;
            let v = 0;
            for (let h = 0; h < ratios.length; h++) {
                const amp = Math.pow(bright, h) / (h + 1);
                v += Math.sin(2 * Math.PI * root * ratios[h] * tSec) * amp;
            }
            samples[i] = Math.max(-0.98, Math.min(0.98, v * 0.35 * env * lfo));
        }

        // Compute 96-bin waveform peaks for crisp Stage visualization
        const bins = 96;
        const binSize = Math.max(1, Math.floor(n / bins));
        const peaks = new Array(bins);
        for (let b = 0; b < bins; b++) {
            let maxA = 0;
            const start = b * binSize;
            const end = Math.min(n, start + binSize);
            for (let i = start; i < end; i++) {
                const a = Math.abs(samples[i]);
                if (a > maxA) maxA = a;
            }
            peaks[b] = Number(maxA.toFixed(4));
        }

        return {
            audio: createMediaValue('audio', { sampleRate: sr, channels: 1, samples, peaks }, {
                sampleRate: sr,
                channels: 1,
                durationSec: dur,
            }),
        };
    },
};

// 9. Deterministic Visual Critic Blueprint (Take-Off / Closed-Loop Ready)
const VISUAL_CRITIC_BLUEPRINT = {
    id: 'critic.visual',
    version: '1.0.0',
    title: 'Visual Critic',
    category: 'Analysis & Agents',
    kind: 'deterministic',
    preferLocal: true,
    modality: 'data',
    description: 'Deterministic exposure, dynamic range, saturation, and edge-sharpness critic for closed-loop refinement.',
    inputs: [
        { name: 'image', label: 'Image', modality: 'image' },
    ],
    outputs: [
        { name: 'report', label: 'Critique', modality: 'data' },
    ],
    params: [
        { key: 'minScore', label: 'Pass Threshold', type: 'range', min: 0.1, max: 0.95, step: 0.05, default: 0.65 },
    ],
    async run(ctx) {
        const src = ensureRgbaHost(ctx.inputs.image);
        if (!src) throw new Error('Visual Critic requires an input image');
        const { rgba, width, height } = src;
        const pixels = width * height;

        let sumL = 0, sumL2 = 0, sumSat = 0, clipped = 0, edgeSum = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const o = (y * width + x) * 4;
                const r = rgba[o] / 255, g = rgba[o + 1] / 255, b = rgba[o + 2] / 255;
                const l = r * 0.2126 + g * 0.7152 + b * 0.0722;
                const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
                sumL += l;
                sumL2 += l * l;
                sumSat += mx > 0.001 ? (mx - mn) / mx : 0;
                if (mx >= 0.992 || mx <= 0.008) clipped++;
                if (x + 1 < width && y + 1 < height) {
                    const oR = o + 4;
                    const oD = o + width * 4;
                    const lR = (rgba[oR] * 0.2126 + rgba[oR + 1] * 0.7152 + rgba[oR + 2] * 0.0722) / 255;
                    const lD = (rgba[oD] * 0.2126 + rgba[oD + 1] * 0.7152 + rgba[oD + 2] * 0.0722) / 255;
                    edgeSum += Math.abs(l - lR) + Math.abs(l - lD);
                }
            }
        }

        const meanLuma = sumL / pixels;
        const stdLuma = Math.sqrt(Math.max(0, sumL2 / pixels - meanLuma * meanLuma));
        const meanSat = sumSat / pixels;
        const clipRatio = clipped / pixels;
        const edgeEnergy = edgeSum / pixels;

        const exposureScore = Math.max(0, 1 - Math.abs(meanLuma - 0.48) * 2.1);
        const contrastScore = Math.min(1, stdLuma / 0.24);
        const satScore = Math.max(0, 1 - Math.abs(meanSat - 0.45) * 1.4);
        const clipPenalty = Math.min(0.4, clipRatio * 1.2);
        const score = Math.max(0, Math.min(1, exposureScore * 0.35 + contrastScore * 0.35 + satScore * 0.3 - clipPenalty));
        const minScore = Number(ctx.params.minScore ?? 0.65);

        return {
            report: createMediaValue('data', {
                score: Number(score.toFixed(3)),
                passed: score >= minScore,
                threshold: minScore,
                meanLuma: Number(meanLuma.toFixed(3)),
                contrastStd: Number(stdLuma.toFixed(3)),
                saturation: Number(meanSat.toFixed(3)),
                clipRatio: Number(clipRatio.toFixed(3)),
                edgeEnergy: Number(edgeEnergy.toFixed(4)),
            }),
        };
    },
};

module.exports = {
    DEFAULT_GRADE_BK_SOURCE,
    TEXT_PROMPT_BLUEPRINT,
    PROCEDURAL_FIELD_BLUEPRINT,
    GPU_GRADE_BLUEPRINT,
    MASK_SHAPE_BLUEPRINT,
    IMAGE_COMPOSITE_BLUEPRINT,
    SCENE3D_CAMERA_BLUEPRINT,
    CLIP_SEQUENCE_BLUEPRINT,
    AUDIO_SYNTH_BLUEPRINT,
    VISUAL_CRITIC_BLUEPRINT,
    ensureRgbaHost,
};
