// Overloom Fabric — live sessions: the engine of a stream step that keeps running on
// the machine with its model (YuE2 making music), beside the steps that share its
// weights; the step's stream side in the page (fabric/streams.js, ctx.session) plays
// what it makes and hands it the flow's edits.
//
// Such a blueprint has, besides open(ctx) for the page, start(ctx) returning a handle:
//
//   handle.update({ params, inputs })   the step's newest params and inputs;
//                                       latest value wins, so edits made while
//                                       one is being applied collapse into one
//   handle.setPlayhead(samples, port)   how much of a stream the listener has played
//   handle.act(action, args)            a one-off (branch, commit, save a clip)
//   handle.stop()                       end it
//
// and ctx, besides what a run gets (params, inputs, store, weightCache,
// deviceIndex), carries:
//
//   ctx.emitStream(port, chunk)   audio: { channels: Float32Array[], sampleRate, sample0 }
//   ctx.emitEvent(event)          something that happened, for the studio to show
//   ctx.emitState(state)          the session's state now (replaces the last)
//   ctx.end(error?)               it ended by itself
//
// Its inputs are computed as a run would compute them (the executor, with its
// cache), so an update after an upstream edit reruns only what changed.
//
// Events out (emit): session:stream, session:event, session:state, session:ended.
// The same SessionHost serves the Worker and a GPU server (remote_server.js).

'use strict';

const { FlowGraph } = require('../ir/graph.js');

function bytesToBase64(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
}

function base64ToBytes(b64) {
    const s = atob(b64);
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
}

/** A stream chunk as JSON (for a websocket): each channel's float32 bytes in base64. */
function encodeStreamChunk(chunk) {
    return {
        sampleRate: chunk.sampleRate,
        sample0: chunk.sample0,
        channels64: chunk.channels.map((c) => bytesToBase64(new Uint8Array(c.buffer, c.byteOffset, c.byteLength))),
    };
}

function decodeStreamChunk(wire) {
    if (!wire || !Array.isArray(wire.channels64)) return wire;
    return {
        sampleRate: wire.sampleRate,
        sample0: wire.sample0,
        channels: wire.channels64.map((b) => {
            const u8 = base64ToBytes(b);
            return new Float32Array(u8.buffer, u8.byteOffset, u8.byteLength >> 2);
        }),
    };
}

class SessionHost {
    /**
     * @param {{registry, store, weightCache, executor, emit: function(object), wire?: boolean}} opts
     *   wire: stream chunks leave as JSON (encodeStreamChunk), for a websocket
     */
    constructor({ registry, store, weightCache, executor, emit, wire = false }) {
        this.registry = registry;
        this.store = store;
        this.weightCache = weightCache;
        this.executor = executor;
        this.emit = emit;
        this.wire = wire;
        this.sessions = new Map();
    }

    /** Handles a session method; undefined for any other. */
    async call(method, params = {}) {
        switch (method) {
        case 'startSession': return this.start(params);
        case 'updateSession': return this.update(params);
        case 'sessionPlayhead': return this.playhead(params);
        case 'sessionAct': return this.act(params);
        case 'stopSession': return this.stop(params.sessionId);
        case 'listSessions':
            return { sessions: Array.from(this.sessions.values()).map((s) => ({ sessionId: s.id, nodeId: s.nodeId, blueprint: s.bpId })) };
        default: return undefined;
        }
    }

    // The node's params and its inputs, computed by the executor.
    async _resolve(graphJson, nodeId, deviceMap) {
        const graph = graphJson instanceof FlowGraph ? graphJson : FlowGraph.fromJSON(graphJson);
        const node = graph.getNode(nodeId);
        if (!node) throw new Error(`There is no step '${nodeId}' in this flow.`);
        // What other stream steps feed it (a button's presses, live sound) stays in the page,
        // where the step's stream side reads it; the engine here gets the cached inputs.
        const streamed = (id) => {
            const n = graph.getNode(id);
            const bp = n ? this.registry.get(n.blueprint) : null;
            return Boolean(bp && bp.kind === 'stream');
        };
        const edges = graph.incomingEdges(nodeId).filter((e) => !e.loop && !streamed(e.fromNode));
        const inputs = {};
        if (edges.length) {
            const upstream = Array.from(new Set(edges.map((e) => e.fromNode)));
            const res = await this.executor.execute(graph, { targetNodeIds: upstream, deviceMap });
            if (res.cancelled) throw new Error('The steps feeding this one were cancelled.');
            for (const e of edges) {
                const out = res.results.get(e.fromNode);
                if (out && out[e.fromPort] !== undefined) inputs[e.toPort] = out[e.fromPort];
            }
        }
        return { node, params: node.params || {}, inputs };
    }

