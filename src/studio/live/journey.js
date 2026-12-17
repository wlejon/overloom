// Overloom Studio — journeys: a path drawn across a pad that the puck travels over
// a set number of minutes, so a live step moves from one blend to the next on its
// own ("start ambient, build to techno over ten minutes"). The path is part of the
// pad's value ({x, y, journey: {path, minutes, loop}}) and is kept with the flow;
// where along it the puck is, and whether it is travelling, is not.
//
// A JourneyRunner moves the puck by editing the pad's value, as a drag does, at most
// every STEP_MS: each move retunes the stream, which takes seconds to reach the audio.

'use strict';

const SAMPLES = 64;
const STEP_MS = 4000;

function strokeLength(pts) {
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return d;
}

/** `n` points spaced evenly along a drawn stroke. */
function resamplePath(pts, n = SAMPLES) {
    if (pts.length < 2) return pts.map((p) => p.slice());
    const total = strokeLength(pts);
    const out = [pts[0].slice()];
    let seg = 1, segStart = 0;
    for (let k = 1; k < n - 1; k++) {
        const target = (k / (n - 1)) * total;
        while (seg < pts.length - 1) {
            const sl = Math.hypot(pts[seg][0] - pts[seg - 1][0], pts[seg][1] - pts[seg - 1][1]);
            if (segStart + sl >= target) break;
            segStart += sl;
            seg++;
        }
        const a = pts[seg - 1], b = pts[seg];
        const sl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const t = Math.max(0, Math.min(1, (target - segStart) / sl));
        out.push([round3(a[0] + (b[0] - a[0]) * t), round3(a[1] + (b[1] - a[1]) * t)]);
    }
    out.push(pts[pts.length - 1].slice());
    return out;
}

function round3(v) { return Math.round(v * 1000) / 1000; }

/** True when a stroke is long enough to be a journey rather than a click. */
function isJourneyStroke(pts) {
    return pts.length >= 3 && strokeLength(pts) > 0.12;
}

/** The point `f` (0..1) of the way along an evenly spaced path. */
function pointAt(path, f) {
    if (!path || !path.length) return [0.5, 0.5];
    const u = Math.max(0, Math.min(1, f)) * (path.length - 1);
    const i = Math.min(path.length - 2, Math.floor(u));
    const t = u - i;
    const a = path[i], b = path[i + 1] || a;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function formatClock(sec) {
    sec = Math.max(0, Math.round(sec));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/**
 * Draws a journey on a pad: the stretch travelled dim, the rest bright, a dot at
 * each quarter with the time it is reached, and an arrow at the end.
 * @param g 2D context; `toPx(x, y)` maps pad coordinates to the canvas; `f` how far along
 */
function drawJourney(g, journey, toPx, f = 0, drawing = false) {
    const path = journey && journey.path;
    if (!path || path.length < 2) return;
    const pts = path.map((p) => toPx(p[0], p[1]));
    const split = Math.max(0, Math.min(pts.length - 1, Math.round(f * (pts.length - 1))));
    const stroke = (from, to, style, width) => {
        if (to <= from) return;
        g.strokeStyle = style;
        g.lineWidth = width;
        g.lineJoin = 'round';
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(pts[from][0], pts[from][1]);
        for (let i = from + 1; i <= to; i++) g.lineTo(pts[i][0], pts[i][1]);
        g.stroke();
    };
    g.save();
    stroke(0, pts.length - 1, 'rgba(9, 11, 16, 0.75)', 7);
    stroke(0, split, 'rgba(255, 255, 255, 0.30)', 3);
    stroke(split, pts.length - 1, 'rgba(245, 158, 11, 0.9)', 3);
    if (!drawing) {
        const [sx, sy] = pts[0];
        g.strokeStyle = '#f59e0b';
        g.lineWidth = 2;
        g.beginPath(); g.arc(sx, sy, 6, 0, Math.PI * 2); g.stroke();
        g.font = '600 10px sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'bottom';
        for (const q of [0.25, 0.5, 0.75]) {
            const [qx, qy] = toPx(...pointAt(path, q));
            g.fillStyle = '#f59e0b';
            g.beginPath(); g.arc(qx, qy, 3, 0, Math.PI * 2); g.fill();
            const txt = formatClock(q * (journey.minutes || 3) * 60);
            g.lineWidth = 3;
            g.strokeStyle = 'rgba(7, 9, 13, 0.9)';
            g.strokeText(txt, Math.round(qx), Math.round(qy - 6));
            g.fillStyle = 'rgba(245, 158, 11, 0.95)';
            g.fillText(txt, Math.round(qx), Math.round(qy - 6));
        }
        const a = pts[pts.length - 2], b = pts[pts.length - 1];
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const s = 9;
        g.fillStyle = '#f59e0b';
        g.beginPath();
        g.moveTo(b[0] + Math.cos(ang) * s * 0.6, b[1] + Math.sin(ang) * s * 0.6);
        g.lineTo(b[0] + Math.cos(ang + 2.5) * s, b[1] + Math.sin(ang + 2.5) * s);
        g.lineTo(b[0] + Math.cos(ang - 2.5) * s, b[1] + Math.sin(ang - 2.5) * s);
        g.closePath();
        g.fill();
    }
    g.restore();
}

/**
 * Travels one pad's journey against the clock.
 * host: { value() -> the pad's value, move(value) -> edit it, alive() -> false once
 * the pad's workspace is no longer shown, now?() -> ms }
 */
class JourneyRunner {
    constructor(host) {
        this.host = host;
        this.f = 0;
        this.timer = 0;
        this.listeners = new Set();
    }

    get playing() { return Boolean(this.timer); }
    _now() { return this.host.now ? this.host.now() : Date.now(); }
    _journey() { const v = this.host.value(); return v && v.journey && Array.isArray(v.journey.path) && v.journey.path.length >= 2 ? v.journey : null; }

    /** Calls `fn()` whenever it moves or stops; returns a function that stops listening. */
    listen(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
    _changed() { for (const fn of [...this.listeners]) fn(); }

    start() {
        const j = this._journey();
        if (!j) return false;
        if (this.f >= 1) this.f = 0;
        this.startF = this.f;
        this.startedAt = this._now();
        this.lastMoveAt = -Infinity;
        if (this.timer) clearInterval(this.timer);
        this.timer = setInterval(() => this.tick(), 250);
        this.tick();
        return true;
    }

    stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = 0;
        this._changed();
    }

    /** Back to the start of the path (and stopped). */
    reset() { this.stop(); this.f = 0; this._changed(); }

    tick() {
        const j = this._journey();
        if (!j || (this.host.alive && !this.host.alive())) { this.stop(); return; }
        const dur = Math.max(10, (j.minutes || 3) * 60) * 1000;
        const now = this._now();
        let f = this.startF + (now - this.startedAt) / dur;
        if (f >= 1) {
            if (j.loop) { this.startF = 0; this.startedAt = now; f = 0; } else f = 1;
        }
        this.f = f;
        if (now - this.lastMoveAt >= STEP_MS || f >= 1) {
            this.lastMoveAt = now;
            const [x, y] = pointAt(j.path, f);
            this.host.move(Object.assign({}, this.host.value(), { x: round3(x), y: round3(y) }));
        }
        this._changed();
        if (f >= 1 && !j.loop) this.stop();
    }

    /** Seconds left on this pass. */
    remaining() {
        const j = this._journey();
        return j ? (1 - this.f) * (j.minutes || 3) * 60 : 0;
    }
}

module.exports = { resamplePath, isJourneyStroke, pointAt, formatClock, drawJourney, JourneyRunner, STEP_MS };
