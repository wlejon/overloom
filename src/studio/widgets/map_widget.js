// Overloom Studio — the map: named landmarks on a plane (a Style Atlas, placed by
// the model's own geometry) and up to four spots among them whose blend is the
// value (models/blueprints/vectors.js vector.map, whose weights it draws).
//   drag a spot to move it · click empty ground to add one · double-click a spot to remove it
// Landmarks glow by their share; labels that would collide with a nearer one are left out.

'use strict';

const { mapWeights, mapReach } = require('../../models/blueprints/vectors.js');

const SPOT_HUES = [38, 200, 330, 140];

class MapWidget {
    /**
     * @param {HTMLElement} host
     * @param {{ value: {x,y}[], max?: number, onChange(value), large?: boolean }} opts
     *   setLandmarks({ names, xy }) once they are known (until then it says so)
     */
    constructor(host, opts) {
        this.host = host;
        this.opts = opts;
        this.spots = (Array.isArray(opts.value) ? opts.value : []).map((s) => ({ x: s.x, y: s.y }));
        this.landmarks = null;
        this.status = 'Placing the styles…';
        this.canvas = document.createElement('canvas');
        this.canvas.className = `map-widget${opts.large ? ' large' : ''}`;
        host.appendChild(this.canvas);
        let drag = -1;
        const at = (e) => {
            const r = this.canvas.getBoundingClientRect();
            return {
                x: Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))) * 1000) / 1000,
                y: Math.round(Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height))) * 1000) / 1000,
            };
        };
        const hit = (p) => {
            const r = this.canvas.getBoundingClientRect();
            const near = 14 / Math.max(1, r.width);
            return this.spots.findIndex((s) => Math.hypot(s.x - p.x, s.y - p.y) < near);
        };
        this.canvas.addEventListener('mousedown', (e) => {
            const p = at(e);
            drag = hit(p);
            if (drag < 0 && this.spots.length < (opts.max || 4)) {
                this.spots.push(p);
                drag = this.spots.length - 1;
                this._changed();
            }
        });
        this.canvas.addEventListener('mousemove', (e) => {
            if (drag < 0) return;
            this.spots[drag] = at(e);
            this._changed();
        });
        const end = () => { drag = -1; };
        this.canvas.addEventListener('mouseup', end);
        this.canvas.addEventListener('mouseleave', end);
        this.canvas.addEventListener('dblclick', (e) => {
            const i = hit(at(e));
            if (i >= 0 && this.spots.length > 1) { this.spots.splice(i, 1); this._changed(); }
        });
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.draw()).observe(this.canvas);
        this.draw();
    }

    setLandmarks(lm) { this.landmarks = Object.assign({ reach: mapReach(lm.xy) }, lm); this.draw(); }
    setStatus(text) { this.status = text; this.draw(); }

    _changed() {
        this.draw();
        if (this.opts.onChange) this.opts.onChange(this.spots.map((s) => ({ x: s.x, y: s.y })));
    }

    draw() {
        const cv = this.canvas;
        const w = Math.max(160, cv.clientWidth || 420), h = Math.max(160, cv.clientHeight || w);
        if (cv.width !== w) cv.width = w;
        if (cv.height !== h) cv.height = h;
        const g = cv.getContext('2d');
        g.fillStyle = '#0e1016';
        g.fillRect(0, 0, w, h);
        const lm = this.landmarks;
        if (!lm) {
            g.fillStyle = '#8a93a6';
            g.font = '13px sans-serif';
            g.textAlign = 'center';
            g.fillText(this.status, w / 2, h / 2);
            this._drawSpots(g, w, h);
            return;
        }
        const weights = mapWeights(lm.xy, this.spots, lm.reach);
        // Reach of each spot: the glow fades out where its pull does (about 2.5 reaches).
        for (let i = 0; i < this.spots.length; i++) {
            const s = this.spots[i];
            const grad = g.createRadialGradient(s.x * w, s.y * h, 0, s.x * w, s.y * h, 2.5 * lm.reach * w);
            grad.addColorStop(0, `hsla(${SPOT_HUES[i]}, 80%, 55%, 0.22)`);
            grad.addColorStop(1, `hsla(${SPOT_HUES[i]}, 80%, 55%, 0)`);
            g.fillStyle = grad;
            g.fillRect(0, 0, w, h);
        }
        // Landmarks: biggest share drawn last; labels kept clear of each other.
        const order = lm.xy.map((_, i) => i).sort((a, b) => weights[a] - weights[b]);
        const font = this.opts.large ? 12 : 10;
        g.font = `${font}px sans-serif`;
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        // A label sits right of its dot, or left of it where it would run off the edge.
        const labelled = new Map(); // index -> left?
        const boxes = [];
        for (const i of order.slice().reverse()) {
            const [x, y] = lm.xy[i];
            const tw = g.measureText(`${lm.names[i]} 00%`).width;
            const left = x * w + 7 + tw > w - 4;
            const px = left ? x * w - 7 - tw : x * w + 6, py = y * h;
            const box = [px, py - font / 2 - 1, px + tw, py + font / 2 + 1];
            if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
            boxes.push(box);
            labelled.set(i, left);
        }
        for (const i of order) {
            const [x, y] = lm.xy[i];
            const share = weights[i];
            g.fillStyle = share > 0.02 ? `rgba(245, 158, 11, ${0.5 + 0.5 * Math.min(1, share * 3)})` : '#4b5263';
            g.beginPath();
            g.arc(x * w, y * h, 2.5 + 6 * Math.min(1, share * 2), 0, Math.PI * 2);
            g.fill();
            if (!labelled.has(i)) continue;
            g.fillStyle = share > 0.05 ? '#f3f4f6' : '#8a93a6';
            const pct = share >= 0.05 ? ` ${Math.round(share * 100)}%` : '';
            const left = labelled.get(i);
            g.textAlign = left ? 'right' : 'left';
            g.fillText(lm.names[i] + pct, left ? x * w - 7 : x * w + 7, y * h);
        }
        this._drawSpots(g, w, h);
    }

    _drawSpots(g, w, h) {
        for (let i = 0; i < this.spots.length; i++) {
            const s = this.spots[i];
            g.fillStyle = '#ffffff';
            g.beginPath();
            g.arc(s.x * w, s.y * h, this.opts.large ? 8 : 6, 0, Math.PI * 2);
            g.fill();
            g.strokeStyle = `hsl(${SPOT_HUES[i]}, 85%, 55%)`;
            g.lineWidth = 3;
            g.stroke();
        }
    }
}

module.exports = { MapWidget };
