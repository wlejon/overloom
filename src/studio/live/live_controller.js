// Overloom Studio — runs a workspace's live step (a session, fabric/sessions.js):
// starts it on the machine that has its model, plays its stream (StreamPlayer),
// reports the playhead back so the step paces itself, and hands it every edit
// to it or to the steps feeding it, the newest only.
//
// One live step plays at a time; it keeps playing while other workspaces are
// open and stops on Stop, on another Play, or when it ends.

'use strict';

const { StreamPlayer } = require('./stream_player.js');
const { askedStyleOf } = require('../../models/sounds_like.js');

const TICK_MS = 100;
const HEAR_EVERY = 10; // seconds of play between CLAP's readings of the music

/** Stereo audio as a take's output (a waveform's peaks, its length, what it was). */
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
const UPDATE_DEBOUNCE_MS = 200;
const TEXT_DEBOUNCE_MS = 1200;

class LiveController {
    /**
     * host: { hub, graph(): FlowGraph, machineFor(node): nodeId, deck: LiveDeck,
     *         onStatus(status), toast(msg), showError(title, msg, nodeId) }
     */
    constructor(host) {
        this.host = host;
        this.hub = host.hub;
        this.player = new StreamPlayer();
        this.session = null; // { id, machine, nodeId, graph }
        this.timer = 0;
        this.updateTimer = 0;
        this.lastReported = -1;
        this.hub.onEvent((evt) => this._onEvent(evt));
    }

    /** The graph's live step, when the Stage shows one: the primary node, if it is a session. */
    liveNodeOf(graph) {
        const id = graph && graph.stage && graph.stage.primaryNodeId;
        const node = id ? graph.getNode(id) : null;
        const bp = node ? this.hub.blueprints.get(node.blueprint) : null;
        return bp && bp.kind === 'session' ? node : null;
    }

    isPlaying(graph = null) {
        if (!this.session) return false;
        return !graph || this.session.graph === graph;
    }

    async start(graph) {
        const node = this.liveNodeOf(graph);
        if (!node) return false;
        if (this.session) await this.stop();
        const machine = this.host.machineFor(node);
        const id = `live_${Date.now().toString(36)}`;
        this.session = { id, machine, nodeId: node.id, graph };
        this.player.reset();
        this.heardFrom = { graph, nodeId: node.id, tag: '' }; // what recent() holds (kept past Stop)
        this._heardAt = 0;
        this._hearing = false;
        this.lastReported = -1;
        const deck = this.host.deck;
        deck.setTitle(node.title || 'Live');
        deck.setStatus('starting', 'Starting…');
        this.host.onStatus('starting');
        try {
            await this.hub.startSession(machine, id, graph.toJSON(), node.id);
        } catch (e) {
            if (this.session && this.session.id === id) this._ended(String(e.message || e));
            return false;
        }
        if (!this.session || this.session.id !== id) return false;
        this.timer = setInterval(() => this._tick(), TICK_MS);
        this.host.onStatus('playing');
        return true;
    }

    async stop() {
        const s = this.session;
        if (!s) return;
        this._cleanup();
        this.host.deck.setStatus('stopped', 'Stopped');
        this.host.onStatus('stopped');
        try { await this.hub.stopSession(s.machine, s.id); } catch (_) {}
    }

    /**
     * `graph` changed (`value` of a param of `node`); if it feeds the live step, hand the
     * step the newest. Text waits for a pause in typing (or flush()), so a half-typed
     * style is never planned; numbers go almost at once.
     */
    edited(graph, node, value) {
        const s = this.session;
        if (!s || s.graph !== graph) return;
        if (node && node.id !== s.nodeId && !this._feeds(graph, node.id, s.nodeId)) return;
        clearTimeout(this.updateTimer);
        this.pending = true;
        this.updateTimer = setTimeout(() => this.flush(), typeof value === 'string' ? TEXT_DEBOUNCE_MS : UPDATE_DEBOUNCE_MS);
    }

    /** Sends a waiting edit now. */
    flush() {
        const s = this.session;
        clearTimeout(this.updateTimer);
        if (!s || !this.pending) return;
        this.pending = false;
        this.hub.updateSession(s.machine, s.id, s.graph.toJSON()).catch((e) => this.host.toast(`The live step did not take the change: ${e.message || e}`));
    }

    setVolume(v) { this.player.setVolume(v); }

