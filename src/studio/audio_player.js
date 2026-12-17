// Overloom Studio — plays Float32 PCM outputs on the main thread through AudioContext,
// from any position, and reports where playback is.

'use strict';

class StudioAudioPlayer {
    constructor() {
        this.ctx = null;
        this.source = null;
        this.playing = false;
        this.startedAt = 0;   // ctx.currentTime when playback (re)started
        this.offsetSec = 0;   // where in the clip that start was
        this.durationSec = 0;
    }

    _ensureContext() {
        if (this.ctx) return this.ctx;
        const AudioCtx = (typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext)) || null;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
        return this.ctx;
    }

    isPlaying() {
        return this.playing;
    }

    /** Seconds into the clip: live while playing, the paused position otherwise. */
    positionSec() {
        if (!this.playing || !this.ctx) return this.offsetSec;
        return Math.min(this.durationSec, this.offsetSec + (this.ctx.currentTime - this.startedAt));
    }

    stop() {
        if (this.source) {
            const src = this.source;
            this.source = null;
            try { src.stop(); } catch (_) {}
        }
        if (this.playing) this.offsetSec = this.positionSec();
        this.playing = false;
    }

    /** Plays `samples` from `offsetSec`; `onEnded` fires when the clip reaches its end. */
    play(samples, sampleRate = 22050, onEnded = null, offsetSec = 0, right = null) {
        this.stop();
        if (!samples || samples.length === 0) return false;
        const ctx = this._ensureContext();
        if (!ctx) return false;
        this.durationSec = samples.length / sampleRate;
        const startSample = Math.max(0, Math.min(samples.length - 1, Math.floor(offsetSec * sampleRate)));
        const part = samples.subarray(startSample);
        try {
            if (ctx.state === 'suspended' && typeof ctx.resume === 'function') ctx.resume();
            // `right`: a second channel (a kept music clip is stereo); speech is mono.
            const buf = ctx.createBuffer(right ? 2 : 1, part.length, sampleRate);
            buf.getChannelData(0).set(part);
            if (right) buf.getChannelData(1).set(right.subarray(startSample, startSample + part.length));
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            src.onended = () => {
                if (this.source !== src) return;
                this.source = null;
                this.playing = false;
                this.offsetSec = 0;
                if (typeof onEnded === 'function') onEnded();
            };
            this.source = src;
            this.playing = true;
            this.offsetSec = startSample / sampleRate;
            this.startedAt = ctx.currentTime;
            src.start();
            return true;
        } catch (_) {
            this.playing = false;
            return false;
        }
    }

    /** Forgets the paused position (a new clip was loaded). */
    reset() {
        this.stop();
        this.offsetSec = 0;
        this.durationSec = 0;
    }
}

module.exports = { StudioAudioPlayer };
