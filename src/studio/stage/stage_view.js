// Overloom Studio — Clean, Uncluttered, Modality-Native Stage.
// Shows ONLY what you are creating:
//   - Image Stage: full GPU viewport ('kernel' canvas + live .bk grade), Mask Brush, Compare Wipe, Sweep
//   - Voice / Audio Stage: large waveform deck, Play/Stop, Export WAV, script readout
//   - 3D Splat Stage: subject + TripoSplat Gaussian cloud stats & .ply path
//   - Clean Empty State when no output has been generated yet (zero jarring error banners on boot)

'use strict';

const { GpuViewport, drawRgbaTo2DCanvas, drawWaveform } = require('../gpu_viewport.js');
const { StudioAudioPlayer } = require('../audio_player.js');

class StageView {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.audioPlayer = new StudioAudioPlayer();

        this.stageMode = 'empty'; // 'empty' | 'image' | 'audio' | 'scene3d'
        this.activeAudio = null;
        this.lastResults = {};
        this.lastPrimaryImg = null;
        this.lastBeforeImg = null;

        this.maskMode = false;
        this.maskErase = false;
        this.brushRadius = 5;
        this.maskGrid = new Uint8Array(64 * 64);
        this.maskPainting = false;

        this.compareMode = false;
        this.compareSplit = 0.5;
        this.compareDragging = false;

        this.root.innerHTML = `
            <div class="stage-body">
                <div class="stage-hero-col">
                    <!-- Image tools bar (only visible in image mode) -->
                    <div class="stage-tools-bar" id="image-tools-bar" style="display:none">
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
                        <button class="btn btn-sm" id="btn-sweep-open" title="Run Multi-Variation Sweep">Sweep (4×)</button>
                    </div>

                    <!-- Clean Empty / Onboarding State -->
                    <div class="stage-empty-card" id="stage-empty-card">
                        <div class="empty-title" id="empty-title">Ready to Create</div>
                        <div class="empty-sub" id="empty-sub">Pick a model in the sidebar and click <b>Run</b> (Space), or connect a remote GPU server.</div>
                        <div style="display:flex;gap:8px;margin-top:6px">
                            <button class="btn btn-primary" id="empty-run-btn">Run</button>
                            <button class="btn" id="empty-connect-btn">Compute &amp; Models</button>
                        </div>
                    </div>

                    <!-- Primary Image / 3D Preview Viewport -->
                    <div class="viewport-frame" id="viewport-frame" style="display:none">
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
                            <span id="stage-hud-left">READY</span>
                            <span id="stage-hud-right">GPU</span>
                        </div>
                    </div>

                    <!-- Voice / Audio Stage Deck -->
                    <div class="audio-stage-card" id="audio-stage-card" style="display:none">
                        <div class="mod-card-head">
                            <span style="font-size:14px;color:var(--ink);font-weight:700" id="audio-stage-title">Voice &amp; Speech</span>
                            <span class="badge" style="background:rgba(52,211,153,0.18);color:#34d399">AUDIO</span>
                        </div>
                        <canvas class="audio-stage-wave" id="audio-stage-canvas" width="600" height="140"></canvas>
                        <div class="critic-row" id="audio-stage-meta"><span>24.0 kHz</span><span>0.0s</span></div>
                        <div class="audio-stage-script" id="audio-stage-script"></div>
                        <div style="display:flex;gap:8px;margin-top:4px">
                            <button class="btn btn-primary" id="btn-audio-play">Play Audio</button>
                            <button class="btn" id="btn-audio-wav">Export WAV</button>
                        </div>
                    </div>
                </div>
            </div>
            <div class="takes-strip" id="takes-strip">
                <span class="takes-label">Takes</span>
            </div>
        `;

        this.imageToolsBar = this.root.querySelector('#image-tools-bar');
        this.emptyCard = this.root.querySelector('#stage-empty-card');
        this.emptyTitle = this.root.querySelector('#empty-title');
        this.emptySub = this.root.querySelector('#empty-sub');
        this.frameEl = this.root.querySelector('#viewport-frame');
        this.audioCard = this.root.querySelector('#audio-stage-card');
        this.viewport = new GpuViewport(this.root.querySelector('#stage-canvas'));
        this.compareCanvas = this.root.querySelector('#stage-compare-canvas');
        this.compareDivider = this.root.querySelector('#compare-divider');
        this.maskCanvas = this.root.querySelector('#stage-mask-canvas');
        this.progressEl = this.root.querySelector('#stage-progress');
        this.hudLeft = this.root.querySelector('#stage-hud-left');
        this.hudRight = this.root.querySelector('#stage-hud-right');
        this.audioCanvas = this.root.querySelector('#audio-stage-canvas');
        this.audioMeta = this.root.querySelector('#audio-stage-meta');
        this.audioScript = this.root.querySelector('#audio-stage-script');
        this.audioTitle = this.root.querySelector('#audio-stage-title');
        this.audioPlayBtn = this.root.querySelector('#btn-audio-play');
        this.takesStrip = this.root.querySelector('#takes-strip');

