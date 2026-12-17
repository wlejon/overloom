// Overloom Studio — the Stage: shows what the workspace makes, as large as the window allows.
//   image   fitted to the Stage, wheel to zoom about the cursor, drag to pan, double-click
//           for fit / 1:1; mask brush, compare wipe and Sweep in the floating toolbar
//   scene3d an orbitable Gaussian-splat model with the picture it came from as an inset
//   audio   the audio deck (waveform, seek, play)
//   live    the live deck: a live step playing (stage/live_deck.js)
// plus the empty state, live run progress, a persistent error card, the prompt dock and Takes.

'use strict';

const { GpuViewport } = require('../gpu_viewport.js');
const { drawRgbaTo2DCanvas } = require('../gpu_viewport.js');
const { SplatViewer } = require('./splat_viewer.js');
const { AudioDeck } = require('./audio_deck.js');
const { ItemsPanel } = require('./items_panel.js');
const { StreamView } = require('./stream_view.js');
const { LiveDeck } = require('./live_deck.js');
const { ImageTools } = require('./image_tools.js');
const { TakesStrip } = require('./takes_strip.js');
const { PromptDock } = require('./prompt_dock.js');
const { RunPanel } = require('./run_panel.js');
const { escapeHtml } = require('../ui_util.js');

const FIT_MARGIN = 40;

class StageView {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.stageMode = 'empty'; // 'empty' | 'image' | 'audio' | 'scene3d' | 'live'
        this.imgW = 0;
        this.imgH = 0;
        this.zoom = 'fit';
        this.panX = 0;
        this.panY = 0;
        this.panning = null;

        this.root.innerHTML = `
            <div class="stage-body">
                <div class="stage-area" id="stage-area">
                    <div class="image-view" id="image-view">
                        <div class="image-frame" id="image-frame">
                            <canvas class="viewport-canvas" id="stage-canvas" width="512" height="512"></canvas>
                            <canvas class="viewport-overlay" id="stage-compare-canvas" width="512" height="512" style="display:none"></canvas>
                            <div class="compare-divider" id="compare-divider" style="display:none">
                                <span class="compare-tag left">Before</span>
                                <span class="compare-handle">◀ ▶</span>
                                <span class="compare-tag right">After</span>
                            </div>
                            <canvas class="viewport-overlay" id="stage-mask-canvas" width="512" height="512" style="display:none"></canvas>
                        </div>
                    </div>

                    <div class="scene-view" id="scene-view">
                        <canvas class="scene-canvas" id="scene-canvas"></canvas>
                        <div class="scene-fallback" id="scene-fallback">This machine cannot show 3D here. Export the model to view it elsewhere.</div>
                        <div class="scene-inset" id="scene-inset"><canvas id="scene-inset-canvas"></canvas><span class="scene-inset-label">Source picture</span></div>
                        <div class="scene-help">Drag to orbit · Right-drag to pan · Scroll to zoom · Double-click to reframe</div>
                    </div>

                    <div class="audio-view" id="audio-view"></div>
                    <div class="live-view" id="live-view"></div>
                    <div class="stream-view" id="stream-view"></div>

                    <div class="empty-state visible" id="empty-state">
                        <div class="empty-card">
                            <div class="empty-icon" id="empty-icon">▣</div>
                            <div class="empty-title" id="empty-title">Ready to create</div>
                            <div class="empty-sub" id="empty-sub"></div>
                            <div class="empty-actions" id="empty-actions"></div>
                        </div>
                    </div>

                    <div class="stage-toolbar" id="stage-toolbar"></div>
                    <div class="stage-info" id="stage-info"></div>
                    <div class="run-overlay" id="run-overlay"></div>
                    <div class="error-card" id="error-card">
                        <span class="error-title" id="error-title">The run failed</span>
                        <span class="error-msg" id="error-msg"></span>
                        <div class="error-actions">
                            <button class="btn btn-sm btn-ghost" id="error-dismiss">Dismiss</button>
                            <button class="btn btn-sm" id="error-flow">Show in Flow</button>
                            <button class="btn btn-sm btn-primary" id="error-retry">Try again</button>
                        </div>
                    </div>
                </div>
                <div class="prompt-dock" id="prompt-dock"></div>
                <div class="takes-strip" id="takes-strip"></div>
            </div>
        `;

