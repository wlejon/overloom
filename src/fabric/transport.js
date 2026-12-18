// Overloom Fabric — Unified Local (Worker Zero-Copy) + Remote (WebSocket) Transport Hub.
// The Studio talks ONLY to FabricHub; local and remote peers share one identical protocol.

'use strict';

const { HardwareRouter, WeightResidencyCache } = require('./router.js');
const { probeLocalHardware } = require('./hardware.js');
const { ModelStore } = require('./store.js');
const { FlowExecutor } = require('./executor.js');
const { createDefaultRegistry } = require('../models/registry.js');
const { base64ToBytes, bytesToBase64, serializeMediaForWire } = require('./remote_server.js');
const { FlowGraph } = require('../ir/graph.js');
const { decodeSplatCloud } = require('../ir/splat_cloud.js');
const { handleModelCall } = require('./model_rpc.js');
const { SessionHost, decodeStreamChunk } = require('./sessions.js');

/** An RPC failure as an Error, keeping the far side's `code` ('gated', 'not-found', ...). */
function rpcError(msg, fallback) {
    const e = new Error(msg.error || fallback);
    if (msg.code) e.code = msg.code;
    return e;
}

function decodeRemoteMedia(mediaValue) {
    if (!mediaValue || typeof mediaValue !== 'object') return mediaValue;
    const out = Object.assign({}, mediaValue);
    const p = mediaValue.payload;
    if (!p || typeof p !== 'object') return out;

    if (mediaValue.modality === 'list' && Array.isArray(p.items)) {
        out.payload = Object.assign({}, p, { items: p.items.map(decodeRemoteMedia) });
    } else if (p.pngBase64 && typeof bro !== 'undefined' && bro.image && typeof bro.image.decodeOriented === 'function') {
        const pngBytes = base64ToBytes(p.pngBase64);
        const decoded = bro.image.decodeOriented(pngBytes);
        const rgba = decoded.pixels || decoded.data || decoded;
        out.width = decoded.width;
        out.height = decoded.height;
        out.payload = Object.assign({}, p, {
            rgba,
            pngBytes,
            width: decoded.width,
            height: decoded.height,
        });
        delete out.payload.pngBase64;
    } else if (Array.isArray(p.frames)) {
        out.payload = Object.assign({}, p, {
            frames: p.frames.map((f) => {
                if (f.pngBase64 && typeof bro !== 'undefined' && bro.image && typeof bro.image.decodeOriented === 'function') {
                    const pngBytes = base64ToBytes(f.pngBase64);
                    const dec = bro.image.decodeOriented(pngBytes);
                    return {
                        index: f.index,
                        width: dec.width,
                        height: dec.height,
                        rgba: dec.pixels || dec.data || dec,
                        pngBytes,
                    };
                }
                return f;
            }),
        });
    } else if (p.pcmBase64) {
        const raw = base64ToBytes(p.pcmBase64);
        out.payload = Object.assign({}, p, {
            samples: new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4)),
        });
        delete out.payload.pcmBase64;
    }
    if (out.payload && out.payload.cloudWire) {
        out.payload = Object.assign({}, out.payload, { cloud: decodeSplatCloud(out.payload.cloudWire, base64ToBytes) });
        delete out.payload.cloudWire;
    }
    return out;
}

class LocalWorkerTransport {
    constructor(workerScriptPath = 'worker.js') {
        this.nodeId = 'local';
        this.workerScriptPath = workerScriptPath;
        this.worker = null;
        this.reqSeq = 1;
        this.pending = new Map();
        this.listeners = new Set();
        this.readyPromise = null;
    }

    start() {
        if (this.readyPromise) return this.readyPromise;
        this.readyPromise = new Promise((resolve, reject) => {
            const w = new Worker(this.workerScriptPath);
            this.worker = w;
            let settled = false;

            w.onmessage = (ev) => {
                const msg = ev.data || {};
                if (msg.kind === 'ready') {
                    if (!settled) {
                        settled = true;
                        resolve(msg);
                    }
                    return;
                }
                if (msg.kind === 'event') {
                    for (const fn of this.listeners) {
                        try { fn(msg.event); } catch (_) {}
                    }
                    return;
                }
                if (msg.kind === 'response') {
                    const p = this.pending.get(msg.reqId);
                    if (!p) return;
                    this.pending.delete(msg.reqId);
                    if (msg.ok) p.resolve(msg.result);
                    else p.reject(rpcError(msg, 'Worker RPC failed'));
                }
            };
            w.onerror = (err) => {
                if (!settled) {
                    settled = true;
                    reject(err instanceof Error ? err : new Error(String(err.message || err)));
                }
            };
        });
        return this.readyPromise;
    }

