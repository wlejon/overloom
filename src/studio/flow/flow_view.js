// Overloom Studio — Synchronized Hierarchical Flow Lens (Patchbay).
// Displays the exact same live FlowGraph with modality-colored wires, hardware placement badges,
// node dragging, port wiring, and glass-box inspection of .bk GPU shaders / internals.

'use strict';

const { getModalityInfo } = require('../../ir/types.js');

class FlowView {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.graph = null;
        this.blueprints = new Map();
        this.routePlan = {};
        this.selectedNodeId = null;
        this.pendingSource = null; // { nodeId, portName }
        this.dragging = null;

        this.root.innerHTML = `
            <div class="flow-toolbar">
                <div style="display:flex;align-items:center;gap:6px">
                    <select id="flow-add-select" class="template-select" style="width:190px"></select>
                    <button class="btn btn-sm" id="flow-add-btn">+ Add Instrument</button>
                    <button class="btn btn-sm" id="flow-del-btn">Delete Selected</button>
                </div>
                <span style="font-family:var(--mono);font-size:11px;color:var(--ink-muted)" id="flow-hint">
                    Click output port → input port to wire · Double-click node for Glass Box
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

        this.root.querySelector('#flow-add-btn').addEventListener('click', () => {
            const bpId = this.addSelect.value;
            if (bpId && this.callbacks.onAddNode) this.callbacks.onAddNode(bpId);
        });
        this.root.querySelector('#flow-del-btn').addEventListener('click', () => {
            if (this.selectedNodeId && this.callbacks.onDeleteNode) {
                this.callbacks.onDeleteNode(this.selectedNodeId);
            }
        });

        window.addEventListener('mousemove', (e) => this._onMouseMove(e));
        window.addEventListener('mouseup', () => this._onMouseUp());
    }

    setBlueprints(list) {
        this.blueprints.clear();
        this.addSelect.innerHTML = '';
        for (const bp of list) {
            this.blueprints.set(bp.id, bp);
            const opt = document.createElement('option');
            opt.value = bp.id;
            opt.textContent = `${bp.category} — ${bp.title}`;
            this.addSelect.appendChild(opt);
        }
    }

    render(graph, selectedNodeId = null, routePlan = {}) {
        this.graph = graph;
        this.selectedNodeId = selectedNodeId;
        this.routePlan = routePlan || {};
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
            const routeText = route
                ? `${route.nodeId}:dev${route.deviceIndex}${route.warmHit ? ' ★' : ''}`
                : (node.placement && node.placement.mode === 'pin' ? `pin:${node.placement.nodeId}` : 'auto');

            const el = document.createElement('div');
            el.className = 'flow-node' + (node.id === selectedNodeId ? ' selected' : '');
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

            const routeBar = document.createElement('div');
            routeBar.className = 'flow-node-route';
            routeBar.innerHTML = `<span>${escapeHtml(node.blueprint)}</span><span>${escapeHtml(routeText)}</span>`;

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
            el.appendChild(routeBar);
            el.appendChild(ports);
            this.nodesLayer.appendChild(el);
        }

        requestAnimationFrame(() => this.redrawWires());
    }

    _onClickOutputPort(nodeId, portName) {
        this.pendingSource = { nodeId, portName };
        this.hintEl.textContent = `Wiring from ${nodeId}.${portName} — click a compatible input port...`;
        this.render(this.graph, this.selectedNodeId, this.routePlan);
    }

    _onClickInputPort(nodeId, portName) {
        if (!this.pendingSource) return;
        const src = this.pendingSource;
        this.pendingSource = null;
        this.hintEl.textContent = 'Click output port → input port to wire · Double-click node for Glass Box';
        if (this.callbacks.onWire) {
            this.callbacks.onWire(src.nodeId, src.portName, nodeId, portName);
        }
    }

    _onMouseMove(e) {
        if (!this.dragging || !this.graph) return;
        const node = this.graph.getNode(this.dragging.nodeId);
        if (!node) return;
        node.x = Math.max(8, Math.round(this.dragging.origX + (e.clientX - this.dragging.startX)));
        node.y = Math.max(8, Math.round(this.dragging.origY + (e.clientY - this.dragging.startY)));
        const el = this.nodesLayer.querySelector(`.flow-node[data-node-id="${node.id}"]`);
        if (el) {
            el.style.left = `${node.x}px`;
            el.style.top = `${node.y}px`;
        }
        this.redrawWires();
    }

    _onMouseUp() {
        this.dragging = null;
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
            const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);

            const srcNode = this.graph.getNode(edge.fromNode);
            const bp = srcNode ? this.blueprints.get(srcNode.blueprint) : null;
            const pDesc = bp && (bp.outputs || []).find((p) => p.name === edge.fromPort);
            const color = getModalityInfo(pDesc ? pDesc.modality : 'data').color;

            svgHtml += `<path d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="2" stroke-opacity="0.82"/>`;
        }

        this.wiresSvg.innerHTML = svgHtml;
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { FlowView };
