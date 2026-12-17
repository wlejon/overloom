// Overloom Studio — app commands: graph editing from the Flow and Inspector, projects,
// drag-and-drop import, keyboard shortcuts and the command palette. Installed onto
// OverloomApp's prototype by installCommands().

'use strict';

const fs = require('fs');
const path = require('path');
const { FlowGraph } = require('../ir/graph.js');
const { importWorkflow, isWorkflow } = require('../ir/adapters/workflow_import.js');
const { saveProjectFile, loadProjectFile, listSavedProjects } = require('../ir/project_io.js');
const { readPngProvenance } = require('../ir/adapters/png_provenance.js');
const { modKey } = require('./ui_util.js');

function revealAction(filePath) {
    if (typeof bro === 'undefined' || !bro.app || typeof bro.app.revealPath !== 'function') return null;
    return { label: 'Show in folder', run: () => bro.app.revealPath(filePath) };
}

const commands = {
    setLens(lens) {
        this.lens = lens;
        this.lensContainer.dataset.lens = lens;
        document.querySelectorAll('.lens-tab').forEach((b) => b.classList.toggle('active', b.dataset.lens === lens));
        if (lens === 'stage') this.glassBoxNodeId = null;
        this.inspector.render();
        if (lens !== 'stage') {
            this._renderFlow();
            if (this._fitFlowOnce !== this.graph) {
                this._fitFlowOnce = this.graph;
                requestAnimationFrame(() => this.flowView.fitToView());
            }
        }
    },

    _renderInspector() { this.inspector.render(); },

    setNodePlacement(nodeId, value) {
        this._pushUndo();
        if (value === 'auto') this.graph.setNodePlacement(nodeId, { mode: 'auto' });
        else this.graph.setNodePlacement(nodeId, { mode: 'pin', nodeId: value.slice(4), deviceIndex: 0 });
        this._renderFlow();
    },

    /** Whether a step's widget (a timeline, a pad, a map, a table) is shown large on the Stage. */
    isOnStage(nodeId, key) {
        return (this.graph.stage.panels || []).some((p) => p.nodeId === nodeId && p.key === key);
    },

    /** Put a step's widget on the Stage, under what the Stage shows, or take it off. */
    toggleOnStage(nodeId, key) {
        this._pushUndo();
        const panels = (this.graph.stage.panels || []).slice();
        const i = panels.findIndex((p) => p.nodeId === nodeId && p.key === key);
        if (i >= 0) panels.splice(i, 1);
        else panels.push({ nodeId, key });
        this.graph.stage.panels = panels;
        this.inspector.render();
        this._renderStagePanels();
        if (this.stageView.streamView) this._renderStreamPanels();
    },

    setPrimaryNode(nodeId) {
        this._pushUndo();
        this.graph.stage.primaryNodeId = nodeId;
        this.inspector.render();
        // A streaming flow shows the step from its next tick; one not yet streaming starts.
        if (this.isStreamFlow()) {
            if (!this.isStreaming()) this.toggleStreams(true);
            else this.stageView.presentStream(this.graph.getNode(nodeId).title);
            return;
        }
        this.runFlow({ recordTake: false });
    },

    /** Compiles and applies a step's .bk shader; returns an error message or null. */
    applyShader(node, src) {
        if (typeof bro !== 'undefined' && bro.kernel && bro.kernel.gpu) {
            try {
                this.stageView.viewport.ensureGradeKernel(src);
            } catch (err) {
                this.toast('The shader did not compile; see the message under it', { kind: 'bad' });
                return String(err.message || err);
            }
        }
        this._pushUndo();
        node.inlineSource = src;
        if (this.session.shown) this._presentShown();
        this.toast('Shader applied', { kind: 'ok' });
        return null;
    },

    _restoreGraphJSON(json) {
        this.graph = FlowGraph.fromJSON(json);
        this.selectedNodeId = this.graph.getNode(this.selectedNodeId) ? this.selectedNodeId : this.graph.stage.primaryNodeId;
        this._bindPromptDock();
        this.inspector.render();
        this._renderFlow();
        this.stageView.renderTakes(this.graph, this.session.outputs);
        if (this.session.shown && this.session.shown.source === 'live') this._presentShown();
    },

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
        this._renderFlow();
        this.inspector.render();
    },

    _deleteInstrument(nodeId) {
        if (!this.graph.getNode(nodeId)) return;
        this._pushUndo();
        this.graph.removeNode(nodeId);
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this._renderFlow();
        this.inspector.render();
    },

    _wirePorts(fromNode, fromPort, toNode, toPort) {
        try {
            this._pushUndo();
            this.graph.addEdge({ fromNode, fromPort, toNode, toPort }, this.hub.blueprints);
            this.live.edited(this.graph, this.graph.getNode(toNode));
            this._restartStreams();
            this._renderFlow();
            this._bindPromptDock();
            this.inspector.render();
        } catch (err) {
            this.toast(err.message, { kind: 'bad' });
        }
    },

    _unwireEdge(edgeId) {
        this._pushUndo();
        const edge = this.graph.edges.get(edgeId);
        if (this.graph.removeEdge(edgeId)) {
            if (edge) this.live.edited(this.graph, this.graph.getNode(edge.toNode));
            this._restartStreams();
            this._renderFlow();
            this._bindPromptDock();
            this.inspector.render();
            this.toast('Wire removed', { action: { label: 'Undo', run: () => this.undo() } });
        }
    },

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
                title: 'Painted Mask',
                x: 120, y: 340,
                params: { width: 512, height: 512, shape: 'radial', radius: 0.45, feather: 0.25, invert: false, paintedGrid: grid },
            });
            for (const n of this.graph.nodes.values()) {
                if (n.blueprint === 'image.composite' || n.blueprint === 'image.sd15_lcm') {
                    this.graph.addEdge({ fromNode: maskNode.id, fromPort: 'mask', toNode: n.id, toPort: 'mask' }, this.hub.blueprints);
                    break;
                }
            }
        } else {
            maskNode.params.paintedGrid = grid;
        }
        this.stageView.tools.toggleMask(false);
        this._renderFlow();
        this.toast('Mask added to the Flow', { kind: 'ok' });
    },

    _promoteSweepCandidate(cand) {
        if (!cand || !cand.snapshot) return;
        this._pushUndo();
        const prevTakes = this.graph.takes;
        this.graph = FlowGraph.fromJSON(cand.snapshot);
        this.graph.takes = prevTakes;
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this._bindPromptDock();
        this.inspector.render();
        this._renderFlow();
        this.runFlow({ recordTake: true, takeLabel: String(cand.label).replace('=', ' ') });
    },

    _chooseSourcePhoto() {
        if (typeof showOpenFileDialog !== 'function') return;
        const files = showOpenFileDialog('Images|png;jpg;jpeg;webp;bmp');
        if (!files || !files.length) return;
        this._setSourcePhoto(files[0]);
    },

    _setSourcePhoto(filePath) {
        const item = this.graph.promoted.find((p) => p.role === 'source');
        const node = item ? this.graph.getNode(item.nodeId) : null;
        if (!node) return;
        this.editParam(node, item.key, filePath, {});
        this.inspector.render();
        this.toast(`Using ${path.basename(filePath)}`);
    },

    // ── Projects ─────────────────────────────────────────────────────────────
    saveProject(filePath = null) {
        try {
            const saved = saveProjectFile(this.graph, filePath || this.session.projectPath);
            this.session.projectPath = saved;
            this.toast(`Saved ${path.basename(saved)}`, { kind: 'ok', action: revealAction(saved) });
            return saved;
        } catch (err) {
            this.toast(`Save failed: ${err.message}`, { kind: 'bad' });
            return null;
        }
    },

    async saveProjectAs() {
        if (typeof showSaveFileDialogAsync !== 'function') return this.saveProject();
        const p = await showSaveFileDialogAsync('Overloom project|json', `${(this.graph.name || 'project').replace(/[^\w-]+/g, '-')}.overloom.json`);
        return p ? this.saveProject(p) : null;
    },

    _loadGraphIntoSession(graph, sourceName) {
        this._pushUndo();
        this.graph = graph;
        this.session.outputs.clear();
        this.session.shown = null;
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this._renderAll();
        this.toast(`Opened ${sourceName}`, { kind: 'ok' });
    },

    /**
     * A ComfyUI workflow (either of its file forms) made into a flow of our own steps
     * (ir/adapters/workflow_import.js), with the models on the connected machines. Its
     * pictures are looked for beside the file. Returns the import's report.
     */
    importWorkflowFile(json, name, imageDir = '') {
        const models = [];
        for (const n of this.hub.router.listNodes()) {
            for (const m of (this.hub.catalogs.get(n.id) || [])) if (m && m.installed) models.push({ id: m.id, family: m.family });
        }
        const r = importWorkflow(json, { models, imageDir, name: name.replace(/\.json$/i, '') });
        this._loadGraphIntoSession(r.graph, name);
        this.lastImport = r;
        const gaps = r.unsupported.length ? ` Not here yet: ${r.unsupported.join(', ')}.` : '';
        // What was changed to fit (a model standing in, a plain resize for an upscaler), said once.
        const changed = r.notes.filter((n) => !/sampling →|nothing here does this/.test(n));
        const said = changed.slice(0, 2).join(' ') + (changed.length > 2 ? ` (+${changed.length - 2} more)` : '');
        this.toast(`Imported ${name} as ${r.counts.steps} steps.${gaps}${said ? ` ${said}` : ''}`,
            { kind: r.unsupported.length ? 'bad' : 'ok', ms: 9000 });
        return r;
    },

    /** Ask for a workflow file and import it. */
    importWorkflowDialog() {
        if (typeof showOpenFileDialog !== 'function') return null;
        const files = showOpenFileDialog('Workflows|json');
        const file = Array.isArray(files) ? files[0] : files;
        if (!file) return null;
        try {
            return this.importWorkflowFile(JSON.parse(fs.readFileSync(file, 'utf8')), path.basename(file), path.dirname(file));
        } catch (err) {
            this.toast(`Could not import it: ${err.message}`, { kind: 'bad' });
            return null;
        }
    },

    openProject(filePath) {
        try {
            const loaded = loadProjectFile(filePath);
            this.session.projectPath = loaded.path;
            this._loadGraphIntoSession(loaded.graph, path.basename(loaded.path));
        } catch (err) {
            this.toast(`Could not open it: ${err.message}`, { kind: 'bad' });
        }
    },

    _bindGlobalDrop() {
        document.addEventListener('dragover', (e) => e.preventDefault());
        document.addEventListener('drop', async (e) => {
            e.preventDefault();
            const files = e.dataTransfer && e.dataTransfer.files;
            if (!files || files.length === 0) return;
            const file = files[0];
            const lower = file.name.toLowerCase();
            try {
                if (lower.endsWith('.json')) {
                    const parsed = JSON.parse(await file.text());
                    if (isWorkflow(parsed)) { this.importWorkflowFile(parsed, file.name, file.path ? path.dirname(file.path) : ''); return; }
                    this._loadGraphIntoSession(FlowGraph.fromJSON(parsed.graph || parsed), file.name);
                    return;
                }
                if (/\.(png|jpe?g|webp|bmp)$/.test(lower)) {
                    const info = lower.endsWith('.png') ? readPngProvenance(new Uint8Array(await file.arrayBuffer())) : {};
                    if (info.graph) {
                        this._loadGraphIntoSession(info.graph, file.name);
                    } else if (file.path) {
                        if (this.workspaceId !== 'edit-image') this.openWorkspace('edit-image');
                        this._setSourcePhoto(file.path);
                    }
                }
            } catch (err) {
                this.toast(`Could not use ${file.name}: ${err.message}`, { kind: 'bad' });
            }
        });
    },

    // ── Keyboard & palette ───────────────────────────────────────────────────
    _closeTopOverlay() {
        if (this.cmdPalette.isOpen()) { this.cmdPalette.close(); return true; }
        if (this.addModelDialog.isOpen()) { this.addModelDialog.close(); return true; }
        if (this.sweepModal.isOpen()) { this.sweepModal.close(); return true; }
        if (this.launcher.isOpen()) { this.launcher.close(); return true; }
        if (this.computeDrawer.isOpen()) { this.computeDrawer.close(); return true; }
        if (this.stageView.errorEl.classList.contains('visible')) { this.stageView.hideError(); return true; }
        return false;
    },

    _bindKeyboard() {
        window.addEventListener('keydown', (e) => {
            const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
            const editing = tag === 'input' || tag === 'textarea' || tag === 'select';
            const mod = e.ctrlKey || e.metaKey;
            const k = e.key.toLowerCase();

            if (mod && k === 'k') { e.preventDefault(); if (this.cmdPalette.isOpen()) this.cmdPalette.close(); else this.openCommandPalette(); return; }
            if (mod && k === 's') { e.preventDefault(); if (e.shiftKey) this.saveProjectAs(); else this.saveProject(); return; }
            if (mod && k === 'e') { e.preventDefault(); this.exportCurrent(); return; }
            if (mod && !editing && (k === 'z' || k === 'y')) {
                e.preventDefault();
                if (k === 'y' || e.shiftKey) this.redo();
                else this.undo();
                return;
            }
            if (e.key === 'Escape') {
                if (editing && e.target.blur) e.target.blur();
                if (!this._closeTopOverlay() && this.runs.running) this.runs.cancel();
                return;
            }
            if (editing || mod || e.altKey) return;
            if (e.key === ' ') {
                e.preventDefault();
                if (this.live.liveNodeOf(this.graph)) this.toggleLive();
                else if (!this.runs.running) this.runFlow({ recordTake: true });
                return;
            }
            if (k === '1') this.setLens('stage');
            else if (k === '2') this.setLens('split');
            else if (k === '3') this.setLens('flow');
            else if (k === 'w') this.openLauncher();
            else if (k === 'v') this.vary();
            else if (k === 'm' && this.stageView.stageMode === 'image') this.stageView.tools.toggleMask();
            else if (k === 'c' && this.stageView.stageMode === 'image') this.stageView.tools.toggleCompare();
            else if (k === 'f' && this.stageView.stageMode === 'image') this.stageView.resetView();
            else if (k === 'f' && this.stageView.stageMode === 'scene3d') this.stageView.splat.frame();
            else if (k === 'p' && this.stageView.stageMode === 'audio') this.stageView.audioDeck.togglePlay();
            else if (k === 'k' && this.live.liveNodeOf(this.graph)) this.keepClip(30);
            else if (k === '/') { e.preventDefault(); this.stageView.promptDock.focus(); }
        });
    },

    openCommandPalette() {
        const mk = (k) => modKey(k);
        const cmds = [
            { group: 'Run', title: 'Run', shortcut: 'Space', run: () => this.runFlow({ recordTake: true }) },
            { group: 'Run', title: 'Run with a new seed', shortcut: 'V', run: () => this.vary() },
            { group: 'Run', title: 'Cancel the run', shortcut: 'Esc', run: () => this.runs.cancel() },
            { group: 'Run', title: 'Make variations side by side', run: () => this.sweepModal.open(this.graph) },
            { group: 'Stage', title: 'Paint a mask', shortcut: 'M', run: () => this.stageView.tools.toggleMask() },
            { group: 'Stage', title: 'Compare before and after', shortcut: 'C', run: () => this.stageView.tools.toggleCompare() },
            { group: 'Stage', title: 'Fit to the Stage', shortcut: 'F', run: () => this.stageView.resetView() },
            { group: 'Stage', title: 'Edit the prompt', shortcut: '/', run: () => this.stageView.promptDock.focus() },
            { group: 'View', title: 'Stage', shortcut: '1', run: () => this.setLens('stage') },
            { group: 'View', title: 'Stage and Flow side by side', shortcut: '2', run: () => this.setLens('split') },
            { group: 'View', title: 'Flow', shortcut: '3', run: () => this.setLens('flow') },
            { group: 'View', title: 'Fit the Flow to the view', run: () => { this.setLens('flow'); this.flowView.fitToView(); } },
            { group: 'Machines', title: 'Servers & Models', run: () => this.openCompute() },
            { group: 'Machines', title: 'Add a model (Hugging Face or a folder)…', run: () => this.openAddModel() },
            { group: 'File', title: 'Export', shortcut: mk('E'), run: () => this.exportCurrent() },
            { group: 'File', title: 'Save project', shortcut: mk('S'), run: () => this.saveProject() },
            { group: 'File', title: 'Save project as…', shortcut: `Shift+${mk('S')}`, run: () => this.saveProjectAs() },
            { group: 'File', title: 'Import a ComfyUI workflow…', run: () => this.importWorkflowDialog() },
            { group: 'Edit', title: 'Undo', shortcut: mk('Z'), run: () => this.undo() },
            { group: 'Edit', title: 'Redo', shortcut: mk('Y'), run: () => this.redo() },
            { group: 'Workspace', title: 'Switch workspace…', shortcut: 'W', run: () => this.openLauncher() },
        ];
        for (const ws of this.constructor.WORKSPACES) {
            cmds.push({ group: 'Workspace', title: ws.title, run: () => this.openWorkspace(ws.id) });
        }
        for (const p of listSavedProjects().slice(0, 6)) {
            cmds.push({ group: 'Recent', title: `Open ${p.name}`, run: () => this.openProject(p.path) });
        }
        for (const bp of this.hub.blueprints.values()) {
            cmds.push({ group: 'Add step', title: `${bp.category}: ${bp.title}`, run: () => { this.setLens('flow'); this._addInstrument(bp.id); } });
        }
        this.cmdPalette.open(cmds);
    },
};

function installCommands(Cls, { WORKSPACES }) {
    Cls.WORKSPACES = WORKSPACES;
    for (const [name, fn] of Object.entries(commands)) {
        Object.defineProperty(Cls.prototype, name, { value: fn, writable: true, configurable: true });
    }
}

module.exports = { installCommands };
