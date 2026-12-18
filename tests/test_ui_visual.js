// Overloom Studio UI tour: drives the canvas the way a person does and screenshots each
// state, with parts that need no model weights. An empty flow; the add menu; parts added
// and wired, settings on the nodes themselves; a wire refused, with its reason; a run,
// its values drawn on the nodes; keeping one; undo and redo; a flow saved and opened.
//
// Run: bro-headless --grant declared . tests/test_ui_visual.js [-- --out DIR]

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function arg(name, fallback) {
    const a = typeof scriptArgs !== 'undefined' ? scriptArgs : [];
    const i = a.indexOf(name);
    return i >= 0 && i + 1 < a.length ? a[i + 1] : fallback;
}
const outDir = arg('--out', path.join(os.tmpdir(), 'overloom-ui-screenshots'));
fs.mkdirSync(outDir, { recursive: true });

function shot(name) {
    flush();
    sleep(60);
    flush();
    screenshot(path.join(outDir, `${name}.png`));
}
const q = (sel) => document.querySelector(sel);
const qa = (sel) => [...document.querySelectorAll(sel)];
const nodeEl = (id) => q(`.cnode[data-node-id="${id}"]`);

assert(waitUntil(() => window.__overloom && window.__overloom.hub && window.__overloom.hub.blueprints.size > 0, 40000), 'studio booted');
const app = window.__overloom;
if (app.toasts) app.toasts.clear();

// ── An empty flow ────────────────────────────────────────────────────────────
assert(app.graph.nodes.size === 0 && q('#empty-hint') && q('#empty-hint').style.display !== 'none', 'an empty flow says how to begin');
assert(!q('.inspector') && !q('.launcher-card'), 'no inspector, no gallery: the canvas is the studio');
shot('01_empty');

// ── Adding parts ─────────────────────────────────────────────────────────────
app.openAdd({ x: 200, y: 160 });
assert(app.addMenu.open, 'the add menu opens where asked');
const search = q('.add-menu input');
search.value = 'grade';
search.dispatchEvent(new Event('input'));
flush();
assert(qa('.add-menu .add-item').some((el) => /Grade/.test(el.textContent)), 'searching finds a part by what it does');
shot('02_add_menu');
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

const words = app.addPart('text.prompt', { x: 40, y: 60 });
const field = app.addPart('image.procedural_field', { x: 400, y: 60 });
const grade = app.addPart('image.gpu_grade', { x: 760, y: 60 });
const sound = app.addPart('audio.synth_pad', { x: 1120, y: 60 });
flush();
assert(nodeEl(words.id) && nodeEl(field.id) && nodeEl(grade.id), 'each part is a node on the canvas');
app.edit(words, 'text', 'copper light over a still lake');
app.canvas.refresh(words.id);

// A wire that cannot be: a picture into a sound's words.
const refused = app.wire(grade.id, 'image', words.id, 'text');
assert(refused && /cannot/.test(refused), `a wrong wire is refused with its reason (${refused})`);

assert(app.wire(words.id, 'text', field.id, 'prompt') === '', 'words into the field');
assert(app.wire(field.id, 'image', grade.id, 'image') === '', 'the field into the grade');
assert(app.wire(grade.id, 'image', sound.id, 'image') === '', 'the grade into the sound');
flush();
assert(qa('.wire-hit').length === 3, 'the wires are drawn');
assert(/←/.test(nodeEl(grade.id).querySelector('.cin.wired').textContent), 'a wired input says where it comes from');
const editors = nodeEl(grade.id).querySelectorAll('.cin input, .cin select, .cin textarea');
assert(editors.length >= 3, `the grade's settings are on its node (${editors.length})`);
app.canvas.fit();
shot('03_wired');

// ── A run: values on the nodes ───────────────────────────────────────────────
app.runFlow();
assert(waitUntil(() => app.results[sound.id] && app.results[sound.id].audio && !app.runs.running, 60000), 'the flow ran');
flush();
assert(nodeEl(grade.id).querySelector('.val-image canvas'), 'the graded picture is drawn on its node');
assert(nodeEl(sound.id).querySelector('.val-sound canvas'), 'the sound is drawn on its node, with a play button');
assert(!nodeEl(words.id).querySelector('.cout-value'), 'typed words are not echoed back under their box');
shot('04_ran');

// ── Keep any output ──────────────────────────────────────────────────────────
app.keep(grade, 'image', app.results[grade.id].image);
flush();
assert(app.kept.length === 1 && q('#shelf .shelf-item'), 'a kept value goes to the shelf');
shot('05_kept');

// ── Change, undo, redo ───────────────────────────────────────────────────────
app.edit(grade, 'exposure', 0.6);
app.runFlow();
assert(waitUntil(() => !app.runs.running && (app.status.get(grade.id) || {}).state === 'done', 30000), 'a changed setting runs again');
const before = app.graph.nodes.size;
app.deletePart(sound.id);
assert(app.graph.nodes.size === before - 1, 'a part deleted');
app.undo();
assert(app.graph.nodes.size === before && app.graph.getNode(sound.id), 'undo brings it back, wired');
app.redo();
assert(!app.graph.getNode(sound.id), 'redo takes it out again');
app.undo();
shot('06_undo');

// ── Save and open ────────────────────────────────────────────────────────────
const proj = path.join(outDir, 'tour.overloom.json');
assert(app.saveProject(proj) === proj && fs.existsSync(proj), 'the flow saves');
app.addPart('image.gpu_grade', { x: 40, y: 500 });
let opened = false;
app.openProject(proj).then(() => { opened = true; });
assert(waitUntil(() => opened, 10000), 'it opens');
assert(app.graph.nodes.size === before && app.graph.getNode(grade.id).params.exposure === 0.6, 'as it was saved');
shot('07_reopened');

// ── A kept picture saved as PNG carries its flow ─────────────────────────────
const png = path.join(outDir, 'kept.png');
let saved = null;
app.saveKept(app.kept[0], png).then((p) => { saved = p || 'none'; }, (e) => { saved = `error ${e.message}`; });
assert(waitUntil(() => saved, 10000) && fs.existsSync(png), `the kept picture saves (${saved})`);
app.addPart('image.gpu_grade', { x: 40, y: 700 });
const back = app.openPicture(png);
assert(back && back.format === 'overloom' && app.graph.nodes.size === before, 'dropping the PNG opens the flow that made it');

console.log(`ALL test_ui_visual CHECKS PASSED (screenshots in ${outDir})`);
