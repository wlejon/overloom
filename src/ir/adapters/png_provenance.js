// Overloom IR Edge Adapter — PNG provenance read/write and external workflow import.
// Strictly an edge boundary translator: external formats never dictate internal IR. A
// PNG another tool saved with its workflow (a "prompt" or "workflow" text chunk) is read
// by the workflow importer (workflow_import.js), as a dropped workflow file is.

'use strict';

const { FlowGraph } = require('../graph.js');

const OVERLOOM_PNG_KEYWORD = 'overloom';

/**
 * Encodes an RGBA8 Uint8Array to PNG bytes with embedded Overloom provenance metadata.
 * Optionally includes a compatibility summary in a human-readable 'Comment' chunk.
 */
function encodePngWithProvenance(rgba, width, height, provenance, opts = {}) {
    if (typeof bro === 'undefined' || !bro.image || typeof bro.image.encodePng !== 'function') {
        throw new Error('bro.image.encodePng is unavailable in this realm');
    }
    const text = {};
    if (provenance) {
        text[OVERLOOM_PNG_KEYWORD] = typeof provenance === 'string'
            ? provenance
            : JSON.stringify(provenance);
    }
    if (opts.comment) text.Comment = String(opts.comment);
    if (opts.extraText && typeof opts.extraText === 'object') {
        for (const [k, v] of Object.entries(opts.extraText)) text[k] = String(v);
    }
    return bro.image.encodePng(rgba, width, height, 4, {
        strideBytes: opts.strideBytes || 0,
        text,
    });
}

function savePngWithProvenance(filePath, rgba, width, height, provenance, opts = {}) {
    if (typeof bro === 'undefined' || !bro.image || typeof bro.image.encodePngFile !== 'function') {
        throw new Error('bro.image.encodePngFile is unavailable in this realm');
    }
    const text = {};
    if (provenance) {
        text[OVERLOOM_PNG_KEYWORD] = typeof provenance === 'string'
            ? provenance
            : JSON.stringify(provenance);
    }
    if (opts.comment) text.Comment = String(opts.comment);
    return bro.image.encodePngFile(filePath, rgba, width, height, 4, {
        strideBytes: opts.strideBytes || 0,
        text,
    });
}

/**
 * Inspects a PNG file path or Uint8Array without decoding pixels.
 * Returns { width, height, format: 'overloom'|'external-graph'|'plain', graph, provenance, notes, rawText }.
 * `opts` is handed to the workflow importer for a PNG another tool saved ({ models, blueprints, imageDir }).
 */
function readPngProvenance(pathOrBytes, opts = {}) {
    if (typeof bro === 'undefined' || !bro.image || typeof bro.image.readPngInfo !== 'function') {
        throw new Error('bro.image.readPngInfo is unavailable in this realm');
    }
    const info = bro.image.readPngInfo(pathOrBytes);
    const text = info.text || {};
    const base = { width: info.width, height: info.height, rawText: text };

    if (typeof text[OVERLOOM_PNG_KEYWORD] === 'string') {
        const prov = JSON.parse(text[OVERLOOM_PNG_KEYWORD]);
        const graph = prov && prov.graph ? FlowGraph.fromJSON(prov.graph) : null;
        return Object.assign(base, { format: 'overloom', graph, provenance: prov, notes: [] });
    }

    const parse = (s) => { try { return typeof s === 'string' ? JSON.parse(s) : null; } catch (_) { return null; } };
    const { importWorkflow, isWorkflow } = require('./workflow_import.js');
    const wf = [parse(text.prompt), parse(text.workflow)].find((j) => j && isWorkflow(j));
    if (wf) {
        const imp = importWorkflow(wf, Object.assign({ name: 'Imported picture' }, opts));
        return Object.assign(base, { format: 'external-graph', graph: imp.graph, provenance: summary(imp.graph), notes: imp.notes });
    }
    return Object.assign(base, { format: 'plain', graph: null, provenance: null, notes: [] });
}

/** What made the picture, in brief: the first model step's words and settings. */
function summary(graph) {
    const gen = [...graph.nodes.values()].find((n) => /^model:.*:picture$/.test(n.blueprint));
    const p = gen ? gen.params : {};
    return {
        importedFrom: 'external-png',
        model: gen ? gen.blueprint.split(':').slice(1, -1).join(':') : '',
        positive: p.prompt || '',
        negative: p.negative || '',
        seed: p.seed, steps: p.steps, guidance: p.guidance, size: p.size,
    };
}

module.exports = {
    OVERLOOM_PNG_KEYWORD,
    encodePngWithProvenance,
    savePngWithProvenance,
    readPngProvenance,
};