    onEvent(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    call(method, params = {}) {
        return this.start().then(() => new Promise((resolve, reject) => {
            const reqId = this.reqSeq++;
            this.pending.set(reqId, { resolve, reject });
            this.worker.postMessage({ reqId, method, params });
        }));
    }

    close() {
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
        }
        this.pending.clear();
    }
}

/**
 * In-process local transport fallback (useful for deterministic headless tests without spawning a Worker).
 */
class DirectLocalTransport {
    constructor(opts = {}) {
        this.nodeId = 'local';
        this.registry = opts.registry || createDefaultRegistry();
        this.store = opts.store || new ModelStore();
        const hw = probeLocalHardware('local', 'This machine');
        this.weightCache = opts.weightCache || new WeightResidencyCache({
            budgetBytes: hw.devices[0] ? hw.devices[0].budgetBytes : 8 * 1024 * 1024 * 1024,
        });
        this.executor = new FlowExecutor({
            registry: this.registry,
            store: this.store,
            weightCache: this.weightCache,
        });
        this.listeners = new Set();
        this.sessions = new SessionHost({
            registry: this.registry, store: this.store, weightCache: this.weightCache, executor: this.executor,
            emit: (evt) => this._emit(evt),
        });
    }

    async start() {
        return { hardware: probeLocalHardware('local', 'This machine'), blueprints: this.registry.describeAll() };
    }

    onEvent(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    _emit(evt) {
        for (const fn of this.listeners) {
            try { fn(evt); } catch (_) {}
        }
    }

    async call(method, params = {}) {
        if (method === 'probe') {
            return {
                hardware: probeLocalHardware('local', 'This machine'),
                cache: this.weightCache.summary(),
                blueprints: this.registry.describeAll(),
            };
        }
        const modelResult = await handleModelCall(this.store, method, params, (e) => this._emit(e), 'local', this.registry);
        if (modelResult !== undefined) return modelResult;
        const sessionResult = await this.sessions.call(method, params);
        if (sessionResult !== undefined) return sessionResult;
        if (method === 'cancelRun') {
            if (params.runId) this.executor.cancelRun(params.runId);
            else this.executor.cancelAll();
            return { ok: true };
        }
        if (method === 'clearCache') {
            this.executor.clearMemo();
            if (params.includeWeights) this.weightCache.clear(Boolean(params.includePinned));
            return { cache: this.weightCache.summary() };
        }
        if (method === 'evictModel') {
            return { ok: this.weightCache.evict(params.key), cache: this.weightCache.summary() };
        }
        if (method === 'runFlow') {
            const execRes = await this.executor.execute(params.graph, {
                runId: params.runId,
                targetNodeIds: params.targetNodeIds,
                deviceMap: params.deviceMap,
                bypassCache: params.bypassCache,
                externalOutputs: params.externalOutputs,
                onEvent: (evt) => this._emit(evt),
            });
            const packed = {};
            for (const [nid, pm] of execRes.results.entries()) packed[nid] = pm;
            return {
                runId: execRes.runId,
                cancelled: execRes.cancelled,
                metrics: execRes.metrics,
                results: packed,
                hardware: probeLocalHardware('local', 'This machine'),
                cache: this.weightCache.summary(),
            };
        }
        throw new Error(`Unknown direct transport method: ${method}`);
    }

    close() {
        this.sessions.stopAll();
        this.executor.clearMemo();
        this.weightCache.clear(true);
    }
}

class RemotePeerTransport {
    constructor({ url, token = '', label = '' }) {
        this.url = url;
        this.token = token;
        this.label = label || url;
        this.nodeId = null;
        this.ws = null;
        this.reqSeq = 1;
        this.pending = new Map();
        this.listeners = new Set();
        this.connected = false;
    }

