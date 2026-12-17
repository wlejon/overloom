// Overloom Studio — what a run produced, in a form the Stage can show again later.
// A Take keeps one of these, so picking a Take shows its result without running anything.
//   { kind: 'image' | 'audio' | 'scene3d', image, before, audio, scene, thumb, where, metrics }

'use strict';

const THUMB_MAX = 224;

function copyImage(mv) {
    if (!mv) return null;
    const p = mv.payload || mv;
    const w = mv.width || p.width || 0;
    const h = mv.height || p.height || 0;
    if (!(p.rgba instanceof Uint8Array) || w <= 0 || h <= 0) return null;
    return { rgba: new Uint8Array(p.rgba.subarray(0, w * h * 4)), width: w, height: h };
}

/** Nearest-sample downscale so a Take's thumbnail costs a few hundred KB at most. */
function makeThumb(img) {
    if (!img) return null;
    const s = Math.min(1, THUMB_MAX / Math.max(img.width, img.height));
    if (s >= 1) return img;
    const w = Math.max(1, Math.round(img.width * s));
    const h = Math.max(1, Math.round(img.height * s));
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
        const sy = Math.min(img.height - 1, Math.floor(y / s));
        for (let x = 0; x < w; x++) {
            const sx = Math.min(img.width - 1, Math.floor(x / s));
            const si = (sy * img.width + sx) * 4;
            const di = (y * w + x) * 4;
            out[di] = img.rgba[si];
            out[di + 1] = img.rgba[si + 1];
            out[di + 2] = img.rgba[si + 2];
            out[di + 3] = img.rgba[si + 3];
        }
    }
    return { rgba: out, width: w, height: h };
}

/** The first image wired into `nodeId` (what the compare wipe shows as "before"). */
function upstreamImage(graph, results, nodeId) {
    for (const e of graph.incomingEdges(nodeId)) {
        const up = results && results[e.fromNode] && results[e.fromNode][e.fromPort];
        if (up && up.modality === 'image') return up;
    }
    return null;
}

/** The MediaValue the Stage shows for this run: the primary node's, else any image. */
function primaryValue(graph, results) {
    const pid = graph.stage.primaryNodeId;
    const out = results && pid ? results[pid] : null;
    if (out) {
        if (out.audio && out.audio.modality === 'audio') return out.audio;
        if (out.scene && out.scene.modality === 'scene3d') return out.scene;
        if (out.image) return out.image;
        if (out.mask) return out.mask;
    }
    for (const portMap of Object.values(results || {})) {
        if (portMap && portMap.image) return portMap.image;
    }
    return null;
}

function captureOutput(graph, results, { metrics = {}, where = '' } = {}) {
    const mv = primaryValue(graph, results);
    if (!mv) return null;
    const base = { metrics: Object.assign({}, metrics), where };
    if (mv.modality === 'audio') {
        const p = mv.payload || {};
        return Object.assign(base, {
            kind: 'audio',
            audio: {
                samples: p.samples instanceof Float32Array ? p.samples : null,
                sampleRate: mv.sampleRate || p.sampleRate || 24000,
                peaks: p.peaks || [],
                durationSec: mv.durationSec || 0,
                script: p.script || '',
                model: p.model || '',
            },
            thumb: null,
        });
    }
    if (mv.modality === 'scene3d') {
        const p = mv.payload || {};
        const pic = copyImage(mv);
        return Object.assign(base, {
            kind: 'scene3d',
            scene: {
                cloud: p.cloud || null,
                rgba: pic ? pic.rgba : null,
                width: pic ? pic.width : 0,
                height: pic ? pic.height : 0,
                splatCount: p.splatCount || (p.cloud ? p.cloud.count : 0),
            },
            thumb: makeThumb(pic),
        });
    }
    const img = copyImage(mv);
    if (!img) return null;
    const pid = graph.stage.primaryNodeId;
    return Object.assign(base, {
        kind: 'image',
        image: img,
        before: copyImage(pid ? upstreamImage(graph, results, pid) : null),
        thumb: makeThumb(img),
    });
}

module.exports = { captureOutput, primaryValue, upstreamImage, copyImage };
