// Overloom Studio — the flow's published view on the Stage (graph.stage.panels), what
// its widgets ask of the flow (what feeds a port, a pad's journeys), and sound a stream
// keeps (event.keep) made a take (installed on OverloomApp like app_commands.js).

'use strict';

const { buildControl } = require('./inspector/controls.js');
const { JourneyRunner } = require('./live/journey.js');
const { askedStyleOf } = require('../models/sounds_like.js');

/** Stereo or mono sound as a take's output (a waveform's peaks, its length, what it was). */
function audioOutput(left, right, sampleRate, script) {
    const peaks = [];
    const bins = 256, size = Math.max(1, Math.floor(left.length / bins));
    for (let b = 0; b < bins; b++) {
        let mx = 0;
        for (let i = b * size, e = Math.min(left.length, i + size); i < e; i++) mx = Math.max(mx, Math.abs(left[i]), right ? Math.abs(right[i]) : 0);
        peaks.push(Number(mx.toFixed(4)));
    }
    return {
        kind: 'audio',
        metrics: {},
        where: '',
        audio: { samples: left, right: right || null, sampleRate, peaks, durationSec: left.length / sampleRate, script, model: '' },
        thumb: null,
    };
}

const live = {
    /**
     * A sound value kept as a take (event.keep: a whole song, or the last seconds heard),
     * to play, compare and export like any other; the stream plays on.
     */
    keepValue(value, label) {
        const p = value && value.payload;
        if (!value || value.modality !== 'audio' || !p || !p.samples) {
            this.toast('Keep holds sound: wire a sound into it.');
            return null;
        }
        const chans = Array.isArray(p.channels) && p.channels.length ? p.channels : [p.samples];
        const rate = p.sampleRate || 48000;
        const name = String(label || p.tag || 'Kept').trim();
        const secs = chans[0].length / rate;
        const m = Math.floor(secs / 60), s = Math.round(secs % 60);
        return this._keepAudio(audioOutput(chans[0], chans[1] || null, rate, name), `${name} · ${m}:${String(s).padStart(2, '0')}`, name.split(' · ')[0]);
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
    _renderStagePanels(host = this.stageView.streamView.panels) {
        host.innerHTML = '';
        const ctx = this.inspector._ctx();
        for (const panel of this.graph.stage.panels || []) {
            const node = this.graph.getNode(panel.nodeId);
            const bp = node ? this.hub.blueprints.get(node.blueprint) : null;
            const pDesc = bp && (bp.params || []).find((p) => p.key === panel.key);
            if (!pDesc) continue;
            const card = document.createElement('div');
            card.className = `stage-panel panel-${pDesc.type}`;
            // A button says what it does; anything else is titled by its label.
            if (pDesc.type !== 'action') {
                card.innerHTML = '<div class="stage-panel-title"></div>';
                card.firstChild.textContent = panel.label || pDesc.label;
            }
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

    _renderRunButton() {
        if (this.isStreaming()) {
            this.runBtn.textContent = 'Stop';
            this.runBtn.classList.add('running');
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
