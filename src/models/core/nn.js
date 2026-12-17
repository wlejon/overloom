// Overloom Models Core — Reusable bro.tensor neural primitives, safe TensorScope,
// safetensors weight loading, and GPU-resident image/latent preview helpers.

'use strict';

const { ensureTensorInit } = require('../../fabric/hardware.js');

/**
 * Tracks temporary GpuTensors allocated during a forward pass and disposes them cleanly.
 */
class TensorScope {
    constructor(dtype = 'fp32', device = null) {
        ensureTensorInit();
        this.t = bro.tensor;
        this.dtype = dtype;
        this.device = device || (this.t.backend || 'cpu');
        this.owned = [];
    }

    alloc(rows, cols, dtype = this.dtype, device = this.device) {
        const x = this.t.createTensor(rows, cols, dtype, device);
        this.owned.push(x);
        return x;
    }

    track(tensor) {
        if (tensor) this.owned.push(tensor);
        return tensor;
    }

    keep(tensor) {
        const idx = this.owned.indexOf(tensor);
        if (idx >= 0) this.owned.splice(idx, 1);
        return tensor;
    }

    dispose() {
        for (let i = this.owned.length - 1; i >= 0; i--) {
            const x = this.owned[i];
            if (x && typeof x.dispose === 'function' && !x.disposed) {
                try { x.dispose(); } catch (_) {}
            }
        }
        this.owned.length = 0;
    }
}

/**
 * Holds a loaded safetensors file's GPU weights with total byte accounting and single-call dispose().
 */
class WeightBundle {
    constructor(name = 'weights') {
        this.name = name;
        this.tensors = new Map();
        this.totalBytes = 0;
    }

    loadSafetensors(filePath, { dtype = 'fp32', device = null, filter = null, prefix = '' } = {}) {
        ensureTensorInit();
        const t = bro.tensor;
        const targetDev = device || (t.backend || 'cpu');
        const sf = t.openSafetensors(filePath);
        try {
            const hdr = sf.header();
            for (const [key, info] of Object.entries(hdr)) {
                if (key === '__metadata__') continue;
                if (filter && !filter(key, info)) continue;
                const ten = sf.get(key, { dtype, device: targetDev });
                const fullKey = prefix ? `${prefix}${key}` : key;
                this.tensors.set(fullKey, ten);
                this.totalBytes += ten.bytes || 0;
            }
        } finally {
            sf.close();
        }
        return this;
    }

    get(key) {
        const v = this.tensors.get(key);
        if (!v) throw new Error(`WeightBundle '${this.name}' missing tensor '${key}'`);
        return v;
    }

    opt(key) {
        return this.tensors.get(key) || null;
    }

    has(key) {
        return this.tensors.has(key);
    }

    dispose() {
        for (const ten of this.tensors.values()) {
            if (ten && typeof ten.dispose === 'function' && !ten.disposed) {
                try { ten.dispose(); } catch (_) {}
            }
        }
        this.tensors.clear();
        this.totalBytes = 0;
    }
}

function linearBatched(scope, W, b, X) {
    const t = scope.t;
    const out = scope.alloc(X.rows, W.rows, X.dtype());
    if (X.dtype() === 'fp16' && typeof t.linearForwardBatchedFp16 === 'function') {
        t.linearForwardBatchedFp16(W, b, X, out);
    } else if (!b) {
        const zeroB = scope.alloc(W.rows, 1, X.dtype());
        t.linearForwardBatched(W, zeroB, X, out);
    } else {
        t.linearForwardBatched(W, b, X, out);
    }
    return out;
}

function conv2d(scope, X, W, b, N, Cin, H, Wd, Cout, kH, kW, sH = 1, sW = 1, pH = 0, pW = 0) {
    const t = scope.t;
    const Hout = Math.floor((H + 2 * pH - kH) / sH) + 1;
    const Wout = Math.floor((Wd + 2 * pW - kW) / sW) + 1;
    const Y = scope.alloc(N, Cout * Hout * Wout, X.dtype());
    t.conv2dForward(X, W, b, N, Cin, H, Wd, Cout, kH, kW, sH, sW, pH, pW, 1, 1, 1, Y);
    return { tensor: Y, H: Hout, W: Wout, C: Cout };
}

function groupNormSilu(scope, X, gamma, beta, N, C, H, W, groups = 32, eps = 1e-5, applySilu = true) {
    const t = scope.t;
    const gn = scope.alloc(X.rows, X.cols, X.dtype());
    t.groupNormForward(X, gamma, beta, N, C, H, W, groups, eps, gn);
    if (!applySilu) return gn;
    const out = scope.alloc(X.rows, X.cols, X.dtype());
    t.siluForward(gn, out);
    return out;
}

/**
 * Adds a per-channel bias vector (C, 1) to NCHW activation (1, C*H*W) on GPU using broadcastBinary.
 */
