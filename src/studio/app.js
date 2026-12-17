// Overloom Studio — Complete Main Windowed Controller.
// Synchronizes Stage (Mask Brush, Compare Wipe, 3D Orbit, Audio Playback, Sweep Grid),
// Flow (Pan/Zoom, Wire Edit, Status Halos, Glass Box live .bk compile), Compute Drawer,
// Undo/Redo, Save/Open .overloom.json, Command Palette (Ctrl+K), and PNG/WAV export.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { FlowGraph } = require('../ir/graph.js');
const { saveProjectFile, loadProjectFile, listSavedProjects } = require('../ir/project_io.js');
const { readPngProvenance, savePngWithProvenance } = require('../ir/adapters/png_provenance.js');
const { saveWavFile } = require('../ir/adapters/wav_export.js');
const { FabricHub } = require('../fabric/transport.js');
const { formatBytes } = require('../fabric/hardware.js');
const { runBranchSweep } = require('../fabric/sweep.js');
const { createStarterFlow } = require('../models/registry.js');
const { StageView } = require('./stage/stage_view.js');
const { SweepModal } = require('./stage/sweep_modal.js');
const { FlowView } = require('./flow/flow_view.js');
const { ComputeDrawer } = require('./compute/compute_drawer.js');
const { CommandPalette } = require('./command_palette.js');

class OverloomApp {
    constructor() {
        this.hub = new FabricHub({ useWorker: true, workerScript: 'worker.js' });
        this.graph = createStarterFlow('multimodal-studio');
        this.lens = 'stage';
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.glassBoxNodeId = null;
        this.liveAutoRun = true;
        this.runningId = null;
        this.debounceTimer = null;
        this.lastResults = {};
        this.lastRoutePlan = {};
        this.lastMetrics = {};
        this.takeThumbnails = new Map();
        this.undoStack = [];
        this.redoStack = [];
        this.currentProjectPath = null;

        this._mountShell();
        this._bindGlobalDrop();
        this._bindKeyboard();
    }

