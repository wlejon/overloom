// Overloom canvas — the flow itself, and the only view. Nodes sit where they are put;
// drag from an output's dot to an input to wire them (a wire that cannot carry the value
// is refused, and says why); click a wire to take it out; drag the background to move
// around, the wheel to zoom; double-click empty space (or press Space) to add a part
// there. A node is redrawn alone when its values or status change.
//
// callbacks: onWire(fromNode, fromPort, toNode, toPort) -> reason|'' ,
// onUnwire(edgeId), onMove(nodeId, x, y), onSelect(nodeId|null), onAddAt(x, y),
// onDelete(nodeId). `ctx` is node_view.js's.

'use strict';

const { getModalityInfo } = require('../../ir/types.js');
const { nodeView } = require('./node_view.js');

class CanvasView {
    constructor(host, ctx, callbacks) {
        this.host = host;
        this.ctx = ctx;
        this.cb = callbacks;
        this.graph = null;
        this.panX = 40; this.panY = 40; this.zoom = 1;
        this.selected = null;
        this.drag = null;
        host.classList.add('canvas-wrap');
        host.innerHTML = '<svg class="canvas-wires"></svg><div class="canvas-nodes"></div><div class="canvas-hint"></div>';
        this.wires = host.querySelector('.canvas-wires');
        this.layer = host.querySelector('.canvas-nodes');
        this.hint = host.querySelector('.canvas-hint');

        host.addEventListener('mousedown', (e) => {
            if (e.target !== host && e.target !== this.wires && e.target !== this.layer) return;
            this.select(null);
            this.drag = { kind: 'pan', x: e.clientX, y: e.clientY, px: this.panX, py: this.panY };
        });
        host.addEventListener('dblclick', (e) => {
            if (e.target !== host && e.target !== this.wires && e.target !== this.layer) return;
            const p = this.toCanvas(e.clientX, e.clientY);
            this.cb.onAddAt(p.x, p.y);
        });
        host.addEventListener('wheel', (e) => {
            e.preventDefault();
            const before = this.toCanvas(e.clientX, e.clientY);
            this.zoom = Math.max(0.3, Math.min(2, this.zoom * (e.deltaY < 0 ? 1.1 : 0.91)));
            const r = host.getBoundingClientRect();
            this.panX = e.clientX - r.left - before.x * this.zoom;
            this.panY = e.clientY - r.top - before.y * this.zoom;
            this._transform();
        }, { passive: false });
        window.addEventListener('mousemove', (e) => this._move(e));
        window.addEventListener('mouseup', (e) => this._up(e));
    }

    toCanvas(cx, cy) {
        const r = this.host.getBoundingClientRect();
        return { x: Math.round((cx - r.left - this.panX) / this.zoom), y: Math.round((cy - r.top - this.panY) / this.zoom) };
    }

    _transform() {
        this.layer.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
        this.drawWires();
    }

    select(nodeId) {
        this.selected = nodeId;
        for (const n of this.layer.children) n.classList.toggle('selected', n.dataset.nodeId === nodeId);
        if (this.cb.onSelect) this.cb.onSelect(nodeId);
    }

    say(text) {
        this.hint.textContent = text || '';
        this.hint.classList.toggle('shown', Boolean(text));
        clearTimeout(this._hintTimer);
        if (text) this._hintTimer = setTimeout(() => this.say(''), 4000);
    }

    render(graph) {
        this.graph = graph;
        this.layer.innerHTML = '';
        for (const node of graph.nodes.values()) this.layer.appendChild(this._build(node));
        this._transform();
        requestAnimationFrame(() => this.drawWires());
    }

    /** Draw node `nodeId` again (its values, status or settings changed). */
    refresh(nodeId) {
        const node = this.graph && this.graph.getNode(nodeId);
        const old = this.layer.querySelector(`.cnode[data-node-id="${nodeId}"]`);
        if (!node) { if (old) old.remove(); this.drawWires(); return; }
        // Keep the focus where someone is typing.
        const focused = old && old.contains(document.activeElement) ? document.activeElement : null;
        if (focused && (focused.tagName === 'TEXTAREA' || focused.tagName === 'INPUT')) { this.drawWires(); return; }
        const fresh = this._build(node);
        if (old) old.replaceWith(fresh); else this.layer.appendChild(fresh);
        this.drawWires();
    }

