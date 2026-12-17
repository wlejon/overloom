// Overloom Studio — exporting what the Stage shows: PNG (with the project embedded),
// WAV, or the 3D model as .ply. Each asks where to save, then offers to show the file.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { savePngWithProvenance } = require('../ir/adapters/png_provenance.js');
const { saveWavFile } = require('../ir/adapters/wav_export.js');
const { writeSplatCloudPly } = require('../ir/splat_cloud.js');

function exportsDir() {
    const base = (typeof bro !== 'undefined' && bro.app && bro.app.dataDir)
        ? path.join(bro.app.dataDir, 'exports')
        : path.join(os.tmpdir(), 'overloom-exports');
    fs.mkdirSync(base, { recursive: true });
    return base;
}

/** A filename from the prompt's first words: "cedar-courtyard-kyoto-0142.png". */
function suggestName(text, ext) {
    const words = String(text || 'overloom').toLowerCase().match(/[a-z0-9]+/g) || ['overloom'];
    const stem = words.slice(0, 5).join('-').slice(0, 48) || 'overloom';
    const d = new Date();
    const stamp = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
    return `${stem}-${stamp}.${ext}`;
}

async function askSavePath(filter, defaultName) {
    const suggested = path.join(exportsDir(), defaultName);
    if (typeof showSaveFileDialogAsync !== 'function') return suggested;
    const chosen = await showSaveFileDialogAsync(filter, suggested);
    if (!chosen) return null;
    const ext = path.extname(defaultName);
    return path.extname(chosen) ? chosen : chosen + ext;
}

function revealable(filePath) {
    return typeof bro !== 'undefined' && bro.app && typeof bro.app.revealPath === 'function'
        ? () => bro.app.revealPath(filePath)
        : null;
}

/**
 * Exports `output` (see outputs.js). `ctx`: { graph, promptText, metrics, routePlan, savePly(path) }.
 * Returns { path } or null when the user cancelled; throws on a failed write.
 */
async function exportOutput(output, ctx) {
    if (!output) return null;
    if (output.kind === 'image') {
        const p = await askSavePath('PNG image|png', suggestName(ctx.promptText, 'png'));
        if (!p) return null;
        const prov = ctx.graph.createProvenance(ctx.graph.stage.primaryNodeId, {
            metrics: ctx.metrics || {},
            routePlan: ctx.routePlan || {},
        });
        savePngWithProvenance(p, output.image.rgba, output.image.width, output.image.height, prov, { comment: 'Generated with Overloom' });
        return { path: p, reveal: revealable(p) };
    }
    if (output.kind === 'audio') {
        if (!output.audio || !output.audio.samples) throw new Error('This take has no audio samples to export');
        const p = await askSavePath('WAV audio|wav', suggestName(output.audio.script || ctx.promptText, 'wav'));
        if (!p) return null;
        const { samples, right } = output.audio;
        if (right) {
            // A kept music clip: stereo, interleaved for the WAV.
            const inter = new Float32Array(samples.length * 2);
            for (let i = 0; i < samples.length; i++) { inter[2 * i] = samples[i]; inter[2 * i + 1] = right[i]; }
            saveWavFile(p, inter, output.audio.sampleRate || 48000, 2);
        } else {
            saveWavFile(p, samples, output.audio.sampleRate || 24000, 1);
        }
        return { path: p, reveal: revealable(p) };
    }
    if (output.kind === 'scene3d') {
        const p = await askSavePath('PLY Gaussian splat|ply', suggestName(ctx.promptText, 'ply'));
        if (!p) return null;
        const wrote = (ctx.savePly && ctx.savePly(p)) ||
            (output.scene && output.scene.cloud && writeSplatCloudPly(p, output.scene.cloud));
        if (!wrote) throw new Error('Could not write the 3D model');
        return { path: p, reveal: revealable(p) };
    }
    return null;
}

module.exports = { exportOutput, exportsDir, suggestName };
