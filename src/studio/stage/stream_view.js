// Overloom Studio — the Stage while a flow streams: the step shown on the Stage, live. A
// picture is presented from its GPU buffer as it is made (no copy back); sound is drawn as
// its waveform and level; words (live captions) as large type. A line under it says how often the flow ticks and how long a
// tick takes.

'use strict';

const { escapeHtml } = require('../ui_util.js');

class StreamView {
    constructor(rootEl, { onStop } = {}) {
        this.root = rootEl;
        this.root.innerHTML = `
            <div class="stream-stage">
                <div class="stream-head"><span class="live-dot on"></span><span class="stream-title">Streaming</span>
                    <span class="stream-stats"></span><button class="btn btn-sm stream-stop">Stop</button></div>
                <canvas class="stream-picture"></canvas>
                <canvas class="stream-wave" width="900" height="120"></canvas>
                <div class="stream-words"></div>
                <div class="stream-note"></div>
                <div class="stream-panels stage-panels"></div>
            </div>`;
        this.panels = this.root.querySelector('.stream-panels'); // widgets put on the Stage (app_streams.js)
        this.picture = this.root.querySelector('.stream-picture');
        this.wave = this.root.querySelector('.stream-wave');
        this.wordsEl = this.root.querySelector('.stream-words');
        this.titleEl = this.root.querySelector('.stream-title');
        this.statsEl = this.root.querySelector('.stream-stats');
        this.noteEl = this.root.querySelector('.stream-note');
        this.root.querySelector('.stream-stop').addEventListener('click', () => onStop && onStop());
        this.kctx = null;
        this.frames = 0;
        this.lastFrameAt = 0;
        this.fps = 0;
        this.level = 0;
        this.shown = null; // 'image' | 'audio' | null
    }

    begin(title) {
        this.titleEl.textContent = title;
        this.frames = 0;
        this.fps = 0;
        this.level = 0;
        this.shown = null;
        this.noteEl.textContent = 'Waiting for the first frame…';
        this.picture.style.display = 'none';
        this.wave.style.display = 'none';
        this.wordsEl.style.display = 'none';
    }

    /** value: what the shown step made this tick (an image or audio value), or null. */
    show(value, stats) {
        if (value && value.modality === 'image' && value.payload && value.payload.gpu) this._picture(value);
        else if (value && value.modality === 'audio' && value.payload && value.payload.samples) this._sound(value.payload);
        else if (value && value.modality === 'text' && value.payload) this._words(String(value.payload.text || ''));
        const tickMs = stats ? stats.tickMs.toFixed(1) : '0';
        const what = this.shown === 'image' ? `${this.fps.toFixed(0)} fps` : (this.shown === 'audio' ? `level ${(this.level * 100).toFixed(0)}%` : '');
        this.statsEl.textContent = [what, `${tickMs} ms a tick`].filter(Boolean).join(' · ');
    }

    _picture(v) {
        const w = v.width, h = v.height;
        if (!this.kctx) {
            try { this.kctx = this.picture.getContext('kernel'); } catch (_) { this.kctx = null; }
        }
        if (!this.kctx) { this.noteEl.textContent = 'This machine cannot show GPU frames.'; return; }
        if (this.picture.width !== w) this.picture.width = w;
        if (this.picture.height !== h) this.picture.height = h;
        this.kctx.present(v.payload.gpu, { format: 'rgba8' });
        this.picture.style.display = '';
        this.wave.style.display = 'none';
        this.wordsEl.style.display = 'none';
        this.noteEl.textContent = `${w} × ${h}`;
        this.shown = 'image';
        const now = Date.now();
        if (this.lastFrameAt) this.fps = this.fps * 0.85 + (1000 / Math.max(1, now - this.lastFrameAt)) * 0.15;
        this.lastFrameAt = now;
        this.frames++;
    }

    _sound(p) {
        const s = p.samples;
        const g = this.wave.getContext('2d');
        const W = this.wave.width, H = this.wave.height;
        g.fillStyle = '#111319';
        g.fillRect(0, 0, W, H);
        g.strokeStyle = '#34d399';
        g.beginPath();
        let e = 0;
        for (let x = 0; x < W; x++) {
            const i = Math.floor(x * s.length / W);
            const y = H / 2 - (s[i] || 0) * H * 0.45;
            if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        for (let i = 0; i < s.length; i++) e += s[i] * s[i];
        g.stroke();
        this.level = this.level * 0.7 + Math.sqrt(e / Math.max(1, s.length)) * 0.3;
        this.wave.style.display = '';
        this.picture.style.display = 'none';
        this.wordsEl.style.display = 'none';
        this.noteEl.textContent = `${((p.sampleRate || 48000) / 1000).toFixed(1)} kHz`;
        this.shown = 'audio';
    }

    _words(text) {
        this.wordsEl.textContent = text || '…';
        this.wordsEl.classList.toggle('quiet', !text);
        this.wordsEl.style.display = '';
        this.picture.style.display = 'none';
        this.wave.style.display = 'none';
        this.noteEl.textContent = text ? `${text.split(/\s+/).length} words` : 'Quiet';
        this.shown = 'text';
    }

    error(msg) {
        this.noteEl.innerHTML = `<span class="stream-error">${escapeHtml(msg)}</span>`;
    }
}

module.exports = { StreamView };
