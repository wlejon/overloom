// Overloom Studio — Upgraded Stage (Default Creative Surface).
// Features:
//   - Zero-copy GPU primary viewport ('kernel' canvas) + live .bk GPU grading
//   - Direct Mask Brush painting overlay (64x64 mask grid synced into Flow)
//   - Interactive Before / After split-wipe comparison divider
//   - Direct click-drag 3D Camera Orbit on the 3D Stage monitor
//   - Animated Motion Clip scrubber + real Web Audio playback & WAV export
//   - Non-destructive Takes branching history strip

'use strict';

const { GpuViewport, drawRgbaTo2DCanvas, drawWaveform } = require('../gpu_viewport.js');
const { StudioAudioPlayer } = require('../audio_player.js');

class StageView {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.audioPlayer = new StudioAudioPlayer();

        this.clipPlaying = true;
        this.clipFrameIndex = 0;
        this.activeClip = null;
        this.activeAudio = null;
        this.scenePass = 'scene';
        this.lastResults = {};
        this.lastPrimaryImg = null;
        this.lastBeforeImg = null;

        // Direct manipulation states
        this.maskMode = false;
        this.maskErase = false;
        this.brushRadius = 5; // in 64x64 grid cells
        this.maskGrid = new Uint8Array(64 * 64);
        this.maskPainting = false;

        this.compareMode = false;
        this.compareSplit = 0.5;
        this.compareDragging = false;

        this.orbitDragging = false;
        this.orbitStart = null;

