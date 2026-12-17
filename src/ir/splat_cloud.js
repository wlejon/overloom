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

/**
 * Writes a SplatCloud to a standard 3DGS binary_little_endian .ply file.
 * Matches brodiffusion's saveSplatPLY property layout so export works even without a 3D scene canvas.
 */
function writeSplatCloudPly(filePath, cloud) {
    if (!isSplatCloud(cloud) || !filePath) return false;
    const fs = require('fs');
    const n = cloud.count | 0;
    const degree = Math.min(3, Math.max(0, cloud.shDegree | 0));
    const coeffs = (degree + 1) * (degree + 1);
    const restPerChannel = coeffs - 1;
    const restTotal = restPerChannel * 3;
    const shStride = coeffs * 3;

    let header = 'ply\nformat binary_little_endian 1.0\n';
    header += `element vertex ${n}\n`;
    header += 'property float x\nproperty float y\nproperty float z\n';
    header += 'property float nx\nproperty float ny\nproperty float nz\n';
    header += 'property float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\n';
    for (let i = 0; i < restTotal; i++) header += `property float f_rest_${i}\n`;
    header += 'property float opacity\n';
    header += 'property float scale_0\nproperty float scale_1\nproperty float scale_2\n';
    header += 'property float rot_0\nproperty float rot_1\nproperty float rot_2\nproperty float rot_3\n';
    header += 'end_header\n';

    const headerBytes = new TextEncoder().encode(header);
    const floatsPerVertex = 6 + 3 + restTotal + 1 + 3 + 4;
    const body = new Float32Array(n * floatsPerVertex);
    const pos = cloud.positions;
    const sh = cloud.sh;
    const opac = cloud.opacities;
    const scl = cloud.scales;
    const rot = cloud.rotations;

    let o = 0;
    for (let v = 0; v < n; v++) {
        body[o++] = pos[v * 3 + 0] || 0;
        body[o++] = pos[v * 3 + 1] || 0;
        body[o++] = pos[v * 3 + 2] || 0;
        body[o++] = 0;
        body[o++] = 0;
        body[o++] = 0;

        const shBase = v * shStride;
        body[o++] = sh ? (sh[shBase + 0] || 0) : 0;
        body[o++] = sh ? (sh[shBase + 1] || 0) : 0;
        body[o++] = sh ? (sh[shBase + 2] || 0) : 0;
        for (let c = 0; c < 3; c++) {
            for (let k = 0; k < restPerChannel; k++) {
                body[o++] = sh ? (sh[shBase + (k + 1) * 3 + c] || 0) : 0;
            }
        }

        const p = Math.max(1e-6, Math.min(1 - 1e-6, opac ? opac[v] : 0.5));
        body[o++] = Math.log(p / (1 - p));
        body[o++] = Math.log(Math.max(1e-12, scl ? scl[v * 3 + 0] : 1e-3));
        body[o++] = Math.log(Math.max(1e-12, scl ? scl[v * 3 + 1] : 1e-3));
        body[o++] = Math.log(Math.max(1e-12, scl ? scl[v * 3 + 2] : 1e-3));
        body[o++] = rot ? (rot[v * 4 + 3] || 1) : 1; // w
        body[o++] = rot ? (rot[v * 4 + 0] || 0) : 0; // x
        body[o++] = rot ? (rot[v * 4 + 1] || 0) : 0; // y
        body[o++] = rot ? (rot[v * 4 + 2] || 0) : 0; // z
    }

    const bodyBytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    const full = new Uint8Array(headerBytes.byteLength + bodyBytes.byteLength);
    full.set(headerBytes, 0);
    full.set(bodyBytes, headerBytes.byteLength);
    fs.writeFileSync(filePath, full);
    return true;
}

module.exports = {
    isSplatCloud,
    plainSplatCloud,
    encodeSplatCloud,
    decodeSplatCloud,
    splatBounds,
    writeSplatCloudPly,
};