function addChannelBiasNchw(scope, X, biasVec, C, HW) {
    const t = scope.t;
    const xView = X.view(0, C, HW);
    scope.track(xView);
    const bView = biasVec.view(0, C, 1);
    scope.track(bView);
    const out = scope.alloc(C, HW, X.dtype());
    t.broadcastBinary(xView, bView, 0, out); // 0 = add
    out.reshape(1, C * HW);
    return out;
}

/**
 * Standard diffusers sinusoidal timestep embedding (half-dim cos then sin, or flipped).
 */
function makeSinusoidalTimestep(tVal, dim, flipSinToCos = true, downscaleFreqShift = 0) {
    const half = dim >> 1;
    const out = new Float32Array(dim);
    const maxPeriod = 10000.0;
    const logMax = Math.log(maxPeriod);
    for (let i = 0; i < half; i++) {
        const freq = Math.exp(-logMax * i / (half - downscaleFreqShift));
        const arg = tVal * freq;
        if (flipSinToCos) {
            out[i] = Math.cos(arg);
            out[i + half] = Math.sin(arg);
        } else {
            out[i] = Math.sin(arg);
            out[i + half] = Math.cos(arg);
        }
    }
    return out;
}

/**
 * Fast linear RGB approximation of SD 1.5 / SDXL 4-channel latent (C=4, H, W) -> RGBA8 preview.
 * Runs in < 0.5 ms so every denoising step streams a crisp live visual preview to the Stage.
 */
function latent4ToPreviewRgba(latentHostF32, H, W) {
    const HW = H * W;
    const rgba = new Uint8Array(HW * 4);
    // Standard SD1.5 latent-to-RGB basis matrix
    const m00 = 0.298, m01 = 0.187, m02 = -0.158, m03 = -0.184;
    const m10 = 0.207, m11 = 0.286, m12 = 0.189,  m13 = -0.271;
    const m20 = 0.208, m21 = 0.173, m22 = 0.264,  m23 = -0.473;
    for (let i = 0; i < HW; i++) {
        const c0 = latentHostF32[i];
        const c1 = latentHostF32[HW + i];
        const c2 = latentHostF32[2 * HW + i];
        const c3 = latentHostF32[3 * HW + i];
        const r = (m00 * c0 + m01 * c1 + m02 * c2 + m03 * c3) * 0.5 + 0.5;
        const g = (m10 * c0 + m11 * c1 + m12 * c2 + m13 * c3) * 0.5 + 0.5;
        const b = (m20 * c0 + m21 * c1 + m22 * c2 + m23 * c3) * 0.5 + 0.5;
        const o = i * 4;
        rgba[o]     = r <= 0 ? 0 : (r >= 1 ? 255 : Math.round(r * 255));
        rgba[o + 1] = g <= 0 ? 0 : (g >= 1 ? 255 : Math.round(g * 255));
        rgba[o + 2] = b <= 0 ? 0 : (b >= 1 ? 255 : Math.round(b * 255));
        rgba[o + 3] = 255;
    }
    return rgba;
}

/**
 * Converts a VAE CHW float32 array in [-1, 1] (3 * H * W) into both RGBA32F GPU tensor [H*W, 4]
 * and RGBA8 Uint8Array.
 */
function chwToRgbaOutputs(chwF32, H, W, createGpuTensor = true) {
    const HW = H * W;
    const rgba8 = new Uint8Array(HW * 4);
    const rgba32 = createGpuTensor ? new Float32Array(HW * 4) : null;
    for (let i = 0; i < HW; i++) {
        const r = Math.max(0, Math.min(1, chwF32[i] * 0.5 + 0.5));
        const g = Math.max(0, Math.min(1, chwF32[HW + i] * 0.5 + 0.5));
        const b = Math.max(0, Math.min(1, chwF32[2 * HW + i] * 0.5 + 0.5));
        const o = i * 4;
        rgba8[o]     = Math.round(r * 255);
        rgba8[o + 1] = Math.round(g * 255);
        rgba8[o + 2] = Math.round(b * 255);
        rgba8[o + 3] = 255;
        if (rgba32) {
            rgba32[o]     = r;
            rgba32[o + 1] = g;
            rgba32[o + 2] = b;
            rgba32[o + 3] = 1.0;
        }
    }
    let tensor = null;
    if (createGpuTensor && typeof bro !== 'undefined' && bro.tensor && bro.tensor.available) {
        tensor = bro.tensor.createTensor(HW, 4, 'fp32');
        tensor.upload(rgba32);
    }
    return { rgba: rgba8, tensor };
}

module.exports = {
    TensorScope,
    WeightBundle,
    linearBatched,
    conv2d,
    groupNormSilu,
    addChannelBiasNchw,
    makeSinusoidalTimestep,
    latent4ToPreviewRgba,
    chwToRgbaOutputs,
};
