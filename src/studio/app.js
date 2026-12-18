// Overloom Studio — one canvas. A flow is built on it from the models on your machines
// (each enters as its own steps, read from the model) and parts every flow shares; each
// node shows what goes in, what comes out, and how far along it is. Run makes what
// changed; a flow with live parts streams until stopped. Anything a node makes can be
// kept; kept things wait on the shelf below to be saved.

'use strict';

const path = require('path');
const { FabricHub } = require('../fabric/transport.js');
const { FlowGraph } = require('../ir/graph.js');
const { canConnectPorts } = require('../ir/types.js');
const { saveProjectFile, loadProjectFile } = require('../ir/project_io.js');
const { CanvasView } = require('./canvas/canvas_view.js');
const { AddMenu } = require('./canvas/add_menu.js');
const { buildSurface } = require('./canvas/surfaces.js');
const { valueView } = require('./canvas/value_view.js');
const { ComputeDrawer } = require('./compute/compute_drawer.js');
const { AddModelDialog } = require('./compute/add_model.js');
const { ConnectionManager } = require('./connections.js');
const { RunController } = require('./run_controller.js');
const { Toasts } = require('./toasts.js');
const { installStreams } = require('./app_streams.js');
const { installKeep } = require('./app_keep.js');
const { escapeHtml } = require('./ui_util.js');

const UNDO_LIMIT = 80;
const COALESCE_MS = 1500;

class OverloomApp {
    constructor() {
        this.hub = new FabricHub({ useWorker: true, workerScript: 'worker.js' });
        this.connections = new ConnectionManager(this.hub);
        this.graph = new FlowGraph({ name: 'Untitled flow' });
        this.results = {};        // nodeId -> { port: value } (the last run, or live)
        this.status = new Map();  // nodeId -> { state, done, total, label, ms, error }
        this.folds = new Set();
        this.kept = [];
        this.undoStack = [];
        this.redoStack = [];
        this.lastEdit = { key: null, at: 0 };
        this.projectPath = null;
        this._mountShell();
        this.runs = new RunController(this.hub, this._runHost());
        this.connections.onChange(() => this._modelsChanged());
        this.hub.onEvent((evt) => this._onHubEvent(evt));
        this._bindKeys();
        this._bindDrop();
    }

