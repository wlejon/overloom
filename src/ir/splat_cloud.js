// Overloom IR — Gaussian splat clouds on the wire.
// A SplatCloud is bro.triposplat's structure-of-arrays result (positions, scales, rotations,
// opacities, sh as Float32Arrays plus count / shDegree). Workers pass it by structured clone;
// the WebSocket protocol is JSON, so each array travels as base64 of its raw little-endian bytes.

'use strict';

const CLOUD_ARRAYS = ['positions', 'scales', 'rotations', 'opacities', 'sh'];

function isSplatCloud(c) {
    return Boolean(c && typeof c === 'object' && c.positions instanceof Float32Array && Number(c.count) > 0);
}

/** Copies the cloud's arrays into plain Float32Arrays (a native cloud may hold views). */
function plainSplatCloud(cloud) {
    if (!isSplatCloud(cloud)) return null;
    const out = { count: cloud.count | 0, shDegree: cloud.shDegree | 0 };
    for (const k of CLOUD_ARRAYS) {
        if (cloud[k] instanceof Float32Array) out[k] = new Float32Array(cloud[k]);
    }
    return out;
}

function encodeSplatCloud(cloud, bytesToBase64) {
    if (!isSplatCloud(cloud)) return null;
    const out = { count: cloud.count | 0, shDegree: cloud.shDegree | 0 };
    for (const k of CLOUD_ARRAYS) {
        const a = cloud[k];
        if (!(a instanceof Float32Array)) continue;
        out[`${k}B64`] = bytesToBase64(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    }
    return out;
}

function decodeSplatCloud(wire, base64ToBytes) {
    if (!wire || typeof wire !== 'object' || !wire.positionsB64) return null;
    const out = { count: wire.count | 0, shDegree: wire.shDegree | 0 };
    for (const k of CLOUD_ARRAYS) {
        const b64 = wire[`${k}B64`];
        if (!b64) continue;
        const raw = base64ToBytes(b64);
        // Copy into a fresh, 4-byte-aligned buffer before viewing as floats.
        const copy = new Uint8Array(raw.byteLength);
        copy.set(raw);
        out[k] = new Float32Array(copy.buffer, 0, copy.byteLength >> 2);
    }
    return out;
}

/** Axis-aligned bounds of the splat centres: { min, max, center, radius }. */
function splatBounds(cloud) {
    if (!isSplatCloud(cloud)) return null;
    const p = cloud.positions;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 2 < p.length; i += 3) {
        for (let a = 0; a < 3; a++) {
            const v = p[i + a];
            if (v < min[a]) min[a] = v;
            if (v > max[a]) max[a] = v;
        }
    }
    const center = [0, 1, 2].map((a) => (min[a] + max[a]) / 2);
    const radius = Math.max(1e-3, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
    return { min, max, center, radius };
}

module.exports = {
    isSplatCloud,
    plainSplatCloud,
    encodeSplatCloud,
    decodeSplatCloud,
    splatBounds,
};
