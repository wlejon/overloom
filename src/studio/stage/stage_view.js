// Overloom Studio — The Stage (Default Creative Surface).
// Displays the live GPU-resident primary canvas, multi-modal side monitors (3D, Clip, Audio, Critic),
// and the non-destructive Takes/Branches history strip.

'use strict';

const { GpuViewport, drawRgbaTo2DCanvas, drawWaveform } = require('../gpu_viewport.js');

class StageView {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.clipPlaying = true;
        this.clipFrameIndex = 0;
        this.activeClip = null;
        this.scenePass = 'scene'; // 'scene' | 'depth' | 'normals'
        this.lastResults = {};
        this.clipTimer = null;

        this.root.innerHTML = `
            <div class="stage-body">
                <div class="stage-hero-col">
                    <div class="viewport-frame">
                        <div class="viewport-progress"><div class="viewport-progress-fill" id="stage-progress"></div></div>
                        <canvas class="viewport-canvas" id="stage-canvas" width="512" height="512"></canvas>
                        <div class="viewport-hud">
                            <span id="stage-hud-left">READY · 512×512</span>
                            <span id="stage-hud-right">ZERO-COPY GPU</span>
                        </div>
                    </div>
                </div>
                <div class="stage-modalities">
                    <div class="mod-card" id="card-scene3d">
                        <div class="mod-card-head">
                            <span>3D Camera Stage</span>
                            <div>
                                <button class="btn btn-sm" id="btn-scene-pass" title="Cycle Beauty / Depth / Normals">Beauty</button>
                                <span class="badge" style="background:rgba(245,158,11,0.18);color:#f59e0b">3D</span>
                            </div>
                        </div>
                        <canvas class="mini-canvas" id="stage-scene-canvas" width="256" height="256"></canvas>
                        <div class="critic-row" id="stage-scene-meta"><span>Orbit 32° / 24°</span><span>Dist 3.6</span></div>
                    </div>

                    <div class="mod-card" id="card-clip">
                        <div class="mod-card-head">
                            <span>Motion Clip</span>
                            <div>
                                <button class="btn btn-sm" id="btn-clip-play">Pause</button>
                                <span class="badge" style="background:rgba(167,139,250,0.18);color:#a78bfa">VID</span>
                            </div>
                        </div>
                        <canvas class="mini-canvas" id="stage-clip-canvas" width="256" height="256"></canvas>
                        <div class="critic-row" id="stage-clip-meta"><span>Frame 1/12</span><span>12 fps</span></div>
                    </div>

                    <div class="mod-card" id="card-audio">
                        <div class="mod-card-head">
                            <span>Audio Synth</span>
                            <span class="badge" style="background:rgba(52,211,153,0.18);color:#34d399">AUD</span>
                        </div>
                        <canvas class="waveform-canvas" id="stage-audio-canvas" width="224" height="54"></canvas>
                        <div class="critic-row" id="stage-audio-meta"><span>22.05 kHz</span><span>2.5s</span></div>
                    </div>

                    <div class="mod-card" id="card-critic">
                        <div class="mod-card-head">
                            <span>Visual Critic</span>
                            <span class="badge" id="critic-badge" style="background:rgba(52,211,153,0.18);color:#34d399">PASS</span>
                        </div>
                        <div class="critic-row"><span>Composite Score</span><span id="critic-score">—</span></div>
                        <div class="critic-row"><span>Luma / Contrast</span><span id="critic-luma">—</span></div>
                        <div class="critic-row"><span>Saturation / Clip</span><span id="critic-sat">—</span></div>
                    </div>
                </div>
            </div>
            <div class="takes-strip" id="takes-strip">
                <span class="takes-label">Takes</span>
            </div>
        `;

        this.viewport = new GpuViewport(this.root.querySelector('#stage-canvas'));
        this.progressEl = this.root.querySelector('#stage-progress');
        this.hudLeft = this.root.querySelector('#stage-hud-left');
        this.hudRight = this.root.querySelector('#stage-hud-right');
        this.sceneCanvas = this.root.querySelector('#stage-scene-canvas');
        this.sceneMeta = this.root.querySelector('#stage-scene-meta');
        this.clipCanvas = this.root.querySelector('#stage-clip-canvas');
        this.clipMeta = this.root.querySelector('#stage-clip-meta');
        this.audioCanvas = this.root.querySelector('#stage-audio-canvas');
        this.audioMeta = this.root.querySelector('#stage-audio-meta');
        this.takesStrip = this.root.querySelector('#takes-strip');

