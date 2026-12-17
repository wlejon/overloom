// Overloom Studio — Real Web Audio Playback Engine (broaudio AudioContext).
// Plays synthesized Float32 PCM Audio outputs directly on the main thread.

'use strict';

class StudioAudioPlayer {
    constructor() {
        this.ctx = null;
        this.source = null;
        this.playing = false;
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

    stop() {
        if (this.source) {
            try { this.source.stop(); } catch (_) {}
            this.source = null;
        }
        this.playing = false;
    }

    play(samples, sampleRate = 22050, onEnded = null) {
        this.stop();
        if (!samples || samples.length === 0) return false;
        const ctx = this._ensureContext();
        if (!ctx) return false;
        try {
            if (ctx.state === 'suspended' && typeof ctx.resume === 'function') ctx.resume();
            const buf = ctx.createBuffer(1, samples.length, sampleRate);
            const ch = buf.getChannelData(0);
            ch.set(samples);
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(ctx.destination);
            src.onended = () => {
                if (this.source === src) {
                    this.source = null;
                    this.playing = false;
                    if (typeof onEnded === 'function') onEnded();
                }
            };
            this.source = src;
            this.playing = true;
            src.start();
            return true;
        } catch (_) {
            this.playing = false;
            return false;
        }
    }
}

module.exports = { StudioAudioPlayer };
