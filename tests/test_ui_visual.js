// Overloom Visual & Interactive UI Verification (Stage, Split, Flow + Glass Box, Compute Drawer).
// Run: bro-headless --grant declared /home/j/projects/overloom tests/test_ui_visual.js

'use strict';

const fs = require('fs');
const outDir = '/home/j/.gemini/antigravity-cli/brain/6c67c533-aaf7-495b-9a06-c30ebe8a1eb4/scratch/overloom_ui';
fs.mkdirSync(outDir, { recursive: true });

// Wait until OverloomApp finishes initial boot + first multi-modal render + Take 1 recorded
assert(waitUntil(() => {
    return window.__overloom &&
           window.__overloom.graph &&
           window.__overloom.graph.takes.length >= 1 &&
           window.__overloom.lastResults &&
           window.__overloom.lastResults.grade_1;
}, 15000), 'Overloom Studio booted and rendered Take 1');

flush();
screenshot(`${outDir}/01_stage.png`);

// Fork a second Take so the Takes strip shows multiple branches
window.__overloom._forkTake();
assert(waitUntil(() => window.__overloom.graph.takes.length >= 2, 10000), 'Forked Take 2');
flush();

// Switch to Split view (Stage + synchronized Flow side by side)
window.__overloom.setLens('split');
flush();
sleep(120);
flush();
screenshot(`${outDir}/02_split.png`);

// Switch to Flow view + open Glass Box on GPU Grade to inspect live .bk kernel editor
window.__overloom.setLens('flow');
window.__overloom.selectedNodeId = 'grade_1';
window.__overloom.glassBoxNodeId = 'grade_1';
window.__overloom.flowView.render(window.__overloom.graph, 'grade_1', window.__overloom.lastRoutePlan);
window.__overloom._renderInspector();
flush();
sleep(120);
flush();
screenshot(`${outDir}/03_flow_glassbox.png`);

// Open Compute Fabric & Models drawer
window.__overloom.computeDrawer.render(window.__overloom.hub);
window.__overloom.computeDrawer.open();
flush();
sleep(120);
flush();
screenshot(`${outDir}/04_compute_drawer.png`);

console.log('ALL test_ui_visual CHECKS PASSED — screenshots saved to ' + outDir);
