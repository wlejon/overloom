// Overloom Fabric — Automated Branch & Cull Sweep Engine.
// Runs multi-variation sweeps (seeds, presets, guidance, prompts) across available hardware,
// evaluates each candidate via Visual Critic, and returns a ranked comparison set.

'use strict';

const { FlowGraph } = require('../ir/graph.js');

/**
 * Generates variations of `graph` by sweeping a parameter or seed range, runs them through `hub`,
 * scores each with any critic node in the graph, and returns ranked candidates.
 *
 * @param {FabricHub} hub
 * @param {FlowGraph} graph
 * @param {Object} spec - { count, targetNodeId, paramKey, values?, mode: 'seeds'|'values', onCandidate? }
 */
async function runBranchSweep(hub, graph, spec = {}) {
    const count = Math.max(2, Math.min(12, Math.round(spec.count || 4)));
    const mode = spec.mode || (Array.isArray(spec.values) && spec.values.length > 0 ? 'values' : 'seeds');
    const baseSnap = graph.toSnapshotJSON();

    // Auto-detect a seed-bearing or primary source node if targetNodeId omitted
    let targetNodeId = spec.targetNodeId || null;
    let paramKey = spec.paramKey || 'seed';
    if (!targetNodeId) {
        for (const n of graph.nodes.values()) {
            if (n.params && typeof n.params.seed === 'number') {
                targetNodeId = n.id;
                paramKey = 'seed';
                break;
            }
        }
    }
    if (!targetNodeId) {
        const first = graph.nodes.keys().next();
        targetNodeId = first.done ? null : first.value;
    }

    const sweepValues = [];
    if (mode === 'values' && Array.isArray(spec.values) && spec.values.length > 0) {
        for (const v of spec.values) sweepValues.push(v);
    } else {
        const baseNode = targetNodeId ? graph.getNode(targetNodeId) : null;
        const baseSeed = (baseNode && baseNode.params && typeof baseNode.params[paramKey] === 'number')
            ? baseNode.params[paramKey]
            : 42;
        for (let i = 0; i < count; i++) sweepValues.push(baseSeed + i * 17);
    }

    const candidates = [];
    const startedAt = Date.now();

    for (let i = 0; i < sweepValues.length; i++) {
        if (spec.signal && spec.signal.aborted) break;
        const val = sweepValues[i];
        const variant = FlowGraph.fromJSON(baseSnap);
        if (targetNodeId && variant.getNode(targetNodeId)) {
            variant.setNodeParam(targetNodeId, paramKey, val);
        }

        const res = await hub.runFlow(variant, { runId: `sweep_${Date.now().toString(36)}_${i}` });
        if (res.cancelled) break;

        // Extract primary image + critic score
        const pid = variant.stage.primaryNodeId;
        const pm = res.results && pid ? res.results[pid] : null;
        let img = pm && (pm.image || pm.scene || pm.mask);
        if (!img && res.results) {
            for (const p of Object.values(res.results)) {
                if (p && p.image) { img = p.image; break; }
            }
        }
        let criticScore = null;
        let criticReport = null;
        for (const p of Object.values(res.results || {})) {
            if (p && p.report && p.report.payload && typeof p.report.payload.score === 'number') {
                criticScore = p.report.payload.score;
                criticReport = p.report.payload;
                break;
            }
        }

        // Copy RGBA bytes so GPU tensor can be disposed immediately (keep sweep memory flat!)
        let rgbaCopy = null;
        let width = 0, height = 0;
        if (img && img.payload) {
            width = img.width || img.payload.width || 0;
            height = img.height || img.payload.height || 0;
            if (img.payload.rgba) rgbaCopy = new Uint8Array(img.payload.rgba);
        }
        for (const pMap of Object.values(res.results || {})) {
            for (const mv of Object.values(pMap || {})) {
                const ten = mv && mv.payload && mv.payload.tensor;
                if (ten && typeof ten.dispose === 'function' && !ten.disposed) {
                    try { ten.dispose(); } catch (_) {}
                }
            }
        }

        const cand = {
            index: i,
            label: `${paramKey}=${val}`,
            targetNodeId,
            paramKey,
            value: val,
            score: criticScore,
            criticReport,
            elapsedMs: (res.metrics && res.metrics.totalElapsedMs) || 0,
            width,
            height,
            rgba: rgbaCopy,
            snapshot: variant.toSnapshotJSON(),
        };
        candidates.push(cand);
        if (typeof spec.onCandidate === 'function') {
            spec.onCandidate(cand, i + 1, sweepValues.length);
        }
    }

    // Rank highest critic score first (preserving order if no critic present)
    const ranked = candidates.slice().sort((a, b) => {
        const sa = a.score == null ? -1 : a.score;
        const sb = b.score == null ? -1 : b.score;
        return sb - sa;
    });

    return {
        targetNodeId,
        paramKey,
        totalElapsedMs: Date.now() - startedAt,
        candidates: ranked,
        winner: ranked[0] || null,
    };
}

module.exports = { runBranchSweep };
