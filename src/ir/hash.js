// Overloom IR — Deterministic canonical serialization & content-addressed hashing.
// Synchronous 64-bit FNV-1a for fast execution memoization keys; async SHA-256 for asset integrity.

'use strict';

function canonicalStringify(value) {
    if (value === null || value === undefined) return 'null';
    const t = typeof value;
    if (t === 'boolean') return value ? 'true' : 'false';
    if (t === 'number') {
        if (!Number.isFinite(value)) return 'null';
        return Object.is(value, -0) ? '0' : String(value);
    }
    if (t === 'string') return JSON.stringify(value);
    if (Array.isArray(value)) {
        let out = '[';
        for (let i = 0; i < value.length; i++) {
            if (i > 0) out += ',';
            out += canonicalStringify(value[i]);
        }
        return out + ']';
    }
    if (t === 'object') {
        if (value.__overloomValue && value.contentHash) {
            return JSON.stringify({
                __ref: value.modality,
                space: value.space || '*',
                hash: value.contentHash,
            });
        }
        if (ArrayBuffer.isView(value)) {
            return JSON.stringify({
                __typed: value.constructor ? value.constructor.name : 'TypedArray',
                len: value.byteLength,
                h: hashBytes(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)),
            });
        }
        const keys = Object.keys(value).sort();
        let out = '{';
        let first = true;
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const v = value[k];
            if (v === undefined || typeof v === 'function') continue;
            if (!first) out += ',';
            first = false;
            out += JSON.stringify(k) + ':' + canonicalStringify(v);
        }
        return out + '}';
    }
    return 'null';
}

// Dual 32-bit FNV-1a (64-bit effective hex digest, zero BigInt allocation overhead).
function hashString(str) {
    let h1 = 0x811c9dc5;
    let h2 = 0x050c5d1f;
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        h1 ^= c & 0xff;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= ((c >> 8) ^ (c & 0xff) ^ (i & 0xff)) & 0xff;
        h2 = Math.imul(h2, 0x01000193);
    }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function hashBytes(bytes) {
    const u8 = bytes instanceof Uint8Array
        ? bytes
        : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength || bytes.length || 0);
    let h1 = 0x811c9dc5;
    let h2 = 0x050c5d1f;
    const step = u8.length > 65536 ? Math.floor(u8.length / 4096) : 1;
    for (let i = 0; i < u8.length; i += step) {
        const b = u8[i];
        h1 ^= b;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= (b ^ (i & 0xff)) & 0xff;
        h2 = Math.imul(h2, 0x01000193);
    }
    h1 ^= u8.length & 0xffffffff;
    h1 = Math.imul(h1, 0x01000193);
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function hashObject(obj) {
    return hashString(canonicalStringify(obj));
}

async function sha256Hex(bytes) {
    const u8 = bytes instanceof Uint8Array
        ? bytes
        : (typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes));
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
        const digest = await crypto.subtle.digest('SHA-256', u8);
        const arr = new Uint8Array(digest);
        let hex = '';
        for (let i = 0; i < arr.length; i++) hex += arr[i].toString(16).padStart(2, '0');
        return hex;
    }
    return hashBytes(u8);
}

module.exports = {
    canonicalStringify,
    hashString,
    hashBytes,
    hashObject,
    sha256Hex,
};
