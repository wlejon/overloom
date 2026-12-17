// Overloom Blueprints — live sound: the microphone and what the machine plays (all of it,
// or one app's) as streams, an effect that works on each chunk, and the speakers.
// Stream steps (fabric/streams.js): they run in the page, once a frame, while the flow
// streams. A tick's sound is { samples: Float32Array (mono), sampleRate } as an audio value.

'use strict';

const { createMediaValue } = require('../../ir/types.js');

const RATE = 48000;

function audioValue(samples, sampleRate) {
    return createMediaValue('audio', { samples, sampleRate, live: true }, { sampleRate, channels: 1, durationSec: samples.length / sampleRate });
}

/** Chunks arriving between ticks, joined into one tick's sound. */
class ChunkQueue {
    constructor() { this.parts = []; this.n = 0; }
    push(samples) { if (samples && samples.length) { this.parts.push(samples); this.n += samples.length; } }
    take() {
        if (!this.n) return null;
        const out = new Float32Array(this.n);
        let at = 0;
        for (const p of this.parts) { out.set(p, at); at += p.length; }
        this.parts = [];
        this.n = 0;
        return out;
    }
}

function capture(api, startOpts, rateOf) {
    const q = new ChunkQueue();
    api.start(Object.assign({ samples: true, onChunk: (c) => q.push(c.samples) }, startOpts));
    return {
        tick() {
            // The engine drains captures once a frame; draining here too keeps a tick's
            // sound from waiting for the next frame (bro.mic.drain drains bro.loopback too).
            if (bro.mic && bro.mic.drain) bro.mic.drain();
            const s = q.take();
            return s ? { audio: audioValue(s, rateOf()) } : null;
        },
        close() { api.stop(); },
    };
}

const MIC_BLUEPRINT = {
    id: 'live.mic',
    version: '1',
    title: 'Microphone',
    category: 'Live',
    kind: 'stream',
    modality: 'audio',
    description: 'The microphone, live.',
    inputs: [],
    outputs: [{ name: 'audio', label: 'Sound', modality: 'audio', stream: true }],
    params: [],
    open() {
        if (typeof bro === 'undefined' || !bro.mic) throw new Error('This machine has no microphone capture.');
        return capture(bro.mic, { chunkFrames: 480, targetRate: RATE }, () => RATE);
    },
};

/** The apps playing sound now, for the Computer Audio step's picker. */
function playingApps() {
    try { return typeof bro !== 'undefined' && bro.loopback ? bro.loopback.apps() : []; } catch (_) { return []; }
}

const COMPUTER_AUDIO_BLUEPRINT = {
    id: 'live.computer_audio',
    version: '1',
    title: 'Computer Audio',
    category: 'Live',
    kind: 'stream',
    modality: 'audio',
    description: 'What the computer is playing: all of it, one app, or everything but one app.',
    inputs: [],
    outputs: [{ name: 'audio', label: 'Sound', modality: 'audio', stream: true }],
    params: [
        {
            key: 'app', label: 'From', type: 'select', default: 'everything',
            options: ['everything'],
            liveOptions: () => ['everything'].concat(Array.from(new Set(playingApps().map((a) => a.name)))),
            hint: 'Everything the computer plays, or the app named (the apps playing sound now).',
        },
        { key: 'exclude', label: 'Everything but that app', type: 'boolean', default: false },
    ],
    open({ params }) {
        if (typeof bro === 'undefined' || !bro.loopback || !bro.loopback.supported()) {
            throw new Error('This machine cannot capture what it plays.');
        }
        const app = String(params.app || 'everything');
        let source = 'system';
        if (app !== 'everything') {
            const hit = playingApps().find((a) => a.name === app);
            if (!hit) throw new Error(`${app} is not playing sound now.`);
            source = { pid: hit.pid, exclude: Boolean(params.exclude) };
        }
        return capture(bro.loopback, { source, chunkFrames: 480 }, () => bro.loopback.rate() || RATE);
    },
};

