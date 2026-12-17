// Overloom Fabric — sweeps: run the flow once per value of one setting (a seed, a
// number swept over a range, a list of choices), keep what each run made (a picture,
// audio) and every measure in it (a meter.* step's `measure`, or a critic's score),
// and rank them. Candidates come back in value order too, for a chart of measure
// against value.

'use strict';

const { FlowGraph } = require('../ir/graph.js');
const { ensureRgbaHost } = require('../models/blueprints/synth_instruments.js');

/** Evenly spaced values from `from` to `to`, `count` of them, rounded to `step` when given. */
function rangeValues(from, to, count, step = 0) {
    const n = Math.max(2, Math.round(count));
    const out = [];
    for (let i = 0; i < n; i++) {
        let v = from + (to - from) * i / (n - 1);
        if (step > 0) v = Math.round(v / step) * step;
        out.push(Number(v.toFixed(6)));
    }
    return out;
}

/**
 * Every measure the run made: { nodeId, port, label, value, unit, higher, detail }.
 * Two measures of the same name are told apart by their steps' titles (from `graph`).
 */
function measuresOf(results, graph = null) {
    const out = measuresRaw(results);
    const seen = new Map();
    for (const m of out) seen.set(m.label, (seen.get(m.label) || 0) + 1);
    for (const m of out) {
        const node = graph && graph.getNode(m.nodeId);
        if (seen.get(m.label) > 1) m.label = (node && node.title) || `${m.label} (${m.nodeId})`;
    }
    return out;
}

function measuresRaw(results) {
    const out = [];
    for (const [nodeId, ports] of Object.entries(results || {})) {
        for (const [port, v] of Object.entries(ports || {})) {
            const p = v && v.payload;
            if (!p) continue;
            if (p.kind === 'measure' && Number.isFinite(p.value)) {
                out.push({ nodeId, port, label: p.label || nodeId, value: p.value, unit: p.unit || '', higher: p.higher || 'more', detail: p.detail || null });
            } else if (typeof p.score === 'number') {
                out.push({ nodeId, port, label: 'critic score', value: p.score, unit: '', higher: 'better', detail: p });
            }
        }
    }
    return out;
}

/** What the run made to show: the Stage step's picture or audio, else the first one found. */
function productOf(variant, results) {
    const pid = variant.stage && variant.stage.primaryNodeId;
    const order = [pid, ...Object.keys(results || {})].filter(Boolean);
    for (const id of order) {
        for (const v of Object.values((results || {})[id] || {})) {
            if (!v || !v.payload) continue;
            if (v.modality === 'image') {
                const pic = ensureRgbaHost(v);
                if (pic && pic.width) return { kind: 'image', width: pic.width, height: pic.height, rgba: new Uint8Array(pic.rgba) };
            }
            if (v.modality === 'audio' && v.payload.samples) {
                return { kind: 'audio', samples: new Float32Array(v.payload.samples), sampleRate: v.payload.sampleRate || v.sampleRate || 24000 };
            }
        }
    }
    return null;
}

function disposeTensors(results) {
    for (const pMap of Object.values(results || {})) {
        for (const mv of Object.values(pMap || {})) {
            const ten = mv && mv.payload && mv.payload.tensor;
            if (ten && typeof ten.dispose === 'function' && !ten.disposed) {
                try { ten.dispose(); } catch (_) {}
            }
        }
    }
}

/**
 * Runs `graph` once per value of `targetNodeId`.`paramKey` through `hub` and returns
 * the candidates ranked by their first "higher is better" measure (or a critic's
 * score), plus `inOrder` in the order of the values.
 *
 * @param {FabricHub} hub
 * @param {FlowGraph} graph
 * @param {Object} spec - { mode: 'seeds'|'values'|'range', count, targetNodeId, paramKey,
 *   subKey? (one key inside an object param, such as a model control), label? (what is
 *   varied, for people), values?, from?, to?, step?, signal?, onCandidate?(cand, done, total) }
 */
