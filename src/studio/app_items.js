// Overloom Studio — items on the Stage (installed on OverloomApp like app_live.js): when the
// step feeding what the Stage shows ran once per item of a list (a voice speaking each line
// of a script), its items are listed under the result, each retaken on its own. A retake is
// a new seed for that item alone (node.itemParams[key].seed); the seeds an item has had are
// its takes (node.itemTakes[key]), so stepping back to one is a cache hit, not a new run.

'use strict';

const { isListValue } = require('../ir/types.js');

function textsOf(v) {
    const p = v && v.payload;
    return p && typeof p === 'object' && typeof p.text === 'string' ? p.text : null;
}

/** The per-item list feeding the Stage: { nodeId, port, list } or null. */
function itemListFor(graph, results) {
    const pid = graph.stage.primaryNodeId;
    if (!pid || !results) return null;
    const own = results[pid] || {};
    for (const [port, v] of Object.entries(own)) {
        if (isListValue(v) && /^(audio|image)$/.test(v.payload.of)) return { nodeId: pid, port, list: v };
    }
    for (const e of graph.incomingEdges(pid)) {
        const v = results[e.fromNode] && results[e.fromNode][e.fromPort];
        if (isListValue(v) && /^(audio|image)$/.test(v.payload.of)) return { nodeId: e.fromNode, port: e.fromPort, list: v };
    }
    return null;
}

const items = {
    /** The rows for the items panel from the last run, or null. */
    stageItems() {
        const s = this.session;
        const found = itemListFor(this.graph, s.lastResults);
        if (!found) return null;
        const node = this.graph.getNode(found.nodeId);
        const bp = node && this.hub.blueprints.get(node.blueprint);
        const keys = found.list.payload.keys;
        const same = (l) => isListValue(l) && l.payload.keys.length === keys.length && l.payload.keys.every((k, i) => k === keys[i]);
        // What each item was made from: the text lists under the same keys (a script's speakers and lines).
        const textLists = [];
        for (const portMap of Object.values(s.lastResults)) {
            for (const v of Object.values(portMap || {})) {
                if (same(v) && v.payload.of === 'text') textLists.push(v.payload.items.map(textsOf));
            }
        }
        const meanLen = (l) => l.reduce((n, t) => n + String(t || '').length, 0) / Math.max(1, l.length);
        textLists.sort((a, b) => meanLen(a) - meanLen(b));
        const canRetake = Boolean(bp && (bp.params || []).some((p) => p.key === 'seed'));
        const busy = s.retaking || new Set();
        return {
            nodeId: found.nodeId,
            title: node.title || (bp && bp.title) || 'Items',
            retake: canRetake,
            rows: keys.map((key, i) => {
                const v = found.list.payload.items[i];
                const p = v && v.payload;
                const hist = (node.itemTakes || {})[key] || [];
                const seed = this._itemSeed(node, key);
                const at = hist.indexOf(seed);
                return {
                    key,
                    texts: textLists.map((l) => l[i]).filter((t) => t),
                    audio: p && p.samples ? { samples: p.samples, sampleRate: p.sampleRate || v.sampleRate || 24000 } : null,
                    take: at < 0 ? 0 : at,
                    takes: Math.max(1, hist.length),
                    busy: busy.has(`${found.nodeId}:${key}`),
                };
            }),
        };
    },

    _itemSeed(node, key) {
        const own = (node.itemParams || {})[key];
        return own && own.seed !== undefined ? own.seed : node.params.seed;
    },

    _setItemSeed(node, key, seed) {
        node.itemParams = Object.assign({}, node.itemParams);
        node.itemParams[key] = Object.assign({}, node.itemParams[key], { seed });
    },

    /** Make one item again with a new seed; the others keep theirs. */
    retakeItem(nodeId, key) {
        const node = this.graph.getNode(nodeId);
        if (!node || this.runs.running) return null;
        this._pushUndo();
        node.itemTakes = Object.assign({}, node.itemTakes);
        const hist = (node.itemTakes[key] || [this._itemSeed(node, key)]).slice();
        const seed = Math.floor(Math.random() * 999999);
        hist.push(seed);
        node.itemTakes[key] = hist;
        this._setItemSeed(node, key, seed);
        return this._runItems(`${nodeId}:${key}`);
    },

    /** Step to the item's take before (dir -1) or after (+1). */
    stepItemTake(nodeId, key, dir) {
        const node = this.graph.getNode(nodeId);
        const hist = node && (node.itemTakes || {})[key];
        if (!hist || this.runs.running) return null;
        const at = Math.max(0, hist.indexOf(this._itemSeed(node, key)));
        const to = Math.max(0, Math.min(hist.length - 1, at + dir));
        if (to === at) return null;
        this._pushUndo();
        this._setItemSeed(node, key, hist[to]);
        return this._runItems(null);
    },

    _runItems(busyKey) {
        const s = this.session;
        s.retaking = new Set(busyKey ? [busyKey] : []);
        this._renderItems();
        const run = this.runFlow({ recordTake: false });
        const done = () => { s.retaking = new Set(); this._renderItems(); };
        if (run && typeof run.then === 'function') run.then(done, done);
        else done();
        return run;
    },

    _renderItems() {
        const shown = this.session.shown;
        if (!shown || shown.source !== 'live') { this.stageView.itemsPanel.hide(); return; }
        this.stageView.itemsPanel.show(this.stageItems());
    },
};

function installItems(Cls) {
    for (const [name, fn] of Object.entries(items)) {
        Object.defineProperty(Cls.prototype, name, { value: fn, writable: true, configurable: true });
    }
}

module.exports = { installItems, itemListFor };
