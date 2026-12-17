// Overloom Studio — Orbit viewer for Gaussian splat clouds on a bro scene canvas.
// Drag to orbit, right-drag (or Shift+drag) to pan, wheel to zoom, double-click to reframe.
// It turns slowly on its own until the user takes hold of it.

'use strict';

const { splatBounds } = require('../../ir/splat_cloud.js');

const AUTO_SPIN_RAD_PER_SEC = 0.35;

class SplatViewer {
    constructor(canvas, callbacks = {}) {
        this.canvas = canvas;
        this.callbacks = callbacks;
        this.scene = null;
        this.node = null;
        this.cloud = null;
        this.bounds = null;
        this.yaw = 0.6;
        this.pitch = 0.18;
        this.distance = 3;
        this.target = [0, 0, 0];
        this.autoSpin = true;
        this.drag = null;
        this.lastTick = 0;
        this.rafId = 0;
        this.visible = false;

        try {
            this.scene = canvas.getContext('scene');
        } catch (_) {
            this.scene = null;
        }
        if (this.scene) {
            try { this.scene.setToneMap({ mode: 'linear' }); } catch (_) {}
        }
        this._bindInput();
    }

    get available() { return Boolean(this.scene); }

    /** Shows `cloud` (a SplatCloud); returns false when this host has no scene canvas. */
    show(cloud) {
        if (!this.scene || !cloud) return false;
        if (cloud === this.cloud && this.node) return true;
        this.clear();
        this.cloud = cloud;
        this.node = this.scene.createGaussianSplat({ cloud });
        this.bounds = splatBounds(cloud);
        this.frame();
        this.autoSpin = true;
        this._startTicking();
        return true;
    }

    clear() {
        if (this.node && this.scene) {
            try { this.scene.destroyNode(this.node); } catch (_) {}
        }
        this.node = null;
        this.cloud = null;
    }

    setVisible(on) {
        this.visible = Boolean(on);
        if (this.visible) this._startTicking();
        else this._stopTicking();
    }

    /** Puts the whole cloud in view from the default angle. */
    frame() {
        const b = this.bounds;
        this.target = b ? b.center.slice() : [0, 0, 0];
        const fovRad = (40 * Math.PI) / 180;
        this.distance = b ? (b.radius / Math.sin(fovRad / 2)) * 1.08 : 3;
        this.yaw = 0.6;
        this.pitch = 0.18;
        this._applyCamera();
    }

    /** Writes the cloud as a binary .ply; false when there is nothing to write. */
    savePly(filePath) {
        if (!this.node || typeof this.node.savePly !== 'function') return false;
        return this.node.savePly(filePath);
    }

    _applyCamera() {
        if (!this.scene) return;
        const cp = Math.cos(this.pitch);
        const eye = [
            this.target[0] + this.distance * cp * Math.sin(this.yaw),
            this.target[1] + this.distance * Math.sin(this.pitch),
            this.target[2] + this.distance * cp * Math.cos(this.yaw),
        ];
        const r = this.bounds ? this.bounds.radius : 1;
        this.scene.setCamera({
            fov: 40,
            eye,
            target: this.target,
            near: Math.max(0.001, r * 0.01),
            far: Math.max(100, r * 50),
        });
    }

    _startTicking() {
        if (this.rafId || !this.visible || typeof requestAnimationFrame !== 'function') return;
        this.lastTick = 0;
        const tick = (t) => {
            this.rafId = 0;
            if (!this.visible || !this.node) return;
            const dt = this.lastTick ? Math.min(0.1, (t - this.lastTick) / 1000) : 0;
            this.lastTick = t;
            if (this.autoSpin && !this.drag) {
                this.yaw += AUTO_SPIN_RAD_PER_SEC * dt;
                this._applyCamera();
            }
            this.rafId = requestAnimationFrame(tick);
        };
        this.rafId = requestAnimationFrame(tick);
    }

    _stopTicking() {
        if (this.rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
        this.rafId = 0;
    }

    _pan(dxPx, dyPx) {
        const h = Math.max(1, this.canvas.getBoundingClientRect().height);
        const worldPerPx = (2 * this.distance * Math.tan((20 * Math.PI) / 180)) / h;
        const right = [Math.cos(this.yaw), 0, -Math.sin(this.yaw)];
        const up = [
            -Math.sin(this.pitch) * Math.sin(this.yaw),
            Math.cos(this.pitch),
            -Math.sin(this.pitch) * Math.cos(this.yaw),
        ];
        for (let a = 0; a < 3; a++) {
            this.target[a] += (-dxPx * right[a] + dyPx * up[a]) * worldPerPx;
        }
    }

    _setAutoSpin(on) {
        const next = Boolean(on);
        if (this.autoSpin === next) return;
        this.autoSpin = next;
        if (this.callbacks && typeof this.callbacks.onAutoSpinChange === 'function') {
            this.callbacks.onAutoSpinChange(next);
        }
    }

    _bindInput() {
        const c = this.canvas;
        c.addEventListener('contextmenu', (e) => e.preventDefault());
        c.addEventListener('mousedown', (e) => {
            this._setAutoSpin(false);
            this.drag = {
                x: e.clientX,
                y: e.clientY,
                pan: e.button === 2 || e.shiftKey,
            };
        });
        this._onMouseMove = (e) => {
            if (!this.drag) return;
            const dx = e.clientX - this.drag.x;
            const dy = e.clientY - this.drag.y;
            this.drag.x = e.clientX;
            this.drag.y = e.clientY;
            if (this.drag.pan) {
                this._pan(dx, dy);
            } else {
                this.yaw -= dx * 0.008;
                this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + dy * 0.008));
            }
            this._applyCamera();
        };
        this._onMouseUp = () => { this.drag = null; };
        window.addEventListener('mousemove', this._onMouseMove);
        window.addEventListener('mouseup', this._onMouseUp);
        c.addEventListener('wheel', (e) => {
            e.preventDefault();
            this._setAutoSpin(false);
            const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
            const r = this.bounds ? this.bounds.radius : 1;
            this.distance = Math.max(r * 0.2, Math.min(r * 30, this.distance * factor));
            this._applyCamera();
        }, { passive: false });
        c.addEventListener('dblclick', () => {
            this.frame();
            this._setAutoSpin(true);
        });
    }

    destroy() {
        this._stopTicking();
        if (this._onMouseMove) window.removeEventListener('mousemove', this._onMouseMove);
        if (this._onMouseUp) window.removeEventListener('mouseup', this._onMouseUp);
        this.clear();
    }
}

module.exports = { SplatViewer };