    _mountShell() {
        const root = document.getElementById('app');
        root.innerHTML = `
            <header class="topbar">
                <div class="brand-group">
                    <div class="brand-mark"><div class="brand-glyph"></div>OVERLOOM</div>
                    <select class="template-select" id="template-select">
                        <option value="multimodal-studio">Multi-Modal Studio</option>
                        <option value="sd15-lcm">SD 1.5 / LCM Synthesis</option>
                        <option value="pixart-dit">PixArt-Sigma DiT (T5-XXL)</option>
                        <option value="llm-directed">LLM-Directed Studio</option>
                    </select>
                </div>

                <div class="lens-tabs" id="lens-tabs">
                    <button class="lens-tab active" data-lens="stage">Stage</button>
                    <button class="lens-tab" data-lens="split">Split</button>
                    <button class="lens-tab" data-lens="flow">Flow</button>
                </div>

                <div class="transport-group">
                    <button class="btn btn-primary" id="btn-run" title="Run Flow (Space)">Run</button>
                    <button class="btn" id="btn-fork" title="Fork Take (F)">Fork</button>
                    <button class="btn" id="btn-save" title="Save Project (Ctrl+S)">Save</button>
                    <button class="btn" id="btn-export" title="Export PNG with Provenance">Export</button>
                    <button class="btn" id="btn-cmd" title="Command Palette (Ctrl+K)">⌘K</button>
                    <div class="hw-pill" id="hw-pill" title="Open Compute Fabric & Models">
                        <span class="hw-dot"></span>
                        <span id="hw-pill-text">Probing hardware...</span>
                    </div>
                </div>
            </header>

            <div class="workspace">
                <div class="main-pane">
                    <div class="lens-container" id="lens-container" data-lens="stage">
                        <div class="stage-pane" id="stage-pane"></div>
                        <div class="flow-pane" id="flow-pane"></div>
                    </div>
                    <div class="status-toast" id="status-toast"></div>
                </div>

                <aside class="inspector">
                    <div class="inspector-head">
                        <span class="inspector-title" id="inspector-title">Stage Controls</span>
                        <label style="display:flex;align-items:center;gap:5px;font-size:11px;color:var(--ink-dim);cursor:pointer">
                            <input type="checkbox" id="live-autorun" checked />
                            Live
                        </label>
                    </div>
                    <div class="inspector-body" id="inspector-body"></div>
                </aside>

                <div class="drawer-backdrop" id="drawer-backdrop"></div>
                <div class="modal-backdrop" id="sweep-backdrop"></div>
                <div class="modal-backdrop" id="cmd-backdrop"></div>
            </div>
        `;

        this.lensContainer = root.querySelector('#lens-container');
        this.inspectorTitle = root.querySelector('#inspector-title');
        this.inspectorBody = root.querySelector('#inspector-body');
        this.hwPillText = root.querySelector('#hw-pill-text');
        this.toastEl = root.querySelector('#status-toast');

        this.stageView = new StageView(root.querySelector('#stage-pane'), {
            onSelectTake: (takeId) => this._selectTake(takeId),
            onOpenSweep: () => this.sweepModal.open(),
            onApplyMask: (grid) => this._applyPaintedMask(grid),
            onOrbit3d: (dAz, dEl) => this._orbitScene3d(dAz, dEl),
            onExportWav: (audioVal) => this._exportWav(audioVal),
        });

        this.sweepModal = new SweepModal(root.querySelector('#sweep-backdrop'), {
            onRunSweep: (spec, onCandidate) => runBranchSweep(this.hub, this.graph, Object.assign({}, spec, { onCandidate })),
            onPromote: (cand) => this._promoteSweepCandidate(cand),
        });

        this.cmdPalette = new CommandPalette(root.querySelector('#cmd-backdrop'));

        this.flowView = new FlowView(root.querySelector('#flow-pane'), {
            onSelectNode: (nid) => {
                this.selectedNodeId = nid;
                this.glassBoxNodeId = null;
                this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
                this._renderInspector();
            },
            onGlassBox: (nid) => {
                this.selectedNodeId = nid;
                this.glassBoxNodeId = nid;
                this._renderInspector();
                this.toast(`Glass Box opened: ${nid}`);
            },
            onAddNode: (bpId) => this._addInstrument(bpId),
            onDeleteNode: (nid) => this._deleteInstrument(nid),
            onWire: (fn, fp, tn, tp) => this._wirePorts(fn, fp, tn, tp),
            onUnwire: (eid) => this._unwireEdge(eid),
        });

        this.computeDrawer = new ComputeDrawer(root.querySelector('#drawer-backdrop'), {
            onRefresh: async () => {
                await this.hub.refreshTopology();
                this._updateHardwarePill();
                this.computeDrawer.render(this.hub);
            },
            onConnectRemote: async (url, token) => {
                try {
                    this.toast(`Connecting to ${url}...`);
                    await this.hub.connectRemote(url, token);
                    this._updateHardwarePill();
                    this.computeDrawer.render(this.hub);
                    this._renderInspector();
                    this.toast('Connected remote compute server');
                } catch (err) {
                    this.toast(`Connect failed: ${err.message}`);
                }
            },
            onDisconnectRemote: (nodeId) => {
                this.hub.disconnectRemote(nodeId);
                this._updateHardwarePill();
                this.computeDrawer.render(this.hub);
                this._renderInspector();
                this.toast(`Disconnected ${nodeId}`);
            },
            onPreferRemote: (val) => {
                this.hub.preferRemoteForModels = Boolean(val);
                this.toast(val ? 'Heavy models routed to remote peers' : 'Routing set to Auto');
            },
            onProvisionModel: async (nodeId, modelId) => {
                try {
                    this.toast(`Provisioning ${modelId} on ${nodeId}...`);
                    await this.hub.provisionModel(nodeId, modelId);
                    this.computeDrawer.render(this.hub);
                    this.toast(`Provisioned ${modelId} on ${nodeId}`);
                } catch (err) {
                    this.toast(`Provision failed: ${err.message}`);
                }
            },
        });

        root.querySelectorAll('.lens-tab').forEach((btn) => {
            btn.addEventListener('click', () => this.setLens(btn.dataset.lens));
        });
        root.querySelector('#template-select').addEventListener('change', (e) => {
            this.loadTemplate(e.target.value);
        });
        root.querySelector('#btn-run').addEventListener('click', () => this.runFlow({ recordTake: false }));
        root.querySelector('#btn-fork').addEventListener('click', () => this._forkTake());
        root.querySelector('#btn-save').addEventListener('click', () => this.saveProject());
        root.querySelector('#btn-export').addEventListener('click', () => this._exportPng());
        root.querySelector('#btn-cmd').addEventListener('click', () => this.openCommandPalette());
        root.querySelector('#hw-pill').addEventListener('click', () => {
            this.computeDrawer.render(this.hub);
            this.computeDrawer.toggle();
        });
        root.querySelector('#live-autorun').addEventListener('change', (e) => {
            this.liveAutoRun = e.target.checked;
        });
    }

