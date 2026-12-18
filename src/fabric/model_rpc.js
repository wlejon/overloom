// Overloom Fabric — the model calls every machine answers, wherever its
// store lives (the local Worker, a direct in-page transport, a remote
// server): one handler, so they cannot drift apart.
//
//   scanModels    { extraDirs? }            -> { catalog, dirs }
//   inspectModel  { source, folder? }       -> what it is (model_install.js inspectSource)
//   addModel      { source, jobId, folder? } -> { added, catalog }; progress as 'model:progress' events
//   cancelModelAdd { jobId }
//   unlinkModel   { path }                  -> { catalog }
//   provisionModel { modelIdOrSpec, jobId? } (a catalog id) -> { provisioned, catalog }
//   describeControls { model }              -> { pack, variant } its control pack (models/packs.js)
//
// Given the machine's registry, every answer with a catalog also carries `blueprints`: the
// steps of the models now on the machine (models/arch).

'use strict';

const { addModelBlueprints } = require('../models/arch/index.js');

const jobs = new Map(); // jobId -> AbortController

/**
 * Answer `method` from `store`, or return undefined when it is not a model call.
 * `emit(event)` sends an event to the caller.
 */
async function handleModelCall(store, method, params, emit, nodeId, registry = null) {
    const res = await modelCall(store, method, params, emit, nodeId);
    // A changed list of models is a changed list of model steps (models/arch).
    if (registry && res && Array.isArray(res.catalog)) {
        addModelBlueprints(registry, res.catalog, store);
        res.blueprints = registry.describeAll().filter((bp) => bp.id.startsWith('model:'));
    }
    return res;
}

async function modelCall(store, method, params, emit, nodeId) {
    params = params || {};
    const progress = (jobId) => (p) => emit({ type: 'model:progress', nodeId, jobId, progress: p });
    const run = async (jobId, fn) => {
        const ac = new AbortController();
        if (jobId) jobs.set(jobId, ac);
        try {
            return await fn(ac.signal);
        } finally {
            if (jobId) jobs.delete(jobId);
        }
    };

    switch (method) {
    case 'scanModels':
        if (Array.isArray(params.extraDirs)) {
            for (const d of params.extraDirs) if (typeof d === 'string' && !store.extraDirs.includes(d)) store.extraDirs.push(d);
        }
        return { catalog: store.scanInstalled(), dirs: store.getSearchDirs() };
    case 'inspectModel':
        return store.inspect(String(params.source || ''), { folder: params.folder || undefined });
    case 'addModel': {
        const added = await run(params.jobId, (signal) => store.add(String(params.source || ''), {
            folder: params.folder || undefined,
            signal,
            onProgress: progress(params.jobId),
        }));
        return { added, catalog: store.listCatalog() };
    }
    case 'provisionModel': {
        const provisioned = await run(params.jobId, (signal) => store.provision(params.modelIdOrSpec, {
            signal,
            onProgress: progress(params.jobId),
        }));
        return { provisioned, catalog: store.listCatalog() };
    }
    case 'cancelModelAdd': {
        const ac = jobs.get(params.jobId);
        if (ac) ac.abort();
        return { cancelled: Boolean(ac) };
    }
    case 'unlinkModel':
        store.unlink(String(params.path || ''));
        return { catalog: store.listCatalog() };
    case 'describeControls':
        return require('../models/packs.js').describeControlsFor(store, String(params.model || ''));
    default:
        return undefined;
    }
}

module.exports = { handleModelCall };
