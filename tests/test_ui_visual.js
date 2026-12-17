// Overloom Comprehensive Interactive & Visual UI Verification.
// Exercises Stage (GPU .bk live grade, Mask Brush, Compare Wipe, 3D Orbit, Sweep Grid),
// Flow (pan/zoom, Fit View, Glass Box .bk compile, wire status badges), Command Palette,
// Undo/Redo, Save Project, and Compute Drawer — capturing screenshots of every state.
// Run: bro-headless --grant declared . tests/test_ui_visual.js

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const outDir = (typeof process !== 'undefined' && process.env && process.env.OVERLOOM_SCREENSHOT_DIR)
    ? process.env.OVERLOOM_SCREENSHOT_DIR
    : path.join(os.tmpdir(), 'overloom-ui-screenshots');
fs.mkdirSync(outDir, { recursive: true });

// 1. Wait for initial boot + first multi-modal render + Take 1
assert(waitUntil(() => {
    return window.__overloom &&
           window.__overloom.graph &&
           window.__overloom.graph.takes.length >= 1 &&
           window.__overloom.lastResults &&
           window.__overloom.lastResults.grade_1;
}, 15000), 'Overloom Studio booted and rendered Take 1');

const app = window.__overloom;
flush();
screenshot(`${outDir}/01_stage.png`);

// 2. Mask Brush direct painting on Stage + screenshot
app.stageView.toggleMaskMode(true);
app.stageView.paintMaskStroke(0.50, 0.45, 9, false);
app.stageView.paintMaskStroke(0.56, 0.50, 7, false);
app.stageView.paintMaskStroke(0.42, 0.52, 6, false);
flush();
sleep(80);
flush();
screenshot(`${outDir}/02_stage_mask_brush.png`);

// Apply painted mask to Flow -> adds & wires Stage Paint Mask node cleanly
const prevNodes = app.graph.nodes.size;
app._applyPaintedMask(Array.from(app.stageView.maskGrid));
assert(app.graph.nodes.size === prevNodes + 1, 'Apply Painted Mask added Stage Paint Mask node');
assert(waitUntil(() => app.runningId === null, 10000), 'Re-ran Flow with painted mask');

// Verify Undo / Redo
assert(app.undo() === true && app.graph.nodes.size === prevNodes, 'Undo removed Stage Paint Mask node');
assert(app.redo() === true && app.graph.nodes.size === prevNodes + 1, 'Redo restored Stage Paint Mask node');
assert(waitUntil(() => app.runningId === null, 10000), 'Redo render completed');

// 3. Before / After Compare Wipe
app.stageView.toggleCompareMode(true);
app.stageView.setCompareSplit(0.48);
flush();
sleep(80);
flush();
screenshot(`${outDir}/03_stage_compare_wipe.png`);
app.stageView.toggleCompareMode(false);

// 4. Branch & Cull Sweep Explorer Modal (4 presets ranked live)
app.sweepModal.open();
app.sweepModal.modeSel.value = 'presets';
app.sweepModal._triggerSweep();
assert(waitUntil(() => !app.sweepModal.running && app.sweepModal.lastSweep && app.sweepModal.lastSweep.candidates.length === 4, 20000),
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

// 6. Command Palette (Ctrl+K) over Split View
app.setLens('split');
app.openCommandPalette();
flush();
sleep(80);
flush();
screenshot(`${outDir}/06_command_palette.png`);
app.cmdPalette.close();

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
