// Overloom Fabric — the streaming regime: steps that run on every chunk of sound or
// frame of picture, live, beside the steps that run once and are cached.
//
// A stream blueprint has kind 'stream' and, in place of run(ctx), open(ctx) returning a
// handle:
//
//   handle.tick({ inputs, params, now }) -> outputs | null
//       called once per frame of the page, in the flow's order. `inputs` are the newest
//       values on its wires: a stream step's output from this tick (or the last one it
//       made), a cached step's value. Returning null means nothing new this tick (a
//       camera with no new frame); downstream steps then tick only if something else
//       changed for them.
//   handle.close()
//
// ctx: { node, params, gpu: bro.kernel or null, modelPath(id): the folder of an installed
// model on this machine, or null }. A source (the microphone, what the
// machine plays, a camera, the screen) takes what arrived since the last tick. Audio
// is { samples: Float32Array, sampleRate } a tick; a picture is an image value whose
// payload holds an RGBA8 KernelBuffer (gpu) on the GPU, one u32 a pixel, so a frame
// goes from step to step without leaving the GPU.
//
// A cached step wired into a stream step is computed as a run would compute it (the
// host's valueOf, which runs only what that value needs) when streaming starts and
// when it is edited; a stream step's params are read live every tick.
//
// Runs in the page (the sources deliver there). DOM-free.

'use strict';

class StreamRunner {
    /**
     * host: {
     *   registry,
     *   valueOf(graph, node, port) -> Promise<value|null>   a cached step's value on node's port
     *   onTick(results, stats)   after each tick: Map nodeId -> { port: value } (this tick's or last)
     *   onError(err, nodeId)     a step failed; streaming has stopped
     *   modelPath(id)            optional: an installed model's folder on this machine
     * }
     */
    constructor(host) {
        this.host = host;
        this.graph = null;
        this.order = [];        // stream node ids in flow order
        this.handles = new Map();
        this.latest = new Map(); // nodeId -> outputs (last made)
        this.fresh = new Set();  // nodeIds that made something this tick
        this.cached = new Map(); // `${nodeId}.${port}` -> value from a cached step
        this.running = false;
        this.ticks = 0;
        this.tickMs = 0;
        this.startedAt = 0;
    }

    /** Whether `graph` has a stream step. */
    static hasStreams(graph, registry) {
        for (const node of graph.nodes.values()) {
            const bp = registry.get(node.blueprint);
            if (bp && bp.kind === 'stream' && !node.disabled) return true;
        }
        return false;
    }

    async start(graph) {
        await this.stop();
        this.graph = graph;
        const reg = this.host.registry;
        const all = graph.topoSort(null, null);
        this.order = all.filter((id) => {
            const bp = reg.get(graph.getNode(id).blueprint);
            return bp && bp.kind === 'stream' && !graph.getNode(id).disabled;
        });
        await this.refreshCached();
        const gpu = typeof bro !== 'undefined' && bro.kernel && bro.kernel.gpu ? bro.kernel : null;
        for (const id of this.order) {
            const node = graph.getNode(id);
            const bp = reg.get(node.blueprint);
            try {
                const modelPath = (mid) => (this.host.modelPath ? this.host.modelPath(mid) : null);
                this.handles.set(id, await bp.open({ node, params: node.params || {}, gpu, modelPath }));
            } catch (err) {
                await this.stop();
                this.host.onError(err, id);
                return false;
            }
        }
        this.running = true;
        this.ticks = 0;
        this.startedAt = Date.now();
        return true;
    }

    /** The values cached steps hand to stream steps, computed again (after an edit upstream). */
    async refreshCached() {
        const graph = this.graph;
        if (!graph) return;
        const streamIds = new Set(this.order);
        const next = new Map();
        for (const id of this.order) {
            const node = graph.getNode(id);
            for (const e of graph.incomingEdges(id)) {
                if (streamIds.has(e.fromNode)) continue;
                next.set(`${id}.${e.toPort}`, await this.host.valueOf(graph, node, e.toPort));
            }
        }
        this.cached = next;
    }

    /** One pass over the stream steps; call once per frame. */
    tick() {
        if (!this.running) return;
        const t0 = Date.now();
        const graph = this.graph;
        this.fresh = new Set();
        for (const id of this.order) {
            const node = graph.getNode(id);
            if (!node) continue;
            const inputs = {};
            let changed = false;
            for (const e of graph.incomingEdges(id)) {
                if (this.handles.has(e.fromNode)) {
                    const out = this.latest.get(e.fromNode);
                    if (out && out[e.fromPort] !== undefined) inputs[e.toPort] = out[e.fromPort];
                    if (this.fresh.has(e.fromNode)) changed = true;
                } else {
                    const v = this.cached.get(`${id}.${e.toPort}`);
                    if (v !== undefined && v !== null) inputs[e.toPort] = v;
                }
            }
            let out;
            try {
                out = this.handles.get(id).tick({ inputs, params: node.params || {}, now: t0, changed });
            } catch (err) {
                this.stop();
                this.host.onError(err, id);
                return;
            }
            if (out) {
                this.latest.set(id, out);
                this.fresh.add(id);
            }
        }
        this.ticks++;
        this.tickMs = this.tickMs * 0.9 + (Date.now() - t0) * 0.1;
        this.host.onTick(this.latest, this.stats());
    }

    stats() {
        const secs = Math.max(0.001, (Date.now() - this.startedAt) / 1000);
        return { ticks: this.ticks, tickMs: this.tickMs, seconds: secs, fresh: this.fresh };
    }

    async stop() {
        this.running = false;
        for (const h of this.handles.values()) {
            try { if (h && h.close) await h.close(); } catch (_) {}
        }
        this.handles.clear();
        this.latest.clear();
        this.fresh = new Set();
    }
}

module.exports = { StreamRunner };