    async start({ sessionId, graph, nodeId, deviceMap = {} }) {
        if (!sessionId) throw new Error('startSession needs a sessionId');
        if (this.sessions.has(sessionId)) await this.stop(sessionId);
        const { node, params, inputs } = await this._resolve(graph, nodeId, deviceMap);
        const bp = this.registry.get(node.blueprint);
        if (!bp || typeof bp.start !== 'function') {
            throw new Error(`'${node.title || node.blueprint}' is not a live step.`);
        }
        const s = { id: sessionId, nodeId, bpId: bp.id, handle: null, next: null, updating: false, ended: false };
        this.sessions.set(sessionId, s);
        const emit = (evt) => { if (!s.ended) this.emit(Object.assign({ sessionId, nodeId }, evt)); };
        const ctx = {
            sessionId,
            nodeId,
            node,
            params,
            inputs,
            deviceIndex: typeof deviceMap[nodeId] === 'number' ? deviceMap[nodeId] : 0,
            store: this.store,
            weightCache: this.weightCache,
            emitStream: (port, chunk) => emit({ type: 'session:stream', port, chunk: this.wire ? encodeStreamChunk(chunk) : chunk }),
            emitEvent: (event) => emit({ type: 'session:event', event }),
            emitState: (state) => emit({ type: 'session:state', state }),
            emitProgress: (done, total, label) => emit({ type: 'session:event', event: { kind: 'progress', done, total, text: label || '' } }),
            end: (error) => this._ended(s, error),
        };
        try {
            s.handle = await bp.start(ctx);
        } catch (e) {
            this.sessions.delete(sessionId);
            throw e;
        }
        return { sessionId, nodeId, streams: bp.streams || [] };
    }

    // Latest value wins: an update that arrives while one is applied replaces
    // any waiting one, and the loop applies only the newest.
    async update({ sessionId, graph, deviceMap = {} }) {
        const s = this.sessions.get(sessionId);
        if (!s) return { ok: false, code: 'no-session' };
        s.next = { graph, deviceMap };
        if (s.updating) return { ok: true, queued: true };
        s.updating = true;
        try {
            while (s.next && !s.ended) {
                const job = s.next;
                s.next = null;
                const { params, inputs } = await this._resolve(job.graph, s.nodeId, job.deviceMap);
                if (s.handle && typeof s.handle.update === 'function') await s.handle.update({ params, inputs });
            }
        } finally {
            s.updating = false;
        }
        return { ok: true };
    }

    playhead({ sessionId, samples, port }) {
        const s = this.sessions.get(sessionId);
        if (s && s.handle && typeof s.handle.setPlayhead === 'function') s.handle.setPlayhead(Number(samples) || 0, port);
        return { ok: Boolean(s) };
    }

    async act({ sessionId, action, args }) {
        const s = this.sessions.get(sessionId);
        if (!s) return { ok: false, code: 'no-session' };
        if (!s.handle || typeof s.handle.act !== 'function') throw new Error('This live step takes no actions.');
        return { ok: true, result: await s.handle.act(String(action || ''), args || {}) };
    }

    async stop(sessionId) {
        const s = this.sessions.get(sessionId);
        if (!s) return { ok: false };
        try { if (s.handle && typeof s.handle.stop === 'function') await s.handle.stop(); } catch (_) {}
        this._ended(s, null);
        return { ok: true };
    }

    async stopAll() {
        for (const id of Array.from(this.sessions.keys())) await this.stop(id);
    }

    _ended(s, error) {
        if (s.ended) return;
        this.emit({ type: 'session:ended', sessionId: s.id, nodeId: s.nodeId, error: error ? String(error.message || error) : '' });
        s.ended = true;
        this.sessions.delete(s.id);
    }
}

module.exports = { SessionHost, encodeStreamChunk, decodeStreamChunk };