    // ── Shell ────────────────────────────────────────────────────────────────
    _mountShell() {
        const root = document.getElementById('app');
        root.innerHTML = `
            <header class="topbar">
                <div class="brand"><span class="brand-glyph"></span><input id="flow-name" class="flow-name" spellcheck="false"></div>
                <div class="topbar-mid">
                    <button class="btn btn-primary" id="btn-run" title="Run (Ctrl+Enter)">Run</button>
                    <button class="btn" id="btn-add" title="Add a part (Space)">+ Add</button>
                    <button class="btn btn-ghost" id="btn-fit" title="Show the whole flow">Fit</button>
                </div>
                <div class="topbar-right">
                    <button class="btn btn-ghost" id="btn-open">Open</button>
                    <button class="btn btn-ghost" id="btn-save" title="Save (Ctrl+S)">Save</button>
                    <button class="status-pill" id="status-pill"><span class="status-dot" id="status-dot"></span><span id="status-text">Starting…</span></button>
                </div>
            </header>
            <main class="main">
                <div id="canvas"></div>
                <div id="empty-hint" class="empty-hint">
                    <div class="empty-title">An empty flow</div>
                    <div>Double-click anywhere, or press <kbd>Space</kbd>, to add a model or a part.</div>
                </div>
                <div id="shelf" class="shelf"></div>
            </main>
            <div class="drawer-backdrop" id="drawer-backdrop"></div>
            <div class="modal-backdrop" id="add-model-backdrop"></div>
            <div id="toasts"></div>
        `;
        const q = (s) => root.querySelector(s);
        this.runBtn = q('#btn-run');
        this.nameInput = q('#flow-name');
        this.toasts = new Toasts(q('#toasts'));
        this.shelfEl = q('#shelf');
        this.emptyHint = q('#empty-hint');
        const host = q('#canvas');
        this.canvas = new CanvasView(host, this._nodeCtx(), {
            onWire: (fn, fp, tn, tp) => this.wire(fn, fp, tn, tp),
            onUnwire: (id) => this.unwire(id),
            onMove: () => {},
            onSelect: (id) => { this.selected = id; },
            onAddAt: (x, y) => this.openAdd({ x, y }),
        });
        this.addMenu = new AddMenu(host, (bpId, at) => this.addPart(bpId, at));
        this.computeDrawer = new ComputeDrawer(q('#drawer-backdrop'), {
            onRefresh: async () => { await this.hub.refreshTopology(); this._modelsChanged(); },
            onAddModel: (opts) => this.addModelDialog.open(opts || {}),
            // A model's step, picked in the drawer: onto the canvas, where the view is.
            onAddStep: (bpId) => {
                this.computeDrawer.close();
                const r = this.canvas.host.getBoundingClientRect();
                this.addPart(bpId, this.canvas.toCanvas(r.left + r.width / 2 - 150, r.top + r.height / 3));
            },
            onUnlinkModel: async (nodeId, p) => { try { await this.hub.unlinkModel(nodeId, p); this._modelsChanged(); } catch (e) { this.toast(e.message, { kind: 'bad' }); } },
        });
        this.addModelDialog = new AddModelDialog(q('#add-model-backdrop'), { hub: this.hub, onChanged: () => this._modelsChanged() });

        this.runBtn.addEventListener('click', () => this.runFlow());
        q('#btn-add').addEventListener('click', () => this.openAdd(null));
        q('#btn-fit').addEventListener('click', () => this.canvas.fit());
        q('#btn-save').addEventListener('click', () => this.saveProject());
        q('#btn-open').addEventListener('click', () => this.openProject());
        q('#status-pill').addEventListener('click', () => { this.computeDrawer.render(this.hub, this.connections); this.computeDrawer.open(); });
        this.nameInput.addEventListener('input', () => { this.graph.name = this.nameInput.value; });
        this.nameInput.addEventListener('keydown', (e) => e.stopPropagation());
    }

    async boot() {
        await this.hub.init();
        this.render();
        this._renderStatus();
        window.__overloom = this;
        this.connections.connectSaved();
    }

    blueprint(id) { return this.hub.blueprints.get(id) || null; }

    // What a node needs from the app (canvas/node_view.js).
    _nodeCtx() {
        return {
            blueprint: (id) => this.blueprint(id),
            wiredInto: (node, port) => this.wiredInto(node, port),
            edit: (node, key, value, opts) => this.edit(node, key, value, opts),
            output: (id) => this.results[id] || null,
            status: (id) => this.status.get(id) || null,
            action: (node, key) => this.nodeAction(node, key),
            keep: (node, port, value) => this.keep(node, port, value),
            ranPerItem: (node) => { const bp = this.blueprint(node.blueprint); return Boolean(bp) && !(bp.outputs || []).some((o) => o.modality === 'list' || o.list); },
            retake: (node, key) => this.retake(node, key),
            takeOf: (node, key) => this.takeOf(node, key),
            folds: this.folds,
            refold: (id) => this.canvas.refresh(id),
            widget: (node, p, host) => buildSurface(node, p, host, {
                edit: (n, k, v, o) => this.edit(n, k, v, o),
                action: (n, k) => this.nodeAction(n, k),
                wiredInto: (n, port) => this.wiredInto(n, port),
                nodeOutput: (n, port) => this.upstreamValue(n, port),
                seek: (s) => this.seekStreams(s),
            }),
        };
    }

    /** 'Step · Output' wired into `port` of `node`, or null. */
    wiredInto(node, port) {
        const e = this.graph.incomingEdges(node.id).find((x) => x.toPort === port);
        if (!e) return null;
        const src = this.graph.getNode(e.fromNode);
        const bp = src && this.blueprint(src.blueprint);
        const out = bp && (bp.outputs || []).find((p) => p.name === e.fromPort);
        const name = bp && bp.model ? bp.model.name : (src ? src.title : '?');
        return `${name} · ${out ? out.label : e.fromPort}`;
    }

