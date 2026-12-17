// Overloom Studio — the windowed app's controller.
// Owns the workspaces (each a session: graph, Takes with their outputs, undo history), runs,
// presenting results on the Stage, GPU server connections and the top bar. Graph editing,
// projects, drag-and-drop, keyboard shortcuts and the command palette live in app_commands.js.

'use strict';

const { FabricHub } = require('../fabric/transport.js');
const { runBranchSweep } = require('../fabric/sweep.js');
const { createStarterFlow } = require('../models/registry.js');
const { StageView } = require('./stage/stage_view.js');
const { SweepModal } = require('./stage/sweep_modal.js');
const { FlowView } = require('./flow/flow_view.js');
const { ComputeDrawer } = require('./compute/compute_drawer.js');
const { AddModelDialog } = require('./compute/add_model.js');
const { CommandPalette } = require('./command_palette.js');
const { Inspector } = require('./inspector/inspector.js');
const { ConnectionManager } = require('./connections.js');
const { RunController } = require('./run_controller.js');
const { LiveController } = require('./live/live_controller.js');
const { installLive } = require('./app_live.js');
const { installItems } = require('./app_items.js');
const { installStreams } = require('./app_streams.js');
const { Toasts } = require('./toasts.js');
const { WORKSPACES, getWorkspace, workspaceReadiness, WorkspaceLauncher } = require('./workspaces.js');
const { captureOutput, primaryValue, upstreamImage } = require('./outputs.js');
const { exportOutput } = require('./exports.js');
const { installCommands } = require('./app_commands.js');
const { escapeHtml, formatDuration, modKey } = require('./ui_util.js');

const MODEL_PRIORITY = {
    image: ['sana-1600m', 'sana-600m', 'qwen-image-2.1', 'flux-schnell-fp8', 'pixart-sigma'],
    audio: ['qwen3-tts-1.7b-voicedesign', 'qwen3-tts-1.7b-customvoice', 'qwen3-tts-0.6b-customvoice', 'qwen3-tts-0.6b-base'],
    text: ['Qwen3-0.6B', 'Qwen3.5-0.8B', 'Qwen3-VL-2B-Instruct', 'gemma-2-2b-it'],
};
const LAST_WORKSPACE_KEY = 'overloom.workspace';
const UNDO_LIMIT = 60;
const COALESCE_MS = 1500;

class OverloomApp {
    constructor() {
        this.hub = new FabricHub({ useWorker: true, workerScript: 'worker.js' });
        this.connections = new ConnectionManager(this.hub);
        this.sessions = new Map();
        this.workspaceId = null;
        this.session = null;
        this.lens = 'stage';
        this.selectedNodeId = null;
        this.glassBoxNodeId = null;
        this.debounceTimer = null;
        this.lastEdit = { key: null, at: 0 };
        this.prevServerStatus = new Map();

        this._mountShell();
        this.runs = new RunController(this.hub, this._runHost());
        this.connections.onChange(() => this._onConnectionsChanged());
        this.hub.onEvent((evt) => {
            if (evt.type === 'node:start') this.flowView.setNodeStatus(evt.nodeId, { state: 'running' });
            else if (evt.type === 'node:done') this.flowView.setNodeStatus(evt.nodeId, { state: evt.cached ? 'cached' : 'done', ms: evt.elapsedMs || 0 });
            else if (evt.type === 'model:progress') {
                this.computeDrawer.setProvisionProgress(evt.progress);
                this.addModelDialog.onProgress(evt);
            }
        });
        this._bindGlobalDrop();
        this._bindKeyboard();
    }

    // ── Session accessors ────────────────────────────────────────────────────
    get graph() { return this.session.graph; }
    set graph(g) { this.session.graph = g; }
    get lastResults() { return this.session.lastResults; }
    get lastRoutePlan() { return this.session.lastRoutePlan; }
    get lastMetrics() { return this.session.lastMetrics; }
    get runningId() { return this.runs.current ? this.runs.current.runId : null; }

    currentWorkspace() { return getWorkspace(this.workspaceId); }