    onEvent(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    connect() {
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(this.url);
            this.ws = ws;
            let settled = false;

            ws.onopen = async () => {
                try {
                    const authRes = await this._rawCall('auth', { token: this.token });
                    this.nodeId = authRes.nodeId;
                    this.connected = true;
                    if (!settled) {
                        settled = true;
                        resolve(authRes);
                    }
                } catch (err) {
                    if (!settled) {
                        settled = true;
                        reject(err);
                    }
                }
            };

            ws.onmessage = (ev) => {
                let msg;
                try {
                    msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data));
                } catch (_) { return; }

                if (msg.kind === 'event') {
                    const evt = msg.event;
                    if (evt.type === 'node:preview' && evt.preview && evt.preview.pngBase64 &&
                        typeof bro !== 'undefined' && bro.image && typeof bro.image.decodeOriented === 'function') {
                        const pngBytes = base64ToBytes(evt.preview.pngBase64);
                        const dec = bro.image.decodeOriented(pngBytes);
                        evt.preview = Object.assign({}, evt.preview, {
                            rgba: dec.pixels || dec.data || dec,
                            pngBytes,
                            width: dec.width,
                            height: dec.height,
                        });
                        delete evt.preview.pngBase64;
                    }
                    if (evt.type === 'session:stream') evt.chunk = decodeStreamChunk(evt.chunk);
                    for (const fn of this.listeners) {
                        try { fn(evt); } catch (_) {}
                    }
                    return;
                }

                if (msg.kind === 'response') {
                    const p = this.pending.get(msg.reqId);
                    if (!p) return;
                    this.pending.delete(msg.reqId);
                    if (msg.ok) p.resolve(msg.result);
                    else p.reject(rpcError(msg, 'Remote RPC error'));
                }
            };

            ws.onerror = () => {
                if (!settled) {
                    settled = true;
                    reject(new Error(`Failed to connect to Overloom server at ${this.url}`));
                }
            };

            ws.onclose = () => {
                this.connected = false;
                for (const p of this.pending.values()) {
                    p.reject(new Error('Remote peer disconnected'));
                }
                this.pending.clear();
                for (const fn of this.listeners) {
                    try { fn({ type: 'peer:disconnected', nodeId: this.nodeId, url: this.url }); } catch (_) {}
                }
            };
        });
    }

    _rawCall(method, params = {}) {
        return new Promise((resolve, reject) => {
            if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
                reject(new Error(`Remote peer ${this.url} is not connected`));
                return;
            }
            const reqId = this.reqSeq++;
            this.pending.set(reqId, { resolve, reject });
            this.ws.send(JSON.stringify({ reqId, method, params }));
        });
    }

    async call(method, params = {}) {
        const res = await this._rawCall(method, params);
        if (method === 'runFlow' && res && res.results) {
            for (const [nid, portMap] of Object.entries(res.results)) {
                for (const [pname, mval] of Object.entries(portMap)) {
                    res.results[nid][pname] = decodeRemoteMedia(mval);
                }
            }
        }
        return res;
    }

    pushAsset(modelId, relPath, bytes) {
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        return this._rawCall('pushAsset', {
            modelId,
            relPath,
            bytesBase64: bytesToBase64(u8),
        });
    }

    close() {
        if (this.ws) {
            try { this.ws.close(1000, 'Client disconnect'); } catch (_) {}
            this.ws = null;
        }
        this.connected = false;
    }
}

/**
 * FabricHub: The single orchestrator the Studio talks to.
 * Unifies Node 0 (Local Worker zero-copy) and Nodes 1..N (Remote bro-server peers)
 * behind HardwareRouter placement + hybrid local/remote execution.
 */
