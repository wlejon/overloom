// Overloom Studio — plays a live step's audio stream as it arrives: an
// append-only ring stream on the audio engine (AudioContext.createStream),
// fed planar chunks contiguous from sample 0, and how much of it has played
// (the playhead the step paces itself by).

'use strict';

// Linear resampling, for an engine that does not run at the stream's rate.
function resample(src, from, to) {
    if (from === to) return src;
    const n = Math.max(1, Math.round(src.length * to / from));
    const out = new Float32Array(n);
    const step = from / to;
    for (let i = 0; i < n; i++) {
        const x = i * step, i0 = Math.floor(x), f = x - i0;
        const a = src[Math.min(i0, src.length - 1)], b = src[Math.min(i0 + 1, src.length - 1)];
        out[i] = a + f * (b - a);
    }
    return out;
}

class StreamPlayer {
    constructor({ ringSeconds = 4 } = {}) {
        this.ringSeconds = ringSeconds;
        this.ctx = null;
        this.pb = -1;
        this.queue = [];        // interleaved blocks not yet in the ring
        this.pushed = 0;        // stream samples received (at the stream's rate)
        this.rate = 48000;
        this.volume = 0.9;
        this.level = 0;         // RMS of the newest chunk, for a meter
        this.underrunAtStart = 0;
        this.keepSeconds = 120;
        this.history = [];      // the chunks received, planar at the stream's rate, oldest first
    }

    /**
     * The last `seconds` heard (up to the playhead, not what waits in the ring),
     * as planar channels at the stream's rate; null before anything has played.
     */
    recent(seconds) {
        const end = this.playhead();
        const start = Math.max(0, end - Math.round(seconds * this.rate));
        if (end <= start || !this.history.length) return null;
        const nCh = this.history[0].channels.length;
        const out = Array.from({ length: nCh }, () => new Float32Array(end - start));
        for (const c of this.history) {
            const a = Math.max(start, c.sample0), b = Math.min(end, c.sample0 + c.channels[0].length);
            if (b <= a) continue;
            for (let ch = 0; ch < nCh; ch++) out[ch].set(c.channels[ch].subarray(a - c.sample0, b - c.sample0), a - start);
        }
        return { channels: out, sampleRate: this.rate, startSec: start / this.rate };
    }

    _context() {
        if (this.ctx) return this.ctx;
        const AudioCtx = typeof globalThis !== 'undefined' ? globalThis.AudioContext : null;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
        return this.ctx;
    }

    /** chunk: { channels: Float32Array[], sampleRate, sample0 } */
    push(chunk) {
        const ctx = this._context();
        const chans = chunk.channels;
        if (!ctx || !chans || !chans.length) return;
        this.rate = chunk.sampleRate || this.rate;
        this.history.push({ sample0: chunk.sample0 || 0, channels: chans });
        const keepFrom = (chunk.sample0 || 0) - this.keepSeconds * this.rate;
        while (this.history.length && this.history[0].sample0 + this.history[0].channels[0].length < keepFrom) this.history.shift();
        const er = ctx.sampleRate || this.rate;
        const L = resample(chans[0], this.rate, er);
        const R = chans.length > 1 ? resample(chans[1], this.rate, er) : L;
        const inter = new Float32Array(L.length * 2);
        let e = 0;
        for (let i = 0; i < L.length; i++) {
            inter[2 * i] = L[i];
            inter[2 * i + 1] = R[i];
            e += L[i] * L[i] + R[i] * R[i];
        }
        this.level = Math.sqrt(e / Math.max(1, 2 * L.length));
        this.queue.push(inter);
        this.pushed = (chunk.sample0 || 0) + chans[0].length;
        if (this.pb < 0) {
            this.pb = ctx.createStream(2, Math.round(this.ringSeconds * er));
            if (this.pb >= 0 && typeof ctx.setPlaybackGain === 'function') ctx.setPlaybackGain(this.pb, this.volume, 0);
        }
        this._drain();
    }

    _drain() {
        if (this.pb < 0) return;
        while (this.queue.length) {
            const head = this.queue[0];
            const wrote = this.ctx.pushStreamSamples(this.pb, head);
            if (wrote * 2 >= head.length) { this.queue.shift(); continue; }
            if (wrote > 0) this.queue[0] = head.subarray(wrote * 2);
            break;
        }
    }

    _stats() {
        if (this.pb < 0 || !this.ctx) return null;
        try { return this.ctx.getStreamStats(this.pb); } catch (_) { return null; }
    }

    /** Moves queued audio into the ring; returns the playhead in stream samples. */
    tick() {
        this._drain();
        return this.playhead();
    }

    playhead() {
        const s = this._stats();
        if (!s) return this.playedAtStop || 0;
        const er = this.ctx.sampleRate || this.rate;
        return Math.min(this.pushed, Math.round(s.playedFrames * this.rate / er));
    }

    /** Seconds received but not yet heard, and seconds of silence from a starved ring. */
    buffering() {
        const s = this._stats();
        const er = this.ctx ? (this.ctx.sampleRate || this.rate) : this.rate;
        const queued = this.queue.reduce((a, b) => a + b.length / 2, 0);
        return {
            aheadSec: ((s ? s.bufferedFrames : 0) + queued) / er,
            underrunSec: s ? s.underrunFrames / er : 0,
        };
    }

    setVolume(v) {
        this.volume = Math.max(0, Math.min(1, Number(v) || 0));
        if (this.pb >= 0 && typeof this.ctx.setPlaybackGain === 'function') this.ctx.setPlaybackGain(this.pb, this.volume, 0.03);
    }

    /** Stops playing; what was heard stays (recent()) until reset(). */
    stop() {
        if (this.pb >= 0) {
            this.playedAtStop = this.playhead();
            try { this.ctx.closeStream(this.pb); } catch (_) {}
        }
        this.pb = -1;
        this.queue = [];
        this.pushed = 0;
        this.level = 0;
    }

    /** Stops and forgets: a new stream starts from sample 0. */
    reset() {
        this.stop();
        this.history = [];
        this.playedAtStop = 0;
    }
}

module.exports = { StreamPlayer, resample };