    // ── Shell ────────────────────────────────────────────────────────────────
    _mountShell() {
        const root = document.getElementById('app');
        root.innerHTML = `
            <header class="topbar">
                <div class="topbar-left">
                    <button class="workspace-btn" id="workspace-btn" title="Switch workspace (W)">
                        <span class="brand-glyph"></span>
                        <span class="workspace-btn-text">
                            <span class="workspace-btn-kicker">OVERLOOM</span>
                            <span class="workspace-btn-title" id="workspace-title">Create Image</span>
                        </span>
                        <span class="workspace-btn-caret">▾</span>
                    </button>
                </div>
                <div class="lens-tabs" id="lens-tabs">
                    <button class="lens-tab active" data-lens="stage" title="Stage (1)">Stage</button>
                    <button class="lens-tab" data-lens="split" title="Stage and Flow side by side (2)">Split</button>
                    <button class="lens-tab" data-lens="flow" title="Flow (3)">Flow</button>
                </div>
                <div class="topbar-right">
                    <button class="btn btn-primary run-btn" id="btn-run" title="Run (Space)">Run</button>
                    <button class="btn" id="btn-vary" title="New seed and run (V)">Vary</button>
                    <span class="topbar-sep"></span>
                    <button class="btn btn-ghost" id="btn-export" title="Export (${escapeHtml(modKey('E'))})">Export</button>
                    <button class="btn btn-ghost" id="btn-save" title="Save project (${escapeHtml(modKey('S'))})">Save</button>
                    <button class="btn btn-ghost" id="btn-cmd" title="All commands (${escapeHtml(modKey('K'))})">${escapeHtml(modKey('K'))}</button>
                    <div class="status-pill" id="status-pill" title="Servers & Models">
                        <span class="status-dot" id="status-dot"></span>
                        <span class="status-pill-text" id="status-text">Starting…</span>
                    </div>
                </div>
            </header>
            <div class="workspace">
                <div class="main-pane">
                    <div class="lens-container" id="lens-container" data-lens="stage">
                        <div class="stage-pane" id="stage-pane"></div>
                        <div class="flow-pane" id="flow-pane"></div>
                    </div>
                </div>
                <aside class="inspector" id="inspector"></aside>
                <div class="drawer-backdrop" id="drawer-backdrop"></div>
                <div class="modal-backdrop" id="sweep-backdrop"></div>
                <div class="modal-backdrop" id="cmd-backdrop"></div>
                <div class="modal-backdrop" id="launcher-backdrop"></div>
                <div class="modal-backdrop" id="add-model-backdrop"></div>
                <div id="toasts"></div>
            </div>
        `;
        const q = (sel) => root.querySelector(sel);
        this.lensContainer = q('#lens-container');
        this.runBtn = q('#btn-run');
        this.toasts = new Toasts(q('#toasts'));

        this.stageView = new StageView(q('#stage-pane'), {
            onRun: () => this.runFlow({ recordTake: true }),
            onCancel: () => this.runs.cancel(),
            onSelectTake: (id) => this._selectTake(id),
            onDeleteTake: (id) => this._deleteTake(id),
            onOpenSweep: () => this.sweepModal.open(this.graph),
            onApplyMask: (grid) => this._applyPaintedMask(grid),
            onPromptEdit: (node, key, value) => this.editParam(node, key, value, { coalesce: true, fromDock: true }),
            onShowFlow: (nodeId) => { if (nodeId) this.selectedNodeId = nodeId; this.setLens('split'); },
            onLivePlay: () => this.toggleLive(true),
            onLiveStop: () => this.toggleLive(false),
            onLiveVolume: (v) => this.live.setVolume(v),
            onLiveKeep: (seconds) => this.keepClip(seconds),
            onLiveKeepSong: () => this.keepSong(),
            onLiveAct: (action, args) => this.live.act(action, args),
            onStreamStop: () => this.stopStreams(),
            onRetakeItem: (nodeId, key) => this.retakeItem(nodeId, key),
            onStepItemTake: (nodeId, key, dir) => this.stepItemTake(nodeId, key, dir),
        });
        this.live = new LiveController({
            hub: this.hub,
            deck: this.stageView.liveDeck,
            machineFor: (node) => this._machineForModel(node.params && node.params.model),
            onStatus: (status) => this._renderRunButton(status),
            toast: (m) => this.toast(m),
            showError: (title, msg, nodeId) => this.stageView.showError(title, msg, nodeId),
        });
        this.inspector = new Inspector(q('#inspector'), this);
        this.sweepModal = new SweepModal(q('#sweep-backdrop'), {
            onRunSweep: (spec, onCandidate) => runBranchSweep(this.hub, this.graph, Object.assign({}, spec, { onCandidate })),
            onPromote: (cand) => this._promoteSweepCandidate(cand),
            blueprintOf: (node) => this.hub.blueprints.get(node.blueprint) || null,
            describeControls: (model) => this.describeModelControls(model),
        });
        this.cmdPalette = new CommandPalette(q('#cmd-backdrop'));
        this.launcher = new WorkspaceLauncher(q('#launcher-backdrop'), { onPick: (id) => this.openWorkspace(id) });
        this.flowView = new FlowView(q('#flow-pane'), {
            onSelectNode: (nid) => { this.selectedNodeId = nid; this.glassBoxNodeId = null; this._renderFlow(); this.inspector.render(); },
            onGlassBox: (nid) => { this.selectedNodeId = nid; this.glassBoxNodeId = nid; this.inspector.render(); },
            onAddNode: (bpId) => this._addInstrument(bpId),
            onDeleteNode: (nid) => this._deleteInstrument(nid),
            onWire: (fn, fp, tn, tp) => this._wirePorts(fn, fp, tn, tp),
            onUnwire: (eid) => this._unwireEdge(eid),
            labelForNode: (id) => this.labelFor(id),
        });
        this.computeDrawer = new ComputeDrawer(q('#drawer-backdrop'), {
            onRefresh: async () => {
                await this.hub.refreshTopology();
                this._renderStatus();
                this.computeDrawer.render(this.hub, this.connections);
            },
            onProvisionModel: async (nodeId, modelId) => {
                try {
                    this.toast(`Downloading ${modelId} to ${this.labelFor(nodeId)}…`);
                    await this.hub.provisionModel(nodeId, modelId);
                    this._modelsChanged();
                    this.toast(`${modelId} is ready on ${this.labelFor(nodeId)}`, { kind: 'ok' });
                } catch (err) {
                    this.computeDrawer.setProvisionProgress(null);
                    this.toast(`Download failed: ${err.message}`, { kind: 'bad' });
                }
            },
            onAddModel: (opts) => this.openAddModel(opts),
            onUnlinkModel: async (nodeId, p) => {
                try {
                    await this.hub.unlinkModel(nodeId, p);
                    this._modelsChanged();
                } catch (err) {
                    this.toast(err.message, { kind: 'bad' });
                }
            },
        });
        this.addModelDialog = new AddModelDialog(q('#add-model-backdrop'), {
            hub: this.hub,
            onChanged: () => this._modelsChanged(),
        });

        root.querySelectorAll('.lens-tab').forEach((btn) => btn.addEventListener('click', () => this.setLens(btn.dataset.lens)));
        q('#workspace-btn').addEventListener('click', () => this.openLauncher());
        this.runBtn.addEventListener('click', () => {
            if (this.live.liveNodeOf(this.graph)) return this.toggleLive();
            return this.runs.running ? this.runs.cancel() : this.runFlow({ recordTake: true });
        });
        q('#btn-vary').addEventListener('click', () => this.vary());
        q('#btn-export').addEventListener('click', () => this.exportCurrent());
        q('#btn-save').addEventListener('click', () => this.saveProject());
        q('#btn-cmd').addEventListener('click', () => this.openCommandPalette());
        q('#status-pill').addEventListener('click', () => this.openCompute());
    }

