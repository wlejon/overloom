// Overloom Fabric — Pull-Based, Content-Addressed, Streaming & Interruptible Flow Executor.
// Runs identically inside a local Worker, bro-server, or in-process headless tests.

'use strict';

const { FlowGraph } = require('../ir/graph.js');
const { isMediaValue, createMediaValue } = require('../ir/types.js');
const { hashObject } = require('../ir/hash.js');
const { ensureTensorInit } = require('./hardware.js');

function disposeValuePayload(val) {
    if (!val) return;
    const p = isMediaValue(val) ? val.payload : val;
    if (!p || typeof p !== 'object') return;
    if (p.tensor && typeof p.tensor.dispose === 'function' && !p.tensor.disposed) {
        try { p.tensor.dispose(); } catch (_) {}
    }
    if (typeof p.dispose === 'function' && !p.disposed) {
        try { p.dispose(); } catch (_) {}
    }
}

class FlowExecutor {
    constructor({ registry, store, weightCache, maxMemoEntries = 64 }) {
        this.registry = registry;
        this.store = store;
        this.weightCache = weightCache;
        this.maxMemoEntries = maxMemoEntries;
        this.memo = new Map(); // contentKey -> { outputs: Record<port, MediaValue>, atMs }
        this.activeRuns = new Map(); // runId -> { cancelled: boolean }
    }

    cancelRun(runId) {
        const st = this.activeRuns.get(runId);
        if (st) st.cancelled = true;
    }

    cancelAll() {
        for (const st of this.activeRuns.values()) st.cancelled = true;
    }

    clearMemo() {
        for (const entry of this.memo.values()) {
            for (const v of Object.values(entry.outputs || {})) disposeValuePayload(v);
        }
        this.memo.clear();
    }

    _putMemo(key, outputs) {
        if (this.memo.has(key)) {
            const old = this.memo.get(key);
            this.memo.delete(key);
            if (old.outputs !== outputs) {
                for (const v of Object.values(old.outputs || {})) disposeValuePayload(v);
            }
        }
        while (this.memo.size >= this.maxMemoEntries) {
            const oldestKey = this.memo.keys().next().value;
            const old = this.memo.get(oldestKey);
            this.memo.delete(oldestKey);
            if (old) {
                for (const v of Object.values(old.outputs || {})) disposeValuePayload(v);
            }
        }
        this.memo.set(key, { outputs, atMs: Date.now() });
    }

    /**
     * Executes `graphOrJson` up to `targetNodeIds` (or all nodes).
     * Emits streaming events via `onEvent({ type, runId, nodeId, ... })`.
     */
    async execute(graphOrJson, opts = {}) {
        ensureTensorInit();
        const graph = graphOrJson instanceof FlowGraph ? graphOrJson : FlowGraph.fromJSON(graphOrJson);
        const runId = opts.runId || `run_${Date.now().toString(36)}`;
        const runState = { cancelled: false };
        this.activeRuns.set(runId, runState);

        const emit = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};
        const targetIds = Array.isArray(opts.targetNodeIds) && opts.targetNodeIds.length > 0
            ? opts.targetNodeIds
            : null;
        const deviceMap = opts.deviceMap || {}; // nodeId -> deviceIndex
        const preloadedOutputs = opts.externalOutputs || {}; // nodeId -> { port: MediaValue }
        const preloadedSet = new Set(Object.keys(preloadedOutputs));
        const preloadedHashes = {};
        for (const [nid, portMap] of Object.entries(preloadedOutputs)) {
            const sig = {};
            for (const [pname, mv] of Object.entries(portMap || {})) {
                sig[pname] = (mv && mv.contentHash) ? mv.contentHash : `${nid}:${pname}:${Date.now()}`;
            }
            preloadedHashes[nid] = hashObject(sig);
        }

        const bpVersions = {};
        for (const bp of this.registry.list()) bpVersions[bp.id] = bp.version || '1';
        const execKeys = graph.computeExecutionKeys(bpVersions, opts.weightHashes || {}, targetIds, preloadedSet, preloadedHashes);
        const order = graph.topoSort(targetIds, preloadedSet);

        const results = new Map(); // nodeId -> { [portName]: MediaValue }
        const metrics = {
            runId,
            startedAt: Date.now(),
            nodesExecuted: 0,
            nodesCached: 0,
            nodeTimingsMs: {},
        };

        emit({ type: 'run:start', runId, order });