    render() {
        this.nameInput.value = this.graph.name || '';
        this.canvas.render(this.graph);
        this.emptyHint.style.display = this.graph.nodes.size ? 'none' : '';
        this.renderShelf();
    }

    // ── Editing ──────────────────────────────────────────────────────────────
    _pushUndo(coalesceKey = null) {
        const now = Date.now();
        if (coalesceKey && this.lastEdit.key === coalesceKey && now - this.lastEdit.at < COALESCE_MS) { this.lastEdit.at = now; return; }
        this.lastEdit = { key: coalesceKey, at: now };
        this.undoStack.push(this.graph.toJSON());
        if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
        this.redoStack.length = 0;
    }

    _restore(json) {
        this.graph = FlowGraph.fromJSON(json);
        for (const id of Object.keys(this.results)) if (!this.graph.getNode(id)) delete this.results[id];
        this._restartStreams();
        this.render();
    }

    undo() { if (!this.undoStack.length) return; this.redoStack.push(this.graph.toJSON()); this._restore(this.undoStack.pop()); }
    redo() { if (!this.redoStack.length) return; this.undoStack.push(this.graph.toJSON()); this._restore(this.redoStack.pop()); }

    // A step that ran once per item: item `key` made again alone, its seed moved on (the
    // other items keep theirs and stay cached). Undo goes back to the take before.
    _seedBase(node) {
        const bp = this.blueprint(node.blueprint);
        const p = bp && (bp.params || []).find((x) => x.key === 'seed');
        return Number(node.params.seed ?? (p && p.default) ?? 0) || 0;
    }

    takeOf(node, key) {
        const own = node.itemParams && node.itemParams[key];
        if (!own || own.seed === undefined) return 0;
        return Math.max(0, Math.round((Number(own.seed) - this._seedBase(node)) / 1009));
    }

    retake(node, key) {
        this._pushUndo();
        const live = this.graph.getNode(node.id);
        live.itemParams = live.itemParams || {};
        const take = this.takeOf(live, key) + 1;
        live.itemParams[key] = Object.assign({}, live.itemParams[key], { seed: (this._seedBase(live) + take * 1009) % 2147483647 });
        this.canvas.refresh(live.id);
        return this.runFlow();
    }

    openAdd(at) {
        const list = [...this.hub.blueprints.values()].filter((bp) => bp.kind !== 'session');
        let where = at;
        if (!where) {
            const r = this.canvas.host.getBoundingClientRect();
            where = this.canvas.toCanvas(r.left + r.width / 2 - 140, r.top + r.height / 3);
        }
        const r = this.canvas.host.getBoundingClientRect();
        this.addMenu.show(list, where, at ? { x: r.left + this.canvas.panX + at.x * this.canvas.zoom, y: r.top + this.canvas.panY + at.y * this.canvas.zoom } : null);
    }

    addPart(bpId, at) {
        const bp = this.blueprint(bpId);
        if (!bp) return null;
        this._pushUndo();
        const params = {};
        for (const p of bp.params || []) if (p.default !== undefined) params[p.key] = p.default;
        const node = this.graph.addNode({
            blueprint: bp.id, title: bp.model ? bp.title : bp.title, params,
            x: at ? at.x : 120, y: at ? at.y : 120,
            inlineLang: bp.defaultInlineLang || null, inlineSource: bp.defaultInlineSource || null,
        });
        this.emptyHint.style.display = 'none';
        this.canvas.refresh(node.id);
        this.canvas.select(node.id);
        this._restartStreams();
        return node;
    }

    deletePart(nodeId) {
        if (!this.graph.getNode(nodeId)) return;
        this._pushUndo();
        const touched = this.graph.outgoingEdges(nodeId).map((e) => e.toNode);
        this.graph.removeNode(nodeId);
        delete this.results[nodeId];
        this.canvas.refresh(nodeId);
        for (const id of touched) this.canvas.refresh(id);
        this.emptyHint.style.display = this.graph.nodes.size ? 'none' : '';
        this._restartStreams();
    }

