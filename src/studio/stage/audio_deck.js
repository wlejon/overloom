// Overloom Studio — the Stage's audio deck: a full-width waveform drawn from the samples,
// a playhead you can click or drag to seek, play/pause, and the script that was spoken.

'use strict';

const { StudioAudioPlayer } = require('../audio_player.js');
const { formatClock, escapeHtml } = require('../ui_util.js');

class AudioDeck {
    constructor(rootEl) {
        this.root = rootEl;
        this.player = new StudioAudioPlayer();
        this.audio = null;   // { samples, sampleRate, peaks, durationSec, script, model }
        this.columns = null; // per-pixel [min, max] envelope
        this.rafId = 0;

        this.root.innerHTML = `
            <div class="audio-deck">
                <div class="audio-head">
                    <span class="audio-title" id="audio-title">Voice</span>
                    <span class="audio-meta" id="audio-meta"></span>
                </div>
                <div class="audio-wave-wrap" id="audio-wave-wrap">
                    <canvas id="audio-wave"></canvas>
                    <div class="audio-playhead" id="audio-playhead"></div>
                </div>
                <div class="audio-controls">
                    <button class="audio-play" id="audio-play" title="Play / pause (P)">▶</button>
                    <span class="audio-time" id="audio-time">0:00 / 0:00</span>
                </div>
                <div class="audio-script" id="audio-script"></div>
            </div>
        `;
        this.canvas = this.root.querySelector('#audio-wave');
        this.wrap = this.root.querySelector('#audio-wave-wrap');
        this.playhead = this.root.querySelector('#audio-playhead');
        this.playBtn = this.root.querySelector('#audio-play');
        this.timeEl = this.root.querySelector('#audio-time');
        this.titleEl = this.root.querySelector('#audio-title');
        this.metaEl = this.root.querySelector('#audio-meta');
        this.scriptEl = this.root.querySelector('#audio-script');

        this.playBtn.addEventListener('click', () => this.togglePlay());
        let seeking = false;
        const seekTo = (e) => {
            const r = this.wrap.getBoundingClientRect();
            const f = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
            this.seek(f * this._duration());
        };
        this.wrap.addEventListener('mousedown', (e) => { seeking = true; seekTo(e); });
        window.addEventListener('mousemove', (e) => { if (seeking) seekTo(e); });
        window.addEventListener('mouseup', () => { seeking = false; });
        if (typeof ResizeObserver === 'function') {
            new ResizeObserver(() => this._draw()).observe(this.wrap);
        }
    }

    _duration() {
        if (!this.audio) return 0;
        return this.audio.durationSec || (this.audio.samples ? this.audio.samples.length / this.audio.sampleRate : 0);
    }

    /** `audio`: { samples, sampleRate, peaks, durationSec, script, model }; `meta`: text for the head. */
    show(audio, meta = '') {
        if (this.audio !== audio) {
            this.player.reset();
            this.audio = audio;
            this.columns = null;
        }
        this.titleEl.textContent = audio && audio.right ? 'Music' : audio && audio.model ? `Voice · ${audio.model}` : 'Audio';
        this.metaEl.textContent = meta;
        this.scriptEl.innerHTML = escapeHtml(audio && audio.script ? audio.script : '');
        this.scriptEl.style.display = audio && audio.script ? 'block' : 'none';
        this._draw();
        this._updateUi();
    }

    hide() {
        this.player.stop();
        this._stopTick();
        this._updateUi();
    }

    togglePlay() {
        if (!this.audio || !this.audio.samples) return;
        if (this.player.isPlaying()) {
            this.player.stop();
            this._stopTick();
        } else {
            let from = this.player.positionSec();
            if (from >= this._duration() - 0.05) from = 0;
            const ok = this.player.play(this.audio.samples, this.audio.sampleRate || 24000, () => {
                this._stopTick();
                this._updateUi();
            }, from, this.audio.right || null);
            if (ok) this._startTick();
        }
        this._updateUi();
    }

    seek(sec) {
        if (!this.audio || !this.audio.samples) return;
        const wasPlaying = this.player.isPlaying();
        this.player.stop();
        this.player.offsetSec = Math.max(0, Math.min(this._duration(), sec));
        if (wasPlaying) {
            this.player.play(this.audio.samples, this.audio.sampleRate || 24000, () => {
                this._stopTick();
                this._updateUi();
            }, this.player.offsetSec, this.audio.right || null);
        }
        this._draw();
        this._updateUi();
    }

    _startTick() {
        if (this.rafId) return;
        const tick = () => {
            this.rafId = 0;
            this._draw();
            this._updateUi();
            if (this.player.isPlaying()) this.rafId = requestAnimationFrame(tick);
        };
        this.rafId = requestAnimationFrame(tick);
    }

    _stopTick() {
        if (this.rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
        this.rafId = 0;
    }

    _updateUi() {
        const dur = this._duration();
        const pos = this.player.positionSec();
        this.playBtn.textContent = this.player.isPlaying() ? '❚❚' : '▶';
        this.timeEl.textContent = `${formatClock(pos)} / ${formatClock(dur)}`;
        this.playhead.style.left = `${dur > 0 ? (pos / dur) * 100 : 0}%`;
    }

    _envelope(width) {
        if (this.columns && this.columns.length === width) return this.columns;
        const cols = new Array(width);
        const s = this.audio && this.audio.samples;
        if (s && s.length) {
            const per = s.length / width;
            for (let x = 0; x < width; x++) {
                const a = Math.floor(x * per);
                const b = Math.min(s.length, Math.floor((x + 1) * per));
                let lo = 0;
                let hi = 0;
                for (let i = a; i < b; i++) {
                    const v = s[i];
                    if (v < lo) lo = v;
                    if (v > hi) hi = v;
                }
                cols[x] = [lo, hi];
            }
        } else {
            const peaks = (this.audio && this.audio.peaks) || [];
            for (let x = 0; x < width; x++) {
                const p = peaks.length ? peaks[Math.floor((x / width) * peaks.length)] : 0;
                cols[x] = [-p, p];
            }
        }
        this.columns = cols;
        return cols;
    }

    _draw() {
        const r = this.wrap.getBoundingClientRect();
        const w = Math.max(1, Math.round(r.width));
        const h = Math.max(1, Math.round(r.height));
        if (this.canvas.width !== w) this.canvas.width = w;
        if (this.canvas.height !== h) this.canvas.height = h;
        const ctx = this.canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, w, h);
        if (!this.audio) return;
        const cols = this._envelope(w);
        let peak = 0.02;
        for (const c of cols) peak = Math.max(peak, -c[0], c[1]);
        const scale = (h * 0.46) / peak;
        const mid = h / 2;
        const dur = this._duration();
        const playedX = dur > 0 ? (this.player.positionSec() / dur) * w : 0;
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(0, mid, w, 1);
        for (let x = 0; x < w; x++) {
            const c = cols[x];
            const top = mid - c[1] * scale;
            const bot = mid - c[0] * scale;
            ctx.fillStyle = x < playedX ? '#fbbf24' : '#34d399';
            ctx.fillRect(x, top, 1, Math.max(1, bot - top));
        }
    }
}

module.exports = { AudioDeck };