    async boot() {
        this.hub.onEvent((evt) => {
            if (evt.type === 'node:start') {
                this.flowView.setNodeStatus(evt.nodeId, { state: 'running' });
            } else if (evt.type === 'node:done') {
                this.flowView.setNodeStatus(evt.nodeId, {
                    state: evt.cached ? 'cached' : 'done',
                    ms: evt.elapsedMs || 0,
                });
            } else if (evt.type === 'node:progress') {
                const pct = evt.totalSteps ? (evt.step / evt.totalSteps) * 100 : 20;
                this.stageView.setProgress(pct, evt.detail || `Step ${evt.step}/${evt.totalSteps}`);
            } else if (evt.type === 'node:preview') {
                this.stageView.presentPreview(evt.preview);
            } else if (evt.type === 'model:progress') {
                this.computeDrawer.setProvisionProgress(evt.progress);
            }
        });

        const info = await this.hub.init();
        this.flowView.setBlueprints(info.blueprints);
        this._updateHardwarePill();
        this.computeDrawer.render(this.hub);
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this._renderInspector();

        await this.runFlow({ recordTake: true, takeLabel: 'Take 1' });
        window.__overloom = this;
    }

    _pushUndo() {
        this.undoStack.push(this.graph.toJSON());
        if (this.undoStack.length > 40) this.undoStack.shift();
        this.redoStack.length = 0;
    }

    undo() {
        if (this.undoStack.length === 0) { this.toast('Nothing to undo'); return false; }
        this.redoStack.push(this.graph.toJSON());
        this.graph = FlowGraph.fromJSON(this.undoStack.pop());
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this._renderInspector();
        this.stageView.renderTakes(this.graph, this.takeThumbnails);
        this.toast('Undid last change');
        this.runFlow({ recordTake: false });
        return true;
    }

    redo() {
        if (this.redoStack.length === 0) { this.toast('Nothing to redo'); return false; }
        this.undoStack.push(this.graph.toJSON());
        this.graph = FlowGraph.fromJSON(this.redoStack.pop());
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this._renderInspector();
        this.stageView.renderTakes(this.graph, this.takeThumbnails);
        this.toast('Redid change');
        this.runFlow({ recordTake: false });
        return true;
    }

    setLens(lens) {
        this.lens = lens;
        this.lensContainer.dataset.lens = lens;
        document.querySelectorAll('.lens-tab').forEach((b) => {
            b.classList.toggle('active', b.dataset.lens === lens);
        });
        this._renderInspector();
        if (lens !== 'stage') {
            this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        }
    }

    loadTemplate(name) {
        this._pushUndo();
        this.graph = createStarterFlow(name);
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.glassBoxNodeId = null;
        this.takeThumbnails.clear();
        this.flowView.clearStatuses();
        const sel = document.getElementById('template-select');
        if (sel) sel.value = name;
        this.flowView.render(this.graph, this.selectedNodeId, {});
        this._renderInspector();
        this.runFlow({ recordTake: true, takeLabel: 'Take 1' });
    }

    saveProject(filePath = null) {
        try {
            const saved = saveProjectFile(this.graph, filePath || this.currentProjectPath);
            this.currentProjectPath = saved;
            this.toast(`Saved → ${path.basename(saved)}`);
            return saved;
        } catch (err) {
            this.toast(`Save failed: ${err.message}`);
            return null;
        }
    }

    openProject(filePath) {
        try {
            this._pushUndo();
            const loaded = loadProjectFile(filePath);
            this.graph = loaded.graph;
            this.currentProjectPath = loaded.path;
            this.selectedNodeId = this.graph.stage.primaryNodeId;
            this.flowView.render(this.graph, this.selectedNodeId, {});
            this._renderInspector();
            this.stageView.renderTakes(this.graph, this.takeThumbnails);
            this.toast(`Opened ${path.basename(loaded.path)}`);
            this.runFlow({ recordTake: false });
        } catch (err) {
            this.toast(`Open failed: ${err.message}`);
        }
    }

