// Overloom Comprehensive Interactive & Visual UI Verification.
// Exercises modern SOTA Image Creation (Sana / Qwen-Image 2.1), Mask Brush, Compare Wipe,
// Branch & Cull Sweep Grid, Flow Patchbay + Glass Box (.bk GPU kernel), Voice & Speech (Qwen3-TTS),
// Command Palette, Undo/Redo, Save Project, and Compute Drawer — capturing screenshots of every state.
// Run: bro-headless --grant declared . tests/test_ui_visual.js

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const outDir = (typeof process !== 'undefined' && process.env && process.env.OVERLOOM_SCREENSHOT_DIR)
    ? process.env.OVERLOOM_SCREENSHOT_DIR
    : path.join(os.tmpdir(), 'overloom-ui-screenshots');
fs.mkdirSync(outDir, { recursive: true });

// 1. Wait for clean boot into Create Image workspace
assert(waitUntil(() => {
    return window.__overloom &&
           window.__overloom.graph &&
           window.__overloom.hub &&
           window.__overloom.hub.blueprints.size > 0;
}, 15000), 'Overloom Studio booted cleanly');

const app = window.__overloom;

// Verify modern model catalog excludes ancient SD 1.5 from primary dropdown
const imgModels = app._collectInstalledModels('image');
assert(!imgModels.some((m) => m.id === 'lcm-dreamshaper'), 'SD 1.5 legacy must not appear in primary image model dropdown');
console.log(`[ok] Booted Create Image with ${imgModels.length} modern image models: ${imgModels.map((m) => m.id).join(', ')}`);

// Use fast modern Sana 600M for crisp real photo generation on Stage
if (imgModels.some((m) => m.id === 'sana-600m')) {
    app.graph.setNodeParam('gen_1', 'model', 'sana-600m');
    app.graph.setNodeParam('gen_1', 'resolution', '512x512');
    app.graph.setNodeParam('gen_1', 'steps', 10);
    app.graph.setNodeParam('gen_1', 'guidance', 4.5);
    app.graph.setNodeParam('gen_1', 'seed', 42);
    app._renderInspector();
    app.runFlow({ recordTake: true });
    assert(waitUntil(() => {
        return app.runningId === null &&
               app.graph.takes.length >= 1 &&
               app.lastResults &&
               app.lastResults.grade_1;
    }, 90000), 'Create Image (Sana 600M) generated Take 1');
} else {
    // Fallback for hosts without local weights: run multimodal-studio
    app.loadTemplate('multimodal-studio');
    app.runFlow({ recordTake: true });
    assert(waitUntil(() => app.runningId === null && app.lastResults && app.lastResults.grade_1, 15000),
        'Fallback studio flow rendered');
}

flush();
sleep(80);
flush();
screenshot(`${outDir}/01_stage.png`);
console.log('[ok] Captured 01_stage.png');

// 2. Mask Brush direct painting on Stage + screenshot
app.stageView.toggleMaskMode(true);
app.stageView.paintMaskStroke(0.50, 0.45, 9, false);
app.stageView.paintMaskStroke(0.56, 0.50, 7, false);
app.stageView.paintMaskStroke(0.42, 0.52, 6, false);
flush();
sleep(80);
flush();
screenshot(`${outDir}/02_stage_mask_brush.png`);
app.stageView.toggleMaskMode(false);

// Verify Undo / Redo on graph edit (adding a node cleanly)
const prevNodes = app.graph.nodes.size;
app._addInstrument('image.upscale_sharp');
assert(app.graph.nodes.size === prevNodes + 1, 'Added Upscale instrument');
assert(app.undo() === true && app.graph.nodes.size === prevNodes, 'Undo removed Upscale instrument');
assert(app.redo() === true && app.graph.nodes.size === prevNodes + 1, 'Redo restored Upscale instrument');
assert(app.undo() === true && app.graph.nodes.size === prevNodes, 'Undo returned to clean graph');

// 3. Before / After Compare Wipe (tweak exposure to make diff visible)
app.graph.setNodeParam('grade_1', 'exposure', 0.35);
app.graph.setNodeParam('grade_1', 'contrast', 1.18);
app.runFlow({ recordTake: true });
assert(waitUntil(() => app.runningId === null && app.graph.takes.length >= 2, 15000), 'Re-graded Take 2 cleanly (cached gen_1)');
app.stageView.toggleCompareMode(true);
app.stageView.setCompareSplit(0.48);
flush();
sleep(80);
flush();
screenshot(`${outDir}/03_stage_compare_wipe.png`);
app.stageView.toggleCompareMode(false);

// 4. Branch & Cull Sweep Explorer Modal (Exposure sweep uses cached gen_1 -> instant!)
app.sweepModal.open();
app.sweepModal.modeSel.value = 'exposure';
app.sweepModal._triggerSweep();
assert(waitUntil(() => !app.sweepModal.running && app.sweepModal.lastSweep && app.sweepModal.lastSweep.candidates.length === 4, 25000),
    'Sweep Explorer ranked 4 candidates');
flush();
sleep(100);
flush();
screenshot(`${outDir}/04_sweep_grid.png`);
app.sweepModal.close();

// 5. Flow Patchbay + Fit View + Glass Box live .bk GPU kernel inspector
app.setLens('flow');
app.selectedNodeId = 'grade_1';
app.glassBoxNodeId = 'grade_1';
app.flowView.render(app.graph, 'grade_1', app.lastRoutePlan);
app.flowView.fitToView();
app._renderInspector();
flush();
sleep(120);
flush();
screenshot(`${outDir}/05_flow_glassbox.png`);

// 6. Voice & Speech (Qwen3-TTS) Stage
const audioModels = app._collectInstalledModels('audio');
app.setLens('stage');
app.loadTemplate('voice-speech');
if (audioModels.length > 0) {
    const fastTts = audioModels.find((m) => m.id === 'qwen3-tts-0.6b-customvoice') || audioModels[0];
    app.graph.setNodeParam('tts_1', 'model', fastTts.id);
    app.graph.setNodeParam('tts_1', 'script', 'Welcome to Overloom. Every model runs on the best available hardware.');
    app._renderInspector();
    app.runFlow({ recordTake: true });
    assert(waitUntil(() => app.runningId === null && app.lastResults && app.lastResults.tts_1, 60000),
        'Voice & Speech synthesized neural audio');
}
flush();
sleep(80);
flush();
screenshot(`${outDir}/06_voice_stage.png`);

// 7. Compute Fabric & Models Drawer
app.computeDrawer.render(app.hub);
app.computeDrawer.open();
flush();
sleep(80);
flush();
screenshot(`${outDir}/07_compute_drawer.png`);
app.computeDrawer.close();

// 8. Save Project (.overloom.json)
const savedPath = app.saveProject();
assert(savedPath && fs.existsSync(savedPath), 'Saved project file exists on disk');
try { fs.unlinkSync(savedPath); } catch (_) {}

console.log('ALL test_ui_visual CHECKS PASSED — 7 screenshots saved to ' + outDir);
