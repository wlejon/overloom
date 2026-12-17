// Overloom Studio — the corner pad: four things on the corners of a square and
// a puck whose position is their blend (models/blueprints/vectors.js vector.pad,
// whose weights it draws, so what it shows is what the step computes).
// Drag or click to move the puck; each corner's share is drawn as a glow and a
// percentage. Shift-drag (or a drag in drawing mode) draws a journey for the puck
// to travel (live/journey.js). The same widget serves the inspector (small) and
// the Stage (large).

'use strict';

const { padWeights } = require('../../models/blueprints/vectors.js');
const { resamplePath, isJourneyStroke, drawJourney } = require('../live/journey.js');

const CORNER_HUES = [200, 330, 140, 40];

class PadWidget {
    /**
     * @param {HTMLElement} host
     * @param {{ value: {x,y}, corners: (string|null)[], onChange(value, final), large?: boolean }} opts
     *   corners: each corner's label, or null when nothing is wired to it
     */
    constructor(host, opts) {
        this.host = host;
        this.opts = opts;
        this.value = Object.assign({ x: 0.5, y: 0.5 }, opts.value || {});
        this.canvas = document.createElement('canvas');
        this.canvas.className = `pad-widget${opts.large ? ' large' : ''}`;
        host.appendChild(this.canvas);
        let dragging = false;
        this.stroke = null; // a journey being drawn: [[x, y], …]
        const at = (e) => {
            const r = this.canvas.getBoundingClientRect();
            const m = this._margin();
            const s = Math.max(1, r.width - 2 * m);
            return {
                x: Math.round(Math.max(0, Math.min(1, (e.clientX - r.left - m) / s)) * 1000) / 1000,
                y: Math.round(Math.max(0, Math.min(1, (e.clientY - r.top - m) / Math.max(1, r.height - 2 * m))) * 1000) / 1000,
            };
        };
        this.canvas.addEventListener('mousedown', (e) => {
            if (opts.onJourney && (this.drawing || e.shiftKey)) {
                const p = at(e);
                this.stroke = [[p.x, p.y]];
                this.draw();
                return;
            }
            dragging = true;
            this._set(at(e), false);
        });
        this.canvas.addEventListener('mousemove', (e) => {
            if (this.stroke) { const p = at(e); this.stroke.push([p.x, p.y]); this.draw(); return; }
            if (dragging) this._set(at(e), false);
        });
        const end = (e) => {
            if (this.stroke) {
                const pts = this.stroke;
                this.stroke = null;
                this.setDrawing(false);
                if (isJourneyStroke(pts)) opts.onJourney(resamplePath(pts));
                this.draw();
                return;
            }
            if (dragging) { dragging = false; this._set(at(e), true); }
        };
        this.canvas.addEventListener('mouseup', end);
        this.canvas.addEventListener('mouseleave', end);
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.draw()).observe(this.canvas);
        this.draw();
    }

    _margin() { return this.opts.large ? 28 : 18; }

    _set(v, final) {
        this.value = Object.assign({}, this.value, v); // a journey on the value stays
        this.draw();
        if (this.opts.onChange) this.opts.onChange(Object.assign({}, this.value), final);
    }

    setValue(v) { this.value = Object.assign({ x: 0.5, y: 0.5 }, v || {}); this.draw(); }

    /** In drawing mode the next drag draws a journey instead of moving the puck. */
    setDrawing(on) {
        this.drawing = Boolean(on);
        this.canvas.classList.toggle('drawing', this.drawing);
        if (this.opts.onDrawing) this.opts.onDrawing(this.drawing);
    }

    draw() {
        const cv = this.canvas;
        const w = Math.max(120, cv.clientWidth || 240);
        const h = Math.max(120, cv.clientHeight || w);
        if (cv.width !== w) cv.width = w;
        if (cv.height !== h) cv.height = h;
        const g = cv.getContext('2d');
        const m = this._margin();
        const sw = w - 2 * m, sh = h - 2 * m;
        const corners = this.opts.corners || [];
        const wired = [0, 1, 2, 3].map((i) => Boolean(corners[i]));
        const weights = wired.some(Boolean) ? padWeights(this.value, wired) : [0, 0, 0, 0];
        const pos = [[m, m], [m + sw, m], [m, m + sh], [m + sw, m + sh]];

        g.clearRect(0, 0, w, h);
        g.fillStyle = '#0e1016';
        g.fillRect(0, 0, w, h);
        g.fillStyle = '#151821';
        g.fillRect(m, m, sw, sh);
        // Each corner's glow is its share.
        for (let i = 0; i < 4; i++) {
            if (!wired[i] || weights[i] < 0.01) continue;
            const [cx, cy] = pos[i];
            const rad = Math.max(sw, sh) * (0.35 + 0.65 * weights[i]);
            const grad = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
            grad.addColorStop(0, `hsla(${CORNER_HUES[i]}, 70%, 55%, ${0.15 + 0.45 * weights[i]})`);
            grad.addColorStop(1, `hsla(${CORNER_HUES[i]}, 70%, 55%, 0)`);
            g.fillStyle = grad;
            g.fillRect(m, m, sw, sh);
        }
        g.strokeStyle = '#2a2f3d';
        g.lineWidth = 1;
        g.strokeRect(m + 0.5, m + 0.5, sw - 1, sh - 1);
        for (let k = 1; k < 4; k++) {
            g.beginPath();
            g.moveTo(m + sw * k / 4, m); g.lineTo(m + sw * k / 4, m + sh);
            g.moveTo(m, m + sh * k / 4); g.lineTo(m + sw, m + sh * k / 4);
            g.strokeStyle = 'rgba(255,255,255,0.04)';
            g.stroke();
        }
        // Corner names and shares.
        const font = this.opts.large ? 14 : 11;
        for (let i = 0; i < 4; i++) {
            const [cx, cy] = pos[i];
            const right = i % 2 === 1, bottom = i >= 2;
            g.fillStyle = wired[i] ? `hsl(${CORNER_HUES[i]}, 70%, 60%)` : '#3a4050';
            g.beginPath();
            g.arc(cx, cy, this.opts.large ? 6 : 4, 0, Math.PI * 2);
            g.fill();
            const name = wired[i] ? corners[i] : 'not wired';
            const share = wired[i] ? ` ${Math.round(weights[i] * 100)}%` : '';
            g.font = `600 ${font}px sans-serif`;
            g.textAlign = right ? 'right' : 'left';
            g.textBaseline = bottom ? 'bottom' : 'top';
            const tx = cx + (right ? -10 : 10), ty = cy + (bottom ? -8 : 8);
            const maxW = sw / 2 - 14;
            let label = name;
            while (label.length > 3 && g.measureText(label + share).width > maxW) label = label.slice(0, -2);
            if (label !== name) label = `${label.trimEnd()}…`;
            // Right-hand corners end at tx: the share last, the name before it.
            const shareW = share ? g.measureText(share).width : 0;
            g.fillStyle = wired[i] ? '#e6e9f0' : '#5a6070';
            g.fillText(label, right ? tx - shareW : tx, ty);
            if (share) {
                g.fillStyle = `hsl(${CORNER_HUES[i]}, 70%, 65%)`;
                g.fillText(share, right ? tx : tx + g.measureText(label).width, ty);
            }
        }
        // The journey (kept, or being drawn).
        const toPx = (x, y) => [m + x * sw, m + y * sh];
        if (this.stroke) drawJourney(g, { path: this.stroke }, toPx, 0, true);
        else if (this.value.journey) drawJourney(g, this.value.journey, toPx, this.opts.progress ? this.opts.progress() : 0);
        // The puck.
        const px = m + this.value.x * sw, py = m + this.value.y * sh;
        g.strokeStyle = 'rgba(255,255,255,0.25)';
        g.beginPath();
        g.moveTo(px, m); g.lineTo(px, m + sh);
        g.moveTo(m, py); g.lineTo(m + sw, py);
        g.stroke();
        g.fillStyle = '#ffffff';
        g.beginPath();
        g.arc(px, py, this.opts.large ? 9 : 6, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = '#f59e0b';
        g.lineWidth = 2;
        g.stroke();
    }
}

module.exports = { PadWidget };