    _build(node) {
        const v = nodeView(node, this.ctx);
        v.style.left = `${node.x}px`;
        v.style.top = `${node.y}px`;
        if (node.id === this.selected) v.classList.add('selected');
        v.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            const d = e.target.closest('.pdot.out');
            if (d) {
                const row = d.closest('.cout');
                e.stopPropagation();
                this.drag = { kind: 'wire', fromNode: node.id, fromPort: row.dataset.port, x: e.clientX, y: e.clientY };
                return;
            }
            const head = e.target.closest('.cnode-head');
            this.select(node.id);
            if (!head) return;
            e.stopPropagation();
            this.drag = { kind: 'node', id: node.id, x: e.clientX, y: e.clientY, nx: node.x, ny: node.y, el: v };
        });
        return v;
    }

    _move(e) {
        const d = this.drag;
        if (!d) return;
        if (d.kind === 'pan') {
            this.panX = d.px + (e.clientX - d.x);
            this.panY = d.py + (e.clientY - d.y);
            this._transform();
        } else if (d.kind === 'node') {
            const node = this.graph.getNode(d.id);
            node.x = Math.round(d.nx + (e.clientX - d.x) / this.zoom);
            node.y = Math.round(d.ny + (e.clientY - d.y) / this.zoom);
            d.el.style.left = `${node.x}px`;
            d.el.style.top = `${node.y}px`;
            d.moved = true;
            this.drawWires();
        } else if (d.kind === 'wire') {
            d.cx = e.clientX; d.cy = e.clientY;
            this.drawWires();
        }
    }

    _up(e) {
        const d = this.drag;
        this.drag = null;
        if (!d) return;
        if (d.kind === 'node' && d.moved) this.cb.onMove(d.id, this.graph.getNode(d.id).x, this.graph.getNode(d.id).y);
        if (d.kind === 'wire') {
            const t = document.elementFromPoint ? document.elementFromPoint(e.clientX, e.clientY) : null;
            const row = t && t.closest ? t.closest('.cin') : null;
            if (row && row.dataset.port) {
                const why = this.cb.onWire(d.fromNode, d.fromPort, row.dataset.nodeId, row.dataset.port);
                if (why) this.say(why);
            } else if (row) {
                this.say('That setting takes no wire.');
            }
            this.drawWires();
        }
    }

    _dotAt(nodeId, port, dir) {
        const sel = dir === 'out' ? `.cout[data-node-id="${nodeId}"][data-port="${port}"] .pdot` : `.cin[data-node-id="${nodeId}"][data-port="${port}"] .pdot`;
        const dotEl = this.layer.querySelector(sel);
        if (!dotEl) {
            // A folded input: its wire ends at the node's edge.
            const n = this.layer.querySelector(`.cnode[data-node-id="${nodeId}"]`);
            if (!n) return null;
            const r = n.getBoundingClientRect();
            return { x: dir === 'out' ? r.right : r.left, y: r.top + 14 };
        }
        const r = dotEl.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }

    drawWires() {
        if (!this.graph) return;
        const hr = this.host.getBoundingClientRect();
        const path = (a, b) => {
            const x1 = a.x - hr.left, y1 = a.y - hr.top, x2 = b.x - hr.left, y2 = b.y - hr.top;
            const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
            return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        };
        let html = '';
        for (const edge of this.graph.edges.values()) {
            const a = this._dotAt(edge.fromNode, edge.fromPort, 'out');
            const b = this._dotAt(edge.toNode, edge.toPort, 'in');
            if (!a || !b) continue;
            const src = this.graph.getNode(edge.fromNode);
            const bp = src && this.ctx.blueprint(src.blueprint);
            const port = bp && (bp.outputs || []).find((p) => p.name === edge.fromPort);
            const color = getModalityInfo(port ? port.modality : 'data').color;
            const d = path(a, b);
            html += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.5" stroke-opacity="0.9"/>`;
            html += `<path class="wire-hit" data-edge="${edge.id}" d="${d}" fill="none" stroke="transparent" stroke-width="14"/>`;
        }
        const d = this.drag;
        if (d && d.kind === 'wire' && d.cx !== undefined) {
            const a = this._dotAt(d.fromNode, d.fromPort, 'out');
            if (a) html += `<path d="${path(a, { x: d.cx, y: d.cy })}" fill="none" stroke="#f8fafc" stroke-width="2" stroke-dasharray="5 4"/>`;
        }
        this.wires.innerHTML = html;
        for (const p of this.wires.querySelectorAll('.wire-hit')) {
            p.addEventListener('click', (e) => { e.stopPropagation(); this.cb.onUnwire(p.dataset.edge); });
        }
    }

    /** Pan so every node is in view. */
    fit() {
        if (!this.graph || this.graph.nodes.size === 0) return;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const el of this.layer.children) {
            const n = this.graph.getNode(el.dataset.nodeId);
            if (!n) continue;
            x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
            x1 = Math.max(x1, n.x + el.offsetWidth); y1 = Math.max(y1, n.y + el.offsetHeight);
        }
        const r = this.host.getBoundingClientRect();
        this.zoom = Math.max(0.3, Math.min(1, Math.min((r.width - 80) / (x1 - x0), (r.height - 80) / (y1 - y0))));
        this.panX = 40 - x0 * this.zoom;
        this.panY = 40 - y0 * this.zoom;
        this._transform();
    }
}

module.exports = { CanvasView };
