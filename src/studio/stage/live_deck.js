// Overloom Studio — the Stage's live deck: a live step playing (endless music).
// What plays now and what is coming, on a lane of the stream's chunks around
// the playhead, a level meter, Play/Stop and volume. Steering happens where
// every other edit does (the inspector and the prompt dock); the deck shows
// when an edit will be heard.

'use strict';

const { formatClock, escapeHtml, ordinal } = require('../ui_util.js');

const DEFAULT_CHUNK_SECONDS = 10;
const LANE_BEFORE = 20;
const LANE_AFTER = 40;

function hueOf(tag) {
    let h = 0;
    for (let i = 0; i < tag.length; i++) h = (h * 31 + tag.charCodeAt(i)) >>> 0;
    return h % 360;
}

class LiveDeck {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.history = new Map(); // chunk index -> { tag, how }
        this.state = null;
        this.playheadSec = 0;
        this.root.innerHTML = `
            <div class="live-deck">
                <div class="live-head">
                    <span class="live-dot"></span>
                    <span class="live-title">Live</span>
                    <span class="live-locked" title="Its tempo is the score's Q:, and changes bridge on its beat">locked to the score</span>
                    <span class="live-clock">0:00</span>
                </div>
                <div class="live-now">Not playing</div>
                <div class="live-next"></div>
                <div class="live-heard" title="What CLAP hears in the last ten seconds, among the Music Map's styles"></div>
                <div class="live-lane-wrap"><canvas class="live-lane"></canvas></div>
                <div class="live-controls">
                    <button class="btn btn-primary live-play">Play</button>
                    <button class="btn live-keep" title="Keep the last 30 s heard as a take (K)">Keep 30 s</button>
                    <button class="btn live-keep-song live-song-only" title="Keep the whole song playing as a take, once it is made">Keep song</button>
                    <button class="btn live-skip live-song-only" title="On to the next song">Skip</button>
                    <button class="btn live-more live-song-only" title="A new take of the song playing, next">More like this</button>
                    <div class="live-meter" title="Level"><div class="live-meter-fill"></div></div>
                    <label class="live-volume" title="Volume">Vol <input type="range" min="0" max="1" step="0.01" value="0.9"></label>
                    <span class="live-status"></span>
                </div>
                <div class="live-hint">Change the style or a knob while it plays: the lane shows when it will be heard.</div>
                <div class="live-branches">
                    <div class="live-branch-add">
                        <span class="muted">Try another way</span>
                        <input type="text" class="live-branch-style" placeholder="a style for a branch: heavy metal, distorted guitar">
                        <button class="btn btn-sm live-branch-go" title="Build this beside what plays; commit it to hear it">Branch</button>
                    </div>
                    <div class="live-branch-list"></div>
                </div>
                <div class="stage-panels"></div>
            </div>`;
        const q = (s) => this.root.querySelector(s);
        this.dot = q('.live-dot');
        this.titleEl = q('.live-title');
        this.lockedEl = q('.live-locked');
        this.heardEl = q('.live-heard');
        this.lockedEl.style.display = 'none';
        this.clockEl = q('.live-clock');
        this.nowEl = q('.live-now');
        this.nextEl = q('.live-next');
        this.lane = q('.live-lane');
        this.laneWrap = q('.live-lane-wrap');
        this.playBtn = q('.live-play');
        this.meter = q('.live-meter-fill');
        this.statusEl = q('.live-status');
        this.panels = q('.stage-panels'); // the flow's published widgets (app_live.js)
        // Branches: alternative continuations built beside the main line; Commit makes one it.
        this.branchList = q('.live-branch-list');
        this.branchInput = q('.live-branch-style');
        this.branchBtn = q('.live-branch-go');
        const branch = () => {
            const s = this.branchInput.value.trim();
            if (!s || !this.playing) return;
            this._cb('onBranch', s);
            this.branchInput.value = '';
        };
        this.branchBtn.addEventListener('click', branch);
        this.branchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); branch(); } });
        this.branchList.addEventListener('click', (e) => {
            const b = e.target.closest('[data-commit],[data-discard]');
            if (!b) return;
            if (b.dataset.commit) this._cb('onCommitBranch', Number(b.dataset.commit));
            else this._cb('onDiscardBranch', Number(b.dataset.discard));
        });
        this.playBtn.addEventListener('click', () => this._cb(this.playing ? 'onStop' : 'onPlay'));
        this.keepBtn = q('.live-keep');
        this.keepBtn.addEventListener('click', () => this._cb('onKeep', 30));
        // A song stream's own controls (models/blueprints/song_radio.js); the branch row is the endless stream's.
        q('.live-skip').addEventListener('click', () => this.playing && this._cb('onAct', 'skip', {}));
        this.keepSongBtn = q('.live-keep-song');
        this.keepSongBtn.addEventListener('click', () => this._cb('onKeepSong'));
        q('.live-more').addEventListener('click', () => this.playing && this._cb('onAct', 'more', {}));
        this.hintEl = q('.live-hint');
        this.branchesEl = q('.live-branches');
        this._setSongs(false);
        q('.live-volume input').addEventListener('input', (e) => this._cb('onVolume', parseFloat(e.target.value)));
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => this._drawLane()).observe(this.laneWrap);
        this.setStatus('idle');
    }

    _cb(name, ...a) { if (this.callbacks[name]) this.callbacks[name](...a); }

    /** A stream of whole songs (Skip, More like this) or one endless piece (branches). */
    _setSongs(on) {
        if (this._songs === on) return;
        this._songs = on;
        for (const b of this.root.querySelectorAll('.live-song-only')) b.style.display = on ? '' : 'none';
        this.branchesEl.style.display = on ? 'none' : '';
        this.hintEl.textContent = on
            ? 'Change the station, voice or a knob: the next song takes it. Energy is heard on this one.'
            : 'Change the style or a knob while it plays: the lane shows when it will be heard.';
    }

    setTitle(text) { this.titleEl.textContent = text; }

    /** What CLAP hears in what just played (models/sounds_like.js): its nearest styles, and the asked one's rank. */
    setHeard(heard) {
        if (!heard || !heard.top || !heard.top.length) { this.heardEl.textContent = ''; return; }
        const names = heard.top.map((t) => escapeHtml(t.name));
        const asked = heard.asked && heard.asked.rank > 1 ? ` <span class="muted">· ${escapeHtml(heard.asked.name)} is ${ordinal(heard.asked.rank)}</span>` : '';
        this.heardEl.innerHTML = `<span class="muted">Sounds like</span> <b>${names[0]}</b>${names.length > 1 ? `, then ${names.slice(1).join(', ')}` : ''}${asked}`;
    }

    /** 'idle' | 'starting' | 'playing' | 'stopped' | 'error', with a line of detail. */
    setStatus(status, detail = '') {
        this.status = status;
        this.playing = status === 'starting' || status === 'playing';
        this.playBtn.textContent = this.playing ? 'Stop' : 'Play';
        this.playBtn.classList.toggle('btn-primary', !this.playing);
        this.dot.className = `live-dot ${status}`;
        this.branchBtn.disabled = !this.playing;
        if (!this.playing) { this.branchList.innerHTML = ''; this._branchKey = ''; this.lockedEl.style.display = 'none'; }
        if (status === 'idle' || status === 'starting') this.heardEl.textContent = '';
        if (status === 'idle') { this.nowEl.textContent = 'Press Play to start the stream'; this.nextEl.textContent = ''; }
        if (status === 'starting') this.nowEl.textContent = detail || 'Starting…';
        if (status === 'error') { this.nowEl.textContent = 'It stopped'; this.nextEl.textContent = detail; }
        if (status === 'stopped') this.nextEl.textContent = detail;
        if (status === 'idle' || status === 'starting') {
            this.history.clear();
            this.state = null;
            this.playheadSec = 0;
            this._drawLane();
        }
    }

    /** The step's state (models/blueprints/live_music.js stateOf). */
    setState(state) {
        this.state = state;
        for (const c of state.chunks || []) this.history.set(c.index, { tag: c.tag, how: c.how, change: c.change });
        if (this.status === 'starting') this.setStatus('playing');
        this.lockedEl.style.display = state.scoreLocked ? '' : 'none';
        this._setSongs(state.kind === 'songs');
        this.keepSongBtn.disabled = !state.onAirWhole;
        this.keepSongBtn.title = state.onAirWhole ? 'Keep the whole song playing as a take' : 'Keep the whole song playing as a take (once it is made)';
        this._renderText();
        this._renderBranches();
        this._drawLane();
    }

    _renderBranches() {
        const list = (this.state && this.state.branches) || [];
        const key = list.map((b) => `${b.id}:${b.rendered}:${b.committing ? 1 : 0}`).join(',');
        if (key === this._branchKey) return;
        this._branchKey = key;
        this.branchList.innerHTML = list.map((b) => `
            <div class="live-branch">
                <span class="live-branch-tag">${escapeHtml(b.tag || `Branch ${b.id}`)}</span>
                <span class="muted">${b.rendered} part${b.rendered === 1 ? '' : 's'} ready</span>
                ${b.committing ? '<span class="badge">switching…</span>'
                    : `<button class="btn btn-sm btn-primary" data-commit="${b.id}">Switch to it</button><button class="btn btn-sm btn-ghost" data-discard="${b.id}" title="Drop it">×</button>`}
            </div>`).join('');
    }

    /** Called every tick: playhead (seconds), level (RMS), buffering. */
    tick({ playheadSec, level, aheadSec, underrunSec }) {
        this.playheadSec = playheadSec;
        this.clockEl.textContent = formatClock(playheadSec);
        const db = level > 0 ? 20 * Math.log10(level) : -90;
        this.meter.style.width = `${Math.max(0, Math.min(100, (db + 48) / 48 * 100)).toFixed(1)}%`;
        if (this.playing) {
            const parts = [`${aheadSec.toFixed(1)} s ready`];
            if (underrunSec > 0.05) parts.push(`${underrunSec.toFixed(1)} s dropped`);
            this.statusEl.textContent = parts.join(' · ');
        } else {
            this.statusEl.textContent = '';
        }
        this._renderText();
        this._drawLane();
    }

    /** How long one of the stream's parts is (its state says; 10 s before it does). */
    _chunkSeconds() {
        return (this.state && this.state.chunkSeconds) || DEFAULT_CHUNK_SECONDS;
    }

    _renderText() {
        const s = this.state;
        if (!s || this.status !== 'playing') return;
        if (s.kind === 'songs') { this._renderSongText(s); return; }
        const playing = this.history.get(Math.floor(this.playheadSec / this._chunkSeconds()));
        this.nowEl.textContent = (playing && playing.tag) || s.tag || '';
        const next = (s.planned || []).filter((p) => p.seconds > this.playheadSec).sort((a, b) => a.seconds - b.seconds)[0];
        if (next) {
            this.nextEl.innerHTML = `<b>${escapeHtml(next.tag)}</b> in ${Math.ceil(next.seconds - this.playheadSec)} s`;
        } else if (s.tag && playing && playing.tag !== s.tag) {
            this.nextEl.innerHTML = `<b>${escapeHtml(s.tag)}</b> is on its way`;
        } else {
            this.nextEl.textContent = '';
        }
    }

    // Songs: the one under the playhead, how far into it, and the next one's readiness.
    _renderSongText(s) {
        const t = this.playheadSec;
        const segs = s.segments || [];
        const on = segs.filter((g) => g.start <= t && (g.end == null || t < g.end)).pop();
        this.nowEl.textContent = (on && on.tag) || s.tag || 'Making the first song…';
        const waiting = (s.songs || []).filter((g) => !g.onAir && (g.start == null || g.start > t));
        const next = waiting[0];
        if (!next) { this.nextEl.textContent = ''; return; }
        const into = on ? formatClock(t - on.start) : '';
        const len = on && on.end != null ? ` of ${formatClock(on.end - on.start)}` : '';
        this.nextEl.innerHTML = `${into ? `${into}${len} · ` : ''}next <b>${escapeHtml(next.tag)}</b>${next.ready ? ', ready' : ', being made'}`;
    }

    _drawLane() {
        const cv = this.lane;
        const w = Math.max(200, this.laneWrap.clientWidth || 600), h = 64;
        if (cv.width !== w) cv.width = w;
        if (cv.height !== h) cv.height = h;
        const g = cv.getContext('2d');
        g.clearRect(0, 0, w, h);
        g.fillStyle = '#111319';
        g.fillRect(0, 0, w, h);
        const t0 = this.playheadSec - LANE_BEFORE, t1 = this.playheadSec + LANE_AFTER;
        const x = (t) => (t - t0) / (t1 - t0) * w;
        // What the lane shows: a song stream's songs (from their start to their end, or on
        // past the lane while one is still being made), else the endless stream's parts.
        const blocks = [];
        const segs = this.state && this.state.segments;
        if (segs) {
            for (const s of segs) blocks.push({ tag: s.tag, how: s.how, start: s.start, end: s.end == null ? t1 + 1 : s.end, change: true });
        } else {
            const cs = this._chunkSeconds();
            for (let k = Math.max(0, Math.floor(t0 / cs)); k <= Math.ceil(t1 / cs); k++) {
                const c = this.history.get(k);
                if (c) blocks.push({ tag: c.tag, how: c.how, change: c.change, start: k * cs, end: (k + 1) * cs });
            }
        }
        g.font = '11px sans-serif';
        for (const c of blocks) {
            if (c.end < t0 || c.start > t1) continue;
            const a = x(c.start), b = x(c.end);
            const past = c.end <= this.playheadSec;
            g.fillStyle = `hsla(${hueOf(c.tag || '')}, 55%, ${past ? 28 : 42}%, 1)`;
            g.fillRect(a + 1, 14, b - a - 2, h - 22);
            if (c.change) { g.fillStyle = '#f59e0b'; g.fillRect(a, 10, 2, h - 14); }
            g.fillStyle = past ? '#8a93a6' : '#eef1f6';
            g.save();
            g.beginPath();
            g.rect(a + 4, 14, b - a - 8, h - 22);
            g.clip();
            const tx = Math.max(a, 0) + 6; // a song begun left of the lane keeps its name in view
            g.fillText(c.tag || '', tx, 32);
            if (c.how) { g.fillStyle = '#a3abbe'; g.fillText(c.how, tx, 47); }
            g.restore();
        }
        // Planned changes, in time order; a label only where the one before it has ended
        // (a journey plans one every few seconds), the latest wins the room.
        const planned = ((this.state && this.state.planned) || []).filter((p) => p.seconds >= t0 && p.seconds <= t1).sort((a, b) => a.seconds - b.seconds);
        const labelled = new Set();
        let freeFrom = Infinity;
        for (let i = planned.length - 1; i >= 0; i--) {
            const px = x(planned[i].seconds);
            const end = px + 10 + g.measureText(planned[i].tag || '').width + 8;
            if (end <= freeFrom) { labelled.add(planned[i]); freeFrom = px; }
        }
        for (const p of planned) {
            const px = x(p.seconds);
            g.fillStyle = '#f59e0b';
            g.beginPath();
            g.moveTo(px, 2); g.lineTo(px + 8, 7); g.lineTo(px, 12);
            g.fill();
            g.fillRect(px, 2, 1.5, h - 4);
            if (labelled.has(p)) g.fillText(p.tag, px + 10, 11);
        }
        const ph = x(this.playheadSec);
        g.fillStyle = '#ffffff';
        g.fillRect(ph - 1, 0, 2, h);
    }

    show() { this._drawLane(); }
    hide() {}
}

module.exports = { LiveDeck };