        this._bindStageTools();
        this._bindMaskBrush();
        this._bindCompareWipe();
    }

    _setStageMode(mode) {
        this.stageMode = mode;
        this.emptyCard.style.display = mode === 'empty' ? 'flex' : 'none';
        this.frameEl.style.display = (mode === 'image' || mode === 'scene3d') ? 'flex' : 'none';
        this.imageToolsBar.style.display = mode === 'image' ? 'flex' : 'none';
        this.audioCard.style.display = mode === 'audio' ? 'flex' : 'none';
    }

    showEmpty(title, subtitle) {
        this._setStageMode('empty');
        if (title) this.emptyTitle.textContent = title;
        if (subtitle) this.emptySub.innerHTML = subtitle;
    }

    _bindStageTools() {
        this.root.querySelector('#empty-run-btn').addEventListener('click', () => {
            if (this.callbacks.onRun) this.callbacks.onRun();
        });
        this.root.querySelector('#empty-connect-btn').addEventListener('click', () => {
            if (this.callbacks.onOpenCompute) this.callbacks.onOpenCompute();
        });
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

        this.audioPlayBtn.addEventListener('click', () => {
            if (this.audioPlayer.isPlaying()) {
                this.audioPlayer.stop();
                this.audioPlayBtn.textContent = 'Play Audio';
                return;
            }
            if (this.activeAudio && this.activeAudio.payload && this.activeAudio.payload.samples) {
                const ok = this.audioPlayer.play(
                    this.activeAudio.payload.samples,
                    this.activeAudio.sampleRate || 24000,
                    () => { this.audioPlayBtn.textContent = 'Play Audio'; }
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

    setProgress(pct, label = '') {
        this.progressEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
        if (label) {
            this.hudLeft.textContent = label;
            if (this.stageMode === 'empty') {
                this.emptyTitle.textContent = label;
            }
        }
    }

    presentPreview(preview) {
        if (!preview) return;
        this._setStageMode('image');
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

        // 1. Audio-primary stage (e.g. Qwen3-TTS VoiceDesign)
        const primaryAudio = primaryOut && primaryOut.audio;
        if (primaryAudio && primaryAudio.modality === 'audio') {
            this._setStageMode('audio');
            this.activeAudio = primaryAudio;
            const p = primaryAudio.payload || {};
            this.audioTitle.textContent = p.model ? `Voice · ${p.model}` : 'Audio Output';
            drawWaveform(this.audioCanvas, p.peaks || []);
            const srKhz = ((primaryAudio.sampleRate || 24000) / 1000).toFixed(1);
            const dur = Number(primaryAudio.durationSec || 0).toFixed(2);
            const route = routePlan[primaryId];
            const where = route ? `${route.nodeId}:dev${route.deviceIndex}` : 'local';
            this.audioMeta.innerHTML = `<span>${srKhz} kHz · ${dur}s</span><span>${metrics.totalElapsedMs || 0} ms · ${where}</span>`;
            this.audioScript.textContent = p.script || '';
            return;
        }

        // 2. 3D Splat stage (TripoSplat)
        const primaryScene = primaryOut && primaryOut.scene;
        if (primaryScene && primaryScene.modality === 'scene3d') {
            this._setStageMode('scene3d');
            const p = primaryScene.payload || {};
            const info = this.viewport.present(primaryScene);
            const splats = p.splatCount ? `${p.splatCount.toLocaleString()} Gaussians` : '3D Scene';
            const ply = p.plyPath ? ` · ${p.plyPath}` : '';
            this.setProgress(100, `${splats}${ply}`);
            this.hudRight.textContent = info ? `${info.mode.toUpperCase()} · ${metrics.totalElapsedMs || 0} ms` : '3D';
            return;
        }

        // 3. Image stage (Qwen-Image 2.1, Sana 1.6B/600M, FLUX.1, GPU Grade, Upscale)
        let primaryImg = primaryOut && (primaryOut.image || primaryOut.mask);
        if (!primaryImg && results) {
            for (const portMap of Object.values(results)) {
                if (portMap && portMap.image) { primaryImg = portMap.image; break; }
            }
        }
        if (!primaryImg) return;

        this._setStageMode('image');
        this.lastBeforeImg = null;
        if (primaryId) {
            for (const e of graph.incomingEdges(primaryId)) {
                const up = results && results[e.fromNode] && results[e.fromNode][e.fromPort];
                if (up && up.modality === 'image') { this.lastBeforeImg = up; break; }
            }
        }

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
        const info = this.viewport.present(sourceToPresent, liveGrade);
        const genRoute = Object.values(routePlan || {}).find((r) => r && r.nodeId !== 'local') || routePlan[primaryId];
        const where = genRoute ? `${genRoute.nodeId}:dev${genRoute.deviceIndex}` : 'local';
        const ms = metrics.totalElapsedMs != null ? `${metrics.totalElapsedMs} ms` : '';
        if (info) {
            this.setProgress(100, `${info.width}×${info.height} · ${ms}`);
            this.hudRight.textContent = `${info.mode.toUpperCase()} · ${where}`;
        }
        if (this.compareMode) this._redrawCompare();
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
            meta.innerHTML = `<div class="take-title">${escapeHtml(take.label)}</div><div class="take-sub">${ms}</div>`;
            card.appendChild(thumb);
            card.appendChild(meta);
            card.addEventListener('click', () => {
                if (this.callbacks.onSelectTake) this.callbacks.onSelectTake(take.id);
            });
            this.takesStrip.appendChild(card);
        }
    }

    destroy() {
        this.audioPlayer.stop();
        this.viewport.destroy();
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { StageView };