class FabricHub {
    constructor(opts = {}) {
        this.useWorker = opts.useWorker !== false && typeof Worker === 'function';
        this.local = this.useWorker
            ? new LocalWorkerTransport(opts.workerScript || 'worker.js')
            : new DirectLocalTransport(opts);
        this.remotes = new Map(); // nodeId -> RemotePeerTransport
        this.router = new HardwareRouter();
        this.blueprints = new Map(); // id -> descriptor
        this.catalogs = new Map(); // nodeId -> catalog[]
        this.caches = new Map(); // nodeId -> weightCache summary
        this.preferRemoteForModels = false;
        this.listeners = new Set();

        this.local.onEvent((evt) => this._emit(evt));
    }

    onEvent(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    _emit(evt) {
        for (const fn of this.listeners) {
            try { fn(evt); } catch (_) {}
        }
    }

    async init() {
        await this.local.start();
        const probe = await this.local.call('probe');
        this._ingestProbe('local', probe);
        // bro's own model folders (BRO_MODELS, the models.dirs setting) are
        // known only in the main realm; the Worker is told them.
        const broDirs = typeof bro !== 'undefined' && bro.models && Array.isArray(bro.models.dirs) ? bro.models.dirs : [];
        const scan = await this.local.call('scanModels', { extraDirs: broDirs });
        this._ingestCatalog('local', scan.catalog || [], scan.blueprints);
        return {
            nodes: this.router.listNodes(),
            blueprints: Array.from(this.blueprints.values()),
            catalog: this.catalogs.get('local'),
        };
    }

    _ingestCatalog(nodeId, catalog, blueprints = null) {
        // A machine's models come with their steps (models/arch): all of them, so a step the
        // machine no longer gives (its model forgotten or deleted) goes, unless another
        // machine still has it.
        if (Array.isArray(blueprints)) {
            if (!this._stepsByNode) this._stepsByNode = new Map();
            const now = new Set(blueprints.map((bp) => bp.id));
            for (const id of this._stepsByNode.get(nodeId) || []) {
                if (now.has(id)) continue;
                const elsewhere = [...this._stepsByNode].some(([n, ids]) => n !== nodeId && ids.has(id));
                if (!elsewhere) this.blueprints.delete(id);
            }
            this._stepsByNode.set(nodeId, now);
            for (const bp of blueprints) this.blueprints.set(bp.id, bp);
        }
        const list = Array.isArray(catalog) ? catalog : [];
        this.catalogs.set(nodeId, list);
        this.router.setInstalledModels(nodeId, list.filter((m) => m && m.installed).map((m) => m.id));
    }

    _ingestProbe(nodeId, probe) {
        if (!probe) return;
        const residentKeys = (probe.cache && Array.isArray(probe.cache.resident))
            ? probe.cache.resident.map((r) => `${r.modelId}@${r.deviceIndex}`)
            : [];
        if (probe.hardware) {
            this.router.upsertNode(probe.hardware, residentKeys);
        }
        if (probe.cache) this.caches.set(nodeId, probe.cache);
        if (Array.isArray(probe.blueprints)) {
            for (const bp of probe.blueprints) this.blueprints.set(bp.id, bp);
        }
    }

    async refreshTopology() {
        const lp = await this.local.call('probe');
        this._ingestProbe('local', lp);
        for (const [id, peer] of this.remotes.entries()) {
            if (!peer.connected) continue;
            try {
                const rp = await peer.call('probe');
                this._ingestProbe(id, rp);
            } catch (_) {}
        }
        return this.router.listNodes();
    }

    async connectRemote(url, token = '', label = '') {
        const peer = new RemotePeerTransport({ url, token, label });
        peer.onEvent((evt) => {
            if (evt.type === 'peer:disconnected' && peer.nodeId) {
                this.remotes.delete(peer.nodeId);
                this.router.removeNode(peer.nodeId);
            }
            this._emit(evt);
        });
        const auth = await peer.connect();
        this.remotes.set(peer.nodeId, peer);
        this._ingestProbe(peer.nodeId, auth);
        if (Array.isArray(auth.catalog)) this._ingestCatalog(peer.nodeId, auth.catalog);
        this._emit({ type: 'peer:connected', nodeId: peer.nodeId, hardware: auth.hardware });
        return auth;
    }

    disconnectRemote(nodeId) {
        const peer = this.remotes.get(nodeId);
        if (!peer) return false;
        peer.close();
        this.remotes.delete(nodeId);
        this.router.removeNode(nodeId);
        this.catalogs.delete(nodeId);
        return true;
    }

    getTransport(nodeId) {
        if (!nodeId || nodeId === 'local') return this.local;
        return this.remotes.get(nodeId) || this.local;
    }

    async scanModels(nodeId = 'local') {
        const res = await this.getTransport(nodeId).call('scanModels');
        this._ingestCatalog(nodeId, res.catalog || [], res.blueprints);
        return res;
    }

    /** Install a catalog model (by id) on `nodeId`; progress arrives as 'model:progress' events with `jobId`. */
    async provisionModel(nodeId, modelIdOrSpec, opts = {}) {
        const res = await this.getTransport(nodeId).call('provisionModel', { modelIdOrSpec, jobId: opts.jobId });
        if (Array.isArray(res.catalog)) this._ingestCatalog(nodeId, res.catalog, res.blueprints);
        return res;
    }

    /** What a typed model source is, as `nodeId` sees it (its disk, its Hugging Face token). */
    inspectModel(nodeId, source, opts = {}) {
        return this.getTransport(nodeId).call('inspectModel', { source, folder: opts.folder });
    }

    /** Model `model`'s control pack on machine `nodeId`: { pack, variant } (models/packs.js). */
    describeControls(nodeId, model) {
        return this.getTransport(nodeId).call('describeControls', { model });
    }

    // ── Live steps (sessions.js). Their streams and state arrive as hub events:
    // session:stream { sessionId, port, chunk }, session:event, session:state, session:ended.

    /** Start live step `nodeId` of `graph` on machine `machineId`: { sessionId, streams }. */
    startSession(machineId, sessionId, graph, nodeId, deviceMap = {}) {
        return this.getTransport(machineId).call('startSession', { sessionId, graph, nodeId, deviceMap });
    }

    /** Hand a running live step its newest params and inputs (latest wins). */
    updateSession(machineId, sessionId, graph, deviceMap = {}) {
        return this.getTransport(machineId).call('updateSession', { sessionId, graph, deviceMap });
    }

    /** How many samples of its stream have been played. */
    sessionPlayhead(machineId, sessionId, samples, port) {
        return this.getTransport(machineId).call('sessionPlayhead', { sessionId, samples, port });
    }

    sessionAct(machineId, sessionId, action, args) {
        return this.getTransport(machineId).call('sessionAct', { sessionId, action, args });
    }

    stopSession(machineId, sessionId) {
        return this.getTransport(machineId).call('stopSession', { sessionId });
    }

    /** Download (or link) a model on `nodeId`. */
    async addModel(nodeId, source, opts = {}) {
        const res = await this.getTransport(nodeId).call('addModel', { source, jobId: opts.jobId, folder: opts.folder });
        if (Array.isArray(res.catalog)) this._ingestCatalog(nodeId, res.catalog, res.blueprints);
        return res;
    }

    cancelModelAdd(nodeId, jobId) {
        return this.getTransport(nodeId).call('cancelModelAdd', { jobId });
    }

    async unlinkModel(nodeId, p) {
        const res = await this.getTransport(nodeId).call('unlinkModel', { path: p });
        if (Array.isArray(res.catalog)) this._ingestCatalog(nodeId, res.catalog, res.blueprints);
        return res;
    }

    /**
     * Routes every node in the FlowGraph using HardwareRouter and executes it across
     * local zero-copy GPU and/or connected remote bro-server peers (including hybrid splits).
     */
    /** Where each node of `graph` would run now: { order, routePlan: { nodeId: route } }. */
    planRoutes(graph, targetNodeIds = null) {
        const order = graph.topoSort(targetNodeIds || null);
        const routePlan = {};
        for (const nid of order) {
            const irNode = graph.getNode(nid);
            const bp = this.blueprints.get(irNode.blueprint) || null;
            const upstreamNodeIds = graph.incomingEdges(nid)
                .filter((e) => !e.loop && routePlan[e.fromNode])
                .map((e) => routePlan[e.fromNode].nodeId);
            routePlan[nid] = this.router.routeNode(irNode, bp, {
                upstreamNodeIds,
                preferRemoteForModels: this.preferRemoteForModels,
            });
        }
        return { order, routePlan };
    }

    async runFlow(graphOrJson, opts = {}) {
        const graph = graphOrJson instanceof FlowGraph ? graphOrJson : FlowGraph.fromJSON(graphOrJson);
        const runId = opts.runId || `run_${Date.now().toString(36)}`;
        const { order, routePlan } = this.planRoutes(graph, opts.targetNodeIds || null);

        // Fast path: all nodes routed to one single execution node (either local or one remote).
        const uniqueTargets = new Set(Object.values(routePlan).map((r) => r.nodeId));
        if (uniqueTargets.size === 1) {
            const target = uniqueTargets.values().next().value;
            const deviceMap = {};
            for (const [nid, r] of Object.entries(routePlan)) deviceMap[nid] = r.deviceIndex;
            const res = await this.getTransport(target).call('runFlow', {
                graph: graph.toSnapshotJSON(),
                runId,
                targetNodeIds: opts.targetNodeIds || null,
                deviceMap,
                bypassCache: Boolean(opts.bypassCache),
            });
            this._ingestProbe(target, { hardware: res.hardware, cache: res.cache });
            return Object.assign(res, { routePlan });
        }

        // Hybrid multi-node execution: execute contiguous stages per target node in topo order.
        const mergedResults = {};
        const mergedTimings = {};
        let nodesExecuted = 0;
        let nodesCached = 0;
        const startedAt = Date.now();

        for (const nid of order) {
            const target = routePlan[nid].nodeId;
            const isRemoteTarget = target !== 'local';
            const extInputs = {};
            for (const e of graph.incomingEdges(nid)) {
                if (e.loop) continue;
                const srcMap = mergedResults[e.fromNode];
                if (!srcMap) continue;
                extInputs[e.fromNode] = {};
                for (const [pname, mv] of Object.entries(srcMap)) {
                    if (isRemoteTarget) {
                        extInputs[e.fromNode][pname] = serializeMediaForWire(mv);
                    } else if (mv && mv.payload && mv.payload.tensor) {
                        // Keep Main's GpuTensor alive for Stage presentation; pass RGBA/metadata to Worker.
                        const pCopy = Object.assign({}, mv.payload);
                        delete pCopy.tensor;
                        extInputs[e.fromNode][pname] = Object.assign({}, mv, { payload: pCopy });
                    } else {
                        extInputs[e.fromNode][pname] = mv;
                    }
                }
            }
            const res = await this.getTransport(target).call('runFlow', {
                graph: graph.toSnapshotJSON(),
                runId,
                targetNodeIds: [nid],
                deviceMap: { [nid]: routePlan[nid].deviceIndex },
                bypassCache: Boolean(opts.bypassCache),
                externalOutputs: extInputs,
            });
            this._ingestProbe(target, { hardware: res.hardware, cache: res.cache });
            if (res.cancelled) {
                return { runId, cancelled: true, results: mergedResults, routePlan, metrics: { totalElapsedMs: Date.now() - startedAt } };
            }
            if (res.results && res.results[nid]) mergedResults[nid] = res.results[nid];
            nodesExecuted += (res.metrics && res.metrics.nodesExecuted) || 0;
            nodesCached += (res.metrics && res.metrics.nodesCached) || 0;
            Object.assign(mergedTimings, (res.metrics && res.metrics.nodeTimingsMs) || {});
        }

        return {
            runId,
            cancelled: false,
            results: mergedResults,
            routePlan,
            metrics: {
                runId,
                startedAt,
                totalElapsedMs: Date.now() - startedAt,
                nodesExecuted,
                nodesCached,
                nodeTimingsMs: mergedTimings,
            },
        };
    }

    async cancelRun(runId) {
        await this.local.call('cancelRun', { runId });
        for (const peer of this.remotes.values()) {
            if (peer.connected) {
                try { await peer.call('cancelRun', { runId }); } catch (_) {}
            }
        }
    }

    close() {
        this.local.close();
        for (const peer of this.remotes.values()) peer.close();
        this.remotes.clear();
    }
}

module.exports = {
    FabricHub,
    LocalWorkerTransport,
    DirectLocalTransport,
    RemotePeerTransport,
};