    /** Runs one of the live step's own actions (a branch, a commit) on its machine. */
    act(action, args = {}) {
        const s = this.session;
        if (!s) return Promise.resolve(null);
        return this.hub.sessionAct(s.machine, s.id, action, args).then((r) => r && r.result, (e) => {
            this.host.toast(`${e.message || e}`);
            return null;
        });
    }

    /**
     * The last `seconds` this graph's live step played (also after Stop, until it
     * starts again), as an audio output for a take; null when nothing was heard.
     */
    clip(graph, seconds = 30) {
        if (!this.heardFrom || this.heardFrom.graph !== graph) return null;
        const r = this.player.recent(seconds);
        if (!r || r.channels[0].length < r.sampleRate * 0.5) return null;
        return audioOutput(r.channels[0], r.channels[1], r.sampleRate, this.heardFrom.tag || '');
    }

    /**
     * The whole song playing on a song stream (models/blueprints/song_radio.js), its own
     * audio without the crossfades, as a take's output; null when it cannot be had.
     */
    async song() {
        const a = await this.act('song', {});
        return a ? audioOutput(a.left, a.right, a.sampleRate, a.tag || '') : null;
    }

    _feeds(graph, fromId, toId) {
        const seen = new Set();
        const walk = (id) => {
            for (const e of graph.incomingEdges(id)) {
                if (e.fromNode === fromId) return true;
                if (!seen.has(e.fromNode)) { seen.add(e.fromNode); if (walk(e.fromNode)) return true; }
            }
            return false;
        };
        return walk(toId);
    }

    _tick() {
        const s = this.session;
        if (!s) return;
        const played = this.player.tick();
        if (played !== this.lastReported) {
            this.lastReported = played;
            this.hub.sessionPlayhead(s.machine, s.id, played).catch(() => {});
        }
        const buf = this.player.buffering();
        const playheadSec = played / (this.player.rate || 48000);
        this.host.deck.tick({ playheadSec, level: this.player.level, aheadSec: buf.aheadSec, underrunSec: buf.underrunSec });
        this._listen(playheadSec);
    }

    /**
     * Every HEAR_EVERY seconds of play, what CLAP hears in the last ten (the local
     * machine's model call soundsLike, models/sounds_like.js), for the deck. One
     * at a time; a machine without CLAP is not asked again this session.
     */
    _listen(playheadSec) {
        const s = this.session;
        if (!s || this._hearing || this._cannotHear || playheadSec < (this._heardAt || 0) + HEAR_EVERY) return;
        const r = this.player.recent(10);
        if (!r || r.channels[0].length < r.sampleRate * 5) return;
        this._heardAt = playheadSec;
        this._hearing = true;
        const [l, rr] = r.channels;
        const mono = new Float32Array(l.length);
        for (let i = 0; i < l.length; i++) mono[i] = rr ? 0.5 * (l[i] + rr[i]) : l[i];
        const asked = askedStyleOf(this.heardFrom && this.heardFrom.tag);
        this.hub.local.call('soundsLike', { samples: mono, sampleRate: r.sampleRate, asked }).then((heard) => {
            this._hearing = false;
            if (this.session === s && heard) this.host.deck.setHeard(heard);
        }, () => {
            this._hearing = false;
            this._cannotHear = true;
        });
    }

    _onEvent(evt) {
        const s = this.session;
        if (!s || !evt || evt.sessionId !== s.id) return;
        if (evt.type === 'session:stream') {
            this.player.push(evt.chunk);
        } else if (evt.type === 'session:state') {
            if (this.heardFrom && evt.state && evt.state.tag) this.heardFrom.tag = evt.state.tag;
            this.host.deck.setState(evt.state);
        } else if (evt.type === 'session:event') {
            const e = evt.event || {};
            if (e.kind === 'progress' && this.host.deck.status === 'starting') this.host.deck.setStatus('starting', e.text);
            if (e.kind === 'error') this.host.toast(`Live: ${e.text}`);
        } else if (evt.type === 'session:ended') {
            this._ended(evt.error);
        }
    }

    _ended(error) {
        const s = this.session;
        this._cleanup();
        if (error) {
            this.host.deck.setStatus('error', error);
            this.host.showError('The live step stopped', error, s ? s.nodeId : null);
        } else {
            this.host.deck.setStatus('stopped', 'Ended');
        }
        this.host.onStatus(error ? 'error' : 'stopped');
    }

    _cleanup() {
        clearInterval(this.timer);
        clearTimeout(this.updateTimer);
        this.timer = 0;
        this.pending = false;
        this.session = null;
        this.player.stop();
    }
}

module.exports = { LiveController };