    /** Wire an output into an input; returns why not, or ''. */
    wire(fromNode, fromPort, toNode, toPort) {
        if (fromNode === toNode) return 'A step cannot feed itself.';
        const a = this.blueprint(this.graph.getNode(fromNode).blueprint);
        const b = this.blueprint(this.graph.getNode(toNode).blueprint);
        const out = a && (a.outputs || []).find((p) => p.name === fromPort);
        const inp = b && (b.inputs || []).find((p) => p.name === toPort);
        const ok = canConnectPorts(out, inp);
        if (!ok.ok) return `${out ? out.label : fromPort} cannot go into ${inp ? inp.label : toPort}: ${ok.reason.replace(/^Modality mismatch: /, '')}.`;
        this._pushUndo();
        try {
            this.graph.addEdge({ fromNode, fromPort, toNode, toPort });
        } catch (e) { return e.message; }
        this.canvas.refresh(toNode);
        this._restartStreams();
        return '';
    }

    unwire(edgeId) {
        const e = this.graph.edges.get(edgeId);
        if (!e) return;
        this._pushUndo();
        this.graph.removeEdge(edgeId);
        this.canvas.refresh(e.toNode);
        this._restartStreams();
        this.toast('Wire taken out', { action: { label: 'Undo', run: () => this.undo() } });
    }

    edit(node, key, value, { coalesce = false } = {}) {
        this._pushUndo(coalesce ? `${node.id}.${key}` : null);
        node.params[key] = value;
        const st = this.status.get(node.id);
        if (st && st.state !== 'running') this.status.set(node.id, Object.assign({}, st, { state: 'changed' }));
        this._streamEdited(node);
        // A setting another one waits on (a choice that shows more) redraws the node.
        const bp = this.blueprint(node.blueprint);
        if (bp && (bp.params || []).some((p) => p.after === key)) this.canvas.refresh(node.id);
    }

    // ── Runs ─────────────────────────────────────────────────────────────────
    runFlow({ bypassCache = false } = {}) {
        if (this.isStreamFlow()) return this.toggleStreams();
        if (this.runs.running) return this.runs.cancel();
        if (!this.graph.nodes.size) { this.toast('Add a part first: double-click the canvas.'); return null; }
        return this.runs.run(this.graph, { bypassCache });
    }

    _runHost() {
        return {
            labelFor: (id) => this.labelFor(id),
            toast: (m) => this.toast(m),
            onBegin: () => { this.runBtn.textContent = 'Cancel'; this.runBtn.classList.add('running'); this._renderStatus(); },
            onStart: () => {},
            onUpdate: () => {},
            onPreview: () => {},
            onEnd: () => { this.runBtn.textContent = 'Run'; this.runBtn.classList.remove('running'); this._renderStatus(); },
            onCancelled: () => this.toast('Stopped'),
            onError: (err, run, nodeId) => {
                const msg = err && err.message ? err.message : String(err);
                if (nodeId) { this.status.set(nodeId, { state: 'error', error: msg }); this.canvas.refresh(nodeId); } else this.toast(msg, { kind: 'bad' });
            },
            onDone: (res) => {
                for (const [id, ports] of Object.entries(res.results || {})) this.results[id] = ports;
                for (const id of Object.keys(res.results || {})) this.canvas.refresh(id);
            },
        };
    }