    async boot() {
        const info = await this.hub.init();
        this.flowView.setBlueprints(info.blueprints);
        let startId = 'create-image';
        try {
            const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_WORKSPACE_KEY) : null;
            if (saved && getWorkspace(saved)) startId = saved;
        } catch (_) {}
        this.openWorkspace(startId);
        this._renderStatus();
        window.__overloom = this;
        // Saved servers connect in the background; the UI updates as each one answers.
        this.connections.connectSaved();
    }

    // ── Models & machines ────────────────────────────────────────────────────
    /** Installed models on every connected machine, optionally of one modality. */
    collectInstalledModels(modalityFilter = null) {
        const out = [];
        const seen = new Set();
        for (const n of this.hub.router.listNodes()) {
            for (const m of (this.hub.catalogs.get(n.id) || [])) {
                // A model no workspace runs (say an SDXL folder) stays out of the pickers.
                if (!m || !m.installed || m.family === 'sd15-legacy' || m.supported === false) continue;
                if (modalityFilter && m.modality !== modalityFilter) continue;
                const key = `${m.id}@${n.id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                out.push({ id: m.id, name: m.name || m.id, family: m.family, modality: m.modality, nodeId: n.id, nodeLabel: this.labelFor(n.id) });
            }
        }
        return out;
    }

    _collectInstalledModels(mod) { return this.collectInstalledModels(mod); }

    /**
     * Model `modelId`'s control pack, asked of the first machine that has it
     * (which installs the pack the first time). Kept per machine and model.
     */
    describeModelControls(modelId) {
        const where = this.collectInstalledModels(null).find((m) => m.id === modelId);
        if (!where) return Promise.resolve({ pack: null, code: 'not-installed' });
        if (!this._controlPacks) this._controlPacks = new Map();
        const key = `${where.nodeId}|${modelId}`;
        if (!this._controlPacks.has(key)) {
            const p = this.hub.describeControls(where.nodeId, modelId);
            this._controlPacks.set(key, p);
            p.then((res) => {
                if (!res || !res.pack) this._controlPacks.delete(key);
                else p.settled = res;
            }, () => this._controlPacks.delete(key));
        }
        return this._controlPacks.get(key);
    }

    /** The control pack describeModelControls already has for `modelId`, or undefined (no waiting). */
    peekModelControls(modelId) {
        const where = this.collectInstalledModels(null).find((m) => m.id === modelId);
        const p = where && this._controlPacks && this._controlPacks.get(`${where.nodeId}|${modelId}`);
        return p ? p.settled : undefined;
    }

    _pickBestModel(modality) {
        const list = this.collectInstalledModels(modality);
        if (list.length === 0) return null;
        for (const p of (MODEL_PRIORITY[modality] || [])) {
            if (list.some((m) => m.id === p)) return p;
        }
        return list[0].id;
    }

    /** Points each model parameter at an installed model when its current one is not installed anywhere. */
    _syncBestAvailableModels(graph = this.graph) {
        for (const node of graph.nodes.values()) {
            const bp = this.hub.blueprints.get(node.blueprint);
            if (!bp || !node.params || typeof node.params.model !== 'string') continue;
            const mod = bp.modelFilter || (['audio', 'scene3d', 'text'].includes(bp.modality) ? bp.modality : 'image');
            const avail = this.collectInstalledModels(mod);
            if (avail.length > 0 && !avail.some((m) => m.id === node.params.model)) {
                node.params.model = this._pickBestModel(mod) || avail[0].id;
            }
        }
    }

    /** A machine's name for people: "This machine" or the server's label. */
    labelFor(nodeId) {
        if (!nodeId || nodeId === 'local') return 'This machine';
        const n = this.hub.router.listNodes().find((x) => x.id === nodeId);
        return n ? n.label : 'a server';
    }

    workspaceStatusLine() {
        const ws = this.currentWorkspace();
        if (!ws) return '';
        const r = workspaceReadiness(ws, this.collectInstalledModels());
        if (!r.ready) return `Needs ${r.missing.join(' and ')}`;
        return r.where.length ? `Runs on ${r.where.join(', ')}` : '';
    }

    /**
     * The Add a model dialog. @param {object} [opts] { nodeId, modality, onAdded(id), want }
     * `want`: the model id a parameter asks for; a catalog model's repo is filled in.
     */
    openAddModel(opts = {}) {
        const installed = opts.want && this.collectInstalledModels().some((m) => m.id === opts.want);
        const known = opts.want && !installed && !opts.source ? this._catalogEntry(opts.want) : null;
        if (known && known.hfRepo) opts = Object.assign({}, opts, { source: known.hfRepo, folder: known.id });
        this.addModelDialog.open(opts);
    }

    /** A model's catalog entry on any connected machine (installed or not), or null. */
    _catalogEntry(id) {
        for (const list of this.hub.catalogs.values()) {
            const hit = (list || []).find((m) => m && m.id === id);
            if (hit) return hit;
        }
        return null;
    }

    /** Add a model for the first model parameter of this workspace that has none, and select it there. */
    _addModelForWorkspace() {
        const installed = this.collectInstalledModels();
        for (const node of this.graph.nodes.values()) {
            const bp = this.hub.blueprints.get(node.blueprint);
            for (const p of (bp && bp.params) || []) {
                const want = node.params[p.key];
                if (p.type !== 'model' || installed.some((m) => m.id === want)) continue;
                const modality = p.modalityFilter || bp.modelFilter || null;
                this.openAddModel({ modality, want, onAdded: (id) => this.editParam(node, p.key, id, {}) });
                return;
            }
        }
        this.openAddModel();
    }

    _modelsChanged() {
        this._syncBestAvailableModels();
        this.inspector.render();
        if (this.computeDrawer.isOpen()) this.computeDrawer.render(this.hub, this.connections);
        if (this.stageView.stageMode === 'empty') this._showEmpty();
        this._renderStatus();
    }

    // ── Workspaces ───────────────────────────────────────────────────────────
    openLauncher() {
        const sessions = new Map();
        for (const [id, s] of this.sessions) sessions.set(id, { takeCount: s.graph.takes.length });
        this.launcher.open({ currentId: this.workspaceId, installed: this.collectInstalledModels(), sessions });
    }

    _newSession(id) {
        const mod = id === 'voice-speech' ? 'audio' : ['endless-music', 'song-radio', 'music-pad', 'music-map'].includes(id) ? 'music' : 'image';
        // Voice Blend and Voice Direction need a Base checkpoint (its speaker encoder), so it keeps the one it names.
        // Image Dials wants a model with controls: Krea 2 when it is here.
        const kreas = id === 'image-dials' ? this.collectInstalledModels('image').filter((m) => /krea-2/i.test(m.id)) : [];
        const krea = kreas.find((m) => /turbo/i.test(m.id)) || kreas[0] || null;
        const best = id === 'edit-image' ? 'qwen-image-2.1' : ['voice-blend', 'voice-direction'].includes(id) ? null : krea ? krea.id : this._pickBestModel(mod);
        const graph = createStarterFlow(id, best);
        // A template sets what it means to; every other setting starts at its step's default,
        // as a step added by hand does (app_commands.js), so the prompt dock and flow cards show it.
        for (const node of graph.nodes.values()) {
            const bp = this.hub.blueprints.get(node.blueprint);
            for (const p of (bp && bp.params) || []) if (node.params[p.key] === undefined && p.default !== undefined) node.params[p.key] = p.default;
        }
        this._syncBestAvailableModels(graph);
        return {
            id,
            graph,
            outputs: new Map(),
            shown: null,        // the output on the Stage
            lastResults: {},
            lastRoutePlan: {},
            lastMetrics: {},
            lookDirty: false,   // a Look slider moved since the last run
            undo: [],
            redo: [],
            projectPath: null,
        };
    }

    /** Switches to workspace `id`, keeping the one being left exactly as it was. */
    openWorkspace(id) {
        if (!getWorkspace(id)) return;
        if (this.runs.running) this.runs.cancel();
        if (this.isStreaming()) this.stopStreams();
        if (!this.sessions.has(id)) this.sessions.set(id, this._newSession(id));
        this.workspaceId = id;
        this.session = this.sessions.get(id);
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.glassBoxNodeId = null;
        try { localStorage.setItem(LAST_WORKSPACE_KEY, id); } catch (_) {}
        const ws = this.currentWorkspace();
        document.getElementById('workspace-title').textContent = ws.title;
        try {
            if (typeof bro !== 'undefined' && bro.window && bro.window.setTitle) bro.window.setTitle(`${ws.title} · Overloom`);
        } catch (_) {}
        this.flowView.clearStatuses();
        this._renderAll();
    }

    /** Back-compat name used by tests and the palette. */
    loadTemplate(id) {
        this.sessions.delete(id);
        this.openWorkspace(id);
    }

    _renderAll() {
        this._bindPromptDock();
        this.inspector.render();
        this._renderFlow();
        this.stageView.renderTakes(this.graph, this.session.outputs);
        if (this.session.shown) this._presentShown();
        else this._showEmpty();
        this._renderStatus();
    }

    _bindPromptDock() {
        // A prompt whose step takes that value from a wire is not the prompt any more.
        const item = this.graph.promoted.find((p) => p.role === 'prompt' && !this.wiredFrom({ id: p.nodeId }, p.key));
        const node = item ? this.graph.getNode(item.nodeId) : null;
        this.stageView.bindPrompt(node ? { node, key: item.key, label: item.label } : null);
    }

    _renderFlow() {
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
    }

    /** Models this graph's steps ask for that no connected machine has, and where the rest run. */
    _graphModelNeeds() {
        const installed = this.collectInstalledModels();
        const missing = [];
        const where = new Set();
        for (const node of this.graph.nodes.values()) {
            const bp = this.hub.blueprints.get(node.blueprint);
            for (const p of (bp && bp.params) || []) {
                if (p.type !== 'model') continue;
                const id = node.params[p.key];
                if (!id) continue;
                const hits = installed.filter((m) => m.id === id);
                if (hits.length === 0) missing.push(id);
                else where.add(hits[0].nodeLabel);
            }
        }
        return { missing, where: [...where] };
    }

    _showEmpty() {
        const ws = this.currentWorkspace();
        const needs = this._graphModelNeeds();
        const r = workspaceReadiness(ws, this.collectInstalledModels());
        const connecting = this.connections.summary().status === 'connecting';
        const actions = [];
        let sub;
        // A live workspace with its models shows its deck, ready to play.
        if (needs.missing.length === 0 && this.live.liveNodeOf(this.graph)) {
            this.stageView.presentLive({ chips: needs.where });
            this._renderStagePanels();
            this._renderRunButton();
            return;
        }
        if (needs.missing.length === 0) {
            const where = needs.where.length ? ` It will run on <b>${escapeHtml(needs.where.join(', '))}</b>.` : '';
            sub = `${escapeHtml(ws.description)}${where}`;
            if (ws.id === 'edit-image') actions.push({ label: 'Choose a photo…', run: () => this._chooseSourcePhoto() });
            actions.push({ label: 'Run', primary: ws.id !== 'edit-image', run: () => this.runFlow({ recordTake: true }) });
        } else if (connecting) {
            sub = 'Connecting to your GPU server…';
        } else {
            const what = r.ready ? needs.missing.join(' and ') : r.missing.join(' and ');
            sub = `This needs ${escapeHtml(what)}, and no connected machine has it. Add one from Hugging Face or a folder on disk, or connect a GPU server that has it.`;
            actions.push({ label: 'Add a model…', primary: true, run: () => this._addModelForWorkspace() });
            actions.push({ label: 'Servers & Models', run: () => this.openCompute() });
        }
        this.stageView.showEmpty({ icon: ws.icon, title: ws.title, sub, actions });
    }

    openCompute() {
        this.computeDrawer.render(this.hub, this.connections);
        this.computeDrawer.open();
    }

    // ── Editing ──────────────────────────────────────────────────────────────
    _pushUndo(coalesceKey = null) {
        const now = Date.now();
        if (coalesceKey && this.lastEdit.key === coalesceKey && now - this.lastEdit.at < COALESCE_MS) {
            this.lastEdit.at = now;
            return;
        }
        this.lastEdit = { key: coalesceKey, at: now };
        this.session.undo.push(this.graph.toJSON());
        if (this.session.undo.length > UNDO_LIMIT) this.session.undo.shift();
        this.session.redo.length = 0;
    }

    /** Writes one parameter: undo (typing and dragging coalesce), live Look preview, UI sync. */
    editParam(node, key, value, { live = false, coalesce = false, fromDock = false } = {}) {
        this._pushUndo(coalesce ? `${node.id}.${key}` : null);
        node.params[key] = value;
        this.live.edited(this.graph, node, value);
        this._streamEdited(node);
        // Published widgets name what feeds them (a pad's corners): a renamed source renames them.
        if (typeof value === 'string' && this.stageView.stageMode === 'live' && (this.graph.stage.panels || []).length) this._renderStagePanels();
        if (!fromDock) this._bindPromptDock();
        if (key === 'model') this.inspector.subEl.textContent = this.workspaceStatusLine();
        if (live) this._scheduleLiveRefresh(node);
    }

    _scheduleLiveRefresh(node) {
        const bp = this.hub.blueprints.get(node.blueprint);
        if (!bp || bp.kind === 'model') return;
        const shown = this.session.shown;
        if (!shown) return;
        if (node.blueprint === 'image.gpu_grade') {
            if (!shown.output || shown.output.kind !== 'image') return;
            this.session.lookDirty = true;
            if (this.debounceTimer) clearTimeout(this.debounceTimer);
            this.debounceTimer = setTimeout(() => {
                this.debounceTimer = null;
                this._presentShown();
            }, 30);
            return;
        }
        if (shown.source !== 'live') return;
        if (this.debounceTimer) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            this.runFlow({ recordTake: false, quiet: true });
        }, 30);
    }

    undo() {
        const s = this.session;
        if (s.undo.length === 0) { this.toast('Nothing to undo'); return false; }
        s.redo.push(this.graph.toJSON());
        this._restoreGraphJSON(s.undo.pop());
        this.toast('Undone');
        return true;
    }

    redo() {
        const s = this.session;
        if (s.redo.length === 0) { this.toast('Nothing to redo'); return false; }
        s.undo.push(this.graph.toJSON());
        this._restoreGraphJSON(s.redo.pop());
        this.toast('Redone');
        return true;
    }

    // ── Runs ─────────────────────────────────────────────────────────────────
    runFlow({ recordTake = false, takeLabel = null, bypassCache = false, quiet = false } = {}) {
        // A flow with stream steps streams until stopped (app_streams.js).
        if (this.isStreamFlow()) {
            if (quiet) return null;
            if (this.isRendering()) { this.cancelRender(); return null; }
            return this.toggleStreams();
        }
        // A workspace whose Stage shows a live step plays it rather than running it;
        // while it plays, Run (the prompt dock's Steer) hands it the edits at once.
        if (this.live.liveNodeOf(this.graph)) {
            if (quiet) return null;
            if (this.live.isPlaying(this.graph)) { this.live.flush(); return null; }
            return this.toggleLive(true);
        }
        return this.runs.run(this.graph, { recordTake, takeLabel, bypassCache, quiet });
    }

    /** A new seed for every seeded step, then a recorded run. */
    vary() {
        if (this.runs.running) return null;
        this._pushUndo();
        for (const node of this.graph.nodes.values()) {
            if (node.params && typeof node.params.seed === 'number') node.params.seed = Math.floor(Math.random() * 999999);
        }
        this.inspector.render();
        // A live step takes its seed when it starts: a new piece.
        if (this.live.liveNodeOf(this.graph)) return this.live.start(this.graph);
        return this.runFlow({ recordTake: true });
    }

    _runHost() {
        return {
            labelFor: (id) => this.labelFor(id),
            toast: (m) => this.toast(m),
            onStart: (run) => this.stageView.startRun(run),
            onUpdate: () => this.stageView.updateRun(),
            onPreview: (preview) => this.stageView.presentPreview(preview),
            onEnd: () => {
                this.stageView.endRun();
                this.runBtn.textContent = 'Run';
                this.runBtn.classList.remove('running');
                this._renderStatus();
            },
            onCancelled: () => {
                this.toast('Run cancelled');
                if (this.session.shown) this._presentShown();
                else this._showEmpty();
            },
            onError: (err, run, nodeId) => {
                if (nodeId) this.flowView.setNodeStatus(nodeId, { state: 'error' });
                const node = nodeId ? this.graph.getNode(nodeId) : null;
                const title = node ? `${node.title} failed` : 'The run failed';
                this.stageView.showError(title, err && err.message ? err.message : String(err), nodeId);
                if (this.session.shown) this._presentShown();
            },
            onDone: (res, run, opts) => this._onRunDone(res, run, opts),
            // The Run button turns into Cancel as soon as the run starts, before the panel shows.
            onBegin: () => { this.stageView.hideError(); this.stageView.setBusy(true); this._renderStatus(); },
        };
    }

    _disposeResults(results) {
        for (const portMap of Object.values(results || {})) {
            for (const mv of Object.values(portMap || {})) {
                const ten = mv && mv.payload && mv.payload.tensor;
                if (ten && typeof ten.dispose === 'function' && !ten.disposed) {
                    try { ten.dispose(); } catch (_) {}
                }
            }
        }
    }

    /** The machine the run's heavy work ran on, for labels. */
    _whereFor(routePlan) {
        for (const [nid, r] of Object.entries(routePlan || {})) {
            const node = this.graph.getNode(nid);
            const bp = node && this.hub.blueprints.get(node.blueprint);
            if (bp && bp.kind === 'model') return this.labelFor(r.nodeId);
        }
        const first = Object.values(routePlan || {})[0];
        return first ? this.labelFor(first.nodeId) : 'This machine';
    }

    _onRunDone(res, run, opts) {
        const s = this.session;
        this._disposeResults(s.lastResults);
        s.lastResults = res.results || {};
        s.lastRoutePlan = res.routePlan || {};
        s.lastMetrics = res.metrics || {};
        s.lookDirty = false;
        // The time shown is the wall time the user waited, not the server's own count.
        s.lastMetrics.totalElapsedMs = Date.now() - run.startedAt;
        const where = this._whereFor(s.lastRoutePlan);
        const output = captureOutput(this.graph, s.lastResults, { metrics: s.lastMetrics, where });
        if (output) {
            s.shown = { source: 'live', output };
            if (opts.recordTake) {
                const take = this.graph.recordTake(opts.takeLabel || `Take ${this.graph.takes.length + 1}`, {
                    metrics: Object.assign({}, s.lastMetrics),
                });
                s.outputs.set(take.id, output);
                this.stageView.renderTakes(this.graph, s.outputs);
            }
            this._presentShown();
        }
        if (this.lens !== 'stage') this._renderFlow();
        const elapsed = Date.now() - run.startedAt;
        if (elapsed > 15000 && typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()) {
            try { bro.window.notify('Overloom', `${this.currentWorkspace().title} finished in ${formatDuration(elapsed)}`); } catch (_) {}
        }
    }

    /** Resolves the live GPU grade source + params for both live outputs and restored Takes. */
    _liveGradeFor(shown) {
        if (!shown || !shown.output || shown.output.kind !== 'image') return null;
        const s = this.session;
        const graph = this.graph;
        const pid = graph.stage.primaryNodeId;
        const node = pid ? graph.getNode(pid) : null;
        if (!node || node.blueprint !== 'image.gpu_grade') return null;
        const bp = this.hub.blueprints.get(node.blueprint);
        const bkSource = node.inlineSource || (bp && bp.defaultInlineSource) || null;
        if (!bkSource) return null;

        let base = null;
        if (shown.source === 'live') {
            const before = pid ? upstreamImage(graph, s.lastResults, pid) : null;
            const beforeUsable = before && before.payload &&
                ((before.payload.tensor && !before.payload.tensor.disposed) || before.payload.rgba instanceof Uint8Array);
            if (beforeUsable) base = before;
        }
        if (!base && shown.output.before && shown.output.before.rgba instanceof Uint8Array) {
            base = shown.output.before;
        }
        if (!base) return null;
        return { source: base, liveGrade: Object.assign({ bkSource }, node.params) };
    }

    /** Shows the session's current output: live results (GPU, live Look) or a stored Take. */
    _presentShown() {
        const s = this.session;
        const shown = s.shown;
        if (!shown) return;
        const out = shown.output;
        const ms = out.metrics && out.metrics.totalElapsedMs != null ? formatDuration(out.metrics.totalElapsedMs) : '';
        if (out.kind === 'audio') {
            const a = out.audio;
            const meta = `${((a.sampleRate || 24000) / 1000).toFixed(1)} kHz · ${Number(a.durationSec || 0).toFixed(1)} s`;
            this.stageView.presentAudio(a, { meta, chips: [ms, out.where] });
            this._renderItems();
            return;
        }
        if (out.kind === 'scene3d') {
            const pts = out.scene.splatCount ? `${Number(out.scene.splatCount).toLocaleString()} points` : '';
            this.stageView.presentScene(out.scene, { chips: [pts, ms, out.where] });
            return;
        }
        let source = out.image;
        let liveGrade = null;
        const graded = this._liveGradeFor(shown);
        if (graded) {
            source = graded.source;
            liveGrade = graded.liveGrade;
        } else if (shown.source === 'live') {
            const mv = primaryValue(this.graph, s.lastResults);
            if (mv) source = mv;
        }
        this.stageView.presentImage(source, {
            liveGrade,
            before: out.before,
            chips: [`${out.image.width} × ${out.image.height}`, ms, out.where],
        });
    }

    _selectTake(takeId) {
        if (this.runs.running) { this.toast('Wait for the run to finish, or cancel it first'); return; }
        if (!this.graph.restoreTake(takeId)) return;
        const out = this.session.outputs.get(takeId);
        this.session.lookDirty = false;
        this.stageView.renderTakes(this.graph, this.session.outputs);
        this._bindPromptDock();
        this.inspector.render();
        this._renderFlow();
        if (out) {
            this.session.shown = { source: 'take', output: out };
            this._presentShown();
        } else {
            this.runFlow({ recordTake: false });
        }
    }

    _deleteTake(takeId) {
        const g = this.graph;
        const idx = g.takes.findIndex((t) => t.id === takeId);
        if (idx < 0) return;
        const removed = g.takes.splice(idx, 1)[0];
        const out = this.session.outputs.get(takeId);
        this.session.outputs.delete(takeId);
        if (g.activeTakeId === takeId) g.activeTakeId = g.takes.length ? g.takes[g.takes.length - 1].id : null;
        this.stageView.renderTakes(g, this.session.outputs);
        this.toast(`Removed ${removed.label}`, {
            action: {
                label: 'Undo',
                run: () => {
                    g.takes.splice(idx, 0, removed);
                    if (out) this.session.outputs.set(takeId, out);
                    this.stageView.renderTakes(g, this.session.outputs);
                },
            },
        });
    }

    async exportCurrent() {
        const s = this.session;
        if (!s.shown) { this.toast('Nothing to export yet. Run first.'); return null; }
        try {
            // A Look slider moved after the run or on a restored Take: grade locally on GPU/CPU
            // so export never needs a remote round-trip.
            let exportVal = s.shown.output;
            if (s.lookDirty && exportVal.kind === 'image') {
                const graded = this._liveGradeFor(s.shown);
                const rendered = graded ? this.stageView.viewport.renderGradedRgba(graded.source, graded.liveGrade) : null;
                if (rendered) {
                    exportVal = Object.assign({}, exportVal, { image: rendered });
                    s.shown.output.image = rendered;
                    s.lookDirty = false;
                } else if (s.shown.source === 'live') {
                    await this.runFlow({ recordTake: false, quiet: true });
                    exportVal = this.session.shown.output;
                }
            }
            const promptItem = this.graph.promoted.find((p) => p.role === 'prompt');
            const promptNode = promptItem ? this.graph.getNode(promptItem.nodeId) : null;
            const res = await exportOutput(exportVal, {
                graph: this.graph,
                promptText: promptNode ? promptNode.params[promptItem.key] : '',
                metrics: s.lastMetrics,
                routePlan: s.lastRoutePlan,
                savePly: (p) => this.stageView.splat.savePly(p),
            });
            if (!res) return null;
            const name = res.path.split(/[\\/]/).pop();
            this.toast(`Saved ${name}`, { kind: 'ok', action: res.reveal ? { label: 'Show in folder', run: res.reveal } : null });
            return res.path;
        } catch (err) {
            this.toast(`Export failed: ${err.message}`, { kind: 'bad' });
            return null;
        }
    }

    // ── Connections & status ─────────────────────────────────────────────────
    _onConnectionsChanged() {
        for (const r of this.connections.list()) {
            const prev = this.prevServerStatus.get(r.url);
            if (prev !== r.status) {
                const name = r.node ? r.node.label : hostOf(r.url);
                if (r.status === 'connected' && prev) this.toast(`Connected to ${name}`, { kind: 'ok' });
                if (prev === 'connected' && r.status !== 'connected' && r.status !== 'disconnected') {
                    this.toast(`Lost ${hostOf(r.url)}. Reconnecting…`, { kind: 'bad' });
                }
                this.prevServerStatus.set(r.url, r.status);
            }
        }
        this._modelsChanged();
    }

    _renderStatus() {
        const dot = document.getElementById('status-dot');
        const text = document.getElementById('status-text');
        const run = this.runs ? this.runs.current : null;
        if (this.runs) this._renderRunButton();
        const sum = this.connections.summary();
        const set = (cls, htmlText) => { dot.className = `status-dot ${cls}`; text.innerHTML = htmlText; };
        if (run) {
            set('busy', `Running on <b>${escapeHtml(run.where || 'this machine')}</b>`);
            return;
        }
        if (sum.connected.length > 0) {
            const node = sum.connected[0].node;
            const gpu = shortGpuName(node && node.devices && node.devices[0] ? node.devices[0].name : '');
            const more = sum.connected.length > 1 ? ` +${sum.connected.length - 1}` : '';
            set('ok', `<b>${escapeHtml(node ? node.label : hostOf(sum.connected[0].url))}</b>${gpu ? ` · ${escapeHtml(gpu)}` : ''}${more}`);
            return;
        }
        if (sum.status === 'connecting') {
            const r = sum.rows.find((x) => x.status === 'connecting' || x.status === 'reconnecting');
            set('warn', `Connecting to ${escapeHtml(hostOf(r.url))}…`);
            return;
        }
        if (sum.status === 'failed') {
            const r = sum.rows.find((x) => x.status === 'failed');
            set('bad', `${escapeHtml(hostOf(r.url))} not reachable${r.retryInMs ? ' · retrying' : ''}`);
            return;
        }
        const local = this.hub.router.listNodes().find((n) => n.id === 'local');
        const gpu = shortGpuName(local && local.devices && local.devices[0] ? local.devices[0].name : '');
        const hasModels = this.collectInstalledModels().some((m) => m.nodeId === 'local');
        set(hasModels ? 'ok' : '', hasModels
            ? `<b>This machine</b>${gpu ? ` · ${escapeHtml(gpu)}` : ''}`
            : 'No GPU server · <b>Connect</b>');
    }

    toast(msg, opts = {}) {
        return this.toasts.show(msg, opts);
    }
}

function shortGpuName(name) {
    return String(name || '')
        .replace(/\s*\([^)]*\)\s*/g, ' ')
        .replace(/\s+Graphics$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function hostOf(url) {
    const m = /^wss?:\/\/([^/:]+)/.exec(String(url || ''));
    return m ? m[1] : String(url || '');
}

installCommands(OverloomApp, { WORKSPACES });
installLive(OverloomApp);
installItems(OverloomApp);
installStreams(OverloomApp);

window.addEventListener('DOMContentLoaded', () => {
    const app = new OverloomApp();
    app.boot().catch((err) => {
        console.error('[overloom] boot failed:', err);
    });
});

module.exports = { OverloomApp };
