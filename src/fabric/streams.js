// Overloom Fabric — the streaming regime: steps that run on every chunk of sound or
// frame of picture, live, beside the steps that run once and are cached.
//
// A stream blueprint has kind 'stream' and, in place of run(ctx), open(ctx) returning a
// handle:
//
//   handle.tick({ inputs, params, now, time, rendering }) -> outputs | null
//       called once per frame of the page, in the flow's order. A step may return only
//       the ports it has something new on; each port keeps its newest value, and `changed`
//       says whether a port wired into it made something new this tick. `time` is the stream's
//       clock in seconds from its start: the wall clock while live, and the frame's own
//       time in a render (rendering: true), which runs frame by frame as fast as the
//       steps go and never drops one. `inputs` are the newest
//       values on its wires: a stream step's output from this tick (or the last one it
//       made), a cached step's value. Returning null means nothing new this tick (a
//       camera with no new frame); downstream steps then tick only if something else
//       changed for them.
//   handle.close()
//   handle.length      optional: seconds this step has to play (a timeline); a render
//                      runs to the longest
//   handle.finish()    optional, async: a render reached its end (write the file)
//
// ctx: { node, params, gpu: bro.kernel or null, modelPath(id): the folder of an installed
// model on this machine, or null, render: { fps } when the run is a render, else null,
// inputs: the cached steps' values on its wires as streaming starts,
// session(): a Promise of the step's engine (its blueprint's start(), fabric/sessions.js)
// running on the machine with its model: { onChunk, onState, onEvent, onEnded handlers,
// update(), act(action, args), playhead(samples), close() },
// keep(value, label): keeps a value (a song, the last seconds heard) as a take,
// wired: the names of its outputs something is wired to,
// again(port, n): a Promise of what is wired into `port` made again, the steps making it
// run with their seeds moved on by n (n = 0 is the value as it is) }.
// handle.upstreamChanged(ports), optional: a step upstream of these inputs was edited
// (their values are being made again).
// A source (the microphone, what the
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
     *   openSession(graph, node) optional: the step's engine on its model's machine
     *   keep(value, label, node) optional: keep a value as a take
     *   valueAgain(graph, node, port, n) optional: what is wired into node's port, made again
     *                            with the seeds of the steps making it moved on by n
     * }
     */
    constructor(host) {
        this.host = host;
        this.graph = null;
        this.order = [];        // stream node ids in flow order
        this.handles = new Map();
        this.latest = new Map(); // nodeId -> outputs (last made)
        this.fresh = new Set();  // nodeIds that made something this tick
        this.freshPorts = new Set(); // `${nodeId}.${port}` made this tick
        this.cached = new Map(); // `${nodeId}.${port}` -> value from a cached step
        this.running = false;
        this.ticks = 0;
        this.tickMs = 0;
        this.stepMs = new Map(); // nodeId -> ms a tick, smoothed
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

    /** opts.render: { fps } when this start is for a render (the steps are told at open). */
    async start(graph, opts = {}) {
        await this.stop();
        this.rendering = Boolean(opts.render);
        const render = opts.render || null;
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
                const inputs = {};
                for (const [k, v] of this.cached) if (k.startsWith(`${id}.`) && v) inputs[k.slice(id.length + 1)] = v;
                const session = () => {
                    if (!this.host.openSession) throw new Error(`${node.title || bp.title} needs the studio to run its model.`);
                    return this.host.openSession(graph, node);
                };
                const keep = (value, label) => (this.host.keep ? this.host.keep(value, label, node) : null);
                const wired = new Set(graph.outgoingEdges(id).map((e) => e.fromPort));
                const again = (port, n) => {
                    if (!this.host.valueAgain) return Promise.reject(new Error('This studio cannot make a value again.'));
                    return this.host.valueAgain(this.graph, this.graph.getNode(id), port, n);
                };
                this.handles.set(id, await bp.open({ node, params: node.params || {}, gpu, modelPath, render, inputs, session, keep, wired, again }));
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
        const reg = this.host.registry;
        for (const id of this.order) {
            const node = graph.getNode(id);
            const bp = reg.get(node.blueprint);
            for (const e of graph.incomingEdges(id)) {
                if (streamIds.has(e.fromNode)) continue;
                // An input the step makes itself (again()) is not made for it here.
                const port = bp && (bp.inputs || []).find((p) => p.name === e.toPort);
                if (port && port.makesItself) continue;
                next.set(`${id}.${e.toPort}`, await this.host.valueOf(graph, node, e.toPort));
            }
        }
        this.cached = next;
    }

    /**
     * Step `nodeId` (not a stream step) was edited: each stream step it feeds, directly or
     * through others, hears of it at once (upstreamChanged(ports): the inputs it reaches),
     * before what it feeds is made again.
     */
    edited(nodeId) {
        const graph = this.graph;
        if (!graph || !this.running) return;
        const reach = new Map(); // stream id -> Set of its ports the edit reaches
        const seen = new Set();
        const walk = (id) => {
            if (seen.has(id)) return;
            seen.add(id);
            for (const e of graph.outgoingEdges(id)) {
                if (this.handles.has(e.toNode)) {
                    if (!reach.has(e.toNode)) reach.set(e.toNode, new Set());
                    reach.get(e.toNode).add(e.toPort);
                } else walk(e.toNode);
            }
        };
        walk(nodeId);
        for (const [id, ports] of reach) {
            const h = this.handles.get(id);
            if (h && typeof h.upstreamChanged === 'function') h.upstreamChanged([...ports]);
        }
    }

    /**
     * Run the flow offline, frame by frame on its own clock: `fps` frames a second for
     * `seconds` (default: the longest step's length). onFrame(i, n) after each frame;
     * yields to the page between frames. Resolves when every step has finished.
     */
    async render(graph, { fps = 30, seconds = 0, onFrame = null, shouldStop = null, beforeClose = null } = {}) {
        if (!(await this.start(graph, { render: { fps } }))) return false;
        let length = seconds;
        if (!length) for (const h of this.handles.values()) if (h && h.length > length) length = h.length;
        if (!length) { await this.stop(); throw new Error('Nothing here has a length to render (wire in a Timeline).'); }
        const n = Math.max(1, Math.round(length * fps));
        try {
            for (let i = 0; i < n && this.running; i++) {
                if (shouldStop && shouldStop()) break;
                this.tick(i / fps);
                if (onFrame) onFrame(i, n);
                await new Promise((r) => setTimeout(r, 0));
            }
            if (!this.running) return false;
            for (const h of this.handles.values()) if (h && h.finish) await h.finish();
            if (beforeClose) beforeClose();
        } finally {
            this.rendering = false;
            await this.stop();
        }
        return true;
    }

    /** Move the live clock to `seconds` (a timeline's playhead put somewhere). */
    seek(seconds) {
        if (this.running && !this.rendering) this.startedAt = Date.now() - Math.max(0, seconds) * 1000;
    }

    /** One pass over the stream steps; call once per frame (with a time when rendering). */
    tick(at = null) {
        if (!this.running) return;
        const t0 = Date.now();
        const time = at === null ? (t0 - this.startedAt) / 1000 : at;
        const rendering = Boolean(this.rendering);
        this.time = time;
        const graph = this.graph;
        this.fresh = new Set();
        this.freshPorts = new Set();
        for (const id of this.order) {
            const node = graph.getNode(id);
            if (!node) continue;
            const inputs = {};
            let changed = false;
            for (const e of graph.incomingEdges(id)) {
                if (this.handles.has(e.fromNode)) {
                    const out = this.latest.get(e.fromNode);
                    if (out && out[e.fromPort] !== undefined) inputs[e.toPort] = out[e.fromPort];
                    if (this.freshPorts.has(`${e.fromNode}.${e.fromPort}`)) changed = true;
                } else {
                    const v = this.cached.get(`${id}.${e.toPort}`);
                    if (v !== undefined && v !== null) inputs[e.toPort] = v;
                }
            }
            let out;
            const s0 = Date.now();
            try {
                out = this.handles.get(id).tick({ inputs, params: node.params || {}, now: t0, time, rendering, changed });
                // Each step's own time a tick (smoothed): what makes a live flow slow says so.
                this.stepMs.set(id, (this.stepMs.get(id) || 0) * 0.9 + (Date.now() - s0) * 0.1);
            } catch (err) {
                this.stop();
                this.host.onError(err, id);
                return;
            }
            if (out) {
                // Each port keeps its newest value: a step that makes one port's value once
                // (the song on air, whole) and another's every tick (its sound) hands out both.
                this.latest.set(id, Object.assign({}, this.latest.get(id), out));
                this.fresh.add(id);
                for (const port of Object.keys(out)) this.freshPorts.add(`${id}.${port}`);
            }
        }
        this.ticks++;
        this.tickMs = this.tickMs * 0.9 + (Date.now() - t0) * 0.1;
        this.host.onTick(this.latest, this.stats());
    }

    stats() {
        const secs = Math.max(0.001, (Date.now() - this.startedAt) / 1000);
        return { ticks: this.ticks, tickMs: this.tickMs, seconds: secs, time: this.time || 0, fresh: this.fresh, freshPorts: this.freshPorts };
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