        const btnPass = this.root.querySelector('#btn-scene-pass');
        btnPass.addEventListener('click', () => {
            const order = ['scene', 'depth', 'normals'];
            const labels = { scene: 'Beauty', depth: 'Depth', normals: 'Normals' };
            this.scenePass = order[(order.indexOf(this.scenePass) + 1) % order.length];
            btnPass.textContent = labels[this.scenePass];
            this.renderModalities(this.lastResults);
        });

        const btnPlay = this.root.querySelector('#btn-clip-play');
        btnPlay.addEventListener('click', () => {
            this.clipPlaying = !this.clipPlaying;
            btnPlay.textContent = this.clipPlaying ? 'Pause' : 'Play';
        });

        this.clipTimer = setInterval(() => this._tickClip(), 100);
    }

    setProgress(pct, label = '') {
        this.progressEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
        if (label) this.hudLeft.textContent = label;
    }

    presentPreview(preview) {
        if (!preview) return;
        const info = this.viewport.present(preview);
        if (info) {
            const pct = preview.totalSteps ? (preview.step / preview.totalSteps) * 100 : 50;
            this.setProgress(pct, `STEP ${preview.step}/${preview.totalSteps} · ${info.width}×${info.height}`);
            this.hudRight.textContent = info.mode.toUpperCase();
        }
    }

    presentResults(graph, results, metrics = {}, routePlan = {}) {
        this.lastResults = results || {};
        const primaryId = graph.stage.primaryNodeId;
        const primaryOut = results && primaryId ? results[primaryId] : null;
        let primaryImg = primaryOut && (primaryOut.image || primaryOut.scene || primaryOut.mask);

        if (!primaryImg && results) {
            for (const portMap of Object.values(results)) {
                if (portMap && portMap.image) { primaryImg = portMap.image; break; }
            }
        }

        if (primaryImg) {
            const info = this.viewport.present(primaryImg);
            const route = routePlan[primaryId];
            const where = route ? `${route.nodeId}:dev${route.deviceIndex}` : 'local';
            const ms = metrics.totalElapsedMs != null ? `${metrics.totalElapsedMs} ms` : '';
            const cacheStr = metrics.nodesCached ? ` · ${metrics.nodesCached} cached` : '';
            if (info) {
                this.setProgress(100, `${info.width}×${info.height} · ${ms}${cacheStr}`);
                this.hudRight.textContent = `${info.mode.toUpperCase()} · ${where}`;
            }
        }

        this.renderModalities(results);
    }

    renderModalities(results) {
        if (!results) return;
        let sceneOut = null, clipOut = null, audioOut = null, criticOut = null;
        for (const portMap of Object.values(results)) {
            if (!portMap) continue;
            if (portMap.scene && portMap.scene.modality === 'scene3d') sceneOut = portMap;
            if (portMap.clip && portMap.clip.modality === 'clip') clipOut = portMap.clip;
            if (portMap.audio && portMap.audio.modality === 'audio') audioOut = portMap.audio;
            if (portMap.report && portMap.report.payload && typeof portMap.report.payload.score === 'number') {
                criticOut = portMap.report.payload;
            }
        }

        const sceneCard = this.root.querySelector('#card-scene3d');
        if (sceneOut) {
            sceneCard.style.display = 'flex';
            const chosen = sceneOut[this.scenePass] || sceneOut.scene;
            if (chosen && chosen.payload && chosen.payload.rgba) {
                drawRgbaTo2DCanvas(this.sceneCanvas, chosen.payload.rgba, chosen.width, chosen.height);
            }
            const cam = sceneOut.scene.payload && sceneOut.scene.payload.camera;
            if (cam) {
                this.sceneMeta.innerHTML = `<span>Orbit ${cam.azimuth}° / ${cam.elevation}°</span><span>Dist ${Number(cam.distance).toFixed(1)}</span>`;
            }
        } else {
            sceneCard.style.display = 'none';
        }

        const clipCard = this.root.querySelector('#card-clip');
        if (clipOut && clipOut.payload && Array.isArray(clipOut.payload.frames) && clipOut.payload.frames.length > 0) {
            clipCard.style.display = 'flex';
            this.activeClip = clipOut;
            this.clipFrameIndex = this.clipFrameIndex % clipOut.payload.frames.length;
            this._drawCurrentClipFrame();
        } else {
            clipCard.style.display = 'none';
            this.activeClip = null;
        }

        const audioCard = this.root.querySelector('#card-audio');
        if (audioOut && audioOut.payload) {
            audioCard.style.display = 'flex';
            drawWaveform(this.audioCanvas, audioOut.payload.peaks || []);
            const srKhz = ((audioOut.sampleRate || 22050) / 1000).toFixed(2);
            this.audioMeta.innerHTML = `<span>${srKhz} kHz</span><span>${Number(audioOut.durationSec || 0).toFixed(1)}s</span>`;
        } else {
            audioCard.style.display = 'none';
        }

        const criticCard = this.root.querySelector('#card-critic');
        if (criticOut) {
            criticCard.style.display = 'flex';
            const badge = this.root.querySelector('#critic-badge');
            badge.textContent = criticOut.passed ? 'PASS' : 'REVIEW';
            badge.style.background = criticOut.passed ? 'rgba(52,211,153,0.18)' : 'rgba(251,113,133,0.2)';
            badge.style.color = criticOut.passed ? '#34d399' : '#fb7185';
            this.root.querySelector('#critic-score').textContent = `${(criticOut.score * 100).toFixed(1)}%`;
            this.root.querySelector('#critic-luma').textContent = `${criticOut.meanLuma} / σ=${criticOut.contrastStd}`;
            this.root.querySelector('#critic-sat').textContent = `${criticOut.saturation} / ${(criticOut.clipRatio * 100).toFixed(1)}%`;
        } else {
            criticCard.style.display = 'none';
        }
    }

    _drawCurrentClipFrame() {
        if (!this.activeClip || !this.activeClip.payload) return;
        const frames = this.activeClip.payload.frames;
        if (!frames || frames.length === 0) return;
        const f = frames[this.clipFrameIndex % frames.length];
        if (f && f.rgba) drawRgbaTo2DCanvas(this.clipCanvas, f.rgba, f.width, f.height);
        this.clipMeta.innerHTML = `<span>Frame ${(this.clipFrameIndex % frames.length) + 1}/${frames.length}</span><span>${this.activeClip.fps || 12} fps</span>`;
    }

    _tickClip() {
        if (!this.clipPlaying || !this.activeClip || !this.activeClip.payload) return;
        const frames = this.activeClip.payload.frames;
        if (!frames || frames.length <= 1) return;
        this.clipFrameIndex = (this.clipFrameIndex + 1) % frames.length;
        this._drawCurrentClipFrame();
    }

    renderTakes(graph, takeThumbnails) {
        this.takesStrip.innerHTML = '<span class="takes-label">Takes</span>';
        for (const take of graph.takes) {
            const card = document.createElement('div');
            card.className = 'take-card' + (take.id === graph.activeTakeId ? ' active' : '');
            const thumb = document.createElement('canvas');
            thumb.className = 'take-thumb';
            thumb.width = 56;
            thumb.height = 56;
            const tImg = takeThumbnails.get(take.id);
            if (tImg && tImg.rgba) {
                drawRgbaTo2DCanvas(thumb, tImg.rgba, tImg.width, tImg.height);
            }
            const meta = document.createElement('div');
            meta.className = 'take-meta';
            const ms = take.metrics && take.metrics.totalElapsedMs != null ? `${take.metrics.totalElapsedMs}ms` : '';
            const sc = take.metrics && take.metrics.criticScore != null ? ` · ${(take.metrics.criticScore * 100).toFixed(0)}%` : '';
            meta.innerHTML = `<div class="take-title">${escapeHtml(take.label)}</div><div class="take-sub">${ms}${sc}</div>`;
            card.appendChild(thumb);
            card.appendChild(meta);
            card.addEventListener('click', () => {
                if (this.callbacks.onSelectTake) this.callbacks.onSelectTake(take.id);
            });
            this.takesStrip.appendChild(card);
        }
    }

    destroy() {
        if (this.clipTimer) clearInterval(this.clipTimer);
        this.viewport.destroy();
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { StageView };
