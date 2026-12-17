// Overloom Blueprints — live sound: the microphone and what the machine plays (all of it,
// or one app's) as streams, an effect that works on each chunk, and the speakers.
// Stream steps (fabric/streams.js): they run in the page, once a frame, while the flow
// streams. A tick's sound is { samples: Float32Array (mono), sampleRate } as an audio value;
// stereo sound (music) carries channels: [left, right] too, and samples is their mix.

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
    // onError: the capture ended, or (the microphone) none could be opened.
    let failed = null;
    api.start(Object.assign({ samples: true, onChunk: (c) => q.push(c.samples), onError: (e) => { failed = e; } }, startOpts));
    if (failed) { try { api.stop(); } catch (_) {} throw failed; }
    return {
        tick() {
            if (failed) throw failed;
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
                // Stereo when the sound has both sides (music), else its one channel.
                const chans = Array.isArray(a.payload.channels) && a.payload.channels.length ? a.payload.channels : [a.payload.samples];
                player.push({ channels: chans, sampleRate: a.payload.sampleRate || RATE, sample0 });
                sample0 += a.payload.samples.length;
                return { audio: a };
            },
            close() { player.reset(); },
        };
    },
};

// A sound file played as if it were arriving live: something to work a live flow
// against without a microphone (a talk, a song, a recorded take).
const RECORDING_BLUEPRINT = {
    id: 'live.recording',
    version: '1',
    title: 'Recording',
    category: 'Live',
    kind: 'stream',
    modality: 'audio',
    description: 'A sound file, played in real time as a live source.',
    inputs: [],
    outputs: [{ name: 'audio', label: 'Sound', modality: 'audio', stream: true }],
    params: [
        { key: 'path', label: 'File', type: 'text', default: '', hint: 'A .wav, .flac, .mp3 or .ogg on this machine.' },
        { key: 'loop', label: 'Loop', type: 'boolean', default: true },
    ],
    open({ params }) {
        const file = String(params.path || '').trim();
        if (!file) throw new Error('Choose a sound file in Recording\'s settings.');
        if (typeof AudioContext === 'undefined') throw new Error('This machine cannot read sound files here.');
        const d = new AudioContext().decodeAudioFile(file);
        if (!d || !d.numFrames) throw new Error(`Could not read the sound file '${file}'.`);
        // Mono: the channels averaged.
        const n = d.numFrames, ch = d.channels || 1;
        const mono = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            let s = 0;
            for (let c = 0; c < ch; c++) s += d.samples[i * ch + c];
            mono[i] = s / ch;
        }
        const rate = d.sampleRate;
        let at = 0, last = 0;
        return {
            tick({ params: p, now }) {
                if (!last) { last = now; return null; }
                let want = Math.round((now - last) * rate / 1000);
                last = now;
                if (want <= 0) return null;
                const out = new Float32Array(want);
                let o = 0;
                while (o < want) {
                    if (at >= n) {
                        if (p.loop === false) break;
                        at = 0;
                    }
                    const m = Math.min(want - o, n - at);
                    out.set(mono.subarray(at, at + m), o);
                    o += m;
                    at += m;
                }
                return o ? { audio: audioValue(o < want ? out.subarray(0, o) : out, rate) } : null;
            },
        };
    },
};

module.exports = {
    RECORDING_BLUEPRINT,
    MIC_BLUEPRINT,
    COMPUTER_AUDIO_BLUEPRINT,
    AUDIO_FX_LIVE_BLUEPRINT,
    SPEAKERS_BLUEPRINT,
    audioValue,
    ChunkQueue,
};
