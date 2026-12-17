// Overloom Studio — GPU viewport presenter.
// Presents GpuTensors straight onto a canvas.getContext('kernel') (no CPU readback), RGBA8 bytes
// through a GPU buffer, or a 2D canvas when there is no GPU; and applies the live .bk grade
// (the Look sliders) on the GPU to either kind of source.

'use strict';

class GpuViewport {
    constructor(canvas) {
        this.canvas = canvas;
        this.useKernelGpu = Boolean(typeof bro !== 'undefined' && bro.kernel && bro.kernel.gpu);
        this.kernelCtx = null;
        this.ctx2d = null;
        this.compiledGradeSource = null;
        this.gradeKernel = null;
        this.bufs = {}; // name -> { buf, bytes }
        this.srcRgba = null; // the RGBA8 array last uploaded as the grade source

        if (this.useKernelGpu) {
            try {
                this.kernelCtx = canvas.getContext('kernel');
            } catch (_) {
                this.useKernelGpu = false;
            }
        }
        if (!this.kernelCtx) {
            this.ctx2d = canvas.getContext('2d');
        }
    }

    ensureGradeKernel(bkSource) {
        if (!this.useKernelGpu || !bkSource) return null;
        if (this.compiledGradeSource === bkSource && this.gradeKernel) return this.gradeKernel;
        const mod = bro.kernel.compile(bkSource, { file: 'overloom_grade.bk' });
        this.gradeKernel = mod.kernel('k_grade');
        this.compiledGradeSource = bkSource;
        return this.gradeKernel;
    }

    _buffer(name, bytes) {
        const cur = this.bufs[name];
        if (cur && cur.bytes === bytes) return cur.buf;
        if (cur && typeof cur.buf.destroy === 'function') cur.buf.destroy();
        const buf = bro.kernel.createBuffer(bytes);
        this.bufs[name] = { buf, bytes };
        if (name === 'src') this.srcRgba = null;
        return buf;
    }

    /** RGBA8 bytes as an rgba32f GPU buffer, uploaded only when the bytes change. */
    _rgbaSource(rgba, w, h) {
        const buf = this._buffer('src', w * h * 16);
        if (this.srcRgba !== rgba) {
            const n = w * h * 4;
            const f = new Float32Array(n);
            const inv = 1 / 255;
            for (let i = 0; i < n; i++) f[i] = rgba[i] * inv;
            buf.write(f);
            this.srcRgba = rgba;
        }
        return buf;
    }

    /**
     * Presents a MediaValue (image/mask/scene3d) or raw { width, height, rgba?, tensor? }.
     * Returns { mode: 'gpu-zero-copy' | 'gpu-graded' | 'gpu-rgba8' | '2d-canvas', width, height }.
     */
    present(imageOrVal, liveGrade = null) {
        const p = imageOrVal && imageOrVal.__overloomValue ? imageOrVal.payload : imageOrVal;
        if (!p) return null;
        const w = (imageOrVal && imageOrVal.width) || p.width || 0;
        const h = (imageOrVal && imageOrVal.height) || p.height || 0;
        if (w <= 0 || h <= 0) return null;

        if (this.canvas.width !== w) this.canvas.width = w;
        if (this.canvas.height !== h) this.canvas.height = h;

        const hasTensor = Boolean(p.tensor && !p.tensor.disposed);
        const hasRgba = p.rgba instanceof Uint8Array;

        if (this.kernelCtx && liveGrade && liveGrade.bkSource && (hasTensor || hasRgba)) {
            try {
                const kern = this.ensureGradeKernel(liveGrade.bkSource);
                const out = this._buffer('grade', w * h * 16);
                const src = hasTensor ? bro.kernel.fromTensor(p.tensor) : this._rgbaSource(p.rgba, w, h);
                kern.dispatch(
                    [w, h],
                    src,
                    out,
                    Number(liveGrade.exposure || 0),
                    Number(liveGrade.contrast ?? 1),
                    Number(liveGrade.saturation ?? 1),
                    Number(liveGrade.gamma ?? 1),
                    Number(liveGrade.vignette || 0),
                    w,
                    h
                );
                this.kernelCtx.present(out, { format: 'rgba32f' });
                return { mode: 'gpu-graded', width: w, height: h };
            } catch (_) {
                // Present ungraded below.
            }
        }

        if (this.kernelCtx && hasTensor) {
            this.kernelCtx.present(p.tensor, { format: 'rgba32f' });
            return { mode: 'gpu-zero-copy', width: w, height: h };
        }

        if (this.kernelCtx && hasRgba) {
            const buf = this._buffer('rgba8', w * h * 4);
            buf.write(p.rgba);
            this.kernelCtx.present(buf, { format: 'rgba8' });
            return { mode: 'gpu-rgba8', width: w, height: h };
        }

        if (this.ctx2d && hasRgba) {
            const imgData = this.ctx2d.createImageData(w, h);
            imgData.data.set(p.rgba.subarray(0, w * h * 4));
            this.ctx2d.putImageData(imgData, 0, 0);
            return { mode: '2d-canvas', width: w, height: h };
        }

        return null;
    }