// One pole low-pass, an echo and a gain, on each tick's sound; state carries over ticks.
const AUDIO_FX_LIVE_BLUEPRINT = {
    id: 'live.audio_effect',
    version: '1',
    title: 'Live Sound Effect',
    category: 'Live',
    kind: 'stream',
    modality: 'audio',
    description: 'Gain, tone (a low-pass) and an echo on live sound.',
    inputs: [{ name: 'audio', label: 'Sound', modality: 'audio' }],
    outputs: [{ name: 'audio', label: 'Sound', modality: 'audio', stream: true }],
    params: [
        { key: 'gain', label: 'Gain', type: 'range', min: 0, max: 4, step: 0.05, default: 1 },
        { key: 'tone', label: 'Tone', type: 'range', min: 0, max: 1, step: 0.01, default: 1, hint: 'Lower is darker (a low-pass).' },
        { key: 'echo', label: 'Echo', type: 'range', min: 0, max: 0.9, step: 0.01, default: 0 },
        { key: 'echoTime', label: 'Echo time', type: 'range', min: 0.05, max: 1.5, step: 0.01, default: 0.35 },
    ],
    open() {
        let lp = 0;
        let line = null, pos = 0;
        return {
            tick({ inputs, params, changed }) {
                const a = inputs.audio;
                if (!changed || !a || !a.payload || !a.payload.samples) return null;
                const sr = a.payload.sampleRate || RATE;
                if (!line || line.length !== Math.round(1.6 * sr)) { line = new Float32Array(Math.round(1.6 * sr)); pos = 0; }
                const src = a.payload.samples;
                const out = new Float32Array(src.length);
                const gain = Number(params.gain ?? 1);
                // tone 1: open; 0: about 200 Hz.
                const fc = 200 * Math.pow(100, Number(params.tone ?? 1));
                const k = 1 - Math.exp(-2 * Math.PI * Math.min(fc, sr / 2) / sr);
                const fb = Number(params.echo || 0);
                const d = Math.max(1, Math.min(line.length - 1, Math.round(Number(params.echoTime || 0.35) * sr)));
                for (let i = 0; i < src.length; i++) {
                    lp += k * (src[i] - lp);
                    const back = line[(pos - d + line.length) % line.length];
                    const y = lp + fb * back;
                    line[pos] = y;
                    pos = (pos + 1) % line.length;
                    out[i] = Math.max(-1, Math.min(1, y * gain));
                }
                return { audio: audioValue(out, sr) };
            },
        };
    },
};

const SPEAKERS_BLUEPRINT = {
    id: 'live.speakers',
    version: '1',
    title: 'Speakers',
    category: 'Live',
    kind: 'stream',
    modality: 'audio',
    description: 'Plays live sound. (A microphone through the speakers can feed back: use headphones.)',
    inputs: [{ name: 'audio', label: 'Sound', modality: 'audio' }],
    outputs: [{ name: 'audio', label: 'Sound', modality: 'audio', stream: true }],
    params: [{ key: 'volume', label: 'Volume', type: 'range', min: 0, max: 1, step: 0.01, default: 0.8 }],
    open() {
        const { StreamPlayer } = require('../../studio/live/stream_player.js');
        const player = new StreamPlayer({ ringSeconds: 2 });
        let sample0 = 0;
        return {
            player,
            tick({ inputs, params, changed }) {
                player.setVolume(Number(params.volume ?? 0.8));
                player.tick();
                const a = inputs.audio;
                if (!changed || !a || !a.payload || !a.payload.samples) return null;
                player.push({ channels: [a.payload.samples], sampleRate: a.payload.sampleRate || RATE, sample0 });
                sample0 += a.payload.samples.length;
                return { audio: a };
            },
            close() { player.reset(); },
        };
    },
};

module.exports = {
    MIC_BLUEPRINT,
    COMPUTER_AUDIO_BLUEPRINT,
    AUDIO_FX_LIVE_BLUEPRINT,
    SPEAKERS_BLUEPRINT,
    audioValue,
    ChunkQueue,
};