    openCommandPalette() {
        const cmds = [
            { group: 'Transport', title: 'Run Flow', shortcut: 'Space', run: () => this.runFlow({ recordTake: false }) },
            { group: 'Transport', title: 'Fork New Take', shortcut: 'F', run: () => this._forkTake() },
            { group: 'Explore', title: 'Open Branch & Cull Sweep Explorer', shortcut: '', run: () => this.sweepModal.open() },
            { group: 'Stage', title: 'Toggle Mask Brush Overlay', shortcut: 'M', run: () => this.stageView.toggleMaskMode() },
            { group: 'Stage', title: 'Toggle Before / After Compare Wipe', shortcut: 'C', run: () => this.stageView.toggleCompareMode() },
            { group: 'Lens', title: 'Switch to Stage View', shortcut: '1', run: () => this.setLens('stage') },
            { group: 'Lens', title: 'Switch to Split View', shortcut: '2', run: () => this.setLens('split') },
            { group: 'Lens', title: 'Switch to Flow Patchbay', shortcut: '3', run: () => this.setLens('flow') },
            { group: 'Flow', title: 'Fit Flow Graph to View', shortcut: '', run: () => { this.setLens('flow'); this.flowView.fitToView(); } },
            { group: 'Compute', title: 'Open Compute Fabric & Models Drawer', shortcut: '', run: () => { this.computeDrawer.render(this.hub); this.computeDrawer.open(); } },
            { group: 'Project', title: 'Save Project (.overloom.json)', shortcut: 'Ctrl+S', run: () => this.saveProject() },
            { group: 'Project', title: 'Export PNG with Embedded Provenance', shortcut: '', run: () => this._exportPng() },
            { group: 'Edit', title: 'Undo', shortcut: 'Ctrl+Z', run: () => this.undo() },
            { group: 'Edit', title: 'Redo', shortcut: 'Ctrl+Shift+Z', run: () => this.redo() },
            { group: 'Template', title: 'Multi-Modal Studio (Instant 120fps)', run: () => this.loadTemplate('multimodal-studio') },
            { group: 'Template', title: 'SD 1.5 / LCM Synthesis', run: () => this.loadTemplate('sd15-lcm') },
            { group: 'Template', title: 'PixArt-Sigma DiT (T5-XXL)', run: () => this.loadTemplate('pixart-dit') },
            { group: 'Template', title: 'LLM-Directed Studio', run: () => this.loadTemplate('llm-directed') },
        ];

        for (const p of listSavedProjects().slice(0, 5)) {
            cmds.push({ group: 'Recent', title: `Open ${p.name}`, run: () => this.openProject(p.path) });
        }
        for (const bp of this.hub.blueprints.values()) {
            cmds.push({
                group: 'Add Instrument',
                title: `${bp.category}: ${bp.title}`,
                run: () => { this.setLens('flow'); this._addInstrument(bp.id); },
            });
        }
        this.cmdPalette.open(cmds);
    }

    async runFlow({ recordTake = false, takeLabel = null, bypassCache = false } = {}) {
        if (this.runningId) await this.hub.cancelRun(this.runningId);
        const runId = `run_${Date.now().toString(36)}`;
        this.runningId = runId;
        this.stageView.setProgress(8, 'RUNNING...');

        try {
            const res = await this.hub.runFlow(this.graph, { runId, bypassCache });
            if (res.cancelled) return res;

            for (const portMap of Object.values(this.lastResults || {})) {
                for (const mv of Object.values(portMap || {})) {
                    const ten = mv && mv.payload && mv.payload.tensor;
                    if (ten && typeof ten.dispose === 'function' && !ten.disposed) {
                        try { ten.dispose(); } catch (_) {}
                    }
                }
            }

            this.lastResults = res.results || {};
            this.lastRoutePlan = res.routePlan || {};
            this.lastMetrics = res.metrics || {};

            this.stageView.presentResults(this.graph, this.lastResults, this.lastMetrics, this.lastRoutePlan);
            this._updateHardwarePill();
            if (this.lens !== 'stage') {
                this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
            }

            if (recordTake) {
                let criticScore = null;
                for (const pm of Object.values(this.lastResults)) {
                    if (pm && pm.report && pm.report.payload && typeof pm.report.payload.score === 'number') {
                        criticScore = pm.report.payload.score;
                    }
                }
                const take = this.graph.recordTake(takeLabel || `Take ${this.graph.takes.length + 1}`, {
                    metrics: Object.assign({}, this.lastMetrics, { criticScore }),
                });
                const prim = this._getPrimaryImage();
                if (prim && prim.rgba) {
                    this.takeThumbnails.set(take.id, {
                        rgba: new Uint8Array(prim.rgba),
                        width: prim.width,
                        height: prim.height,
                    });
                }
                this.stageView.renderTakes(this.graph, this.takeThumbnails);
            }
            return res;
        } catch (err) {
            this.stageView.setProgress(0, `ERROR: ${err.message}`);
            this.toast(err.message);
            return null;
        } finally {
            if (this.runningId === runId) this.runningId = null;
        }
    }