        const q = (sel) => this.root.querySelector(sel);
        this.area = q('#stage-area');
        this.imageView = q('#image-view');
        this.frame = q('#image-frame');
        this.canvas = q('#stage-canvas');
        this.viewport = new GpuViewport(this.canvas);
        this.sceneView = q('#scene-view');
        this.sceneCanvas = q('#scene-canvas');
        this.sceneInset = q('#scene-inset');
        this.sceneInsetCanvas = q('#scene-inset-canvas');
        this.splat = new SplatViewer(this.sceneCanvas, { onAutoSpinChange: () => this._renderToolbar() });
        this.audioView = q('#audio-view');
        this.audioDeck = new AudioDeck(this.audioView);
        this.itemsPanel = new ItemsPanel(this.audioView, {
            onRetake: (nodeId, key) => this._cb('onRetakeItem', nodeId, key),
            onStepTake: (nodeId, key, dir) => this._cb('onStepItemTake', nodeId, key, dir),
        });
        this.streamEl = q('#stream-view');
        this.streamView = new StreamView(this.streamEl, { onStop: () => this._cb('onStreamStop') });
        this.liveView = q('#live-view');
        this.liveDeck = new LiveDeck(this.liveView, {
            onPlay: () => this._cb('onLivePlay'),
            onStop: () => this._cb('onLiveStop'),
            onVolume: (v) => this._cb('onLiveVolume', v),
            onKeep: (seconds) => this._cb('onLiveKeep', seconds),
            onBranch: (style) => this._cb('onLiveAct', 'branch', { style }),
            onCommitBranch: (id) => this._cb('onLiveAct', 'commit', { id }),
            onDiscardBranch: (id) => this._cb('onLiveAct', 'discard', { id }),
            onAct: (action, args) => this._cb('onLiveAct', action, args),
            onKeepSong: () => this._cb('onLiveKeepSong'),
        });
        this.livePanels = this.liveDeck.panels;
        this.emptyEl = q('#empty-state');
        this.toolbar = q('#stage-toolbar');
        this.infoEl = q('#stage-info');
        this.errorEl = q('#error-card');
        this.runPanel = new RunPanel(q('#run-overlay'), { onCancel: () => this._cb('onCancel') });
        this.promptDock = new PromptDock(q('#prompt-dock'), {
            onEdit: (node, key, value) => this._cb('onPromptEdit', node, key, value),
            onRun: () => this._cb('onRun'),
        });
        this.takes = new TakesStrip(q('#takes-strip'), {
            onSelect: (id) => this._cb('onSelectTake', id),
            onDelete: (id) => this._cb('onDeleteTake', id),
        });
        this.tools = new ImageTools({
            frame: this.frame,
            maskCanvas: q('#stage-mask-canvas'),
            compareCanvas: q('#stage-compare-canvas'),
            compareDivider: q('#compare-divider'),
        }, { onModeChange: () => this._renderToolbar() });

        q('#error-dismiss').addEventListener('click', () => this.hideError());
        q('#error-retry').addEventListener('click', () => { this.hideError(); this._cb('onRun'); });
        q('#error-flow').addEventListener('click', () => { this.hideError(); this._cb('onShowFlow', this.errorNodeId); });

