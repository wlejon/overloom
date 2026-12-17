// Overloom Studio — direct tools on the Stage image: the mask brush (a 64×64 painted grid
// that becomes a mask step in the Flow) and the before/after compare wipe.

'use strict';

const MASK_N = 64;

class ImageTools {
    /** `els`: { frame, maskCanvas, compareCanvas, compareDivider }. */
    constructor(els, callbacks = {}) {
        this.els = els;
        this.callbacks = callbacks;
        this.maskMode = false;
        this.maskErase = false;
        this.brushRadius = 5;
        this.maskGrid = new Uint8Array(MASK_N * MASK_N);
        this.maskPainting = false;
        this.compareMode = false;
        this.compareSplit = 0.5;
        this.compareDragging = false;
        this.beforeImg = null; // { rgba, width, height }
        this._bind();
    }

    /** The image the wipe reveals on its left (the step before the shown one). */
    setBefore(img) {
        this.beforeImg = img && img.rgba ? img : null;
        if (this.compareMode) this._redrawCompare();
    }

    hasBefore() { return Boolean(this.beforeImg); }

    toggleMask(force = null) {
        this.maskMode = force === null ? !this.maskMode : Boolean(force);
        if (this.maskMode && this.compareMode) this.toggleCompare(false);
        this.els.maskCanvas.style.display = this.maskMode ? 'block' : 'none';
        if (this.maskMode) this._redrawMask();
        if (this.callbacks.onModeChange) this.callbacks.onModeChange();
    }

    toggleCompare(force = null) {
        this.compareMode = force === null ? !this.compareMode : Boolean(force);
        if (this.compareMode && this.maskMode) this.toggleMask(false);
        this.els.compareCanvas.style.display = this.compareMode ? 'block' : 'none';
        this.els.compareDivider.style.display = this.compareMode ? 'flex' : 'none';
        if (this.compareMode) this._redrawCompare();
        if (this.callbacks.onModeChange) this.callbacks.onModeChange();
    }

    /** Whether a tool owns the pointer (so the Stage should not pan). */
    capturing() { return this.maskMode || this.compareMode; }

    setEraser(on) { this.maskErase = Boolean(on); }
    clearMask() { this.maskGrid.fill(0); this._redrawMask(); }
    maskArray() { return Array.from(this.maskGrid); }

    setCompareSplit(fraction) {
        this.compareSplit = Math.max(0.02, Math.min(0.98, Number(fraction)));
        if (this.compareMode) this._redrawCompare();
    }

    paintMaskStroke(nx, ny, radius = this.brushRadius, erase = this.maskErase) {
        const cx = Math.floor(nx * MASK_N);
        const cy = Math.floor(ny * MASK_N);
        const r2 = radius * radius;
        for (let y = Math.max(0, cy - radius); y <= Math.min(MASK_N - 1, cy + radius); y++) {
            for (let x = Math.max(0, cx - radius); x <= Math.min(MASK_N - 1, cx + radius); x++) {
                const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
                if (d2 > r2) continue;
                const falloff = 1.0 - Math.sqrt(d2) / Math.max(1, radius);
                const idx = y * MASK_N + x;
                if (erase) {
                    this.maskGrid[idx] = Math.max(0, this.maskGrid[idx] - Math.round(falloff * 255));
                } else {
                    this.maskGrid[idx] = Math.min(255, Math.max(this.maskGrid[idx], Math.round((0.35 + falloff * 0.65) * 255)));
                }
            }
        }
        this._redrawMask();
    }

    _norm(e) {
        const rect = this.els.frame.getBoundingClientRect();
        return {
            x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
            y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
        };
    }

    _bind() {
        const { maskCanvas, compareCanvas, compareDivider } = this.els;
        maskCanvas.addEventListener('mousedown', (e) => {
            if (!this.maskMode) return;
            e.stopPropagation();
            this.maskPainting = true;
            const p = this._norm(e);
            this.paintMaskStroke(p.x, p.y);
        });
        compareCanvas.addEventListener('mousedown', (e) => {
            if (!this.compareMode) return;
            e.stopPropagation();
            this.compareDragging = true;
            this.setCompareSplit(this._norm(e).x);
        });
        compareDivider.addEventListener('mousedown', (e) => {
            if (!this.compareMode) return;
            e.stopPropagation();
            this.compareDragging = true;
        });
        window.addEventListener('mousemove', (e) => {
            if (this.maskPainting && this.maskMode) {
                const p = this._norm(e);
                this.paintMaskStroke(p.x, p.y);
            } else if (this.compareDragging && this.compareMode) {
                this.setCompareSplit(this._norm(e).x);
            }
        });
        window.addEventListener('mouseup', () => {
            this.maskPainting = false;
            this.compareDragging = false;
        });
    }

    _redrawMask() {
        const c = this.els.maskCanvas;
        const ctx = c.getContext('2d');
        if (!ctx) return;
        const w = c.width;
        const h = c.height;
        ctx.clearRect(0, 0, w, h);
        const cw = w / MASK_N;
        const ch = h / MASK_N;
        for (let y = 0; y < MASK_N; y++) {
            for (let x = 0; x < MASK_N; x++) {
                const v = this.maskGrid[y * MASK_N + x];
                if (v < 8) continue;
                ctx.fillStyle = `rgba(245, 158, 11, ${(v / 255) * 0.52})`;
                ctx.fillRect(x * cw, y * ch, Math.ceil(cw), Math.ceil(ch));
            }
        }
    }

    _redrawCompare() {
        const img = this.beforeImg;
        const c = this.els.compareCanvas;
        const ctx = c.getContext('2d');
        this.els.compareDivider.style.left = `${(this.compareSplit * 100).toFixed(2)}%`;
        if (!ctx) return;
        if (!img) { ctx.clearRect(0, 0, c.width, c.height); return; }
        const w = img.width;
        const h = img.height;
        if (c.width !== w) c.width = w;
        if (c.height !== h) c.height = h;
        const data = ctx.createImageData(w, h);
        data.data.set(img.rgba.subarray(0, w * h * 4));
        ctx.clearRect(0, 0, w, h);
        ctx.putImageData(data, 0, 0, 0, 0, Math.round(w * this.compareSplit), h);
    }
}

module.exports = { ImageTools };
