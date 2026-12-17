// Overloom Blueprints — the page side of YuE2's stream steps (Songs, Endless Music): the
// engine (the blueprint's start(), fabric/sessions.js) makes the music on the machine with
// the model, a little ahead; this side plays it in real time as the step's sound (a live
// stereo value each tick, for Speakers, effects, a mix, Keep), tells the engine how far it
// has played, passes on the flow's edits, and turns the events wired in (a Skip button's
// presses) into the engine's actions.

'use strict';

const { createMediaValue } = require('../../ir/types.js');

const RING_SECONDS = 20;

/** Stereo sound by absolute sample index: the engine writes ahead (and over, on a skip). */
class SampleRing {
    constructor(rate, channels = 2) {
        this.rate = rate;
        this.cap = Math.round(RING_SECONDS * rate);
        this.ch = [];
        for (let c = 0; c < channels; c++) this.ch.push(new Float32Array(this.cap));
        this.end = 0; // one past the last sample written
    }

    write(sample0, channels) {
        const n = channels[0].length;
        for (let c = 0; c < this.ch.length; c++) {
            const src = channels[Math.min(c, channels.length - 1)];
            const dst = this.ch[c];
            for (let i = 0; i < n; i++) dst[(sample0 + i) % this.cap] = src[i];
        }
        this.end = Math.max(this.end, sample0 + n);
    }

    read(at, n) {
        return this.ch.map((src) => {
            const out = new Float32Array(n);
            for (let i = 0; i < n; i++) out[i] = src[(at + i) % this.cap];
            return out;
        });
    }
}

/** A live stereo sound value: channels, and samples as their mix (for mono steps); tag names what plays. */
function stereoValue(channels, sampleRate, tag = '') {
    const [l, r] = channels;
    const mono = new Float32Array(l.length);
    for (let i = 0; i < l.length; i++) mono[i] = r ? 0.5 * (l[i] + r[i]) : l[i];
    return createMediaValue('audio', { samples: mono, channels, sampleRate, live: true, tag },
        { sampleRate, channels: channels.length, durationSec: l.length / sampleRate });
}

// Which of a step's inputs are events and what the engine does on each.
function eventPorts(bp) {
    return (bp.inputs || []).filter((p) => p.modality === 'event' && p.action).map((p) => ({ port: p.name, action: p.action }));
}

/**
 * Opens the stream side of a YuE2 step. opts:
 *   rate                 the engine's sample rate
 *   outputs(state, link) more outputs from the engine's state (the song on air, its name);
 *                        called each tick, returns {} or the ports to update
 *   status(state)        { lines: [{ text, kind }], note } for the step's status widget
 *   name(state)          what plays now (the sound's tag, which Keep names a take by)
 */
async function openEngineStream(ctx, bp, { rate = 48000, outputs = null, status = null, name = null } = {}) {
    const link = await ctx.session();
    const ring = new SampleRing(rate);
    const events = eventPorts(bp);
    const seen = {};
    for (const e of events) seen[e.port] = 0;
    let at = 0;      // samples handed out (the playhead the engine paces to)
    let last = 0;    // the clock at the last tick
    let toldAt = -1, toldWhen = 0;
    let state = null;
    let progress = '';
    let problem = '';
    // Edits: the step's own settings and the cached values wired in, sent once they settle
    // (typing waits for a pause, so a half-typed style is never made).
    let paramsSig = JSON.stringify(ctx.params || {});
    let cachedIn = null, editAt = 0, editWait = 0;
    const cachedOf = (inputs) => Object.keys(inputs).filter((k) => !events.some((e) => e.port === k)).map((k) => inputs[k]);
    const sameList = (a, b) => a && b && a.length === b.length && a.every((v, i) => v === b[i]);

    return {
        tick({ inputs, params, now }) {
            if (link.ended !== null) throw new Error(link.ended || `${bp.title} stopped.`);
            for (const chunk of link.chunks.splice(0)) ring.write(chunk.sample0 || 0, chunk.channels);
            if (link.state) { state = link.state; link.state = null; }
            for (const e of link.events.splice(0)) {
                if (e.kind === 'progress') progress = e.text || '';
                if (e.kind === 'error') problem = e.text || 'The music model reported a problem.';
            }

            const sig = JSON.stringify(params || {});
            const cached = cachedOf(inputs);
            if (sig !== paramsSig || (cachedIn && !sameList(cached, cachedIn))) {
                const before = JSON.parse(paramsSig);
                const textMoved = Object.keys(params || {}).some((k) => typeof params[k] === 'string' && params[k] !== before[k] && k !== 'model' && k !== 'voice');
                editAt = now;
                editWait = textMoved ? 1200 : 200;
                paramsSig = sig;
            }
            cachedIn = cached;
            if (editAt && now - editAt >= editWait) { editAt = 0; link.update(); }

            for (const e of events) {
                const v = inputs[e.port];
                const count = v && v.payload ? Number(v.payload.count) || 0 : 0;
                if (count > seen[e.port]) { seen[e.port] = count; link.act(e.action, {}).catch((err) => { problem = err.message || String(err); }); }
            }

            const more = outputs ? outputs(state, link) : null;
            if (!last) { last = now; return more && Object.keys(more).length ? more : null; }
            const want = Math.round((now - last) * rate / 1000);
            last = now;
            // Nothing made yet that far: wait (the clock does not run ahead of the music).
            const n = Math.min(want, ring.end - at);
            const out = Object.assign({}, more || {});
            if (n > 0) {
                out.music = stereoValue(ring.read(at, n), rate, name ? name(state) : '');
                at += n;
            }
            if (at !== toldAt && now - toldWhen >= 100) { toldAt = at; toldWhen = now; link.playhead(at); }
            return Object.keys(out).length ? out : null;
        },
        /** What the step's status widget shows. */
        status() {
            const s = status ? status(state) : { lines: [] };
            if (!state) s.note = progress || 'Starting…';
            if (problem) s.note = problem;
            s.playedSeconds = at / rate;
            s.aheadSeconds = Math.max(0, (ring.end - at) / rate);
            return s;
        },
        close() { return link.close(); },
    };
}

module.exports = { openEngineStream, stereoValue, SampleRing };