async function runBranchSweep(hub, graph, spec = {}) {
    const count = Math.max(2, Math.min(24, Math.round(spec.count || 4)));
    const mode = spec.mode || (Array.isArray(spec.values) && spec.values.length > 0 ? 'values' : 'seeds');
    const baseSnap = graph.toSnapshotJSON();

    let targetNodeId = spec.targetNodeId || null;
    let paramKey = spec.paramKey || 'seed';
    if (!targetNodeId) {
        for (const n of graph.nodes.values()) {
            if (n.params && typeof n.params.seed === 'number') { targetNodeId = n.id; paramKey = 'seed'; break; }
        }
    }
    if (!targetNodeId) {
        const first = graph.nodes.keys().next();
        targetNodeId = first.done ? null : first.value;
    }

    let values;
    if (mode === 'values' && Array.isArray(spec.values) && spec.values.length > 0) values = spec.values.slice();
    else if (mode === 'range') values = rangeValues(Number(spec.from), Number(spec.to), count, Number(spec.step) || 0);
    else {
        const baseNode = targetNodeId ? graph.getNode(targetNodeId) : null;
        const baseSeed = baseNode && baseNode.params && typeof baseNode.params[paramKey] === 'number' ? baseNode.params[paramKey] : 42;
        values = Array.from({ length: count }, (_, i) => baseSeed + i * 17);
    }

    const candidates = [];
    const startedAt = Date.now();
    for (let i = 0; i < values.length; i++) {
        if (spec.signal && spec.signal.aborted) break;
        const val = values[i];
        const variant = FlowGraph.fromJSON(baseSnap);
        const vnode = targetNodeId ? variant.getNode(targetNodeId) : null;
        if (vnode && spec.subKey) {
            // One control inside an object param (a model's `controls`).
            const cur = vnode.params[paramKey] && typeof vnode.params[paramKey] === 'object' ? vnode.params[paramKey] : {};
            variant.setNodeParam(targetNodeId, paramKey, Object.assign({}, cur, { [spec.subKey]: val }));
        } else if (vnode) {
            variant.setNodeParam(targetNodeId, paramKey, val);
        }

        const res = await hub.runFlow(variant, { runId: `sweep_${Date.now().toString(36)}_${i}` });
        if (res.cancelled) break;
        if (res.error && !res.results) throw new Error(res.error);

        const measures = measuresOf(res.results, variant);
        const ranker = measures.find((m) => m.higher === 'better') || null;
        const product = productOf(variant, res.results);
        disposeTensors(res.results); // the picture was copied; keep a long sweep's memory flat

        const cand = {
            index: i,
            label: `${spec.subKey || paramKey}=${val}`,
            targetNodeId,
            paramKey,
            subKey: spec.subKey || null,
            valueLabel: spec.label || null,
            value: val,
            score: ranker ? ranker.value : null,
            scoreLabel: ranker ? ranker.label : '',
            measures,
            criticReport: ranker && ranker.label === 'critic score' ? ranker.detail : null,
            elapsedMs: (res.metrics && res.metrics.totalElapsedMs) || 0,
            product,
            width: product && product.kind === 'image' ? product.width : 0,
            height: product && product.kind === 'image' ? product.height : 0,
            rgba: product && product.kind === 'image' ? product.rgba : null,
            snapshot: variant.toSnapshotJSON(),
        };
        candidates.push(cand);
        if (typeof spec.onCandidate === 'function') spec.onCandidate(cand, i + 1, values.length);
    }

    const ranked = candidates.slice().sort((a, b) => (b.score == null ? -Infinity : b.score) - (a.score == null ? -Infinity : a.score));
    return {
        targetNodeId,
        paramKey,
        mode,
        totalElapsedMs: Date.now() - startedAt,
        inOrder: candidates,
        candidates: ranked,
        winner: ranked[0] || null,
    };
}

module.exports = { runBranchSweep, rangeValues, measuresOf };
