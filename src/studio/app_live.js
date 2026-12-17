// Overloom Studio — the app's live side (installed on OverloomApp like app_commands.js):
// playing a workspace's live step, the flow's published view on the Stage (its
// panels), and the Run button's Play/Stop for a live workspace.

'use strict';

const { buildControl } = require('./inspector/controls.js');
const { JourneyRunner } = require('./live/journey.js');
const { askedStyleOf } = require('../models/sounds_like.js');

const live = {
    /** Start or stop this workspace's live step (on: true / false, or toggle). */
    toggleLive(on = null) {
        const playing = this.live.isPlaying(this.graph);
        const want = on === null ? !playing : Boolean(on);
        this.stageView.presentLive();
        this._renderStagePanels();
        if (want && !playing) return this.live.start(this.graph);
        if (!want && playing) return this.live.stop();
        return null;
    },

    /**
     * The last `seconds` the live step played, kept as a take (with the flow as it
     * was), to play, compare and export like any other; the Stage stays live.
     */
    keepClip(seconds = 30) {
        const output = this.live.clip(this.graph, seconds);
        if (!output) { this.toast('Nothing has played yet to keep'); return null; }
        const a = output.audio;
        const name = a.script ? a.script.split(' · ')[0] : 'Live';
        return this._keepAudio(output, `${name} · ${Math.round(a.durationSec)} s`, name === 'Live' ? '' : name);
    },

    /**
     * The whole song playing on a song radio (its own audio, no crossfades) kept as
     * a take; resolves the take, or null (a toast says why).
     */
    async keepSong() {
        const output = await this.live.song();
        if (!output) return null;
        const a = output.audio;
        const m = Math.floor(a.durationSec / 60), s = Math.round(a.durationSec % 60);
        return this._keepAudio(output, `${a.script} · ${m}:${String(s).padStart(2, '0')}`, a.script.split(' · ')[0]);
    },

    // A live output kept as a take, and measured: what CLAP hears in it (the middle ten
    // seconds of a long one) against `asked`, the style it was made under.
    _keepAudio(output, label, asked) {
        const a = output.audio;
        const take = this.graph.recordTake(label, { metrics: {} });
        this.session.outputs.set(take.id, output);
        this.stageView.renderTakes(this.graph, this.session.outputs);
        this.toast(`Kept ${label} as a take`, { kind: 'ok' });
        // Measured in the local worker (CLAP, models/sounds_like.js); with no CLAP on this
        // machine the take just has no "like ...".
        const win = Math.min(a.samples.length, a.sampleRate * 10);
        const from = Math.max(0, Math.floor((a.samples.length - win) / 2));
        const mono = new Float32Array(win);
        for (let i = 0; i < win; i++) mono[i] = a.right ? 0.5 * (a.samples[from + i] + a.right[from + i]) : a.samples[from + i];
        asked = askedStyleOf(asked);
        this.hub.local.call('soundsLike', { samples: mono, sampleRate: a.sampleRate, asked }).then((s) => {
            if (!s || !this.graph.takes.includes(take)) return;
            take.metrics.soundsLike = s;
            this.stageView.renderTakes(this.graph, this.session.outputs);
        }, () => {});
        return take;
    },

    /**
     * The journey runner of pad `key` on `node` (live/journey.js): one per pad, so the
     * inspector's small pad and the Stage's large one show the same travel. It moves
     * the puck by editing, as a drag does, while the pad's workspace is shown.
     */
    journeyFor(node, key) {
        this._journeys = this._journeys || new WeakMap();
        let byKey = this._journeys.get(node);
        if (!byKey) { byKey = new Map(); this._journeys.set(node, byKey); }
        if (!byKey.has(key)) {
            byKey.set(key, new JourneyRunner({
                value: () => node.params[key],
                move: (v) => this.editParam(node, key, v, { coalesce: true }),
                alive: () => this.graph.getNode(node.id) === node,
            }));
        }
        return byKey.get(key);
    },

    /** What is wired into `port` of `node`, named: its text, else its title; null when nothing is. */
    upstreamLabel(node, port) {
        const e = this.graph.incomingEdges(node.id).find((x) => x.toPort === port);
        const from = e ? this.graph.getNode(e.fromNode) : null;
        if (!from) return null;
        const p = from.params || {};
        return String(p.text || p.style || p.label || from.title || from.blueprint);
    },

    /** The step and output wired into `port` of `node` ("Script · Lines"), or null. */
    wiredFrom(node, port) {
        const e = this.graph.incomingEdges(node.id).find((x) => x.toPort === port);
        const from = e ? this.graph.getNode(e.fromNode) : null;
        if (!from) return null;
        const bp = this.hub.blueprints.get(from.blueprint);
        const out = bp && (bp.outputs || []).find((p) => p.name === e.fromPort);
        return `${from.title || from.blueprint} · ${out ? (out.label || out.name) : e.fromPort}`;
    },

    /**
     * The value wired into `port` of `node`, made by running only the steps that make it
     * (where the flow routes them; a step's memo makes a repeat free). Kept per graph
     * and the upstream step's params, so redrawing a widget asks once.
     */
    upstreamValue(node, port) {
        const e = this.graph.incomingEdges(node.id).find((x) => x.toPort === port);
        if (!e) return Promise.resolve(null);
        const from = this.graph.getNode(e.fromNode);
        const key = `${e.fromNode}.${e.fromPort}:${JSON.stringify(from.params || {})}`;
        this._upstreamValues = this._upstreamValues || new WeakMap();
        let cache = this._upstreamValues.get(this.graph);
        if (!cache) { cache = new Map(); this._upstreamValues.set(this.graph, cache); }
        if (!cache.has(key)) {
            const p = this.hub.runFlow(this.graph, { targetNodeIds: [e.fromNode] }).then((res) => {
                const out = res && res.results && res.results[e.fromNode];
                return (out && out[e.fromPort]) || null;
            });
            p.catch(() => cache.delete(key));
            cache.set(key, p);
        }
        return cache.get(key);
    },

    /**
     * The flow's published view: the widgets it puts on the Stage
     * (graph.stage.panels: [{ nodeId, key, label }]), drawn large.
     */
    _renderStagePanels() {
        const host = this.stageView.livePanels;
        host.innerHTML = '';
        const ctx = this.inspector._ctx();
        for (const panel of this.graph.stage.panels || []) {
            const node = this.graph.getNode(panel.nodeId);
            const bp = node ? this.hub.blueprints.get(node.blueprint) : null;
            const pDesc = bp && (bp.params || []).find((p) => p.key === panel.key);
            if (!pDesc) continue;
            const card = document.createElement('div');
            card.className = `stage-panel panel-${pDesc.type}`;
            card.innerHTML = '<div class="stage-panel-title"></div>';
            card.firstChild.textContent = panel.label || pDesc.label;
            card.appendChild(buildControl(node, pDesc, { label: panel.label, large: true }, ctx));
            host.appendChild(card);
        }
        host.classList.toggle('visible', host.children.length > 0);
    },

    /** The machine that has model `modelId` (this one when none, or no model). */
    _machineForModel(modelId) {
        const hit = modelId ? this.collectInstalledModels(null).find((m) => m.id === modelId) : null;
        return hit ? hit.nodeId : 'local';
    },

    _renderRunButton(liveStatus = null) {
        if (this.live.liveNodeOf(this.graph)) {
            const playing = liveStatus ? (liveStatus === 'starting' || liveStatus === 'playing') : this.live.isPlaying(this.graph);
            this.runBtn.textContent = playing ? 'Stop' : 'Play';
            this.runBtn.classList.toggle('running', playing);
            this.stageView.promptDock.setActionLabel(playing ? 'Steer' : 'Play');
            return;
        }
        this.stageView.promptDock.setActionLabel(null);
        const run = this.runs.running;
        this.runBtn.textContent = run ? 'Cancel' : 'Run';
        this.runBtn.classList.toggle('running', Boolean(run));
    },
};

function installLive(Cls) {
    for (const [name, fn] of Object.entries(live)) {
        Object.defineProperty(Cls.prototype, name, { value: fn, writable: true, configurable: true });
    }
}

module.exports = { installLive };
