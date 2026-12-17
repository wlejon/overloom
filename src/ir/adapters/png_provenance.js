// Overloom IR Edge Adapter — PNG provenance read/write and external workflow import.
// Strictly an edge boundary translator: external formats never dictate internal IR.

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
 * Returns { width, height, format: 'overloom'|'external-graph'|'plain', graph, provenance, rawText }.
 */
function readPngProvenance(pathOrBytes) {
    if (typeof bro === 'undefined' || !bro.image || typeof bro.image.readPngInfo !== 'function') {
        throw new Error('bro.image.readPngInfo is unavailable in this realm');
    }
    const info = bro.image.readPngInfo(pathOrBytes);
    const text = info.text || {};

    if (typeof text[OVERLOOM_PNG_KEYWORD] === 'string') {
        const prov = JSON.parse(text[OVERLOOM_PNG_KEYWORD]);
        const graph = prov && prov.graph ? FlowGraph.fromJSON(prov.graph) : null;
        return {
            width: info.width,
            height: info.height,
            format: 'overloom',
            graph,
            provenance: prov,
            rawText: text,
        };
    }

    // Edge translation for external graph PNGs (prompt/workflow JSON chunks).
    if (typeof text.prompt === 'string' || typeof text.workflow === 'string') {
        const imported = translateExternalGraphChunks(text, info.width, info.height);
        return {
            width: info.width,
            height: info.height,
            format: 'external-graph',
            graph: imported.graph,
            provenance: imported.provenance,
            rawText: text,
        };
    }

    return {
        width: info.width,
        height: info.height,
        format: 'plain',
        graph: null,
        provenance: null,
        rawText: text,
    };
}

/**
 * Translates common external prompt/workflow JSON graphs into a clean, collapsed
 * Overloom FlowGraph (Prompt -> Synthesis Instrument -> Grade -> Output).
 */
function translateExternalGraphChunks(text, width = 512, height = 512) {
    let promptObj = null;
    try {
        if (typeof text.prompt === 'string') promptObj = JSON.parse(text.prompt);
    } catch (_) {}

    let positive = '';
    let negative = '';
    let checkpoint = '';
    let seed = 42;
    let steps = 8;
    let cfg = 2.0;
    let sampler = 'lcm';
    let latentW = width || 512;
    let latentH = height || 512;

    if (promptObj && typeof promptObj === 'object') {
        const entries = Object.values(promptObj);
        for (const node of entries) {
            if (!node || typeof node !== 'object') continue;
            const cls = String(node.class_type || '');
            const inp = node.inputs || {};
            if (cls.includes('CheckpointLoader') || cls.includes('UNETLoader')) {
                if (typeof inp.ckpt_name === 'string') checkpoint = inp.ckpt_name;
                else if (typeof inp.unet_name === 'string') checkpoint = inp.unet_name;
            } else if (cls.includes('CLIPTextEncode') && typeof inp.text === 'string') {
                if (!positive) positive = inp.text;
                else if (!negative) negative = inp.text;
            } else if (cls.includes('Sampler')) {
                if (typeof inp.seed === 'number') seed = inp.seed;
                else if (typeof inp.noise_seed === 'number') seed = inp.noise_seed;
                if (typeof inp.steps === 'number') steps = inp.steps;
                if (typeof inp.cfg === 'number') cfg = inp.cfg;
                if (typeof inp.sampler_name === 'string') sampler = inp.sampler_name;
            } else if (cls.includes('EmptyLatent') || cls.includes('EmptySD3Latent')) {
                if (typeof inp.width === 'number') latentW = inp.width;
                if (typeof inp.height === 'number') latentH = inp.height;
            }
        }
    }

    const graph = new FlowGraph({ name: 'Imported External Flow' });
    const promptNode = graph.addNode({
        id: 'prompt_1',
        blueprint: 'text.prompt',
        title: 'Prompt',
        x: 60,
        y: 120,
        params: {
            text: positive || 'Imported prompt',
            negative,
        },
    });
    const synthNode = graph.addNode({
        id: 'synth_1',
        blueprint: 'image.sd15_lcm',
        title: 'Image Synthesis',
        x: 360,
        y: 120,
        params: {
            model: checkpoint || 'lcm-dreamshaper',
            width: latentW,
            height: latentH,
            steps,
            cfg,
            seed,
            sampler,
        },
    });
    const gradeNode = graph.addNode({
        id: 'grade_1',
        blueprint: 'image.gpu_grade',
        title: 'GPU Grade',
        x: 680,
        y: 120,
        params: { exposure: 0.0, contrast: 1.0, saturation: 1.0, gamma: 1.0 },
    });
    graph.addEdge({ fromNode: promptNode.id, fromPort: 'text', toNode: synthNode.id, toPort: 'prompt' });
    graph.addEdge({ fromNode: synthNode.id, fromPort: 'image', toNode: gradeNode.id, toPort: 'image' });
    graph.stage.primaryNodeId = gradeNode.id;

    return {
        graph,
        provenance: {
            importedFrom: 'external-png',
            checkpoint,
            seed,
            steps,
            cfg,
            sampler,
            positive,
            negative,
        },
    };
}

module.exports = {
    OVERLOOM_PNG_KEYWORD,
    encodePngWithProvenance,
    savePngWithProvenance,
    readPngProvenance,
    translateExternalGraphChunks,
};
