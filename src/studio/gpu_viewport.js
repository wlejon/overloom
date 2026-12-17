// Overloom Studio — Zero-Copy GPU Viewport Presenter.
// Presents transferred GpuTensors directly via canvas.getContext('kernel') (zero CPU readback),
// with optional live .bk GPU grading shader compiled in-process on bro.kernel.

'use strict';

class GpuViewport {
    constructor(canvas) {
        this.canvas = canvas;
        this.useKernelGpu = Boolean(typeof bro !== 'undefined' && bro.kernel && bro.kernel.gpu);
        this.kernelCtx = null;
        this.ctx2d = null;
        this.compiledGradeSource = null;
        this.gradeKernel = null;
        this.outBuf = null;
        this.outBufBytes = 0;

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

    /**
     * Presents a MediaValue (image/mask/scene3d) or raw { width, height, rgba?, tensor? }.
     * Returns { mode: 'gpu-zero-copy' | 'gpu-bk-graded' | '2d-canvas', width, height }.
     */
    present(imageOrVal, liveGrade = null) {
        const p = imageOrVal && imageOrVal.__overloomValue ? imageOrVal.payload : imageOrVal;
        if (!p) return null;
        const w = (imageOrVal && imageOrVal.width) || p.width || 0;
        const h = (imageOrVal && imageOrVal.height) || p.height || 0;
        if (w <= 0 || h <= 0) return null;

        if (this.canvas.width !== w) this.canvas.width = w;
        if (this.canvas.height !== h) this.canvas.height = h;

        // Path 1: Zero-copy GPU GpuTensor -> optional live .bk GPU shader -> kernel canvas!
        if (this.kernelCtx && p.tensor && !p.tensor.disposed) {
            if (liveGrade && liveGrade.bkSource) {
                try {
                    const kern = this.ensureGradeKernel(liveGrade.bkSource);
                    const needBytes = w * h * 16;
                    if (!this.outBuf || this.outBufBytes !== needBytes) {
                        if (this.outBuf && typeof this.outBuf.destroy === 'function') this.outBuf.destroy();
                        this.outBuf = bro.kernel.createBuffer(needBytes);
                        this.outBufBytes = needBytes;
                    }
                    const srcBuf = bro.kernel.fromTensor(p.tensor);
                    kern.dispatch(
                        [w, h],
                        srcBuf,
                        this.outBuf,
                        Number(liveGrade.exposure || 0),
                        Number(liveGrade.contrast ?? 1),
                        Number(liveGrade.saturation ?? 1),
                        Number(liveGrade.gamma ?? 1),
                        Number(liveGrade.vignette || 0),
                        w,
                        h
                    );
                    this.kernelCtx.present(this.outBuf, { format: 'rgba32f' });
                    return { mode: 'gpu-bk-graded', width: w, height: h };
                } catch (_) {
                    // Fall through to direct tensor present
                }
            }
            this.kernelCtx.present(p.tensor, { format: 'rgba32f' });
            return { mode: 'gpu-zero-copy', width: w, height: h };
        }

        // Path 2: RGBA8 buffer on kernel canvas
        if (this.kernelCtx && p.rgba instanceof Uint8Array) {
            const needBytes = w * h * 4;
            if (!this.outBuf || this.outBufBytes !== needBytes) {
                if (this.outBuf && typeof this.outBuf.destroy === 'function') this.outBuf.destroy();
                this.outBuf = bro.kernel.createBuffer(needBytes);
                this.outBufBytes = needBytes;
            }
            this.outBuf.write(p.rgba);
            this.kernelCtx.present(this.outBuf, { format: 'rgba8' });
            return { mode: 'gpu-rgba8', width: w, height: h };
        }

        // Path 3: 2D canvas fallback (--no-gpu)
        if (this.ctx2d && p.rgba instanceof Uint8Array) {
            const imgData = this.ctx2d.createImageData(w, h);
            imgData.data.set(p.rgba.subarray(0, w * h * 4));
            this.ctx2d.putImageData(imgData, 0, 0);
            return { mode: '2d-canvas', width: w, height: h };
        }

        return null;
    }

    destroy() {
        if (this.outBuf && typeof this.outBuf.destroy === 'function') {
            this.outBuf.destroy();
            this.outBuf = null;
        }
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

function drawWaveform(canvas, peaks) {
    if (!canvas || !Array.isArray(peaks)) return;
    const w = canvas.width || 224;
    const h = canvas.height || 54;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#08090c';
    ctx.fillRect(0, 0, w, h);

    const mid = h * 0.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(0, mid);
    ctx.lineTo(w, mid);
    ctx.stroke();

    const barW = w / Math.max(1, peaks.length);
    ctx.fillStyle = '#34d399';
    for (let i = 0; i < peaks.length; i++) {
        const amp = Math.max(0.04, Math.min(1, peaks[i] * 2.2));
        const bh = amp * (h - 8);
        ctx.fillRect(i * barW + 0.5, mid - bh * 0.5, Math.max(1, barW - 1), bh);
    }
}

module.exports = {
    GpuViewport,
    drawRgbaTo2DCanvas,
    drawWaveform,
};