    _scheduleAutoRun() {
        if (!this.liveAutoRun) return;
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            this.runFlow({ recordTake: false });
        }, 45);
    }

    _applyPaintedMask(grid) {
        this._pushUndo();
        let maskNode = null;
        for (const n of this.graph.nodes.values()) {
            if (n.blueprint === 'mask.shape') { maskNode = n; break; }
        }
        if (!maskNode) {
            maskNode = this.graph.addNode({
                id: 'stage_mask_1',
                blueprint: 'mask.shape',
                title: 'Stage Paint Mask',
                x: 330, y: 470,
                params: { width: 512, height: 512, shape: 'radial', radius: 0.45, feather: 0.25, invert: false, paintedGrid: grid },
            });
            // Auto-wire to Composite or SD 1.5 mask port if present
            for (const n of this.graph.nodes.values()) {
                if (n.blueprint === 'image.composite' || n.blueprint === 'image.sd15_lcm') {
                    this.graph.addEdge({ fromNode: maskNode.id, fromPort: 'mask', toNode: n.id, toPort: 'mask' }, this.hub.blueprints);
                    break;
                }
            }
        } else {
            maskNode.params.paintedGrid = grid;
        }
        this.stageView.toggleMaskMode(false);
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this.toast('Painted Stage Mask applied to Flow');
        this.runFlow({ recordTake: false });
    }

    _orbitScene3d(dAz, dEl) {
        for (const n of this.graph.nodes.values()) {
            if (n.blueprint === 'scene3d.camera_guide') {
                let az = Number(n.params.azimuth ?? 32) + dAz;
                if (az > 180) az -= 360;
                if (az < -180) az += 360;
                const el = Math.max(5, Math.min(80, Number(n.params.elevation ?? 24) + dEl));
                n.params.azimuth = Math.round(az);
                n.params.elevation = Math.round(el);
                this._renderInspector();
                this._scheduleAutoRun();
                break;
            }
        }
    }

    _promoteSweepCandidate(cand) {
        if (!cand || !cand.snapshot) return;
        this._pushUndo();
        const prevTakes = this.graph.takes;
        this.graph = FlowGraph.fromJSON(cand.snapshot);
        this.graph.takes = prevTakes;
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this._renderInspector();
        this.toast(`Promoted ${cand.label} to Stage`);
        this.runFlow({ recordTake: true, takeLabel: `Sweep · ${cand.label}` });
    }

    _forkTake() {
        for (const node of this.graph.nodes.values()) {
            if (node.params && typeof node.params.seed === 'number') {
                node.params.seed = (node.params.seed + 1) % 999999;
            }
        }
        this._renderInspector();
        this.runFlow({ recordTake: true, takeLabel: `Take ${this.graph.takes.length + 1}` });
    }

    _selectTake(takeId) {
        if (!this.graph.restoreTake(takeId)) return;
        this.stageView.renderTakes(this.graph, this.takeThumbnails);
        this._renderInspector();
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this.runFlow({ recordTake: false });
    }

    _getPrimaryImage() {
        const pid = this.graph.stage.primaryNodeId;
        const pm = this.lastResults && pid ? this.lastResults[pid] : null;
        const mv = pm && (pm.image || pm.scene || pm.mask);
        if (!mv || !mv.payload) return null;
        return {
            rgba: mv.payload.rgba,
            width: mv.width || mv.payload.width,
            height: mv.height || mv.payload.height,
        };
    }

    _exportPng() {
        const img = this._getPrimaryImage();
        if (!img || !img.rgba) { this.toast('Nothing rendered to export yet'); return; }
        const outDir = (typeof bro !== 'undefined' && bro.app && bro.app.dataDir)
            ? path.join(bro.app.dataDir, 'exports')
            : path.join(os.tmpdir(), 'overloom-exports');
        fs.mkdirSync(outDir, { recursive: true });
        const outPath = path.join(outDir, `overloom_${Date.now()}.png`);
        const prov = this.graph.createProvenance(this.graph.stage.primaryNodeId, {
            metrics: this.lastMetrics,
            routePlan: this.lastRoutePlan,
        });
        savePngWithProvenance(outPath, img.rgba, img.width, img.height, prov, { comment: 'Generated with Overloom' });
        this.toast(`Exported PNG + provenance → ${path.basename(outPath)}`);
    }

    _exportWav(audioVal) {
        if (!audioVal || !audioVal.payload || !audioVal.payload.samples) return;
        const outDir = (typeof bro !== 'undefined' && bro.app && bro.app.dataDir)
            ? path.join(bro.app.dataDir, 'exports')
            : path.join(os.tmpdir(), 'overloom-exports');
        fs.mkdirSync(outDir, { recursive: true });
        const outPath = path.join(outDir, `overloom_${Date.now()}.wav`);
        saveWavFile(outPath, audioVal.payload.samples, audioVal.sampleRate || 22050, 1);
        this.toast(`Exported WAV → ${path.basename(outPath)}`);
    }

    _addInstrument(bpId) {
        const bp = this.hub.blueprints.get(bpId);
        if (!bp) return;
        this._pushUndo();
        const params = {};
        for (const p of (bp.params || [])) params[p.key] = p.default;
        const count = this.graph.nodes.size;
        const node = this.graph.addNode({
            blueprint: bp.id,
            title: bp.title,
            x: 120 + (count % 4) * 240,
            y: 120 + Math.floor(count / 4) * 180,
            params,
            inlineLang: bp.defaultInlineLang || null,
            inlineSource: bp.defaultInlineSource || null,
        });
        this.selectedNodeId = node.id;
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this._renderInspector();
    }

    _deleteInstrument(nodeId) {
        this._pushUndo();
        this.graph.removeNode(nodeId);
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this._renderInspector();
    }

    _wirePorts(fromNode, fromPort, toNode, toPort) {
        try {
            this._pushUndo();
            this.graph.addEdge({ fromNode, fromPort, toNode, toPort }, this.hub.blueprints);
            this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
            this._scheduleAutoRun();
        } catch (err) {
            this.toast(err.message);
        }
    }

    _unwireEdge(edgeId) {
        this._pushUndo();
        if (this.graph.removeEdge(edgeId)) {
            this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
            this.toast('Disconnected wire');
            this._scheduleAutoRun();
        }
    }

    _renderInspector() {
        this.inspectorBody.innerHTML = '';

        if (this.lens === 'stage' && !this.glassBoxNodeId && this.graph.promoted.length > 0) {
            this.inspectorTitle.textContent = 'Stage Controls';
            for (const item of this.graph.promoted) {
                const node = this.graph.getNode(item.nodeId);
                if (!node) continue;
                const bp = this.hub.blueprints.get(node.blueprint);
                const pDesc = bp && (bp.params || []).find((p) => p.key === item.key);
                if (!pDesc) continue;
                this.inspectorBody.appendChild(this._buildParamControl(node, pDesc, item.label || pDesc.label));
            }
            return;
        }

        const node = this.graph.getNode(this.selectedNodeId);
        if (!node) {
            this.inspectorTitle.textContent = 'Inspector';
            this.inspectorBody.innerHTML = '<div style="color:var(--ink-muted)">Select an instrument in Flow to edit parameters and hardware placement.</div>';
            return;
        }
        const bp = this.hub.blueprints.get(node.blueprint);
        this.inspectorTitle.textContent = this.glassBoxNodeId === node.id
            ? `Glass Box · ${node.title}`
            : node.title;

        const placeWrap = document.createElement('div');
        placeWrap.className = 'control-group';
        const nodes = this.hub.router.listNodes();
        const opts = ['<option value="auto">Auto (Hardware Router)</option>']
            .concat(nodes.map((n) => `<option value="pin:${n.id}">Pin → ${n.label} (${n.backend})</option>`))
            .join('');
        const curVal = node.placement && node.placement.mode === 'pin' && node.placement.nodeId
            ? `pin:${node.placement.nodeId}`
            : 'auto';
        placeWrap.innerHTML = `<div class="control-label"><span>Hardware Placement</span></div><select id="node-place-sel">${opts}</select>`;
        const sel = placeWrap.querySelector('#node-place-sel');
        sel.value = curVal;
        sel.addEventListener('change', () => {
            this._pushUndo();
            if (sel.value === 'auto') this.graph.setNodePlacement(node.id, { mode: 'auto' });
            else this.graph.setNodePlacement(node.id, { mode: 'pin', nodeId: sel.value.slice(4), deviceIndex: 0 });
            this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
            this._scheduleAutoRun();
        });
        this.inspectorBody.appendChild(placeWrap);

        const setPrimBtn = document.createElement('button');
        setPrimBtn.className = 'btn btn-sm';
        setPrimBtn.textContent = this.graph.stage.primaryNodeId === node.id ? '★ Primary Stage Output' : 'Set as Primary Stage Output';
        setPrimBtn.addEventListener('click', () => {
            this.graph.stage.primaryNodeId = node.id;
            this.stageView.presentResults(this.graph, this.lastResults, this.lastMetrics, this.lastRoutePlan);
            this._renderInspector();
        });
        this.inspectorBody.appendChild(setPrimBtn);

        if (bp && Array.isArray(bp.params)) {
            const div = document.createElement('div');
            div.className = 'section-divider';
            this.inspectorBody.appendChild(div);
            for (const pDesc of bp.params) {
                this.inspectorBody.appendChild(this._buildParamControl(node, pDesc, pDesc.label));
            }
        }

        if (node.inlineSource || (bp && bp.defaultInlineSource)) {
            const div = document.createElement('div');
            div.className = 'section-divider control-group';
            div.innerHTML = `
                <div class="control-label"><span>Glass Box · Live .bk GPU Kernel</span></div>
                <textarea class="code-editor" id="glassbox-code"></textarea>
                <div class="bk-diag" id="glassbox-diag"></div>
                <button class="btn btn-sm btn-primary" id="glassbox-apply">Compile &amp; Apply .bk on GPU</button>
            `;
            const ta = div.querySelector('#glassbox-code');
            const diagEl = div.querySelector('#glassbox-diag');
            ta.value = node.inlineSource || bp.defaultInlineSource;
            div.querySelector('#glassbox-apply').addEventListener('click', () => {
                const src = ta.value;
                if (typeof bro !== 'undefined' && bro.kernel && bro.kernel.gpu) {
                    try {
                        this.stageView.viewport.ensureGradeKernel(src);
                        diagEl.textContent = '';
                        diagEl.classList.remove('visible');
                    } catch (err) {
                        diagEl.textContent = String(err.message || err);
                        diagEl.classList.add('visible');
                        this.toast('.bk compile error — see diagnostics');
                        return;
                    }
                }
                this._pushUndo();
                node.inlineSource = src;
                this.stageView.presentResults(this.graph, this.lastResults, this.lastMetrics, this.lastRoutePlan);
                this.toast('Compiled & applied .bk GPU kernel live');
            });
            this.inspectorBody.appendChild(div);
        }
    }

    _buildParamControl(node, pDesc, label) {
        const wrap = document.createElement('div');
        wrap.className = 'control-group';
        const val = node.params[pDesc.key] !== undefined ? node.params[pDesc.key] : pDesc.default;

        if (pDesc.type === 'range') {
            wrap.innerHTML = `
                <div class="control-label"><span>${label}</span><span class="control-val">${val}</span></div>
                <input type="range" min="${pDesc.min}" max="${pDesc.max}" step="${pDesc.step}" value="${val}" />
            `;
            const inp = wrap.querySelector('input');
            const valEl = wrap.querySelector('.control-val');
            inp.addEventListener('input', () => {
                const v = parseFloat(inp.value);
                node.params[pDesc.key] = v;
                valEl.textContent = v;
                this._scheduleAutoRun();
            });
        } else if (pDesc.type === 'select') {
            const opts = (pDesc.options || []).map((o) => `<option value="${o}">${o}</option>`).join('');
            wrap.innerHTML = `<div class="control-label"><span>${label}</span></div><select>${opts}</select>`;
            const sel = wrap.querySelector('select');
            sel.value = String(val);
            sel.addEventListener('change', () => {
                this._pushUndo();
                node.params[pDesc.key] = sel.value;
                this._scheduleAutoRun();
            });
        } else if (pDesc.type === 'textarea') {
            wrap.innerHTML = `<div class="control-label"><span>${label}</span></div><textarea></textarea>`;
            const ta = wrap.querySelector('textarea');
            ta.value = String(val || '');
            ta.addEventListener('change', () => {
                this._pushUndo();
                node.params[pDesc.key] = ta.value;
                this._scheduleAutoRun();
            });
        } else if (pDesc.type === 'boolean') {
            wrap.innerHTML = `<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" ${val ? 'checked' : ''} /><span>${label}</span></label>`;
            const cb = wrap.querySelector('input');
            cb.addEventListener('change', () => {
                this._pushUndo();
                node.params[pDesc.key] = cb.checked;
                this._scheduleAutoRun();
            });
        } else if (pDesc.type === 'number') {
            wrap.innerHTML = `<div class="control-label"><span>${label}</span></div><input type="number" min="${pDesc.min ?? ''}" max="${pDesc.max ?? ''}" step="${pDesc.step ?? 1}" value="${val}" />`;
            const inp = wrap.querySelector('input');
            inp.addEventListener('change', () => {
                this._pushUndo();
                node.params[pDesc.key] = parseFloat(inp.value);
                this._scheduleAutoRun();
            });
        } else {
            wrap.innerHTML = `<div class="control-label"><span>${label}</span></div><input type="text" value="${String(val || '')}" />`;
            const inp = wrap.querySelector('input');
            inp.addEventListener('change', () => {
                this._pushUndo();
                node.params[pDesc.key] = inp.value;
                this._scheduleAutoRun();
            });
        }
        return wrap;
    }

    _updateHardwarePill() {
        const nodes = this.hub.router.listNodes();
        const local = nodes.find((n) => n.id === 'local') || nodes[0];
        if (!local) return;
        const d0 = local.devices && local.devices[0];
        const memLabel = d0
            ? (d0.currentBytes > 0 ? formatBytes(d0.currentBytes) : `${formatBytes(d0.peakBytes)} peak`)
            : '0 B';
        const remoteCount = nodes.filter((n) => n.kind === 'remote').length;
        this.hwPillText.textContent = `${local.backend.toUpperCase()} · ${memLabel}${remoteCount ? ` + ${remoteCount} remote` : ''}`;
    }

    _bindKeyboard() {
        window.addEventListener('keydown', (e) => {
            const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
            const editing = tag === 'input' || tag === 'textarea' || tag === 'select';
            const mod = e.ctrlKey || e.metaKey;

            if (mod && e.key.toLowerCase() === 'k') {
                e.preventDefault();
                if (this.cmdPalette.isOpen()) this.cmdPalette.close();
                else this.openCommandPalette();
                return;
            }
            if (mod && e.key.toLowerCase() === 's') {
                e.preventDefault();
                this.saveProject();
                return;
            }
            if (mod && !editing && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) this.redo();
                else this.undo();
                return;
            }
            if (e.key === 'Escape') {
                this.cmdPalette.close();
                this.sweepModal.close();
                this.computeDrawer.close();
                return;
            }
            if (editing) return;
            if (e.key === '1') this.setLens('stage');
            else if (e.key === '2') this.setLens('split');
            else if (e.key === '3') this.setLens('flow');
            else if (e.key.toLowerCase() === 'm') this.stageView.toggleMaskMode();
            else if (e.key.toLowerCase() === 'c') this.stageView.toggleCompareMode();
            else if (e.key.toLowerCase() === 'f') this._forkTake();
            else if (e.key === ' ') { e.preventDefault(); this.runFlow({ recordTake: false }); }
        });
    }

    _bindGlobalDrop() {
        document.addEventListener('dragover', (e) => e.preventDefault());
        document.addEventListener('drop', async (e) => {
            e.preventDefault();
            const files = e.dataTransfer && e.dataTransfer.files;
            if (!files || files.length === 0) return;
            const file = files[0];
            const lower = file.name.toLowerCase();
            try {
                if (lower.endsWith('.overloom.json') || lower.endsWith('.json')) {
                    const text = await file.text();
                    this._pushUndo();
                    const parsed = JSON.parse(text);
                    this.graph = FlowGraph.fromJSON(parsed.graph || parsed);
                    this.selectedNodeId = this.graph.stage.primaryNodeId;
                    this.flowView.render(this.graph, this.selectedNodeId, {});
                    this._renderInspector();
                    this.toast(`Loaded project ${file.name}`);
                    this.runFlow({ recordTake: true, takeLabel: file.name });
                    return;
                }
                if (lower.endsWith('.png')) {
                    const bytes = new Uint8Array(await file.arrayBuffer());
                    const info = readPngProvenance(bytes);
                    if (info.graph) {
                        this._pushUndo();
                        this.graph = info.graph;
                        this.selectedNodeId = this.graph.stage.primaryNodeId;
                        this.flowView.render(this.graph, this.selectedNodeId, {});
                        this._renderInspector();
                        this.toast(`Imported ${info.format} flow from ${file.name}`);
                        this.runFlow({ recordTake: true, takeLabel: file.name });
                    } else {
                        this.toast(`${file.name} has no embedded flow provenance`);
                    }
                }
            } catch (err) {
                this.toast(`Drop import error: ${err.message}`);
            }
        });
    }

    toast(msg) {
        this.toastEl.textContent = msg;
        this.toastEl.classList.add('visible');
        if (this._toastTimer) clearTimeout(this._toastTimer);
        this._toastTimer = setTimeout(() => this.toastEl.classList.remove('visible'), 3200);
    }
}

window.addEventListener('DOMContentLoaded', () => {
    const app = new OverloomApp();
    app.boot().catch((err) => {
        console.error('[overloom] boot failed:', err);
    });
});
