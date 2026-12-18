// Overloom — what the architecture adapters share: keeping a loaded model on its
// device, and sound values.

'use strict';

const { createMediaValue } = require('../../ir/types.js');

/** A loaded model kept on its device while the machine has room (the weight cache). */
function loadCached(ctx, key, bytes, label, load) {
    const full = `${key}@${ctx.deviceIndex}`;
    let v = ctx.weightCache ? ctx.weightCache.get(full) : null;
    if (v) return v;
    ctx.emitProgress(0, 1, `Loading ${label}...`);
    v = load();
    if (!v || v.cancelled) throw Object.assign(new Error('Loading cancelled'), { cancelled: true });
    if (ctx.weightCache) {
        const held = v;
        ctx.weightCache.put(full, {
            modelId: ctx.modelId || label, deviceIndex: ctx.deviceIndex, bytes, value: held,
            dispose: () => { try { if (typeof held.dispose === 'function') held.dispose(); } catch (_) {} },
        });
    }
    return v;
}

/** A sound value from planar channels; `samples` is their mix. */
function soundValue(channels, sampleRate, extra = {}) {
    const n = channels[0].length;
    let samples = channels[0];
    if (channels.length > 1) {
        samples = new Float32Array(n);
        for (const c of channels) for (let i = 0; i < n; i++) samples[i] += c[i] / channels.length;
    }
    return createMediaValue('audio', Object.assign({ samples, channels: channels.length > 1 ? channels : undefined, sampleRate }, extra),
        { sampleRate, channels: channels.length, durationSec: n / sampleRate });
}

module.exports = { loadCached, soundValue };
