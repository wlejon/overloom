// Overloom Studio UI tour: drives the studio the way a person does and screenshots each state.
//
// Without a server it covers what runs with no model weights: the shell, the workspace launcher,
// Servers & Models, the command palette, a missing-model empty state, a failed run's error card,
// and the procedural studio flow (image Stage, live Look, mask brush, compare, takes, undo/redo,
// project save and reopen).
// With a server it also runs Create Image, Voice & Speech and Image to 3D there, cancels a run,
// and checks a remote image re-grades live and the 3D model arrives as an orbitable splat.
//
// Run: bro-headless --grant declared . tests/test_ui_visual.js [-- --server ws://host:7740 --token T --out DIR]

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStarterFlow } = require('../src/models/registry.js');
const { writeSplatCloudPly } = require('../src/ir/splat_cloud.js');

function arg(name, fallback) {
    const a = typeof scriptArgs !== 'undefined' ? scriptArgs : [];
    const i = a.indexOf(name);
    return i >= 0 && i + 1 < a.length ? a[i + 1] : fallback;
}
const serverUrl = arg('--server', null);
const token = arg('--token', '');
const outDir = arg('--out', path.join(os.tmpdir(), 'overloom-ui-screenshots'));
fs.mkdirSync(outDir, { recursive: true });

function shot(name, { keepToasts = false } = {}) {
    if (!keepToasts && window.__overloom && window.__overloom.toasts) window.__overloom.toasts.clear();
    flush();
    sleep(60);
    flush();
    screenshot(path.join(outDir, `${name}.png`));
}
function visible(sel) {
    const el = document.querySelector(sel);
    return Boolean(el && el.classList.contains('visible'));
}

assert(waitUntil(() => window.__overloom && window.__overloom.session && window.__overloom.hub.blueprints.size > 0, 40000),
    'studio booted');
const app = window.__overloom;
// The test shares the app's settings: set the person's saved servers aside and put them back at the end.
const savedServers = JSON.parse(JSON.stringify(app.connections.servers));
for (const s of app.connections.list()) app.connections.forget(s.url);
app.openWorkspace('create-image');

// ── Shell ────────────────────────────────────────────────────────────────────
const haveImageModel = app.collectInstalledModels('image').length > 0;
if (!haveImageModel) {
    assert(document.querySelector('.empty-state') && document.querySelector('.empty-state').textContent.includes('needs an image model'),
        'a workspace with no model says what it needs');
}
shot('01_create_image_start');

app.openLauncher();
assert(app.launcher.isOpen(), 'launcher opens');
assert(document.querySelectorAll('.launcher-card').length === 12, 'launcher lists the twelve workspaces');
shot('02_launcher');
app._closeTopOverlay();
assert(!app.launcher.isOpen(), 'Esc closes the launcher');

app.openCompute();
assert(app.computeDrawer.isOpen(), 'Servers & Models opens');
shot('03_servers_and_models');
app._closeTopOverlay();

app.openCommandPalette();
assert(app.cmdPalette.isOpen(), 'command palette opens');
shot('04_command_palette');
app._closeTopOverlay();

// A run whose model is nowhere fails with an error card on the Stage, not a vanishing toast.
if (!haveImageModel && !serverUrl) {
    app.runFlow({ recordTake: true });
    assert(waitUntil(() => !app.runs.running && visible('.error-card'), 30000), 'a failed run shows the error card');
    shot('05_run_error');
    app.stageView.hideError();
}

// ── Procedural studio flow (no weights) ──────────────────────────────────────
app.graph = createStarterFlow('multimodal-studio');
app.session.outputs.clear();
app._renderAll();
app.runFlow({ recordTake: true });
assert(waitUntil(() => !app.runs.running && app.session.shown && app.session.shown.output.kind === 'image', 60000),
    'studio flow shows an image on the Stage');
assert(app.graph.takes.length === 1, 'the run is kept as Take 1');
assert(document.querySelectorAll('.take-card').length === 1, 'the filmstrip shows Take 1');
shot('06_stage_image');

// Look: a slider change is presented without a new take.
const grade = app.graph.getNode('grade_1');
app.editParam(grade, 'exposure', 0.9, { live: true });
assert(waitUntil(() => app.graph.takes.length === 1 && !app.runs.running, 5000), 'a Look edit makes no new take');
shot('07_look_brighter');
app.undo();
assert(Math.abs(app.graph.getNode('grade_1').params.exposure - 0.08) < 1e-6, 'undo restores exposure');
app.redo();
assert(Math.abs(app.graph.getNode('grade_1').params.exposure - 0.9) < 1e-6, 'redo reapplies it');

// Mask brush and compare.
app.stageView.tools.toggleMask(true);
for (let t = 0; t <= 1; t += 0.1) app.stageView.tools.paintMaskStroke(0.3 + 0.35 * t, 0.4 + 0.15 * t);
assert(app.stageView.tools.maskArray().some((v) => v > 0), 'the brush paints the mask');
shot('08_mask_brush');
app.stageView.tools.toggleMask(false);
app.stageView.tools.toggleCompare(true);
app.stageView.tools.setCompareSplit(0.5);
shot('09_compare');
app.stageView.tools.toggleCompare(false);

// A second take, then the first is shown again from what was kept (no re-run).
app.vary();
assert(waitUntil(() => !app.runs.running && app.graph.takes.length === 2, 60000), 'Vary makes Take 2');
const runsBefore = app.runs.runCount || 0;
app._selectTake(app.graph.takes[0].id);
assert((app.runs.runCount || 0) === runsBefore, 'selecting a kept take does not run again');
shot('10_two_takes');

