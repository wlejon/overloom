// Overloom — Parakeet (bro.stt): speech to words. Its steps are its own: "hear" takes a
// whole sound and gives what is said in it; "listen" runs live, hearing the last few
// seconds of a live sound again every fraction of a second and giving the words as they
// come, clearing in silence.

'use strict';

const { createMediaValue } = require('../../ir/types.js');

const loadAsync = (fn, ...args) => new Promise((resolve, reject) => {
    fn(...args, { onReady: resolve, onError: (m) => reject(new Error(String(m))) });
});

// A loaded model and its tokenizer, kept for the realm's life: a live flow restarts on
// every rewire, and a restart must not load the model again.
const loaded = new Map();
function parakeet(dir) {
    if (typeof bro === 'undefined' || !bro.stt || typeof bro.stt.loadParakeet !== 'function') {
        return Promise.reject(new Error('This machine has no speech recognition (bro.stt).'));
    }
    if (!loaded.has(dir)) {
        const p = Promise.all([
            loadAsync(bro.stt.loadParakeet, dir),
            loadAsync(bro.stt.loadParakeetTokenizer, `${dir}/tokenizer.json`),
        ]);
        p.catch(() => loaded.delete(dir));
        loaded.set(dir, p);
    }
    return loaded.get(dir);
}
// One decode at a time per model (bro.stt).
const decoding = new Set();

function transcribe(model, tok, samples, sampleRate) {
    return new Promise((resolve, reject) => {
        bro.stt.transcribe(model, { samples, sampleRate }, {
            onDone: (res, info) => {
                if (info && info.error) reject(new Error(info.error));
                else resolve(res && res.tokenIds ? tok.decode(res.tokenIds).trim() : '');
            },
        });
    });
}

/** The last `n` samples of a live sound. */
class Ring {
    constructor(n) { this.buf = new Float32Array(n); this.at = 0; this.filled = 0; }
    push(s) {
        const n = this.buf.length;
        for (let i = s.length > n ? s.length - n : 0; i < s.length; i++) {
            this.buf[this.at] = s[i];
            this.at = (this.at + 1) % n;
        }
        this.filled = Math.min(n, this.filled + s.length);
    }
    last() {
        const n = this.buf.length, k = this.filled, out = new Float32Array(k);
        for (let i = 0; i < k; i++) out[i] = this.buf[(this.at - k + i + n) % n];
        return out;
    }
}

function rms(s) {
    let e = 0;
    for (let i = 0; i < s.length; i++) e += s[i] * s[i];
    return s.length ? Math.sqrt(e / s.length) : 0;
}

const words = (text, live) => createMediaValue('text', live ? { text, live: true } : { text });

function steps(entry) {
    return [
        {
            key: 'hear', title: 'hear', doc: 'What is said in a sound, as words.',
            inputs: [{ name: 'sound', label: 'Sound', type: 'audio' }],
            outputs: [{ name: 'text', label: 'Words', type: 'text' }],
            run: async (ctx, v) => {
                const s = v.sound && v.sound.payload;
                if (!s || !s.samples) throw new Error('Wire a sound in.');
                const [model, tok] = await parakeet(entry.path);
                return { text: words(await transcribe(model, tok, s.samples, s.sampleRate || 48000), false) };
            },
        },
        {
            key: 'listen', title: 'listen', kind: 'stream',
            doc: 'What is being said in live sound, as words as they come.',
            inputs: [
                { name: 'sound', label: 'Sound', type: 'audio' },
                { name: 'seconds', label: 'Hears the last (s)', type: 'number', min: 2, max: 15, step: 0.5, default: 6 },
                { name: 'every', label: 'Every (s)', type: 'number', min: 0.3, max: 3, step: 0.1, default: 0.8, more: true },
                { name: 'quiet', label: 'Quiet below', type: 'number', min: 0, max: 0.05, step: 0.001, default: 0.004, more: true,
                    doc: 'Sound softer than this is silence: the words clear.' },
            ],
            outputs: [{ name: 'text', label: 'Words', type: 'text', stream: true }],
            open: async () => {
                const [model, tok] = await parakeet(entry.path);
                // lastIn: a wire holds its last value between chunks; only a new one is new sound.
                let ring = null, rate = 0, lastAt = 0, text = null, failed = null, closed = false, lastIn = null;
                return {
                    tick({ inputs, params: p, now }) {
                        if (failed) throw failed;
                        const a = inputs.sound;
                        const samples = a && a !== lastIn && a.payload && a.payload.samples;
                        lastIn = a;
                        if (samples && samples.length) {
                            const r = a.payload.sampleRate || 48000;
                            const want = Math.round(r * Number(p.seconds || 6));
                            if (!ring || rate !== r || ring.buf.length !== want) { ring = new Ring(want); rate = r; }
                            ring.push(samples);
                        }
                        let out = null;
                        if (text !== null) { out = { text: words(text, true) }; text = null; }
                        // Half a second heard, at least, before the first decode.
                        if (!ring || ring.filled < rate / 2 || decoding.has(model) || now - lastAt < Number(p.every || 0.8) * 1000) return out;
                        lastAt = now;
                        const heard = ring.last();
                        if (rms(heard.subarray(Math.max(0, heard.length - rate))) < Number(p.quiet ?? 0.004)) return out || { text: words('', true) };
                        decoding.add(model);
                        transcribe(model, tok, heard, rate).then((t) => { if (!closed) text = t; }, (err) => { failed = err; })
                            .then(() => decoding.delete(model));
                        return out;
                    },
                    close() { closed = true; },
                };
            },
        },
    ];
}

module.exports = {
    id: 'parakeet',
    version: '1',
    matches: (e) => e.family === 'asr' && /parakeet/i.test(`${e.id} ${e.path} ${e.label || ''}`),
    steps,
};
