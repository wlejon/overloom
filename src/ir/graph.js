// Overloom IR — Hierarchical reactive FlowGraph, Takes/Branches, and Provenance.

'use strict';

const { canConnectPorts } = require('./types.js');
const { hashObject } = require('./hash.js');

const IR_SCHEMA_VERSION = 1;

function nextId(prefix) {
    const r = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');
    return `${prefix}_${Date.now().toString(36)}_${r}`;
}

function clonePlain(obj) {
    return obj === undefined ? undefined : JSON.parse(JSON.stringify(obj));
}

class FlowGraph {
    constructor(data = {}) {
        this.schemaVersion = IR_SCHEMA_VERSION;
        this.id = data.id || nextId('flow');
        this.name = data.name || 'Untitled Project';
        this.nodes = new Map();
        this.edges = new Map();
        this.takes = Array.isArray(data.takes) ? clonePlain(data.takes) : [];
        this.activeTakeId = data.activeTakeId || null;
        this.promoted = Array.isArray(data.promoted) ? clonePlain(data.promoted) : [];
        this.stage = Object.assign({
            panX: 0,
            panY: 0,
            zoom: 1,
            primaryNodeId: null,
            cards: {},
        }, data.stage ? clonePlain(data.stage) : {});
        this.flowView = Object.assign({
            panX: 0,
            panY: 0,
            zoom: 1,
        }, data.flowView ? clonePlain(data.flowView) : {});

        if (Array.isArray(data.nodes)) {
            for (const n of data.nodes) this.addNode(n);
        }
        if (Array.isArray(data.edges)) {
            for (const e of data.edges) this.addEdge(e);
        }
    }

    addNode(spec) {
        const id = spec.id || nextId('inst');
        const node = {
            id,
            blueprint: spec.blueprint,
            title: spec.title || spec.blueprint,
            x: typeof spec.x === 'number' ? spec.x : 80,
            y: typeof spec.y === 'number' ? spec.y : 80,
            params: clonePlain(spec.params || {}),
            // Per-item settings when the step runs once per item of a list (item key -> params
            // merged over `params`): an item's own seed is how one line is retaken.
            itemParams: clonePlain(spec.itemParams || {}),
            // The seeds each item has had (item key -> [seed]): its takes, to step back to.
            // Not part of the step's key; only the seed in use is.
            itemTakes: clonePlain(spec.itemTakes || {}),
            placement: clonePlain(spec.placement || { mode: 'auto', nodeId: null, deviceIndex: null }),
            disabled: Boolean(spec.disabled),
            // Glass-box hierarchical internals: optional subflow JSON or inline .bk / JS code.
            subflow: spec.subflow ? clonePlain(spec.subflow) : null,
            inlineSource: typeof spec.inlineSource === 'string' ? spec.inlineSource : null,
            inlineLang: spec.inlineLang || null, // 'bk' | 'js' | null
        };
        this.nodes.set(id, node);
        if (!this.stage.primaryNodeId) this.stage.primaryNodeId = id;
        return node;
    }

    removeNode(nodeId) {
        if (!this.nodes.has(nodeId)) return false;
        this.nodes.delete(nodeId);
        for (const [eid, e] of this.edges.entries()) {
            if (e.fromNode === nodeId || e.toNode === nodeId) this.edges.delete(eid);
        }
        delete this.stage.cards[nodeId];
        this.promoted = this.promoted.filter((p) => p.nodeId !== nodeId);
        if (this.stage.primaryNodeId === nodeId) {
            const first = this.nodes.keys().next();
            this.stage.primaryNodeId = first.done ? null : first.value;
        }
        return true;
    }

    getNode(nodeId) {
        return this.nodes.get(nodeId) || null;
    }

    setNodeParam(nodeId, key, value) {
        const node = this.nodes.get(nodeId);
        if (!node) throw new Error(`Unknown node: ${nodeId}`);
        node.params[key] = value;
        return node;
    }

    setNodePlacement(nodeId, placement) {
        const node = this.nodes.get(nodeId);
        if (!node) throw new Error(`Unknown node: ${nodeId}`);
        node.placement = Object.assign({ mode: 'auto', nodeId: null, deviceIndex: null }, placement || {});
        return node;
    }

    addEdge(spec, registry = null) {
        const { fromNode, fromPort, toNode, toPort } = spec;
        if (!this.nodes.has(fromNode) || !this.nodes.has(toNode)) {
            throw new Error(`Edge references missing node: ${fromNode} -> ${toNode}`);
        }
        if (fromNode === toNode && !spec.loop) {
            throw new Error('Self-loop edge requires loop: true');
        }
        if (registry) {
            const srcBp = registry.get(this.nodes.get(fromNode).blueprint);
            const dstBp = registry.get(this.nodes.get(toNode).blueprint);
            if (srcBp && dstBp) {
                const outDesc = (srcBp.outputs || []).find((p) => p.name === fromPort);
                const inDesc = (dstBp.inputs || []).find((p) => p.name === toPort);
                const check = canConnectPorts(outDesc, inDesc);
                if (!check.ok) throw new Error(check.reason);
            }
        }
        // Single-input port semantics unless multi: remove existing edge to (toNode, toPort).
        for (const [eid, existing] of this.edges.entries()) {
            if (existing.toNode === toNode && existing.toPort === toPort && !spec.multi) {
                this.edges.delete(eid);
            }
        }
        const id = spec.id || nextId('edge');
        const edge = {
            id,
            fromNode,
            fromPort,
            toNode,
            toPort,
            loop: Boolean(spec.loop),
        };
        this.edges.set(id, edge);
        return edge;
    }

    removeEdge(edgeId) {
        return this.edges.delete(edgeId);
    }

