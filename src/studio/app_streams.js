// Overloom Studio — flows with live parts (installed on OverloomApp): a microphone, what
// the machine plays, a camera, the screen, speakers, and parts that work on each chunk or
// frame. Run streams such a flow until Stop; every live node shows what passes through it
// as it passes. Cached parts feeding a live one are made again when edited; a live part's
// settings apply on its next tick; rewiring streams the flow again as it now is.

'use strict';

const { StreamRunner } = require('../fabric/streams.js');
const { FlowGraph } = require('../ir/graph.js');
const { createDefaultRegistry } = require('../models/registry.js');
const { addModelBlueprints } = require('../models/arch/index.js');

const streams = {
    /** The blueprints themselves in the page, where live parts open (the hub's are descriptors). */
    // With this machine's models' steps too: a model's live step (one that listens to a live
    // sound) opens in the page like any live part.
    pageBlueprints() {
        if (!this._pageBlueprints) this._pageBlueprints = createDefaultRegistry();
        const local = this.hub.catalogs.get('local') || null;
        if (local && this._pageModels !== local) {
            this._pageModels = local;
            addModelBlueprints(this._pageBlueprints, local, null);
        }
        return this._pageBlueprints;
    },

    isStreamFlow(graph = this.graph) { return StreamRunner.hasStreams(graph, this.hub.blueprints); },

    isStreaming() { return Boolean(this.streamRunner && this.streamRunner.running); },

    _streamRunner() {
        this.pageBlueprints(); // the models found since the last start
        if (this.streamRunner) return this.streamRunner;
        this.streamRunner = new StreamRunner({
            registry: this.pageBlueprints(),
            valueOf: (graph, node, port) => this.upstreamValue(node, port),
            onTick: (latest, stats) => this._onStreamTick(latest, stats),
            onError: (err, nodeId) => this._onStreamError(err, nodeId),
            modelPath: (id) => {
                const m = (this.hub.catalogs.get('local') || []).find((x) => x && x.installed && x.id === id);
                return m && m.path ? m.path : null;
            },
            openSession: (graph, node) => this._openSession(graph, node),
            keep: (value, label) => this.keepValue(value, label),
            valueAgain: (graph, node, port, n) => this.valueAgain(graph, node, port, n),
        });
        return this.streamRunner;
    },

    /** A live part's engine on the machine with its model (fabric/sessions.js). */
    async _openSession(graph, node) {
        const machine = 'local';
        const id = `s_${node.id}_${Date.now().toString(36)}`;
        const link = {
            chunks: [], state: null, events: [], ended: null,
            update: () => this.hub.updateSession(machine, id, graph.toJSON()).catch((e) => link.events.push({ kind: 'error', text: e.message || String(e) })),
            act: (action, args = {}) => this.hub.sessionAct(machine, id, action, args).then((r) => r && r.result),
            playhead: (samples) => { this.hub.sessionPlayhead(machine, id, samples).catch(() => {}); },
            close: () => { off(); return this.hub.stopSession(machine, id).catch(() => {}); },
        };
        const off = this.hub.onEvent((evt) => {
            if (!evt || evt.sessionId !== id) return;
            if (evt.type === 'session:stream') link.chunks.push(evt.chunk);
            else if (evt.type === 'session:state') link.state = evt.state;
            else if (evt.type === 'session:event') link.events.push(evt.event || {});
            else if (evt.type === 'session:ended') link.ended = evt.error || '';
        });
        try { await this.hub.startSession(machine, id, graph.toJSON(), node.id); } catch (e) { off(); throw e; }
        return link;
    },

    /**
     * The value wired into `port` of `node`, made by running only what makes it (a step's
     * memo makes a repeat free); asked once per graph and upstream settings.
     */
    upstreamValue(node, port) {
        const e = this.graph.incomingEdges(node.id).find((x) => x.toPort === port);
        if (!e) return Promise.resolve(null);
        // Keyed by the settings of every step it is made from, not only the last one.
        const parts = [];
        const seen = new Set();
        const walk = (id) => {
            if (seen.has(id)) return;
            seen.add(id);
            const n = this.graph.getNode(id);
            parts.push(`${id}:${JSON.stringify((n && n.params) || {})}`);
            for (const x of this.graph.incomingEdges(id)) { parts.push(`${x.fromNode}.${x.fromPort}>${id}.${x.toPort}`); walk(x.fromNode); }
        };
        walk(e.fromNode);
        const key = `${e.fromNode}.${e.fromPort}|${parts.join('|')}`;
        this._upstreamValues = this._upstreamValues || new WeakMap();
        let cache = this._upstreamValues.get(this.graph);
        if (!cache) { cache = new Map(); this._upstreamValues.set(this.graph, cache); }
        if (!cache.has(key)) {
            const p = this.hub.runFlow(this.graph, { targetNodeIds: [e.fromNode] }).then((res) => {
                // Every step it ran shows what it made, not only the last.
                for (const [id, made] of Object.entries((res && res.results) || {})) {
                    if (!made || !this.graph.getNode(id)) continue;
                    this.results[id] = Object.assign({}, this.results[id], made);
                    this._refreshSoon(id);
                }
                const out = res && res.results && res.results[e.fromNode];
                return (out && out[e.fromPort]) || null;
            });
            p.catch(() => cache.delete(key));
            cache.set(key, p);
        }
        return cache.get(key);
    },

    /**
     * What is wired into `port` of `node`, made again: the steps making it run on a copy of
     * the flow with every seed among them moved on by `n` (n = 0: as it is).
     */
    valueAgain(graph, node, port, n) {
        const e = graph.incomingEdges(node.id).find((x) => x.toPort === port);
        if (!e) return Promise.resolve(null);
        const g = FlowGraph.fromJSON(graph.toJSON());
        const seen = new Set();
        const walk = (id) => {
            if (seen.has(id)) return;
            seen.add(id);
            const s = g.getNode(id);
            const bp = s && this.blueprint(s.blueprint);
            const seedParam = bp && (bp.params || []).find((p) => p.key === 'seed');
            if (seedParam && !g.incomingEdges(id).some((x) => x.toPort === 'seed')) {
                const base = Number(s.params.seed ?? seedParam.default ?? 0) || 0;
                s.params.seed = (base + n * 1009) % 2147483647;
            }
            for (const x of g.incomingEdges(id)) walk(x.fromNode);
        };
        walk(e.fromNode);
        return this.hub.runFlow(g, { targetNodeIds: [e.fromNode] }).then((res) => {
            if (res && res.cancelled) throw new Error('Cancelled');
            const out = res && res.results && res.results[e.fromNode];
            return (out && out[e.fromPort]) || null;
        });
    },

    // Starting and stopping take turns, in the order asked.
    _streamTurn(fn) {
        const turn = (this._streamChain || Promise.resolve()).then(fn, fn);
        this._streamChain = turn.catch(() => {});
        return turn;
    },

    toggleStreams(on = null) {
        return this._streamTurn(() => {
            const want = on === null ? !this.isStreaming() : Boolean(on);
            return want ? this._startStreamsNow() : this._stopStreamsNow();
        });
    },

    stopStreams() { return this._streamTurn(() => this._stopStreamsNow()); },

    async _startStreamsNow() {
        if (this.isStreaming()) return true;
        this.runBtn.textContent = 'Stop';
        this.runBtn.classList.add('running');
        const ok = await this._streamRunner().start(this.graph);
        if (!ok) { this._streamStopped(); return false; }
        const loop = () => {
            if (!this.isStreaming()) return;
            this.streamRunner.tick();
            this._streamRaf = requestAnimationFrame(loop);
        };
        this._streamRaf = requestAnimationFrame(loop);
        return true;
    },

    async _stopStreamsNow() {
        if (this._streamRaf) cancelAnimationFrame(this._streamRaf);
        this._streamRaf = 0;
        if (this.streamRunner) await this.streamRunner.stop();
        this._streamStopped();
        return false;
    },

    _streamStopped() {
        this.runBtn.textContent = 'Run';
        this.runBtn.classList.remove('running');
    },

    seekStreams(seconds) { if (this.streamRunner) this.streamRunner.seek(seconds); },

    // Each tick: what each live node made shows on it (a node redrawn at most ~8 a second;
    // a status on a node follows its part every tick).
    _onStreamTick(latest, stats) {
        for (const id of stats.fresh) {
            const out = latest.get(id);
            if (!out) continue;
            this.results[id] = Object.assign({}, this.results[id], out);
            const nodeEl = this.canvas.layer.querySelector(`.cnode[data-node-id="${id}"]`);
            let inPlace = Boolean(nodeEl);
            for (const port of Object.keys(out)) {
                if (!stats.freshPorts.has(`${id}.${port}`)) continue;
                const view = nodeEl && nodeEl.querySelector(`.cout-value[data-port="${port}"]`);
                if (!(view && typeof view.__update === 'function' && view.__update(out[port]) !== false)) inPlace = false;
            }
            if (!inPlace) this._refreshSoon(id);
        }
        for (const el of this.canvas.layer.querySelectorAll('.surface-status')) {
            const nodeEl = el.closest('.cnode');
            if (el.follow && nodeEl) el.follow(this.streamRunner.handles.get(nodeEl.dataset.nodeId));
        }
        for (const el of this.canvas.layer.querySelectorAll('.surface-timeline')) {
            const tl = el.timeline;
            const d = tl ? tl.duration() : 0;
            if (d > 0) tl.setPlayhead(this.streamRunner.rendering ? Math.min(stats.time, d) : stats.time % d);
        }
    },

    _onStreamError(err, nodeId) {
        if (this._streamRaf) cancelAnimationFrame(this._streamRaf);
        this._streamRaf = 0;
        this._streamStopped();
        const msg = err && err.message ? err.message : String(err);
        if (nodeId && this.graph.getNode(nodeId)) { this.status.set(nodeId, { state: 'error', error: msg }); this.canvas.refresh(nodeId); } else this.toast(msg, { kind: 'bad' });
    },

    /** A button on a node: Render renders the flow; any other is the running part's own (a Button's press). */
    nodeAction(node, key) {
        const bp = this.pageBlueprints().get(node.blueprint);
        const act = bp && bp.actions ? bp.actions[key] : null;
        if (act === 'render') return this.renderStreams(node.id);
        if (!act) return null;
        const h = this.isStreaming() ? this.streamRunner.handles.get(node.id) : null;
        if (!h || typeof h[act] !== 'function') { this.toast('This works while the flow runs: press Run.'); return null; }
        return h[act]();
    },

    /** Render the flow frame by frame on its own clock into Render Video `nodeId`. */
    renderStreams(nodeId) {
        return this._streamTurn(async () => {
            await this._stopStreamsNow();
            const node = this.graph.getNode(nodeId);
            const fps = Number(node && node.params && node.params.fps) || 30;
            const runner = this._streamRunner();
            const job = { cancel: false };
            this._rendering = job;
            this.runBtn.textContent = 'Stop';
            this.runBtn.classList.add('running');
            let written = null;
            try {
                const ok = await runner.render(this.graph, {
                    fps,
                    onFrame: (i, n) => { this.runBtn.textContent = `Stop · ${Math.round((i + 1) / n * 100)}%`; },
                    shouldStop: () => job.cancel,
                    beforeClose: () => { const h = runner.handles.get(nodeId); written = h && h.written ? h.written : null; },
                });
                if (ok && written) this.toast(`Rendered ${written.seconds.toFixed(1)} s to ${written.path}`, { kind: 'ok' });
            } catch (err) {
                this._onStreamError(err, nodeId);
            } finally {
                this._rendering = null;
                this._streamStopped();
            }
            this.lastRender = written;
            return written;
        });
    },

    isRendering() { return Boolean(this._rendering); },

    _restartStreams() {
        if (!this.isStreaming()) return;
        this._streamTurn(async () => { await this._stopStreamsNow(); return this._startStreamsNow(); });
    },

    _streamEdited(node) {
        if (!this.isStreaming() || !node) return;
        const bp = this.blueprint(node.blueprint);
        if (bp && bp.kind === 'stream') return;
        this.streamRunner.edited(node.id);
        this.streamRunner.refreshCached().catch((err) => this._onStreamError(err, node.id));
    },
};

function installStreams(Cls) {
    for (const [name, fn] of Object.entries(streams)) Object.defineProperty(Cls.prototype, name, { value: fn, writable: true, configurable: true });
}

module.exports = { installStreams };