    _onHubEvent(evt) {
        if (!evt || !evt.nodeId || !this.graph.getNode(evt.nodeId)) {
            if (evt && evt.type === 'model:progress') this.addModelDialog.onProgress(evt);
            return;
        }
        const id = evt.nodeId;
        if (evt.type === 'node:start') this.status.set(id, { state: 'running', label: 'starting' });
        else if (evt.type === 'node:progress') {
            const st = this.status.get(id) || { state: 'running' };
            this.status.set(id, Object.assign({}, st, { state: 'running', done: evt.step, total: evt.totalSteps, label: String(evt.detail || '').replace(/\.{2,}$/, '') }));
        } else if (evt.type === 'node:preview' && evt.preview && evt.preview.rgba) {
            const bp = this.blueprint(this.graph.getNode(id).blueprint);
            const port = bp && (bp.outputs || []).find((p) => p.modality === 'image');
            if (port) this.results[id] = Object.assign({}, this.results[id], { [port.name]: { modality: 'image', width: evt.preview.width, height: evt.preview.height, payload: evt.preview } });
        } else if (evt.type === 'node:done') this.status.set(id, { state: evt.cached ? 'cached' : 'done', ms: evt.elapsedMs || 0 });
        else return;
        this._refreshSoon(id);
    }

    // Progress comes many times a second: a node is redrawn at most ~8 times a second.
    _refreshSoon(id) {
        this._dirty = this._dirty || new Set();
        this._dirty.add(id);
        if (this._dirtyTimer) return;
        this._dirtyTimer = setTimeout(() => {
            this._dirtyTimer = null;
            const ids = [...this._dirty];
            this._dirty.clear();
            for (const n of ids) this.canvas.refresh(n);
        }, 120);
    }

    // ── Machines & models ────────────────────────────────────────────────────
    labelFor(nodeId) {
        if (!nodeId || nodeId === 'local') return 'This machine';
        const n = this.hub.router.listNodes().find((x) => x.id === nodeId);
        return n ? n.label : 'a server';
    }

    _modelsChanged() {
        if (this.computeDrawer.isOpen()) this.computeDrawer.render(this.hub, this.connections);
        this._renderStatus();
        this.render();
    }

    _renderStatus() {
        const dot = document.getElementById('status-dot');
        const text = document.getElementById('status-text');
        const local = this.hub.router.listNodes().find((n) => n.id === 'local');
        const gpu = local && local.devices && local.devices[0] ? local.devices[0].name : '';
        const models = new Set([...this.hub.blueprints.values()].filter((b) => b.model).map((b) => b.model.id)).size;
        const sum = this.connections.summary();
        const servers = sum.connected.length ? ` · ${sum.connected.length} server${sum.connected.length > 1 ? 's' : ''}` : '';
        dot.className = `status-dot ${this.runs && this.runs.running ? 'busy' : 'ok'}`;
        text.innerHTML = `<b>${models} model${models === 1 ? '' : 's'}</b> · ${escapeHtml(gpu.replace(/\s*\([^)]*\)/g, '') || 'this machine')}${servers}`;
    }

    // ── Projects ─────────────────────────────────────────────────────────────
    saveProject(filePath = null) {
        try {
            const saved = saveProjectFile(this.graph, filePath || this.projectPath);
            this.projectPath = saved;
            this.toast(`Saved ${path.basename(saved)}`, { kind: 'ok' });
            return saved;
        } catch (e) { this.toast(`Save failed: ${e.message}`, { kind: 'bad' }); return null; }
    }

    async openProject(filePath = null) {
        let p = filePath;
        if (!p && typeof showOpenFileDialogAsync === 'function') p = await showOpenFileDialogAsync('Overloom flow|json');
        if (!p) return;
        try {
            if (this.isStreaming()) await this.stopStreams();
            const loaded = loadProjectFile(p);
            this._pushUndo();
            this.graph = loaded.graph;
            this.results = {};
            this.status.clear();
            this.projectPath = p;
            this.render();
            this.canvas.fit();
        } catch (e) { this.toast(`Could not open it: ${e.message}`, { kind: 'bad' }); }
    }