// Look sliders work live on a restored Take AND local GPU/CPU grade readback works offline.
const takeGradeNode = app.graph.getNode('grade_1');
app.editParam(takeGradeNode, 'exposure', 1.25, { live: true });
assert(app.session.lookDirty === true, 'Look edit on restored Take marks lookDirty');
const liveG = app._liveGradeFor(app.session.shown);
assert(liveG !== null, '_liveGradeFor resolves on a restored Take');
const gradedOut = app.stageView.viewport.renderGradedRgba(liveG.source, liveG.liveGrade);
assert(gradedOut && gradedOut.rgba && gradedOut.width === app.session.shown.output.image.width,
    'renderGradedRgba grades locally without re-running Flow');
assert((app.runs.runCount || 0) === runsBefore, 'Look edit + readback on restored Take triggers zero Flow runs');

// Universal binary .ply fallback works without a 3D scene node.
{
    const plyPath = path.join(os.tmpdir(), `overloom-ply-test-${Date.now()}.ply`);
    const miniCloud = {
        count: 2,
        shDegree: 0,
        positions: new Float32Array([0, 0, 0, 1, 2, 3]),
        scales: new Float32Array([0.1, 0.1, 0.1, 0.2, 0.2, 0.2]),
        rotations: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]),
        opacities: new Float32Array([0.8, 0.5]),
        sh: new Float32Array([0.5, 0.2, 0.1, 0.1, 0.4, 0.9]),
    };
    assert(writeSplatCloudPly(plyPath, miniCloud) === true, 'writeSplatCloudPly wrote binary PLY');
    const rawPly = fs.readFileSync(plyPath);
    const hdrText = new TextDecoder().decode(rawPly.subarray(0, 400));
    assert(hdrText.includes('format binary_little_endian 1.0') && hdrText.includes('element vertex 2'),
        'PLY header valid');
    fs.unlinkSync(plyPath);
}

// Project save and reopen.
const projPath = path.join(os.tmpdir(), `overloom-ui-test-${Date.now()}.overloom.json`);
assert(app.saveProject(projPath) === projPath, 'project saves');
app.openProject(projPath);
assert(app.graph.getNode('field_1'), 'project reopens with its steps');
fs.unlinkSync(projPath);

// Flow lens shows where steps ran.
app.setLens('split');
shot('11_split_flow');
app.setLens('stage');

// ── Server ───────────────────────────────────────────────────────────────────
if (serverUrl) {
    app.connections.connect(serverUrl, token);
    assert(waitUntil(() => app.connections.summary().status === 'connected', 30000), `connected to ${serverUrl}`);
    assert(app.connections.list().length === 1, 'the server is remembered');
    const pillText = document.getElementById('status-text').textContent || '';
    assert(!pillText.includes('(RADV'), `status pill trims driver suffix (got: ${pillText})`);
    app.openCompute();
    const catText = document.getElementById('models-catalog-list').textContent || '';
    assert(!catText.includes('lcm-dreamshaper'), 'Servers & Models hides sd15-legacy checkpoints');
    shot('19_servers_connected');
    app._closeTopOverlay();

    app.loadTemplate('create-image'); // a fresh Create Image: the studio flow above replaced its graph
    app.graph.setNodeParam('gen_1', 'steps', 8);
    app.runFlow({ recordTake: true });
    assert(waitUntil(() => visible('.run-overlay'), 15000), 'the run panel shows during a server run');
    shot('20_server_running');
    assert(waitUntil(() => !app.runs.running && app.session.shown && app.session.shown.output.kind === 'image', 180000),
        'server image arrives');
    shot('21_server_image');

    // Capture Split Flow on the live Create Image run (clean Stage + 2-node Flow + live .bk shader)
    app.selectedNodeId = 'grade_1';
    app.setLens('split');
    app.flowView.fitToView();
    app.inspector.render();
    shot('26_server_split_flow');
    app.setLens('stage');

    app.editParam(app.graph.getNode('grade_1'), 'exposure', 1.0, { live: true });
    shot('22_server_image_look');

    // Cancel: the run stops and nothing is added.
    const takes = app.graph.takes.length;
    app.graph.setNodeParam('gen_1', 'seed', 7 + Math.floor(Math.random() * 1e6));
    app.runFlow({ recordTake: true });
    assert(waitUntil(() => app.runs.running, 5000), 'second run started');
    app.runs.cancel();
    assert(waitUntil(() => !app.runs.running, 30000), 'Cancel stops the run');
    assert(app.graph.takes.length === takes, 'a cancelled run adds no take');

    app.openWorkspace('voice-speech');
    app.runFlow({ recordTake: true });
    assert(waitUntil(() => !app.runs.running && app.session.shown && app.session.shown.output.kind === 'audio', 180000),
        'speech arrives');
    assert(app.session.shown.output.audio.durationSec > 1, 'speech has length');
    shot('23_server_voice');

    app.openWorkspace('image-to-3d');
    app.runFlow({ recordTake: true });
    assert(waitUntil(() => !app.runs.running && app.session.shown && app.session.shown.output.kind === 'scene3d', 600000),
        '3D model arrives');
    const scene = app.session.shown.output.scene;
    assert(scene.cloud && scene.splatCount > 1000, `the 3D model carries its points (${scene.splatCount})`);
    shot('24_server_3d');
    app.stageView.splat.yaw += 1.6;
    app.stageView.splat._applyCamera();
    shot('25_server_3d_turned');

    // Switching workspaces keeps each one's takes.
    app.openWorkspace('create-image');
    assert(app.graph.takes.length >= 1, 'Create Image kept its takes across switches');
    app.connections.forget(serverUrl);
}

app.connections.servers = savedServers;
app.connections._save();
console.log(`[ok] UI tour screenshots in ${outDir}`);
