// Overloom Blueprints — Queue: whatever is wired into it, made again and again. It keeps a
// few results ready ahead and gives them out one at a time: the next when the one before
// ends (a sound), on a Next event, or every so many seconds. Each new result is the same
// steps run again with their seeds moved on (the stream ctx's again()), so it works on
// anything a flow makes: songs, pictures, speech, words. An edit upstream (a pad moved,
// words changed) remakes the ones not yet given out.
//
// Outputs: `now` the current result whole (to keep, or to show); `playing` a sound
// result as it plays, paced to the clock and crossfaded into the next (for Speakers);
// `ready` how many are ready.

'use strict';

const { createMediaValue } = require('../../ir/types.js');

const FADE_SECONDS = 1.5;

function channelsOf(v) {
    const p = v && v.payload;
    if (!p || !p.samples) return null;
    return Array.isArray(p.channels) && p.channels.length ? p.channels : [p.samples];
}

function labelOf(v, n) {
    const p = (v && v.payload) || {};
    const words = p.tag || p.label || p.script || (typeof p.text === 'string' ? p.text : '');
    return `#${n + 1}${words ? ` ${String(words).replace(/\s+/g, ' ').slice(0, 40)}` : ''}`;
}

const QUEUE_BLUEPRINT = {
    id: 'flow.queue',
    version: '1',
    title: 'Queue',
    kind: 'stream',
    modality: '*',
    description: 'What is wired in, made again and again with new seeds: a few kept ready, given out one at a time.',
    inputs: [
        { name: 'item', label: 'Make', modality: '*', makesItself: true },
        { name: 'next', label: 'Next', modality: 'event', optional: true },
    ],
    outputs: [
        { name: 'now', label: 'Now', modality: '*', stream: true },
        { name: 'playing', label: 'Playing', modality: 'audio', stream: true },
    ],
    params: [
        { key: 'ahead', label: 'Keep ready', type: 'range', min: 1, max: 8, step: 1, default: 2 },
        { key: 'advance', label: 'Next one', type: 'select', options: ['when it ends', 'on Next', 'every few seconds'], default: 'when it ends' },
        { key: 'seconds', label: 'Every (s)', type: 'range', min: 1, max: 600, step: 1, default: 10 },
        { key: 'skip', label: 'Next', type: 'action' },
        { key: 'queue', label: 'Queue', type: 'status' },
    ],
    actions: { skip: 'next' },
    open(ctx) {
        const ready = [];          // made, not yet given out: { value, n }
        let current = null;        // { value, n, chans, rate, pos, since }
        let fading = null;         // the one before, fading out: { chans, pos, left }
        let made = 0;              // variations asked for so far
        let making = null;         // { n, generation }
        let generation = 0;        // bumped when upstream changes: older makes are dropped
        let failed = '';
        let seenNext = -1;
        let clock = null;          // stream time of the last tick
        let closed = false;
        let first = ctx.inputs && ctx.inputs.item ? ctx.inputs.item : null;

        function want(params) {
            if (closed || making) return;
            const ahead = Math.max(1, Math.round(Number(params.ahead) || 2));
            if (ready.length >= ahead) return;
            const n = made++;
            const gen = generation;
            making = { n, generation: gen };
            const p = n === 0 && first ? Promise.resolve(first) : ctx.again('item', n);
            p.then((value) => {
                if (closed || gen !== generation) return;
                if (value) { ready.push({ value, n }); failed = ''; }
            }, (err) => { failed = err && err.message ? err.message : String(err); })
                .then(() => { making = null; });
        }

        function take(time) {
            const it = ready.shift();
            if (!it) return false;
            const chans = channelsOf(it.value);
            if (current && current.chans && chans) {
                const rate = current.rate;
                fading = { chans: current.chans, pos: current.pos, left: Math.round(FADE_SECONDS * rate), total: Math.round(FADE_SECONDS * rate) };
            } else fading = null;
            current = { value: it.value, n: it.n, chans, rate: (it.value.payload && it.value.payload.sampleRate) || 48000, pos: 0, since: time };
            return true;
        }

        // The next stretch of the current sound (and the fading one under it), to `upto` samples.
        function chunk(upto) {
            const c = current;
            const len = c.chans[0].length;
            const end = Math.min(upto, len);
            const n = Math.max(0, end - c.pos);
            if (!n) return null;
            const width = Math.max(c.chans.length, fading ? fading.chans.length : 1);
            const out = [];
            for (let ch = 0; ch < width; ch++) {
                const src = c.chans[Math.min(ch, c.chans.length - 1)];
                const o = src.slice(c.pos, c.pos + n);
                if (fading && fading.left > 0) {
                    const f = fading.chans[Math.min(ch, fading.chans.length - 1)];
                    for (let i = 0; i < n && i < fading.left; i++) {
                        const a = 1 - (fading.left - i) / fading.total; // 0 -> 1 across the fade
                        const old = f[fading.pos + i] || 0;
                        o[i] = o[i] * a + old * (1 - a);
                    }
                }
                out.push(o);
            }
            if (fading) { fading.pos += n; fading.left -= n; if (fading.left <= 0) fading = null; }
            c.pos += n;
            let mix = out[0];
            if (out.length > 1) { mix = new Float32Array(n); for (const o of out) for (let i = 0; i < n; i++) mix[i] += o[i] / out.length; }
            return createMediaValue('audio', { samples: mix, channels: out.length > 1 ? out : undefined, sampleRate: c.rate, live: true },
                { sampleRate: c.rate, channels: out.length, durationSec: n / c.rate });
        }

        return {
            tick({ inputs, params, time }) {
                want(params);
                const result = {};
                const advance = params.advance || 'when it ends';
                const nextCount = inputs.next && inputs.next.payload ? Number(inputs.next.payload.count) || 0 : 0;
                const pressed = seenNext >= 0 && nextCount > seenNext;
                seenNext = nextCount;
                let switched = false;
                if (!current) switched = take(time);
                else {
                    const ended = current.chans ? current.pos >= current.chans[0].length - Math.round(FADE_SECONDS * current.rate)
                        : advance === 'when it ends' && time - current.since >= Math.max(1, Number(params.seconds) || 10);
                    const due = advance === 'every few seconds' && time - current.since >= Math.max(1, Number(params.seconds) || 10);
                    if (pressed || (ended && advance !== 'on Next') || due) switched = take(time);
                }
                if (switched) result.now = current.value;
                if (current && current.chans && clock !== null) {
                    const upto = current.pos + Math.round((time - clock) * current.rate);
                    const c = chunk(upto);
                    if (c) result.playing = c;
                }
                clock = time;
                return Object.keys(result).length ? result : null;
            },
            // Something upstream was edited: what is ready was made from the old settings.
            upstreamChanged(ports) {
                if (!ports.includes('item')) return;
                generation++;
                ready.length = 0;
                making = null;
                first = null;
                made = 0;
            },
            next() { seenNext = -1; return take(clock || 0); },
            status() {
                const lines = [];
                if (current) {
                    const secs = current.chans ? `${(current.pos / current.rate).toFixed(0)} / ${(current.chans[0].length / current.rate).toFixed(0)} s` : '';
                    lines.push({ what: `▶ ${labelOf(current.value, current.n)}`, note: secs, state: 'on' });
                }
                for (const r of ready) lines.push({ what: labelOf(r.value, r.n), note: 'ready', state: 'ready' });
                if (making) lines.push({ what: `#${making.n + 1}`, note: 'making', state: 'making' });
                return { lines, note: failed ? `Could not make the next one: ${failed}` : (!current && !ready.length ? 'Making the first one…' : '') };
            },
            close() { closed = true; },
        };
    },
};

module.exports = { QUEUE_BLUEPRINT };
