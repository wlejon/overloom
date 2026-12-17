// Overloom Studio — Upgraded Hierarchical Flow Lens (Patchbay).
// Supports infinite pan/zoom, Fit View, click-to-disconnect curved wires, live node execution
// status halos (running/cached/timing), hardware placement badges, and Glass Box inspection.

'use strict';

const { getModalityInfo } = require('../../ir/types.js');

class FlowView {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.graph = null;
        this.blueprints = new Map();
        this.routePlan = {};
        this.nodeStatuses = new Map(); // nodeId -> { state: 'running'|'done'|'cached'|'error', ms }
        this.selectedNodeId = null;
        this.pendingSource = null;
        this.dragging = null;
        this.panning = null;
        this.panX = 16;
        this.panY = 16;
        this.zoom = 1.0;

        this.root.innerHTML = `
            <div class="flow-toolbar">
                <div style="display:flex;align-items:center;gap:6px">
                    <select id="flow-add-select" class="template-select" style="width:205px"></select>
                    <button class="btn btn-sm" id="flow-add-btn">+ Add</button>
                    <button class="btn btn-sm" id="flow-del-btn">Delete</button>
                    <div class="zoom-group">
                        <button class="btn btn-sm" id="flow-zoom-out" title="Zoom Out">−</button>
                        <span id="flow-zoom-label" style="font-family:var(--mono);font-size:11px;color:var(--ink-dim);min-width:38px;text-align:center">100%</span>
                        <button class="btn btn-sm" id="flow-zoom-in" title="Zoom In">+</button>
                        <button class="btn btn-sm" id="flow-fit" title="Fit Flow to View">Fit</button>
                    </div>
                </div>
                <span style="font-size:11.5px;color:var(--ink-muted)" id="flow-hint">
                    Drag the background to pan · Click a wire to unplug it · Double-click a step to edit its shader
                </span>
            </div>
            <div class="flow-canvas-wrap" id="flow-wrap">
                <svg class="flow-wires" id="flow-wires"></svg>
                <div class="flow-nodes-layer" id="flow-nodes"></div>
            </div>
        `;

        this.addSelect = this.root.querySelector('#flow-add-select');
        this.wrapEl = this.root.querySelector('#flow-wrap');
        this.wiresSvg = this.root.querySelector('#flow-wires');
        this.nodesLayer = this.root.querySelector('#flow-nodes');
        this.hintEl = this.root.querySelector('#flow-hint');
        this.zoomLabel = this.root.querySelector('#flow-zoom-label');

        this.root.querySelector('#flow-add-btn').addEventListener('click', () => {
            const bpId = this.addSelect.value;
            if (bpId && this.callbacks.onAddNode) this.callbacks.onAddNode(bpId);
        });
        this.root.querySelector('#flow-del-btn').addEventListener('click', () => {
            if (this.selectedNodeId && this.callbacks.onDeleteNode) {
                this.callbacks.onDeleteNode(this.selectedNodeId);
            }
        });
        this.root.querySelector('#flow-zoom-in').addEventListener('click', () => this.setZoom(this.zoom * 1.15));
        this.root.querySelector('#flow-zoom-out').addEventListener('click', () => this.setZoom(this.zoom / 1.15));
        this.root.querySelector('#flow-fit').addEventListener('click', () => this.fitToView());

        this.wrapEl.addEventListener('mousedown', (e) => {
            if (e.target === this.wrapEl || e.target === this.wiresSvg || e.target === this.nodesLayer) {
                this.panning = { startX: e.clientX, startY: e.clientY, origPanX: this.panX, origPanY: this.panY };
            }
        });
        this.wrapEl.addEventListener('wheel', (e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.09 : 0.92;
            this.setZoom(this.zoom * factor);
        }, { passive: false });