    incomingEdges(nodeId) {
        const out = [];
        for (const e of this.edges.values()) {
            if (e.toNode === nodeId) out.push(e);
        }
        return out;
    }

    outgoingEdges(nodeId) {
        const out = [];
        for (const e of this.edges.values()) {
            if (e.fromNode === nodeId) out.push(e);
        }
        return out;
    }

    /**
     * Topological order of nodes needed to compute `targetNodeIds` (or all nodes if omitted).
     * Nodes in `stopAtSet` (already supplied externally) are included as leaves without walking their ancestors.
     */
    topoSort(targetNodeIds = null, stopAtSet = null) {
        let subset;
        if (Array.isArray(targetNodeIds) && targetNodeIds.length > 0) {
            subset = new Set();
            const stack = [...targetNodeIds];
            while (stack.length > 0) {
                const id = stack.pop();
                if (subset.has(id) || !this.nodes.has(id)) continue;
                subset.add(id);
                if (stopAtSet && stopAtSet.has(id)) continue;
                for (const e of this.incomingEdges(id)) {
                    if (!e.loop) stack.push(e.fromNode);
                }
            }
        } else {
            subset = new Set(this.nodes.keys());
        }

        const indeg = new Map();
        const adj = new Map();
        for (const id of subset) {
            indeg.set(id, 0);
            adj.set(id, []);
        }
        for (const e of this.edges.values()) {
            if (e.loop) continue;
            if (!subset.has(e.fromNode) || !subset.has(e.toNode)) continue;
            adj.get(e.fromNode).push(e.toNode);
            indeg.set(e.toNode, indeg.get(e.toNode) + 1);
        }

        const queue = [];
        for (const [id, deg] of indeg.entries()) {
            if (deg === 0) queue.push(id);
        }
        queue.sort();

        const order = [];
        while (queue.length > 0) {
            const id = queue.shift();
            order.push(id);
            const nexts = adj.get(id);
            for (let i = 0; i < nexts.length; i++) {
                const nxt = nexts[i];
                const d = indeg.get(nxt) - 1;
                indeg.set(nxt, d);
                if (d === 0) queue.push(nxt);
            }
        }

        if (order.length !== subset.size) {
            throw new Error('Cycle detected in FlowGraph (mark intentional feedback wires with loop: true)');
        }
        return order;
    }

    /**
     * Computes deterministic content-addressed execution keys for every node in topo order.
     * Changing a downstream param leaves upstream node keys untouched (cache hit).
     */
    computeExecutionKeys(blueprintVersions = {}, weightHashes = {}, targetNodeIds = null, stopAtSet = null, preloadedHashes = null) {
        const order = this.topoSort(targetNodeIds, stopAtSet);
        const keys = new Map();
        for (const id of order) {
            if (preloadedHashes && preloadedHashes[id]) {
                keys.set(id, preloadedHashes[id]);
                continue;
            }
            const node = this.nodes.get(id);
            const upstream = {};
            for (const e of this.incomingEdges(id)) {
                if (e.loop) continue;
                upstream[e.toPort] = {
                    key: keys.get(e.fromNode) || e.fromNode,
                    fromPort: e.fromPort,
                };
            }
            const key = hashObject({
                v: IR_SCHEMA_VERSION,
                blueprint: node.blueprint,
                bpVersion: blueprintVersions[node.blueprint] || '1',
                weightHash: weightHashes[id] || weightHashes[node.blueprint] || '',
                params: node.params,
                itemParams: node.itemParams,
                disabled: node.disabled,
                inlineSource: node.inlineSource,
                subflow: node.subflow,
                inputs: upstream,
            });
            keys.set(id, key);
        }
        return keys;
    }

    recordTake(label, meta = {}) {
        const take = {
            id: nextId('take'),
            parentId: this.activeTakeId,
            label: label || `Take ${this.takes.length + 1}`,
            timestamp: Date.now(),
            snapshot: this.toSnapshotJSON(),
            outputsMeta: clonePlain(meta.outputsMeta || {}),
            metrics: clonePlain(meta.metrics || {}),
            previewDataUrl: meta.previewDataUrl || null,
        };
        this.takes.push(take);
        this.activeTakeId = take.id;
        return take;
    }

    restoreTake(takeId) {
        const take = this.takes.find((t) => t.id === takeId);
        if (!take) return false;
        const snap = take.snapshot;
        this.nodes.clear();
        this.edges.clear();
        for (const n of snap.nodes) this.addNode(n);
        for (const e of snap.edges) this.addEdge(e);
        this.promoted = clonePlain(snap.promoted || []);
        this.activeTakeId = take.id;
        return true;
    }

    toSnapshotJSON() {
        return {
            schemaVersion: this.schemaVersion,
            id: this.id,
            name: this.name,
            nodes: Array.from(this.nodes.values()).map(clonePlain),
            edges: Array.from(this.edges.values()).map(clonePlain),
            promoted: clonePlain(this.promoted),
            stage: clonePlain(this.stage),
            flowView: clonePlain(this.flowView),
        };
    }

    toJSON() {
        const snap = this.toSnapshotJSON();
        snap.takes = clonePlain(this.takes);
        snap.activeTakeId = this.activeTakeId;
        return snap;
    }

    static fromJSON(json) {
        const data = typeof json === 'string' ? JSON.parse(json) : json;
        return new FlowGraph(data);
    }

    createProvenance(targetNodeId, runMeta = {}) {
        return {
            app: 'Overloom',
            schemaVersion: IR_SCHEMA_VERSION,
            createdAt: new Date().toISOString(),
            targetNodeId,
            takeId: this.activeTakeId,
            runMeta: clonePlain(runMeta),
            graph: this.toSnapshotJSON(),
        };
    }
}

module.exports = {
    IR_SCHEMA_VERSION,
    FlowGraph,
    nextId,
};
