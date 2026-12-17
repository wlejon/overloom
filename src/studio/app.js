// Overloom Studio — Main Windowed Controller.
// Synchronizes Stage, Flow, Inspector, Takes, Compute Drawer, PNG Provenance drag-and-drop,
// and FabricHub (Node 0 local Worker zero-copy + Remote bro-server peers).

'use strict';

const { FabricHub } = require('../fabric/transport.js');
const { formatBytes } = require('../fabric/hardware.js');
const { createStarterFlow } = require('../models/registry.js');
const { readPngProvenance, savePngWithProvenance } = require('../ir/adapters/png_provenance.js');
const { StageView } = require('./stage/stage_view.js');
const { FlowView } = require('./flow/flow_view.js');
const { ComputeDrawer } = require('./compute/compute_drawer.js');

class OverloomApp {
    constructor() {
        this.hub = new FabricHub({ useWorker: true, workerScript: 'worker.js' });
        this.graph = createStarterFlow('multimodal-studio');
        this.lens = 'stage'; // 'stage' | 'flow' | 'split'
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.glassBoxNodeId = null;
        this.liveAutoRun = true;
        this.runningId = null;
        this.debounceTimer = null;
        this.lastResults = {};
        this.lastRoutePlan = {};
        this.lastMetrics = {};
        this.takeThumbnails = new Map();

        this._mountShell();
        this._bindGlobalDrop();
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
                    </select>
                </div>

                <div class="lens-tabs" id="lens-tabs">
                    <button class="lens-tab active" data-lens="stage">Stage</button>
                    <button class="lens-tab" data-lens="split">Split</button>
                    <button class="lens-tab" data-lens="flow">Flow</button>
                </div>

                <div class="transport-group">
                    <button class="btn btn-primary" id="btn-run">Run</button>
                    <button class="btn" id="btn-fork">Fork Take</button>
                    <button class="btn" id="btn-export">Export PNG</button>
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
            </div>
        `;

        this.lensContainer = root.querySelector('#lens-container');
        this.inspectorTitle = root.querySelector('#inspector-title');
        this.inspectorBody = root.querySelector('#inspector-body');
        this.hwPillText = root.querySelector('#hw-pill-text');
        this.toastEl = root.querySelector('#status-toast');

        this.stageView = new StageView(root.querySelector('#stage-pane'), {
            onSelectTake: (takeId) => this._selectTake(takeId),
        });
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
                    this.toast(`Connected remote compute server`);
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
        root.querySelector('#btn-export').addEventListener('click', () => this._exportPng());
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
            if (evt.type === 'node:progress') {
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
        window.__overloom = this; // Expose clean handle for bro-headless & bro-ctl verification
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
        this.graph = createStarterFlow(name);
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.glassBoxNodeId = null;
        this.takeThumbnails.clear();
        this.flowView.render(this.graph, this.selectedNodeId, {});
        this._renderInspector();
        this.runFlow({ recordTake: true, takeLabel: 'Take 1' });
    }

    async runFlow({ recordTake = false, takeLabel = null, bypassCache = false } = {}) {
        if (this.runningId) {
            await this.hub.cancelRun(this.runningId);
        }
        const runId = `run_${Date.now().toString(36)}`;
        this.runningId = runId;
        this.stageView.setProgress(8, 'RUNNING...');

        try {
            const res = await this.hub.runFlow(this.graph, { runId, bypassCache });
            if (res.cancelled) return res;

            // Dispose previous GPU tensors before replacing results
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

    _forkTake() {
        // Bump seed on any seed-bearing node to branch cleanly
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
        if (!img || !img.rgba) {
            this.toast('Nothing rendered to export yet');
            return;
        }
        const path = require('path');
        const fs = require('fs');
        const outDir = (typeof bro !== 'undefined' && bro.app && bro.app.dataDir)
            ? path.join(bro.app.dataDir, 'exports')
            : '/tmp/overloom-exports';
        fs.mkdirSync(outDir, { recursive: true });
        const outPath = path.join(outDir, `overloom_${Date.now()}.png`);
        const prov = this.graph.createProvenance(this.graph.stage.primaryNodeId, {
            metrics: this.lastMetrics,
            routePlan: this.lastRoutePlan,
        });
        savePngWithProvenance(outPath, img.rgba, img.width, img.height, prov, {
            comment: 'Generated with Overloom',
        });
        this.toast(`Exported PNG + provenance → ${path.basename(outPath)}`);
    }

    _addInstrument(bpId) {
        const bp = this.hub.blueprints.get(bpId);
        if (!bp) return;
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
        this.graph.removeNode(nodeId);
        this.selectedNodeId = this.graph.stage.primaryNodeId;
        this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
        this._renderInspector();
    }

    _wirePorts(fromNode, fromPort, toNode, toPort) {
        try {
            this.graph.addEdge({ fromNode, fromPort, toNode, toPort }, this.hub.blueprints);
            this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
            this._scheduleAutoRun();
        } catch (err) {
            this.toast(err.message);
        }
    }

    _renderInspector() {
        this.inspectorBody.innerHTML = '';

        // In Stage lens (unless inspecting a specific node's Glass Box), show promoted creative controls.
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

        // Placement Pin Control (Hardware Router override)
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
            if (sel.value === 'auto') this.graph.setNodePlacement(node.id, { mode: 'auto' });
            else this.graph.setNodePlacement(node.id, { mode: 'pin', nodeId: sel.value.slice(4), deviceIndex: 0 });
            this.flowView.render(this.graph, this.selectedNodeId, this.lastRoutePlan);
            this._scheduleAutoRun();
        });
        this.inspectorBody.appendChild(placeWrap);

        // Set Primary Stage Output button
        const setPrimBtn = document.createElement('button');
        setPrimBtn.className = 'btn btn-sm';
        setPrimBtn.textContent = this.graph.stage.primaryNodeId === node.id ? '★ Primary Stage Output' : 'Set as Primary Stage Output';
        setPrimBtn.addEventListener('click', () => {
            this.graph.stage.primaryNodeId = node.id;
            this.stageView.presentResults(this.graph, this.lastResults, this.lastMetrics, this.lastRoutePlan);
            this._renderInspector();
        });
        this.inspectorBody.appendChild(setPrimBtn);

        // Node Parameters
        if (bp && Array.isArray(bp.params)) {
            const div = document.createElement('div');
            div.className = 'section-divider';
            this.inspectorBody.appendChild(div);
            for (const pDesc of bp.params) {
                this.inspectorBody.appendChild(this._buildParamControl(node, pDesc, pDesc.label));
            }
        }

        // Glass Box inline .bk shader editor (when available)
        if (node.inlineSource || (bp && bp.defaultInlineSource)) {
            const div = document.createElement('div');
            div.className = 'section-divider control-group';
            div.innerHTML = `
                <div class="control-label"><span>Glass Box · Inline .bk GPU Kernel</span></div>
                <textarea class="code-editor" id="glassbox-code"></textarea>
                <button class="btn btn-sm" id="glassbox-apply">Apply &amp; Recompile .bk</button>
            `;
            const ta = div.querySelector('#glassbox-code');
            ta.value = node.inlineSource || bp.defaultInlineSource;
            div.querySelector('#glassbox-apply').addEventListener('click', () => {
                node.inlineSource = ta.value;
                this.toast('Updated inline .bk kernel');
                this.runFlow({ recordTake: false, bypassCache: true });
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
                node.params[pDesc.key] = sel.value;
                this._scheduleAutoRun();
            });
        } else if (pDesc.type === 'textarea') {
            wrap.innerHTML = `<div class="control-label"><span>${label}</span></div><textarea></textarea>`;
            const ta = wrap.querySelector('textarea');
            ta.value = String(val || '');
            ta.addEventListener('change', () => {
                node.params[pDesc.key] = ta.value;
                this._scheduleAutoRun();
            });
        } else if (pDesc.type === 'boolean') {
            wrap.innerHTML = `<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" ${val ? 'checked' : ''} /><span>${label}</span></label>`;
            const cb = wrap.querySelector('input');
            cb.addEventListener('change', () => {
                node.params[pDesc.key] = cb.checked;
                this._scheduleAutoRun();
            });
        } else if (pDesc.type === 'number') {
            wrap.innerHTML = `<div class="control-label"><span>${label}</span></div><input type="number" min="${pDesc.min ?? ''}" max="${pDesc.max ?? ''}" step="${pDesc.step ?? 1}" value="${val}" />`;
            const inp = wrap.querySelector('input');
            inp.addEventListener('change', () => {
                node.params[pDesc.key] = parseFloat(inp.value);
                this._scheduleAutoRun();
            });
        } else {
            wrap.innerHTML = `<div class="control-label"><span>${label}</span></div><input type="text" value="${String(val || '')}" />`;
            const inp = wrap.querySelector('input');
            inp.addEventListener('change', () => {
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

    _bindGlobalDrop() {
        document.addEventListener('dragover', (e) => e.preventDefault());
        document.addEventListener('drop', async (e) => {
            e.preventDefault();
            const files = e.dataTransfer && e.dataTransfer.files;
            if (!files || files.length === 0) return;
            const file = files[0];
            if (!file.name.toLowerCase().endsWith('.png')) return;
            try {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const info = readPngProvenance(bytes);
                if (info.graph) {
                    this.graph = info.graph;
                    this.selectedNodeId = this.graph.stage.primaryNodeId;
                    this.flowView.render(this.graph, this.selectedNodeId, {});
                    this._renderInspector();
                    this.toast(`Imported ${info.format} flow from ${file.name}`);
                    this.runFlow({ recordTake: true, takeLabel: file.name });
                } else {
                    this.toast(`${file.name} has no embedded flow provenance`);
                }
            } catch (err) {
                this.toast(`PNG import error: ${err.message}`);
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