    /** A ComfyUI workflow, translated into model steps and parts (ir/adapters/workflow_import.js). */
    importWorkflowFile(json, name, imageDir = '') {
        const { importWorkflow } = require('../ir/adapters/workflow_import.js');
        const models = [];
        for (const n of this.hub.router.listNodes()) for (const m of (this.hub.catalogs.get(n.id) || [])) if (m && m.installed) models.push({ id: m.id, family: m.family });
        const r = importWorkflow(json, { models, imageDir, name: name.replace(/\.json$/i, ''), blueprints: this.hub.blueprints });
        this._pushUndo();
        this.graph = r.graph;
        this.results = {};
        this.status.clear();
        this.render();
        this.canvas.fit();
        this.lastImport = r;
        const gaps = r.unsupported.length ? ` Not here yet: ${r.unsupported.join(', ')}.` : '';
        this.toast(`Imported ${name} as ${r.counts.steps} steps.${gaps}`, { kind: r.unsupported.length ? 'bad' : 'ok' });
        return r;
    }

    /**
     * A PNG dropped on the canvas: one Overloom saved opens the flow that made it; one
     * ComfyUI saved becomes that workflow on the models here; any other picture enters as
     * a Picture File part.
     */
    openPicture(file, at = null) {
        const { readPngProvenance } = require('../ir/adapters/png_provenance.js');
        let r;
        try {
            const models = [];
            for (const n of this.hub.router.listNodes()) for (const m of (this.hub.catalogs.get(n.id) || [])) if (m && m.installed) models.push({ id: m.id, family: m.family });
            r = readPngProvenance(file, { models, blueprints: this.hub.blueprints, imageDir: path.dirname(file) });
        } catch (err) { this.toast(err.message, { kind: 'bad' }); return null; }
        if (r.graph) {
            this._pushUndo();
            this.graph = r.graph;
            this.results = {};
            this.status.clear();
            this.render();
            this.canvas.fit();
            const said = r.format === 'overloom' ? 'Opened the flow that made' : 'Imported the ComfyUI workflow in';
            const gaps = r.notes && r.notes.length ? ` ${r.notes.join(' ')}` : '';
            this.toast(`${said} ${path.basename(file)}.${gaps}`, { kind: 'ok' });
            return r;
        }
        const box = this.canvas.host.getBoundingClientRect();
        const node = this.addPart('image.load_file', at || this.canvas.toCanvas(box.left + box.width / 2 - 140, box.top + box.height / 3));
        if (node) this.edit(node, 'path', file);
        return r;
    }

    _bindDrop() {
        document.addEventListener('drop', (e) => {
            const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            const p = f && (f.path || f.name);
            if (p && /\.png$/i.test(p)) { e.preventDefault(); this.openPicture(p); return; }
            if (!p || !/\.json$/i.test(p)) return;
            e.preventDefault();
            try {
                const json = JSON.parse(require('fs').readFileSync(p, 'utf8'));
                if (json && (json.nodes || json.graph) && !json.schemaVersion && !(json.graph && json.graph.schemaVersion)) this.importWorkflowFile(json, path.basename(p), path.dirname(p));
                else this.openProject(p);
            } catch (err) { this.toast(err.message, { kind: 'bad' }); }
        });
    }

    _bindKeys() {
        document.addEventListener('keydown', (e) => {
            const typing = e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT');
            const mod = e.ctrlKey || e.metaKey;
            if (mod && e.key === 'Enter') { e.preventDefault(); this.runFlow(); return; }
            if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); this.saveProject(); return; }
            if (typing) return;
            if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); return; }
            if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); this.redo(); return; }
            if (e.key === ' ' && !this.addMenu.open) { e.preventDefault(); this.openAdd(null); return; }
            if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) { e.preventDefault(); this.deletePart(this.selected); return; }
            if (e.key === 'Escape') { if (this.addMenu.open) this.addMenu.close(); else if (this.runs.running) this.runs.cancel(); }
        });
    }

    toast(msg, opts = {}) { return this.toasts.show(msg, opts); }
}

installStreams(OverloomApp);
installKeep(OverloomApp);

window.addEventListener('DOMContentLoaded', () => {
    const app = new OverloomApp();
    app.boot().catch((err) => console.error('[overloom] boot failed:', err));
});

module.exports = { OverloomApp, valueView };