    /**
     * Renders `imageOrVal` through `liveGrade` on the local GPU (or CPU fallback) and returns
     * `{ rgba: Uint8Array, width, height }` without any remote round-trip.
     */
    renderGradedRgba(imageOrVal, liveGrade) {
        const p = imageOrVal && imageOrVal.__overloomValue ? imageOrVal.payload : imageOrVal;
        if (!p) return null;
        const w = (imageOrVal && imageOrVal.width) || p.width || 0;
        const h = (imageOrVal && imageOrVal.height) || p.height || 0;
        if (w <= 0 || h <= 0) return null;

        const hasTensor = Boolean(p.tensor && !p.tensor.disposed);
        const hasRgba = p.rgba instanceof Uint8Array;
        const exposure = Number((liveGrade && liveGrade.exposure) || 0);
        const contrast = Number(liveGrade && liveGrade.contrast != null ? liveGrade.contrast : 1);
        const saturation = Number(liveGrade && liveGrade.saturation != null ? liveGrade.saturation : 1);
        const gamma = Math.max(0.1, Number(liveGrade && liveGrade.gamma != null ? liveGrade.gamma : 1));
        const vignette = Number((liveGrade && liveGrade.vignette) || 0);

        if (this.kernelCtx && liveGrade && liveGrade.bkSource && (hasTensor || hasRgba)) {
            try {
                const kern = this.ensureGradeKernel(liveGrade.bkSource);
                const out = this._buffer('grade', w * h * 16);
                const src = hasTensor ? bro.kernel.fromTensor(p.tensor) : this._rgbaSource(p.rgba, w, h);
                kern.dispatch([w, h], src, out, exposure, contrast, saturation, gamma, vignette, w, h);
                const floats = out.read(new Float32Array(w * h * 4));
                const rgba = new Uint8Array(w * h * 4);
                for (let i = 0; i < floats.length; i++) {
                    const v = floats[i];
                    rgba[i] = v <= 0 ? 0 : (v >= 1 ? 255 : Math.round(v * 255));
                }
                return { rgba, width: w, height: h };
            } catch (_) {
                // Fall through to CPU grade below.
            }
        }

        if (!hasRgba) return null;
        const rgba = new Uint8Array(w * h * 4);
        const expMul = Math.pow(2, exposure);
        const invGamma = 1 / gamma;
        for (let y = 0; y < h; y++) {
            const ny = (y / h) * 2 - 1;
            for (let x = 0; x < w; x++) {
                const nx = (x / w) * 2 - 1;
                const vMul = Math.max(0.15, 1 - vignette * (nx * nx + ny * ny) * 0.45);
                const i = (y * w + x) * 4;
                let r = (p.rgba[i] / 255) * expMul;
                let g = (p.rgba[i + 1] / 255) * expMul;
                let b = (p.rgba[i + 2] / 255) * expMul;
                r = (r - 0.5) * contrast + 0.5;
                g = (g - 0.5) * contrast + 0.5;
                b = (b - 0.5) * contrast + 0.5;
                const luma = r * 0.2126 + g * 0.7152 + b * 0.0722;
                r = (luma + (r - luma) * saturation) * vMul;
                g = (luma + (g - luma) * saturation) * vMul;
                b = (luma + (b - luma) * saturation) * vMul;
                r = Math.pow(Math.max(0, Math.min(1, r)), invGamma);
                g = Math.pow(Math.max(0, Math.min(1, g)), invGamma);
                b = Math.pow(Math.max(0, Math.min(1, b)), invGamma);
                rgba[i] = Math.round(r * 255);
                rgba[i + 1] = Math.round(g * 255);
                rgba[i + 2] = Math.round(b * 255);
                rgba[i + 3] = p.rgba[i + 3];
            }
        }
        return { rgba, width: w, height: h };
    }

    destroy() {
        for (const k of Object.keys(this.bufs)) {
            const b = this.bufs[k].buf;
            if (b && typeof b.destroy === 'function') b.destroy();
        }
        this.bufs = {};
    }
}

function drawRgbaTo2DCanvas(canvas, rgba, width, height) {
    if (!canvas || !rgba || width <= 0 || height <= 0) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.createImageData(width, height);
    imgData.data.set(rgba.subarray(0, width * height * 4));
    ctx.putImageData(imgData, 0, 0);
}

module.exports = {
    GpuViewport,
    drawRgbaTo2DCanvas,
};