        this._bindImageNavigation();
        if (typeof ResizeObserver === 'function') {
            new ResizeObserver(() => this._onResize()).observe(this.area);
        }
        this._onWindowResize = () => this._onResize();
        window.addEventListener('resize', this._onWindowResize);
    }

    _cb(name, ...args) {
        if (this.callbacks[name]) return this.callbacks[name](...args);
        return undefined;
    }

    // ── Modes ────────────────────────────────────────────────────────────────
    _setMode(mode) {
        if (this.stageMode === 'audio' && mode !== 'audio') this.audioDeck.hide();
        this.stageMode = mode;
        this.emptyEl.classList.toggle('visible', mode === 'empty');
        this.imageView.classList.toggle('visible', mode === 'image');
        this.sceneView.classList.toggle('visible', mode === 'scene3d');
        this.audioView.classList.toggle('visible', mode === 'audio');
        this.liveView.classList.toggle('visible', mode === 'live');
        this.streamEl.classList.toggle('visible', mode === 'stream');
        this.splat.setVisible(mode === 'scene3d');
        if (mode !== 'image') {
            if (this.tools.maskMode) this.tools.toggleMask(false);
            if (this.tools.compareMode) this.tools.toggleCompare(false);
        }
        this._renderToolbar();
    }

    /** `actions`: [{ label, primary, run }]. */
    showEmpty({ icon = '▣', title = 'Ready to create', sub = '', actions = [] } = {}) {
        this._setMode('empty');
        this.root.querySelector('#empty-icon').textContent = icon;
        this.root.querySelector('#empty-title').textContent = title;
        this.root.querySelector('#empty-sub').innerHTML = sub;
        const act = this.root.querySelector('#empty-actions');
        act.innerHTML = '';
        for (const a of actions) {
            const b = document.createElement('button');
            b.className = 'btn' + (a.primary ? ' btn-primary' : '');
            b.textContent = a.label;
            b.addEventListener('click', a.run);
            act.appendChild(b);
        }
        this.setInfo([]);
    }

    setInfo(chips) {
        this.infoEl.innerHTML = chips.filter(Boolean).map((c) => `<span class="info-chip">${escapeHtml(c)}</span>`).join('');
        this.infoEl.classList.toggle('visible', chips.filter(Boolean).length > 0 && this.stageMode !== 'empty');
    }

    // ── Image ────────────────────────────────────────────────────────────────
    /**
     * Shows an image. `source` is a MediaValue or { rgba, width, height } (a GpuTensor payload
     * presents zero-copy); `liveGrade` applies the .bk grade on the GPU; `before` feeds the wipe.
     */
    presentImage(source, { liveGrade = null, before = null, chips = [] } = {}) {
        const wasMode = this.stageMode;
        this._setMode('image');
        const info = this.viewport.present(source, liveGrade);
        if (!info) return null;
        const sizeChanged = info.width !== this.imgW || info.height !== this.imgH;
        this.imgW = info.width;
        this.imgH = info.height;
        for (const id of ['#stage-mask-canvas']) {
            const c = this.root.querySelector(id);
            if (c.width !== info.width) c.width = info.width;
            if (c.height !== info.height) c.height = info.height;
        }
        this.tools.setBefore(before);
        if (sizeChanged || wasMode !== 'image') this.resetView();
        else this._layoutImage();
        this.setInfo(chips);
        this._renderToolbar();
        return info;
    }

    presentPreview(preview) {
        if (!preview) return;
        if (this.stageMode === 'scene3d' || this.stageMode === 'audio') return;
        this.presentImage(preview, { chips: [`Preview · step ${preview.step} of ${preview.totalSteps}`] });
    }

    resetView() {
        this.zoom = 'fit';
        this.panX = 0;
        this.panY = 0;
        this._layoutImage();
    }

    setZoom(z, anchor = null) {
        const area = this.area.getBoundingClientRect();
        const prev = this._scale();
        const next = Math.max(0.05, Math.min(16, z));
        if (anchor) {
            // Keep the image point under the cursor where it is.
            const cx = anchor.x - area.left - area.width / 2 - this.panX;
            const cy = anchor.y - area.top - area.height / 2 - this.panY;
            this.panX -= cx * (next / prev - 1);
            this.panY -= cy * (next / prev - 1);
        }
        this.zoom = next;
        this._layoutImage();
    }

    _fitScale() {
        const area = this.area.getBoundingClientRect();
        if (!this.imgW || !this.imgH) return 1;
        return Math.max(0.05, Math.min((area.width - FIT_MARGIN * 2) / this.imgW, (area.height - FIT_MARGIN * 2) / this.imgH));
    }

    _scale() { return this.zoom === 'fit' ? this._fitScale() : this.zoom; }

    _layoutImage() {
        if (!this.imgW) return;
        const area = this.area.getBoundingClientRect();
        const s = this._scale();
        const w = this.imgW * s;
        const h = this.imgH * s;
        if (this.zoom === 'fit') { this.panX = 0; this.panY = 0; }
        this.frame.style.width = `${Math.round(w)}px`;
        this.frame.style.height = `${Math.round(h)}px`;
        this.frame.style.left = `${Math.round((area.width - w) / 2 + this.panX)}px`;
        this.frame.style.top = `${Math.round((area.height - h) / 2 + this.panY)}px`;
        this.frame.classList.toggle('pixelated', s >= 2);
        const zr = this.toolbar.querySelector('#zoom-readout');
        if (zr) zr.textContent = `${Math.round(s * 100)}%`;
        const fitBtn = this.toolbar.querySelector('[data-fit]');
        if (fitBtn) fitBtn.classList.toggle('active', this.zoom === 'fit');
    }

    _bindImageNavigation() {
        this.imageView.addEventListener('wheel', (e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
            this.setZoom(this._scale() * factor, { x: e.clientX, y: e.clientY });
        }, { passive: false });
        this.imageView.addEventListener('mousedown', (e) => {
            if (this.tools.capturing()) return;
            if (this.zoom === 'fit') this.zoom = this._fitScale();
            this.panning = { x: e.clientX, y: e.clientY, px: this.panX, py: this.panY };
            this.imageView.classList.add('panning');
        });
        this._onPanMove = (e) => {
            if (!this.panning) return;
            this.panX = this.panning.px + (e.clientX - this.panning.x);
            this.panY = this.panning.py + (e.clientY - this.panning.y);
            this._layoutImage();
        };
        this._onPanUp = () => {
            this.panning = null;
            this.imageView.classList.remove('panning');
        };
        window.addEventListener('mousemove', this._onPanMove);
        window.addEventListener('mouseup', this._onPanUp);
        this.imageView.addEventListener('dblclick', (e) => {
            if (this.tools.capturing()) return;
            if (this.zoom === 'fit') this.setZoom(1, { x: e.clientX, y: e.clientY });
            else this.resetView();
        });
    }

    _onResize() {
        if (this.stageMode === 'image') this._layoutImage();
        if (this.stageMode === 'scene3d') this._sizeSceneCanvas();
    }

    // ── 3D ───────────────────────────────────────────────────────────────────
    _sizeSceneCanvas() {
        const r = this.sceneView.getBoundingClientRect();
        const w = Math.max(64, Math.round(r.width));
        const h = Math.max(64, Math.round(r.height));
        if (this.sceneCanvas.width !== w) this.sceneCanvas.width = w;
        if (this.sceneCanvas.height !== h) this.sceneCanvas.height = h;
    }

    /** `scene`: { cloud, rgba, width, height } — the splat cloud and the picture it was built from. */
    presentScene(scene, { chips = [] } = {}) {
        this._setMode('scene3d');
        this._sizeSceneCanvas();
        const shown = scene.cloud ? this.splat.show(scene.cloud) : false;
        this.root.querySelector('#scene-fallback').style.display = shown ? 'none' : 'flex';
        this.sceneCanvas.style.visibility = shown ? 'visible' : 'hidden';
        if (scene.rgba && scene.width) {
            drawRgbaTo2DCanvas(this.sceneInsetCanvas, scene.rgba, scene.width, scene.height);
            this.sceneInset.style.display = 'block';
        } else {
            this.sceneInset.style.display = 'none';
        }
        this.setInfo(chips);
        this._renderToolbar();
    }

    // ── Audio ────────────────────────────────────────────────────────────────
    presentAudio(audio, { meta = '', chips = [] } = {}) {
        this._setMode('audio');
        this.audioDeck.show(audio, meta);
        this.setInfo(chips);
    }

    // ── Live ─────────────────────────────────────────────────────────────────
    /** The live deck for a live step (it keeps its own state while hidden). */
    presentLive({ chips = [] } = {}) {
        this._setMode('live');
        this.liveDeck.show();
        this.setInfo(chips);
    }

    /** A streaming flow: its shown step, live (stage/stream_view.js). */
    presentStream(title, { chips = [] } = {}) {
        this._setMode('stream');
        this.streamView.begin(title);
        this.setInfo(chips);
    }

    // ── Run progress & errors ────────────────────────────────────────────────
    /** A run began (before its panel shows): the empty card's buttons step aside. */
    setBusy(on) {
        this.area.classList.toggle('busy', Boolean(on));
        this.promptDock.setRunning(Boolean(on));
    }
    startRun(run) { this.hideError(); this.runPanel.start(run); }
    updateRun() { this.runPanel.update(); }
    endRun() { this.runPanel.stop(); this.setBusy(false); }

    showError(title, message, nodeId = null) {
        this.errorNodeId = nodeId;
        this.root.querySelector('#error-title').textContent = title;
        this.root.querySelector('#error-msg').textContent = message;
        this.root.querySelector('#error-flow').style.display = nodeId ? '' : 'none';
        this.errorEl.classList.add('visible');
        this.area.classList.add('has-error');
    }

    hideError() {
        this.errorEl.classList.remove('visible');
        this.area.classList.remove('has-error');
    }

    // ── Prompt dock & Takes ──────────────────────────────────────────────────
    bindPrompt(binding) { this.promptDock.bind(binding); }
    promptDockVisible() { return this.promptDock.visible(); }
    renderTakes(graph, outputs) { this.takes.render(graph, outputs); }

    // ── Toolbar ──────────────────────────────────────────────────────────────
    _renderToolbar() {
        const tb = this.toolbar;
        tb.innerHTML = '';
        const btn = (label, title, fn, active = false, cls = '') => {
            const b = document.createElement('button');
            b.className = `btn btn-sm ${active ? 'active' : 'btn-ghost'} ${cls}`;
            b.textContent = label;
            b.title = title;
            b.addEventListener('click', fn);
            tb.appendChild(b);
            return b;
        };
        const sep = () => { const s = document.createElement('span'); s.className = 'tool-sep'; tb.appendChild(s); };

        if (this.stageMode === 'image') {
            const t = this.tools;
            btn('Mask', 'Paint a mask on the image (M)', () => t.toggleMask(), t.maskMode);
            if (t.maskMode) {
                btn(t.maskErase ? 'Erasing' : 'Painting', 'Switch between painting and erasing', () => { t.setEraser(!t.maskErase); this._renderToolbar(); });
                const lab = document.createElement('label');
                lab.className = 'tool-label';
                lab.innerHTML = `Size <input type="range" min="2" max="14" step="1" value="${t.brushRadius}" />`;
                lab.querySelector('input').addEventListener('input', (e) => { t.brushRadius = parseInt(e.target.value, 10) || 5; });
                tb.appendChild(lab);
                btn('Clear', 'Clear the mask', () => t.clearMask());
                btn('Use mask', 'Add this mask to the Flow', () => this._cb('onApplyMask', t.maskArray()), false, 'btn-primary');
            }
            const cmp = btn('Compare', 'Wipe between before and after (C)', () => t.toggleCompare(), t.compareMode);
            if (!t.hasBefore()) { cmp.disabled = true; cmp.title = 'Nothing to compare against yet'; }
            btn('Variations', 'Make four variations side by side', () => this._cb('onOpenSweep'));
            sep();
            btn('−', 'Zoom out', () => this.setZoom(this._scale() / 1.25));
            const zr = document.createElement('span');
            zr.className = 'zoom-readout';
            zr.id = 'zoom-readout';
            tb.appendChild(zr);
            btn('+', 'Zoom in', () => this.setZoom(this._scale() * 1.25));
            btn('Fit', 'Fit to the Stage (F or double-click)', () => this.resetView(), this.zoom === 'fit').dataset.fit = '1';
            btn('1:1', 'Actual pixels', () => this.setZoom(1));
            this._layoutImage();
        } else if (this.stageMode === 'scene3d') {
            btn('Reframe', 'Put the whole model in view (double-click)', () => { this.splat.frame(); });
            btn(this.splat.autoSpin ? 'Spinning' : 'Spin', 'Turn the model slowly', () => { this.splat.autoSpin = !this.splat.autoSpin; this._renderToolbar(); }, this.splat.autoSpin);
        }
        tb.classList.toggle('visible', tb.children.length > 0);
    }

    destroy() {
        if (this._onWindowResize) window.removeEventListener('resize', this._onWindowResize);
        if (this._onPanMove) window.removeEventListener('mousemove', this._onPanMove);
        if (this._onPanUp) window.removeEventListener('mouseup', this._onPanUp);
        this.audioDeck.hide();
        this.viewport.destroy();
        this.splat.destroy();
    }
}

module.exports = { StageView };
