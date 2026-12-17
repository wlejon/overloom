// Overloom Studio — streaming flows (installed on OverloomApp like app_live.js): a flow with
// a stream step (a microphone, what the machine plays, a camera, the screen, and steps that
// work on each chunk or frame) streams when Run is pressed and until Stop. The Stage shows
// the step chosen for it, live. Cached steps feeding the stream are computed again when
// edited; a stream step's settings apply on its next tick.

'use strict';

const { StreamRunner } = require('../fabric/streams.js');
const { createDefaultRegistry } = require('../models/registry.js');

const streams = {
    /**
     * The blueprints themselves, in the page: stream steps open here, and a select's live
     * options are asked of them (the hub's are descriptors from the worker).
     */
    pageBlueprints() {
        if (!this._pageBlueprints) this._pageBlueprints = createDefaultRegistry();
        return this._pageBlueprints;
    },

    liveOptions(node, key) {
        const bp = this.pageBlueprints().get(node.blueprint);
        const p = bp && (bp.params || []).find((x) => x.key === key);
        return p && typeof p.liveOptions === 'function' ? p.liveOptions() : null;
    },

    isStreamFlow(graph = this.graph) {
        return StreamRunner.hasStreams(graph, this.hub.blueprints);
    },

    isStreaming() {
        return Boolean(this.streamRunner && this.streamRunner.running);
    },

    _streamRunner() {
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
        });
        return this.streamRunner;
    },

    // Starting and stopping take turns (one at a time, in the order asked), so two edits
    // in a row restart once after the other rather than open two of each source.
    _streamTurn(fn) {
        const turn = (this._streamChain || Promise.resolve()).then(fn, fn);
        this._streamChain = turn.catch(() => {});
        return turn;
    },

    /** Start or stop streaming (on: true / false, or toggle). */
    toggleStreams(on = null) {
        return this._streamTurn(() => {
            const want = on === null ? !this.isStreaming() : Boolean(on);
            return want ? this._startStreamsNow() : this._stopStreamsNow();
        });
    },

    stopStreams() {
        return this._streamTurn(() => this._stopStreamsNow());
    },

    /** The widgets put on the Stage, under the streaming picture. */
    _renderStreamPanels() {
        const host = this.stageView.streamView.panels;
        this._renderStagePanels(host);
        host.parentElement.classList.toggle('with-panels', host.children.length > 0);
    },

    async _startStreamsNow() {
        if (this.isStreaming()) return true;
        const graph = this.graph;
        const pid = graph.stage.primaryNodeId;
        const shown = pid ? graph.getNode(pid) : null;
        this.stageView.hideError();
        this.stageView.presentStream(shown ? shown.title : 'Streaming');
        this._renderStreamPanels();
        this.runBtn.textContent = 'Stop';
        this.runBtn.classList.add('running');
        const ok = await this._streamRunner().start(graph);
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

    /** A timeline's playhead put somewhere while it plays. */
    seekStreams(seconds) {
        if (this.streamRunner) this.streamRunner.seek(seconds);
    },

    _onStreamTick(latest, stats) {
        // A timeline on the Stage follows the clock (looping as the player loops).
        for (const el of this.stageView.streamView.panels.querySelectorAll('.control-group')) {
            const tl = el.timeline;
            if (!tl) continue;
            const d = tl.duration();
            if (d > 0) tl.setPlayhead(this.streamRunner.rendering ? Math.min(stats.time, d) : stats.time % d);
        }
        const pid = this.graph.stage.primaryNodeId;
        const out = pid ? latest.get(pid) : null;
        const fresh = pid && stats.fresh.has(pid);
        const value = out && fresh ? (out.image || out.audio || Object.values(out)[0]) : null;
        this.stageView.streamView.show(value, stats);
    },

    _onStreamError(err, nodeId) {
        if (this._streamRaf) cancelAnimationFrame(this._streamRaf);
        this._streamRaf = 0;
        this._streamStopped();
        const node = nodeId ? this.graph.getNode(nodeId) : null;
        this.stageView.streamView.error(err && err.message ? err.message : String(err));
        this.stageView.showError(node ? `${node.title} stopped` : 'Streaming stopped', err && err.message ? err.message : String(err), nodeId);
    },

    /** An action setting's button (Render Video's Render). */
    nodeAction(node, key) {
        const bp = this.pageBlueprints().get(node.blueprint);
        const act = bp && bp.actions ? bp.actions[key] : null;
        if (act === 'render') return this.renderStreams(node.id);
        return null;
    },

    /**
     * Render the flow: every frame on the stream's own clock, as fast as the steps go,
     * into the Render Video step `nodeId`. Stops live streaming first; Stop cancels.
     * Resolves to { path, frames, seconds } or null.
     */
    renderStreams(nodeId) {
        return this._streamTurn(async () => {
            await this._stopStreamsNow();
            const graph = this.graph;
            const node = graph.getNode(nodeId);
            const fps = Number(node && node.params && node.params.fps) || 30;
            const runner = this._streamRunner();
            this._rendering = { cancel: false };
            const job = this._rendering;
            this.stageView.hideError();
            this.stageView.presentStream(`Rendering ${node ? node.title : ''}`.trim());
            this._renderStreamPanels();
            this.runBtn.textContent = 'Stop';
            this.runBtn.classList.add('running');
            let written = null;
            try {
                const ok = await runner.render(graph, {
                    fps,
                    onFrame: (i, n) => { this.runBtn.textContent = `Stop · ${Math.round((i + 1) / n * 100)}%`; },
                    shouldStop: () => job.cancel,
                    beforeClose: () => {
                        const h = runner.handles.get(nodeId);
                        written = h && h.written ? h.written : null;
                    },
                });
                if (ok && written) {
                    const reveal = typeof bro !== 'undefined' && bro.app && bro.app.revealPath ? () => bro.app.revealPath(written.path) : null;
                    this.toast(`Rendered ${written.seconds.toFixed(1)} s to ${written.path}`, { kind: 'ok', action: reveal ? { label: 'Show', run: reveal } : null });
                } else if (job.cancel) {
                    this.toast('Render stopped');
                }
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

    cancelRender() { if (this._rendering) this._rendering.cancel = true; },

    /** The flow's wiring changed while streaming: stream it again as it is now. */
    _restartStreams() {
        if (!this.isStreaming()) return;
        this._streamTurn(async () => {
            await this._stopStreamsNow();
            return this._startStreamsNow();
        });
    },

    /** An edit while streaming: a cached step's value is made again; a stream step reads it live. */
    _streamEdited(node) {
        if (!this.isStreaming() || !node) return;
        const bp = this.hub.blueprints.get(node.blueprint);
        if (bp && bp.kind === 'stream') return;
        this.streamRunner.refreshCached().catch((err) => this._onStreamError(err, node.id));
    },
};

function installStreams(Cls) {
    for (const [name, fn] of Object.entries(streams)) {
        Object.defineProperty(Cls.prototype, name, { value: fn, writable: true, configurable: true });
    }
}

module.exports = { installStreams };
