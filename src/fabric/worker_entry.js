// Overloom Fabric — Background Worker Entry (Node 0: Local Hardware Runtime).
// Executes models & flows off the UI thread and transfers GpuTensors zero-copy via postMessage.

'use strict';

const { probeLocalHardware, ensureTensorInit } = require('./hardware.js');
const { ModelStore } = require('./store.js');
const { WeightResidencyCache } = require('./router.js');
const { FlowExecutor } = require('./executor.js');
const { createDefaultRegistry } = require('../models/registry.js');

ensureTensorInit();

const registry = createDefaultRegistry();
const store = new ModelStore();
const hwInit = probeLocalHardware('local', 'Local Machine');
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
    });
}

function sendEvent(event, transferList = []) {
    self.postMessage({ kind: 'event', event }, transferList);
}

self.onmessage = async (ev) => {
    const msg = ev.data || {};
    const { reqId, method, params } = msg;

    try {
        if (method === 'probe') {
            const hw = probeLocalHardware('local', 'Local Machine');
            sendResponse(reqId, {
                hardware: hw,
                cache: weightCache.summary(),
                blueprints: registry.describeAll(),
            });
            return;
        }

        if (method === 'scanModels') {
            if (params && Array.isArray(params.extraDirs)) {
                for (const d of params.extraDirs) {
                    if (!store.extraDirs.includes(d)) store.extraDirs.push(d);
                }
            }
            const catalog = store.scanInstalled();
            sendResponse(reqId, { catalog, dirs: store.getSearchDirs() });
            return;
        }

        if (method === 'provisionModel') {
            const res = await store.provision(params.modelIdOrSpec, {
                hfToken: params.hfToken,
                force: Boolean(params.force),
                onProgress: (p) => sendEvent({ type: 'model:progress', nodeId: 'local', progress: p }),
            });
            sendResponse(reqId, { provisioned: res, catalog: store.listCatalog() });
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
            const hw = probeLocalHardware('local', 'Local Machine');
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