        this.root.innerHTML = `
            <div class="stage-body">
                <div class="stage-hero-col">
                    <div class="stage-tools-bar">
                        <button class="btn btn-sm" id="btn-mask-toggle" title="Paint Mask directly on Stage (M)">Mask Brush</button>
                        <div class="mask-tools" id="mask-tools" style="display:none">
                            <button class="btn btn-sm" id="btn-mask-erase">Paint</button>
                            <label style="font-size:11px;color:var(--ink-dim);display:flex;align-items:center;gap:4px">
                                Size <input type="range" id="mask-brush-size" min="2" max="14" step="1" value="5" style="width:72px" />
                            </label>
                            <button class="btn btn-sm" id="btn-mask-clear">Clear</button>
                            <button class="btn btn-sm btn-primary" id="btn-mask-apply">Apply Mask</button>
                        </div>
                        <button class="btn btn-sm" id="btn-compare-toggle" title="Toggle Before / After Wipe (C)">Compare Wipe</button>
                        <button class="btn btn-sm" id="btn-sweep-open" title="Run Multi-Variation Ranked Sweep">Sweep (4×)</button>
                    </div>

                    <div class="viewport-frame" id="viewport-frame">
                        <div class="viewport-progress"><div class="viewport-progress-fill" id="stage-progress"></div></div>
                        <canvas class="viewport-canvas" id="stage-canvas" width="512" height="512"></canvas>
                        <canvas class="viewport-overlay" id="stage-compare-canvas" width="512" height="512" style="display:none"></canvas>
                        <div class="compare-divider" id="compare-divider" style="display:none">
                            <span class="compare-tag left">BEFORE</span>
                            <span class="compare-handle">◀▶</span>
                            <span class="compare-tag right">AFTER</span>
                        </div>
                        <canvas class="viewport-overlay" id="stage-mask-canvas" width="512" height="512" style="display:none"></canvas>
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
                            <div style="display:flex;gap:4px;align-items:center">
                                <button class="btn btn-sm" id="btn-scene-pass" title="Cycle Beauty / Depth / Normals">Beauty</button>
                                <span class="badge" style="background:rgba(245,158,11,0.18);color:#f59e0b">3D</span>
                            </div>
                        </div>
                        <canvas class="mini-canvas" id="stage-scene-canvas" width="256" height="256" style="cursor:grab" title="Drag to orbit 3D camera"></canvas>
                        <div class="critic-row" id="stage-scene-meta"><span>Drag to orbit</span><span>Dist 3.6</span></div>
                    </div>

                    <div class="mod-card" id="card-clip">
                        <div class="mod-card-head">
                            <span>Motion Clip</span>
                            <div style="display:flex;gap:4px;align-items:center">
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
                            <div style="display:flex;gap:4px;align-items:center">
                                <button class="btn btn-sm" id="btn-audio-play">Play</button>
                                <button class="btn btn-sm" id="btn-audio-wav" title="Export 16-bit WAV">WAV</button>
                                <span class="badge" style="background:rgba(52,211,153,0.18);color:#34d399">AUD</span>
                            </div>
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

        this.frameEl = this.root.querySelector('#viewport-frame');
        this.viewport = new GpuViewport(this.root.querySelector('#stage-canvas'));
        this.compareCanvas = this.root.querySelector('#stage-compare-canvas');
        this.compareDivider = this.root.querySelector('#compare-divider');
        this.maskCanvas = this.root.querySelector('#stage-mask-canvas');
        this.progressEl = this.root.querySelector('#stage-progress');
        this.hudLeft = this.root.querySelector('#stage-hud-left');
        this.hudRight = this.root.querySelector('#stage-hud-right');
        this.sceneCanvas = this.root.querySelector('#stage-scene-canvas');
        this.sceneMeta = this.root.querySelector('#stage-scene-meta');
        this.clipCanvas = this.root.querySelector('#stage-clip-canvas');
        this.clipMeta = this.root.querySelector('#stage-clip-meta');
        this.audioCanvas = this.root.querySelector('#stage-audio-canvas');
        this.audioMeta = this.root.querySelector('#stage-audio-meta');
        this.audioPlayBtn = this.root.querySelector('#btn-audio-play');
        this.takesStrip = this.root.querySelector('#takes-strip');

        this._bindStageTools();
        this._bindMaskBrush();
        this._bindCompareWipe();
        this._bind3dOrbit();

        this.clipTimer = setInterval(() => this._tickClip(), 100);
    }

    _bindStageTools() {
        this.root.querySelector('#btn-mask-toggle').addEventListener('click', () => this.toggleMaskMode());
        this.root.querySelector('#btn-compare-toggle').addEventListener('click', () => this.toggleCompareMode());
        this.root.querySelector('#btn-sweep-open').addEventListener('click', () => {
            if (this.callbacks.onOpenSweep) this.callbacks.onOpenSweep();
        });

        const btnErase = this.root.querySelector('#btn-mask-erase');
        btnErase.addEventListener('click', () => {
            this.maskErase = !this.maskErase;
            btnErase.textContent = this.maskErase ? 'Erase' : 'Paint';
        });
        this.root.querySelector('#mask-brush-size').addEventListener('input', (e) => {
            this.brushRadius = parseInt(e.target.value, 10) || 5;
        });
        this.root.querySelector('#btn-mask-clear').addEventListener('click', () => {
            this.maskGrid.fill(0);
            this._redrawMaskOverlay();
        });
        this.root.querySelector('#btn-mask-apply').addEventListener('click', () => {
            if (this.callbacks.onApplyMask) this.callbacks.onApplyMask(Array.from(this.maskGrid));
        });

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

        this.audioPlayBtn.addEventListener('click', () => {
            if (this.audioPlayer.isPlaying()) {
                this.audioPlayer.stop();
                this.audioPlayBtn.textContent = 'Play';
                return;
            }
            if (this.activeAudio && this.activeAudio.payload && this.activeAudio.payload.samples) {
                const ok = this.audioPlayer.play(
                    this.activeAudio.payload.samples,
                    this.activeAudio.sampleRate || 22050,
                    () => { this.audioPlayBtn.textContent = 'Play'; }
                );
                if (ok) this.audioPlayBtn.textContent = 'Stop';
            }
        });

        this.root.querySelector('#btn-audio-wav').addEventListener('click', () => {
            if (this.activeAudio && this.callbacks.onExportWav) {
                this.callbacks.onExportWav(this.activeAudio);
            }
        });
    }

    toggleMaskMode(force = null) {
        this.maskMode = force === null ? !this.maskMode : Boolean(force);
        if (this.maskMode && this.compareMode) this.toggleCompareMode(false);
        this.root.querySelector('#btn-mask-toggle').classList.toggle('btn-primary', this.maskMode);
        this.root.querySelector('#mask-tools').style.display = this.maskMode ? 'flex' : 'none';
        this.maskCanvas.style.display = this.maskMode ? 'block' : 'none';
        if (this.maskMode) this._redrawMaskOverlay();
    }

    paintMaskStroke(nx, ny, radius = this.brushRadius, erase = this.maskErase) {
        const cx = Math.floor(nx * 64);
        const cy = Math.floor(ny * 64);
        const r2 = radius * radius;
        for (let y = Math.max(0, cy - radius); y <= Math.min(63, cy + radius); y++) {
            for (let x = Math.max(0, cx - radius); x <= Math.min(63, cx + radius); x++) {
                const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
                if (d2 > r2) continue;
                const falloff = 1.0 - Math.sqrt(d2) / Math.max(1, radius);
                const idx = y * 64 + x;
                if (erase) {
                    this.maskGrid[idx] = Math.max(0, this.maskGrid[idx] - Math.round(falloff * 255));
                } else {
                    this.maskGrid[idx] = Math.min(255, Math.max(this.maskGrid[idx], Math.round((0.35 + falloff * 0.65) * 255)));
                }
            }
        }
        this._redrawMaskOverlay();
    }

    _bindMaskBrush() {
        const paintAt = (e) => {
            const rect = this.maskCanvas.getBoundingClientRect();
            const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
            this.paintMaskStroke(nx, ny);
        };
        this.maskCanvas.addEventListener('mousedown', (e) => {
            if (!this.maskMode) return;
            this.maskPainting = true;
            paintAt(e);
        });
        window.addEventListener('mousemove', (e) => {
            if (this.maskPainting && this.maskMode) paintAt(e);
        });
        window.addEventListener('mouseup', () => {
            this.maskPainting = false;
        });
    }

    _redrawMaskOverlay() {
        const ctx = this.maskCanvas.getContext('2d');
        if (!ctx) return;
        const w = this.maskCanvas.width;
        const h = this.maskCanvas.height;
        ctx.clearRect(0, 0, w, h);
        const cellW = w / 64;
        const cellH = h / 64;
        for (let y = 0; y < 64; y++) {
            for (let x = 0; x < 64; x++) {
                const v = this.maskGrid[y * 64 + x];
                if (v < 8) continue;
                ctx.fillStyle = `rgba(245, 158, 11, ${(v / 255) * 0.52})`;
                ctx.fillRect(x * cellW, y * cellH, Math.ceil(cellW), Math.ceil(cellH));
            }
        }
    }

    toggleCompareMode(force = null) {
        this.compareMode = force === null ? !this.compareMode : Boolean(force);
        if (this.compareMode && this.maskMode) this.toggleMaskMode(false);
        this.root.querySelector('#btn-compare-toggle').classList.toggle('btn-primary', this.compareMode);
        this.compareCanvas.style.display = this.compareMode ? 'block' : 'none';
        this.compareDivider.style.display = this.compareMode ? 'flex' : 'none';
        if (this.compareMode) this._redrawCompare();
    }

    setCompareSplit(fraction) {
        this.compareSplit = Math.max(0.05, Math.min(0.95, Number(fraction)));
        if (this.compareMode) this._redrawCompare();
    }

    _bindCompareWipe() {
        const updateSplit = (e) => {
            const rect = this.frameEl.getBoundingClientRect();
            const f = (e.clientX - rect.left) / Math.max(1, rect.width);
            this.setCompareSplit(f);
        };
        this.compareCanvas.addEventListener('mousedown', (e) => {
            if (!this.compareMode) return;
            this.compareDragging = true;
            updateSplit(e);
        });
        this.compareDivider.addEventListener('mousedown', (e) => {
            if (!this.compareMode) return;
            e.stopPropagation();
            this.compareDragging = true;
        });
        window.addEventListener('mousemove', (e) => {
            if (this.compareDragging && this.compareMode) updateSplit(e);
        });
        window.addEventListener('mouseup', () => {
            this.compareDragging = false;
        });
    }

    _redrawCompare() {
        const img = this.lastBeforeImg || this.lastPrimaryImg;
        const ctx = this.compareCanvas.getContext('2d');
        if (!ctx || !img || !img.payload || !img.payload.rgba) return;
        const w = img.width || img.payload.width;
        const h = img.height || img.payload.height;
        if (this.compareCanvas.width !== w) this.compareCanvas.width = w;
        if (this.compareCanvas.height !== h) this.compareCanvas.height = h;
        const imgData = ctx.createImageData(w, h);
        imgData.data.set(img.payload.rgba.subarray(0, w * h * 4));
        ctx.clearRect(0, 0, w, h);
        const splitPx = Math.round(w * this.compareSplit);
        ctx.putImageData(imgData, 0, 0, 0, 0, splitPx, h);
        this.compareDivider.style.left = `${(this.compareSplit * 100).toFixed(2)}%`;
    }

    _bind3dOrbit() {
        this.sceneCanvas.addEventListener('mousedown', (e) => {
            this.orbitDragging = true;
            this.orbitStart = { x: e.clientX, y: e.clientY };
        });
        window.addEventListener('mousemove', (e) => {
            if (!this.orbitDragging || !this.orbitStart) return;
            const dx = e.clientX - this.orbitStart.x;
            const dy = e.clientY - this.orbitStart.y;
            if (Math.abs(dx) + Math.abs(dy) < 4) return;
            this.orbitStart = { x: e.clientX, y: e.clientY };
            if (this.callbacks.onOrbit3d) this.callbacks.onOrbit3d(dx * 0.8, -dy * 0.5);
        });
        window.addEventListener('mouseup', () => {
            this.orbitDragging = false;
            this.orbitStart = null;
        });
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

        // Find upstream "before" image for split-wipe comparison
        this.lastBeforeImg = null;
        if (primaryId) {
            for (const e of graph.incomingEdges(primaryId)) {
                const up = results && results[e.fromNode] && results[e.fromNode][e.fromPort];
                if (up && up.modality === 'image') { this.lastBeforeImg = up; break; }
            }
        }

        // If primary node is GPU Grade with inline .bk source and upstream tensor, render live via .bk on GPU!
        const primaryNode = primaryId ? graph.getNode(primaryId) : null;
        let liveGrade = null;
        let sourceToPresent = primaryImg;
        if (primaryNode && primaryNode.blueprint === 'image.gpu_grade' && primaryNode.inlineSource &&
            this.lastBeforeImg && this.lastBeforeImg.payload && this.lastBeforeImg.payload.tensor &&
            !this.lastBeforeImg.payload.tensor.disposed) {
            sourceToPresent = this.lastBeforeImg;
            liveGrade = Object.assign({ bkSource: primaryNode.inlineSource }, primaryNode.params);
        }

        this.lastPrimaryImg = primaryImg;
        if (sourceToPresent) {
            const info = this.viewport.present(sourceToPresent, liveGrade);
            const route = routePlan[primaryId];
            const where = route ? `${route.nodeId}:dev${route.deviceIndex}` : 'local';
            const ms = metrics.totalElapsedMs != null ? `${metrics.totalElapsedMs} ms` : '';
            const cacheStr = metrics.nodesCached ? ` · ${metrics.nodesCached} cached` : '';
            if (info) {
                this.setProgress(100, `${info.width}×${info.height} · ${ms}${cacheStr}`);
                this.hudRight.textContent = `${info.mode.toUpperCase()} · ${where}`;
            }
        }

        if (this.compareMode) this._redrawCompare();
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
                this.sceneMeta.innerHTML = `<span>Orbit ${Math.round(cam.azimuth)}° / ${Math.round(cam.elevation)}°</span><span>Dist ${Number(cam.distance).toFixed(1)}</span>`;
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
            this.activeAudio = audioOut;
            drawWaveform(this.audioCanvas, audioOut.payload.peaks || []);
            const srKhz = ((audioOut.sampleRate || 22050) / 1000).toFixed(2);
            this.audioMeta.innerHTML = `<span>${srKhz} kHz</span><span>${Number(audioOut.durationSec || 0).toFixed(1)}s</span>`;
        } else {
            audioCard.style.display = 'none';
            this.activeAudio = null;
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
            if (tImg && tImg.rgba) drawRgbaTo2DCanvas(thumb, tImg.rgba, tImg.width, tImg.height);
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
        this.audioPlayer.stop();
        this.viewport.destroy();
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { StageView };