        try {
            for (const nodeId of order) {
                if (runState.cancelled) {
                    emit({ type: 'run:cancelled', runId, nodeId });
                    return { runId, cancelled: true, results, metrics };
                }

                if (preloadedOutputs[nodeId]) {
                    results.set(nodeId, preloadedOutputs[nodeId]);
                    emit({ type: 'node:done', runId, nodeId, cached: true, elapsedMs: 0 });
                    continue;
                }

                const node = graph.getNode(nodeId);
                const bp = this.registry.get(node.blueprint);
                if (!bp) throw new Error(`Unknown blueprint '${node.blueprint}' on node '${nodeId}'`);
                // A live step is started, not run (sessions.js); a run passes it by.
                if (bp.kind === 'session') {
                    results.set(nodeId, {});
                    emit({ type: 'node:done', runId, nodeId, blueprint: node.blueprint, live: true, elapsedMs: 0 });
                    continue;
                }

                const cacheKey = execKeys.get(nodeId);
                const bypassCache = Boolean(opts.bypassCache || bp.noCache);

                // Gather incoming wire values
                const inputs = {};
                let hasLoopEdge = false;
                for (const e of graph.incomingEdges(nodeId)) {
                    if (e.loop) {
                        hasLoopEdge = true;
                        continue;
                    }
                    const srcOut = results.get(e.fromNode);
                    if (srcOut && srcOut[e.fromPort] !== undefined) {
                        inputs[e.toPort] = srcOut[e.fromPort];
                    }
                }

                if (!bypassCache && !hasLoopEdge && this.memo.has(cacheKey)) {
                    const hit = this.memo.get(cacheKey);
                    hit.atMs = Date.now();
                    results.set(nodeId, hit.outputs);
                    metrics.nodesCached++;
                    metrics.nodeTimingsMs[nodeId] = 0;
                    emit({
                        type: 'node:done',
                        runId,
                        nodeId,
                        blueprint: node.blueprint,
                        cached: true,
                        elapsedMs: 0,
                        cacheKey,
                    });
                    continue;
                }

                const t0 = Date.now();
                const deviceIndex = typeof deviceMap[nodeId] === 'number' ? deviceMap[nodeId] : 0;
                emit({ type: 'node:start', runId, nodeId, blueprint: node.blueprint, deviceIndex });

                const ctx = {
                    runId,
                    nodeId,
                    node,
                    params: node.params || {},
                    inputs,
                    deviceIndex,
                    store: this.store,
                    weightCache: this.weightCache,
                    registry: this.registry,
                    isCancelled: () => runState.cancelled,
                    checkCancelled: () => {
                        if (runState.cancelled) {
                            const err = new Error('Run cancelled');
                            err.cancelled = true;
                            throw err;
                        }
                    },
                    emitProgress: (step, totalSteps, detail = '') => {
                        emit({
                            type: 'node:progress',
                            runId,
                            nodeId,
                            step,
                            totalSteps,
                            detail,
                        });
                    },
                    emitPreview: (preview) => {
                        emit({
                            type: 'node:preview',
                            runId,
                            nodeId,
                            preview,
                        });
                    },
                    runSubflow: async (subGraphJson, subOpts = {}) => {
                        return this.execute(subGraphJson, Object.assign({}, opts, subOpts, { runId }));
                    },
                };

                let rawOutputs;
                const runOnDevice = async () => bp.run(ctx);
                if (typeof bro !== 'undefined' && bro.tensor && typeof bro.tensor.withDevice === 'function' &&
                    bro.tensor.deviceCount > 1 && deviceIndex < bro.tensor.deviceCount) {
                    // withDevice is synchronous; for async blueprints set defaultDevice around execution.
                    const prevDev = bro.tensor.defaultDevice ? bro.tensor.defaultDevice() : 0;
                    try {
                        if (bro.tensor.setDefaultDevice) bro.tensor.setDefaultDevice(deviceIndex);
                        rawOutputs = await runOnDevice();
                    } finally {
                        if (bro.tensor.setDefaultDevice) bro.tensor.setDefaultDevice(prevDev);
                    }
                } else {
                    rawOutputs = await runOnDevice();
                }

                if (runState.cancelled) {
                    emit({ type: 'run:cancelled', runId, nodeId });
                    return { runId, cancelled: true, results, metrics };
                }

                // Stamp deterministic content hashes on every emitted MediaValue.
                const normalized = {};
                for (const [portName, val] of Object.entries(rawOutputs || {})) {
                    if (isMediaValue(val)) {
                        if (!val.contentHash) {
                            val.contentHash = hashObject({ k: cacheKey, p: portName });
                        }
                        normalized[portName] = val;
                    } else {
                        normalized[portName] = createMediaValue('data', val, {
                            contentHash: hashObject({ k: cacheKey, p: portName }),
                        });
                    }
                }

                const elapsedMs = Date.now() - t0;
                results.set(nodeId, normalized);
                if (!bypassCache && !hasLoopEdge) {
                    this._putMemo(cacheKey, normalized);
                }
                metrics.nodesExecuted++;
                metrics.nodeTimingsMs[nodeId] = elapsedMs;
                emit({
                    type: 'node:done',
                    runId,
                    nodeId,
                    blueprint: node.blueprint,
                    cached: false,
                    elapsedMs,
                    cacheKey,
                });
            }

            metrics.totalElapsedMs = Date.now() - metrics.startedAt;
            emit({ type: 'run:done', runId, metrics });
            return { runId, cancelled: false, results, metrics };
        } catch (err) {
            if (err && err.cancelled) {
                emit({ type: 'run:cancelled', runId });
                return { runId, cancelled: true, results, metrics };
            }
            emit({ type: 'run:error', runId, message: err ? String(err.message || err) : 'Unknown error' });
            throw err;
        } finally {
            this.activeRuns.delete(runId);
        }
    }
}

module.exports = {
    FlowExecutor,
    disposeValuePayload,
};