        window.addEventListener('mousemove', (e) => this._onMouseMove(e));
        window.addEventListener('mouseup', () => this._onMouseUp());
    }

    setBlueprints(list) {
        this.blueprints.clear();
        this.addSelect.innerHTML = '';
        // Grouped by category, in the order the categories first appear.
        const groups = new Map();
        for (const bp of list) {
            this.blueprints.set(bp.id, bp);
            const cat = bp.category || 'Other';
            if (!groups.has(cat)) {
                const g = document.createElement('optgroup');
                g.label = cat;
                groups.set(cat, g);
                this.addSelect.appendChild(g);
            }
            const opt = document.createElement('option');
            opt.value = bp.id;
            opt.textContent = bp.title;
            groups.get(cat).appendChild(opt);
        }
        this._pickedFor = null;
    }

    // The step picker starts on the workspace's own kind of step (a music step in a
    // music flow), once per graph; the person's own pick stays after that.
    _pickFor(graph) {
        if (this._pickedFor === graph) return;
        this._pickedFor = graph;
        const primary = graph.stage && graph.nodes.get(graph.stage.primaryNodeId);
        const bp = primary && this.blueprints.get(primary.blueprint);
        if (!bp) return;
        const same = [...this.blueprints.values()].find((b) => b.category === bp.category && b.kind !== 'session') || bp;
        this.addSelect.value = same.id;
    }

    setZoom(z) {
        this.zoom = Math.max(0.45, Math.min(1.8, Number(z) || 1.0));
        this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
        this._applyTransform();
        this.redrawWires();
    }

    fitToView() {
        if (!this.graph || this.graph.nodes.size === 0) return;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const n of this.graph.nodes.values()) {
            if (n.x < minX) minX = n.x;
            if (n.y < minY) minY = n.y;
            if (n.x + 225 > maxX) maxX = n.x + 225;
            if (n.y + 135 > maxY) maxY = n.y + 135;
        }
        const rect = this.wrapEl.getBoundingClientRect();
        const pad = 36;
        const bw = Math.max(100, maxX - minX);
        const bh = Math.max(100, maxY - minY);
        const zx = (rect.width - pad * 2) / bw;
        const zy = (rect.height - pad * 2) / bh;
        this.zoom = Math.max(0.45, Math.min(1.15, Math.min(zx, zy)));
        this.panX = Math.round(pad - minX * this.zoom);
        this.panY = Math.round(pad - minY * this.zoom);
        this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
        this._applyTransform();
        this.redrawWires();
    }

    _applyTransform() {
        this.nodesLayer.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
    }

    setNodeStatus(nodeId, statusObj) {
        this.nodeStatuses.set(nodeId, statusObj);
        const el = this.nodesLayer.querySelector(`.flow-node[data-node-id="${nodeId}"]`);
        if (!el) return;
        el.classList.toggle('running', statusObj.state === 'running');
        el.classList.toggle('cached', statusObj.state === 'cached');
        el.classList.toggle('error', statusObj.state === 'error');
        const badge = el.querySelector('.node-status-tag');
        if (badge) {
            const s = describeStatus(statusObj);
            badge.textContent = s.text;
            badge.style.color = s.color;
        }
    }

    clearStatuses() {
        this.nodeStatuses.clear();
    }

    render(graph, selectedNodeId = null, routePlan = {}) {
        this.graph = graph;
        this.selectedNodeId = selectedNodeId;
        this.routePlan = routePlan || {};
        this._pickFor(graph);
        this._applyTransform();
        this.nodesLayer.innerHTML = '';

        for (const node of graph.nodes.values()) {
            const bp = this.blueprints.get(node.blueprint) || {
                title: node.blueprint,
                modality: 'data',
                inputs: [],
                outputs: [],
            };
            const mod = getModalityInfo(bp.modality);
            const route = this.routePlan[node.id];
            const nameOf = (id) => (this.callbacks.labelForNode ? this.callbacks.labelForNode(id) : id);
            // Where it ran or is pinned: said only when there is something to say.
            const routeText = route
                ? `Ran on ${nameOf(route.nodeId)}${route.warmHit ? ' · warm' : ''}`
                : (node.placement && node.placement.mode === 'pin' ? `Pinned to ${nameOf(node.placement.nodeId)}` : '');
            // What the step holds, so steps of one kind tell apart (four "Corner style"s).
            const wired = new Set(graph.incomingEdges(node.id).map((e) => e.toPort));
            const whatText = stepSummary(node, bp, wired);
            const st = this.nodeStatuses.get(node.id);

            const el = document.createElement('div');
            el.className = 'flow-node'
                + (node.id === selectedNodeId ? ' selected' : '')
                + (st && st.state === 'running' ? ' running' : '')
                + (st && st.state === 'cached' ? ' cached' : '')
                + (st && st.state === 'error' ? ' error' : '');
            el.dataset.nodeId = node.id;
            el.style.left = `${node.x}px`;
            el.style.top = `${node.y}px`;

            const head = document.createElement('div');
            head.className = 'flow-node-head';
            head.innerHTML = `
                <span class="flow-node-title">${escapeHtml(node.title)}</span>
                <span class="badge" style="background:${mod.color}28;color:${mod.color}">${mod.badge}</span>
            `;
            head.addEventListener('mousedown', (e) => {
                e.stopPropagation();
                if (this.callbacks.onSelectNode) this.callbacks.onSelectNode(node.id);
                this.dragging = {
                    nodeId: node.id,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: node.x,
                    origY: node.y,
                };
            });
            head.addEventListener('dblclick', (e) => {
                e.stopPropagation();
                if (this.callbacks.onGlassBox) this.callbacks.onGlassBox(node.id);
            });

            const status = describeStatus(st);
            const routeBar = document.createElement('div');
            routeBar.className = 'flow-node-route';
            routeBar.innerHTML = `<span>${escapeHtml(routeText)}</span><span class="node-status-tag" style="color:${status.color}">${status.text}</span>`;

            const ports = document.createElement('div');
            ports.className = 'flow-ports';

            const inCol = document.createElement('div');
            inCol.className = 'port-col in';
            for (const p of (bp.inputs || [])) {
                const pm = getModalityInfo(p.modality);
                const row = document.createElement('div');
                row.className = 'port-item';
                row.dataset.portDir = 'in';
                row.dataset.nodeId = node.id;
                row.dataset.portName = p.name;
                row.innerHTML = `<span class="port-dot" style="background:${pm.color}"></span><span>${escapeHtml(p.label || p.name)}</span>`;
                row.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this._onClickInputPort(node.id, p.name);
                });
                inCol.appendChild(row);
            }

            const outCol = document.createElement('div');
            outCol.className = 'port-col out';
            for (const p of (bp.outputs || [])) {
                const pm = getModalityInfo(p.modality);
                const isPending = this.pendingSource && this.pendingSource.nodeId === node.id && this.pendingSource.portName === p.name;
                const row = document.createElement('div');
                row.className = 'port-item' + (isPending ? ' pending-wire' : '');
                row.dataset.portDir = 'out';
                row.dataset.nodeId = node.id;
                row.dataset.portName = p.name;
                row.innerHTML = `<span>${escapeHtml(p.label || p.name)}</span><span class="port-dot" style="background:${pm.color}"></span>`;
                row.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this._onClickOutputPort(node.id, p.name);
                });
                outCol.appendChild(row);
            }

            ports.appendChild(inCol);
            ports.appendChild(outCol);
            el.appendChild(head);
            if (whatText) {
                const what = document.createElement('div');
                what.className = 'flow-node-what';
                what.textContent = whatText;
                what.title = whatText;
                el.appendChild(what);
            }
            if (routeText || status.text) el.appendChild(routeBar);
            el.appendChild(ports);
            this.nodesLayer.appendChild(el);
        }

        requestAnimationFrame(() => this.redrawWires());
    }

    _onClickOutputPort(nodeId, portName) {
        this.pendingSource = { nodeId, portName };
        this.hintEl.textContent = `Connecting from ${portName}: click a matching input`;
        this.render(this.graph, this.selectedNodeId, this.routePlan);
    }

    _onClickInputPort(nodeId, portName) {
        if (!this.pendingSource) return;
        const src = this.pendingSource;
        this.pendingSource = null;
        this.hintEl.textContent = 'Drag the background to pan · Click a wire to unplug it · Double-click a step to edit its shader';
        if (this.callbacks.onWire) this.callbacks.onWire(src.nodeId, src.portName, nodeId, portName);
    }

    _onMouseMove(e) {
        if (this.panning) {
            this.panX = Math.round(this.panning.origPanX + (e.clientX - this.panning.startX));
            this.panY = Math.round(this.panning.origPanY + (e.clientY - this.panning.startY));
            this._applyTransform();
            this.redrawWires();
            return;
        }
        if (!this.dragging || !this.graph) return;
        const node = this.graph.getNode(this.dragging.nodeId);
        if (!node) return;
        node.x = Math.round(this.dragging.origX + (e.clientX - this.dragging.startX) / this.zoom);
        node.y = Math.round(this.dragging.origY + (e.clientY - this.dragging.startY) / this.zoom);
        const el = this.nodesLayer.querySelector(`.flow-node[data-node-id="${node.id}"]`);
        if (el) {
            el.style.left = `${node.x}px`;
            el.style.top = `${node.y}px`;
        }
        this.redrawWires();
    }

    _onMouseUp() {
        this.dragging = null;
        this.panning = null;
    }

    redrawWires() {
        if (!this.graph) return;
        const wrapRect = this.wrapEl.getBoundingClientRect();
        let svgHtml = '';

        for (const edge of this.graph.edges.values()) {
            const fromEl = this.nodesLayer.querySelector(
                `.port-item[data-port-dir="out"][data-node-id="${edge.fromNode}"][data-port-name="${edge.fromPort}"] .port-dot`
            );
            const toEl = this.nodesLayer.querySelector(
                `.port-item[data-port-dir="in"][data-node-id="${edge.toNode}"][data-port-name="${edge.toPort}"] .port-dot`
            );
            if (!fromEl || !toEl) continue;

            const fr = fromEl.getBoundingClientRect();
            const tr = toEl.getBoundingClientRect();
            const x1 = fr.left - wrapRect.left + fr.width * 0.5;
            const y1 = fr.top - wrapRect.top + fr.height * 0.5;
            const x2 = tr.left - wrapRect.left + tr.width * 0.5;
            const y2 = tr.top - wrapRect.top + tr.height * 0.5;
            const dx = Math.max(42, Math.abs(x2 - x1) * 0.45);
            const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

            const srcNode = this.graph.getNode(edge.fromNode);
            const bp = srcNode ? this.blueprints.get(srcNode.blueprint) : null;
            const pDesc = bp && (bp.outputs || []).find((p) => p.name === edge.fromPort);
            const color = getModalityInfo(pDesc ? pDesc.modality : 'data').color;

            svgHtml += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-opacity="0.85"/>`;
            svgHtml += `<path class="wire-hit" data-edge-id="${edge.id}" d="${d}" fill="none" stroke="transparent" stroke-width="12" style="pointer-events:stroke;cursor:pointer"/>`;
        }

        this.wiresSvg.innerHTML = svgHtml;
        this.wiresSvg.querySelectorAll('.wire-hit').forEach((p) => {
            p.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.callbacks.onUnwire) this.callbacks.onUnwire(p.dataset.edgeId);
            });
        });
    }
}

/** A step's gist in a line: its first text set (a style, a prompt, a script), else its model. */
// The step's first text setting, unless a wire into the input of that name stands in for it.
function stepSummary(node, bp, wired = new Set()) {
    const params = node.params || {};
    for (const p of bp.params || []) {
        if (p.type !== 'textarea' && p.type !== 'text') continue;
        if (wired.has(p.key)) continue;
        const v = params[p.key];
        if (typeof v === 'string' && v.trim()) return v.trim().replace(/\s+/g, ' ');
    }
    const m = params.model;
    return typeof m === 'string' && m ? m : '';
}

function describeStatus(st) {
    if (!st) return { text: '', color: 'var(--ink-muted)' };
    if (st.state === 'running') return { text: 'running', color: '#f59e0b' };
    if (st.state === 'cached') return { text: 'reused', color: '#38bdf8' };
    if (st.state === 'error') return { text: 'failed', color: '#fb7185' };
    const ms = st.ms || 0;
    return { text: ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`, color: '#34d399' };
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { FlowView };
