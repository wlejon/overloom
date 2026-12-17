// Overloom Blueprints — events: things that happen while a flow streams, and steps that
// act when they do. An event value's payload is { count }, the times it has happened so
// far, so a step that reads it once a tick misses none (fabric/streams.js).
//   event.button   a button (on the Stage, or a key): each press
//   event.every    every so many seconds
//   event.keep     on each event, keeps what is wired in (a whole song, or the last
//                  seconds of a live sound) as a take

'use strict';

const { createMediaValue } = require('../../ir/types.js');

function eventValue(count) {
    return createMediaValue('event', { count });
}

/** An event source: tick hands out the count when it moved (and once at the start). */
function counter() {
    let count = 0, sent = -1;
    return {
        fire() { count++; },
        tick() {
            if (count === sent) return null;
            sent = count;
            return { event: eventValue(count) };
        },
    };
}

const BUTTON_BLUEPRINT = {
    id: 'event.button',
    version: '1',
    title: 'Button',
    category: 'Events',
    kind: 'stream',
    modality: 'event',
    description: 'A button to press while the flow streams; put it on the Stage, or give it a key. Each press is an event.',
    inputs: [],
    outputs: [{ name: 'event', label: 'Pressed', modality: 'event', stream: true }],
    params: [
        { key: 'press', label: 'Press', type: 'action', labelFrom: 'label' },
        { key: 'label', label: 'Name', type: 'text', default: 'Press' },
        { key: 'key', label: 'Key', type: 'text', default: '', hint: 'A key that presses it too (a letter), while nothing is being typed.' },
    ],
    actions: { press: 'press' },
    open({ params }) {
        const c = counter();
        const key = String(params.key || '').trim().toLowerCase();
        let onKey = null;
        if (key && typeof document !== 'undefined') {
            onKey = (e) => {
                const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
                if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.ctrlKey || e.metaKey || e.altKey) return;
                if (String(e.key || '').toLowerCase() !== key) return;
                e.preventDefault();
                e.stopPropagation();
                c.fire();
            };
            document.addEventListener('keydown', onKey);
        }
        return {
            press() { c.fire(); return true; },
            tick: () => c.tick(),
            close() { if (onKey) document.removeEventListener('keydown', onKey); },
        };
    },
};

const EVERY_BLUEPRINT = {
    id: 'event.every',
    version: '1',
    title: 'Every',
    category: 'Events',
    kind: 'stream',
    modality: 'event',
    description: 'An event every so many seconds while the flow streams.',
    inputs: [],
    outputs: [{ name: 'event', label: 'Each time', modality: 'event', stream: true }],
    params: [{ key: 'seconds', label: 'Every (seconds)', type: 'range', min: 0.5, max: 600, step: 0.5, default: 30 }],
    open() {
        const c = counter();
        let next = null;
        return {
            tick({ params, time }) {
                const every = Math.max(0.5, Number(params.seconds) || 30);
                if (next === null) next = time + every;
                while (time >= next) { c.fire(); next += every; }
                return c.tick();
            },
        };
    },
};

// The last `seconds` of a live sound, by its chunks.
class SoundTail {
    constructor() { this.parts = []; this.n = 0; this.rate = 48000; this.channels = 1; }
    push(p, keepSeconds) {
        const chans = Array.isArray(p.channels) && p.channels.length ? p.channels : [p.samples];
        if (chans.length !== this.channels || (p.sampleRate || 48000) !== this.rate) { this.parts = []; this.n = 0; }
        this.channels = chans.length;
        this.rate = p.sampleRate || 48000;
        this.parts.push(chans);
        this.n += chans[0].length;
        const max = Math.round(keepSeconds * this.rate);
        while (this.parts.length > 1 && this.n - this.parts[0][0].length >= max) this.n -= this.parts.shift()[0].length;
    }
    take(seconds) {
        const want = Math.min(this.n, Math.round(seconds * this.rate));
        if (!want) return null;
        const out = [];
        for (let c = 0; c < this.channels; c++) out.push(new Float32Array(want));
        let o = want;
        for (let i = this.parts.length - 1; i >= 0 && o > 0; i--) {
            const part = this.parts[i];
            const m = Math.min(o, part[0].length);
            for (let c = 0; c < this.channels; c++) out[c].set(part[c].subarray(part[c].length - m), o - m);
            o -= m;
        }
        return { channels: out, sampleRate: this.rate };
    }
}

const KEEP_BLUEPRINT = {
    id: 'event.keep',
    version: '1',
    title: 'Keep',
    category: 'Events',
    kind: 'stream',
    modality: 'audio',
    description: 'On each event, keeps what is wired in as a take: a whole song as it is, or the last seconds of a live sound.',
    inputs: [
        { name: 'what', label: 'What', modality: 'audio' },
        { name: 'when', label: 'When', modality: 'event' },
    ],
    outputs: [{ name: 'event', label: 'Kept', modality: 'event', stream: true }],
    params: [
        { key: 'seconds', label: 'Of a live sound, the last (seconds)', type: 'range', min: 5, max: 300, step: 5, default: 30 },
        { key: 'label', label: 'Name', type: 'text', default: '', hint: 'The takes\' name; empty: what was playing.' },
    ],
    open(ctx) {
        const tail = new SoundTail();
        const c = counter();
        let lastWhat = null, seen = 0, name = '';
        return {
            tick({ inputs, params }) {
                const what = inputs.what;
                const seconds = Math.max(1, Number(params.seconds) || 30);
                if (what && what !== lastWhat && what.payload && what.payload.live) tail.push(what.payload, Math.max(seconds, 300));
                if (what && what.payload && what.payload.tag) name = String(what.payload.tag);
                lastWhat = what;
                const count = inputs.when && inputs.when.payload ? Number(inputs.when.payload.count) || 0 : 0;
                if (count <= seen) return c.tick();
                seen = count;
                const label = String(params.label || '').trim() || name;
                if (what && what.payload && !what.payload.live) {
                    ctx.keep(what, label);
                } else {
                    const t = tail.take(seconds);
                    if (!t) return c.tick();
                    const [l, r] = t.channels;
                    const mono = new Float32Array(l.length);
                    for (let i = 0; i < l.length; i++) mono[i] = r ? 0.5 * (l[i] + r[i]) : l[i];
                    ctx.keep(createMediaValue('audio', { samples: mono, channels: t.channels, sampleRate: t.sampleRate, tag: label },
                        { sampleRate: t.sampleRate, channels: t.channels.length, durationSec: l.length / t.sampleRate }), label);
                }
                c.fire();
                return c.tick();
            },
        };
    },
};

module.exports = { BUTTON_BLUEPRINT, EVERY_BLUEPRINT, KEEP_BLUEPRINT, eventValue, SoundTail };
