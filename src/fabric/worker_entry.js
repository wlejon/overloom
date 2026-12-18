// Overloom Fabric — Background Worker Entry (Node 0: Local Hardware Runtime).
// Executes models & flows off the UI thread and transfers GpuTensors zero-copy via postMessage.

'use strict';

const { probeLocalHardware, ensureTensorInit } = require('./hardware.js');
const { ModelStore } = require('./store.js');
const { WeightResidencyCache } = require('./router.js');
const { FlowExecutor } = require('./executor.js');
const { createDefaultRegistry } = require('../models/registry.js');
const { handleModelCall } = require('./model_rpc.js');
const { SessionHost } = require('./sessions.js');

ensureTensorInit();

const registry = createDefaultRegistry();
const store = new ModelStore();
const hwInit = probeLocalHardware('local', 'This machine');
const primaryBudget = hwInit.devices[0] ? hwInit.devices[0].budgetBytes : 8 * 1024 * 1024 * 1024;
const weightCache = new WeightResidencyCache({ budgetBytes: primaryBudget });
const executor = new FlowExecutor({ registry, store, weightCache });

/**
 * Prepares a MediaValue for cross-realm Worker -> Main transfer.
 * GPU-backed images/latents clone on-GPU (D2D, zero CPU) and move via transferList.
 */
function packMediaForWorkerTransfer(mediaValue, transferList, isTransient = false) {
    if (!mediaValue || typeof mediaValue !== 'object') return mediaValue;
    const out = Object.assign({}, mediaValue);
    const p = mediaValue.payload;
    if (mediaValue.modality === 'list' && p && Array.isArray(p.items)) {
        out.payload = Object.assign({}, p, { items: p.items.map((v) => packMediaForWorkerTransfer(v, transferList, isTransient)) });
        return out;
    }
    if (p && typeof p === 'object') {
        const pCopy = Object.assign({}, p);
        if (p.tensor && !p.tensor.disposed) {
            if (isTransient) {
                pCopy.tensor = p.tensor;
                transferList.push(p.tensor);
            } else if (typeof p.tensor.clone === 'function') {
                const cloned = p.tensor.clone();
                pCopy.tensor = cloned;
                transferList.push(cloned);
            }
        }
        out.payload = pCopy;
    }
    return out;
}

function sendResponse(reqId, result, transferList = []) {
    self.postMessage({ kind: 'response', reqId, ok: true, result }, transferList);
}

function sendError(reqId, err) {
    self.postMessage({
        kind: 'response',
        reqId,
        ok: false,
        error: err ? String(err.message || err) : 'Unknown worker error',
        code: err && err.code ? String(err.code) : undefined,
    });
}

function sendEvent(event, transferList = []) {
    self.postMessage({ kind: 'event', event }, transferList);
}

// Live steps (sessions.js); their stream chunks move to the main thread without a copy.
const sessions = new SessionHost({
    registry, store, weightCache, executor,
    emit: (event) => {
        const transfers = event.type === 'session:stream' && event.chunk && Array.isArray(event.chunk.channels)
            ? Array.from(new Set(event.chunk.channels.map((c) => c.buffer))) : [];
        sendEvent(event, transfers);
    },
});

self.onmessage = async (ev) => {
    const msg = ev.data || {};
    const { reqId, method, params } = msg;

    try {
        if (method === 'probe') {
            const hw = probeLocalHardware('local', 'This machine');
            sendResponse(reqId, {
                hardware: hw,
                cache: weightCache.summary(),
                blueprints: registry.describeAll(),
            });
            return;
        }

        const modelResult = await handleModelCall(store, method, params, sendEvent, 'local', registry);
        if (modelResult !== undefined) {
            sendResponse(reqId, modelResult);
            return;
        }
        const sessionResult = await sessions.call(method, params);
        if (sessionResult !== undefined) {
            sendResponse(reqId, sessionResult);
            return;
        }

        if (method === 'cancelRun') {
            if (params && params.runId) executor.cancelRun(params.runId);
            else executor.cancelAll();
            sendResponse(reqId, { ok: true });
            return;
        }

        if (method === 'clearCache') {
            executor.clearMemo();
            if (params && params.includeWeights) weightCache.clear(Boolean(params.includePinned));
            sendResponse(reqId, { cache: weightCache.summary() });
            return;
        }

        if (method === 'evictModel') {
            const ok = weightCache.evict(params.key);
            sendResponse(reqId, { ok, cache: weightCache.summary() });
            return;
        }

        if (method === 'runFlow') {
            const { graph, runId, targetNodeIds, deviceMap, bypassCache, externalOutputs } = params || {};
            const execRes = await executor.execute(graph, {
                runId,
                targetNodeIds,
                deviceMap,
                bypassCache,
                externalOutputs,
                onEvent: (evt) => {
                    const transfers = [];
                    const packed = Object.assign({}, evt);
                    if (evt.type === 'node:preview' && evt.preview) {
                        packed.preview = Object.assign({}, evt.preview);
                        if (evt.preview.tensor && !evt.preview.tensor.disposed) {
                            transfers.push(evt.preview.tensor);
                        }
                    }
                    sendEvent(packed, transfers);
                },
            });

            const transfers = [];
            const packedResults = {};
            for (const [nid, portMap] of execRes.results.entries()) {
                packedResults[nid] = {};
                for (const [pname, mval] of Object.entries(portMap)) {
                    packedResults[nid][pname] = packMediaForWorkerTransfer(mval, transfers, false);
                }
            }
            const hw = probeLocalHardware('local', 'This machine');
            sendResponse(reqId, {
                runId: execRes.runId,
                cancelled: execRes.cancelled,
                metrics: execRes.metrics,
                results: packedResults,
                hardware: hw,
                cache: weightCache.summary(),
            }, transfers);
            return;
        }

        throw new Error(`Unknown Fabric worker method: ${method}`);
    } catch (err) {
        sendError(reqId, err);
    }
};

// Announce readiness immediately on boot.
self.postMessage({
    kind: 'ready',
    hardware: hwInit,
    blueprints: registry.describeAll(),
});
