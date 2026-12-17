// Overloom Verification — reading ComfyUI workflows (src/ir/adapters/workflow_import.js):
// each file in tests/workflows becomes our own steps, wired as the work needs.
// Run: bro-headless --grant declared . tests/test_workflow_import.js

'use strict';

const fs = require('fs');
const path = require('path');
const { importWorkflow, isWorkflow } = require('../src/ir/adapters/workflow_import.js');

const MODELS = [
    { id: 'sd15', family: 'sd15' }, { id: 'lcm-dreamshaper', family: 'sd15-legacy' },
    { id: 'flux-schnell', family: 'flux' }, { id: 'qwen-image-2.1', family: 'qwen-image' },
    { id: 'sana-600m', family: 'sana' }, { id: 'controlnet-canny', family: 'controlnet' },
    { id: 'lcm-lora-sdv1-5', family: 'lora' },
];
const dir = path.resolve('tests/workflows');
let failures = 0;
const check = (cond, msg) => { if (cond) console.log(`  [ok] ${msg}`); else { failures++; console.error(`  [FAIL] ${msg}`); } };

function load(file) {
    const json = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (!isWorkflow(json)) throw new Error(`${file} is not read as a workflow`);
    return importWorkflow(json, { models: MODELS, imageDir: dir, name: file });
}
const steps = (r, bp) => [...r.graph.nodes.values()].filter((n) => n.blueprint === bp);
const wired = (r, from, to, port) => [...r.graph.edges.values()].some((e) => e.fromNode === from.id && e.toNode === to.id && e.toPort === port);

const expect = {
    'txt2img_sd15.json': (r) => {
        const [g] = steps(r, 'image.generate');
        check(g && g.params.model === 'sd15' && g.params.resolution === '512x512' && g.params.steps === 20 && g.params.guidance === 8, 'one generator: sd15, 512, 20 steps, guidance 8');
        check(/glass bottle/.test(g.params.prompt) && g.params.negative === 'text, watermark', 'its words and what to avoid');
        check(r.graph.stage.primaryNodeId === g.id, 'the Stage shows it');
    },
    'img2img_sd15.json': (r) => {
        const [g] = steps(r, 'image.generate'), [l] = steps(r, 'image.load_file');
        check(l && /start\.png$/.test(l.params.path) && wired(r, l, g, 'referenceImage') && g.params.strength === 0.6, 'starts from the loaded picture at strength 0.6');
    },
    'inpaint_sd15_ui.json': (r) => {
        const [g] = steps(r, 'image.generate'), [l] = steps(r, 'image.load_file'), [m] = steps(r, 'mask.from_picture');
        check(steps(r, 'image.load_file').length === 1, 'the picture is loaded once for both its uses');
        check(wired(r, l, g, 'referenceImage') && wired(r, m, g, 'mask') && m.params.channel === 'alpha' && m.params.invert === true, 'repaints where the picture is clear (its alpha, inverted)');
        check(g.params.strength === 1 && g.params.steps === 30, 'a full repaint, 30 steps');
    },
    'lora_sd15.json': (r) => {
        const [g] = steps(r, 'image.generate');
        const loras = steps(r, 'model.lora_stack');
        check(loras.length === 2 && loras[0].params.path === 'lcm-lora-sdv1-5' && loras[0].params.strength === 1, 'two LoRAs, the first found here');
        check(wired(r, loras[0], loras[1], 'chain') && wired(r, loras[1], g, 'lora'), 'chained into the generator in order');
        check(g.params.resolution === '512x768', 'its size');
    },
    'controlnet_canny_ui.json': (r) => {
        const [g] = steps(r, 'image.generate'), [e] = steps(r, 'image.edges'), [l] = steps(r, 'image.load_file');
        check(wired(r, l, e, 'image') && wired(r, e, g, 'guide'), 'picture -> edges -> the guide');
        check(g.params.guideModel === 'controlnet-canny' && g.params.guideScale === 0.9 && g.params.guideEnd === 0.8, 'canny ControlNet at 0.9, held to 80%');
        check(e.params.low === 102 && e.params.high === 204, 'the edge thresholds, on our 0-255 scale');
    },
    'hires_fix.json': (r) => {
        const gens = steps(r, 'image.generate'), [rz] = steps(r, 'image.resize');
        check(gens.length === 2 && rz && rz.params.scale === 1.5, 'two passes with an upscale between');
        const second = gens.find((g) => g.params.strength === 0.5);
        check(second && wired(r, rz, second, 'referenceImage') && second.params.resolution === '768x768', 'the second starts from the upscaled first at 0.5, at 768');
        check(r.graph.stage.primaryNodeId === second.id, 'the Stage shows the finer pass');
    },
    'upscale_model.json': (r) => {
        const rs = steps(r, 'image.resize');
        check(rs.length === 2 && rs.some((x) => x.params.scale === 4) && rs.some((x) => x.params.scale === 0.5), 'upscale x4 then halve');
        check(r.notes.some((n) => /UltraSharp/.test(n)), 'says the upscale model is a plain resize here');
    },
    'sdxl_refiner.json': (r) => {
        const gens = steps(r, 'image.generate');
        const refine = gens.find((g) => g.params.strength);
        check(gens.length === 2 && refine && Math.abs(refine.params.strength - 0.2) < 1e-9, 'the refiner starts from the base at 0.2 (its last 5 of 25 steps)');
        check(gens.every((g) => g.params.model === 'sd15') && r.notes.some((n) => /SDXL/.test(n)), 'SD 1.5 stands in for SDXL, and says so');
        check(gens[0].params.resolution === '1024x1024', 'the size kept');
    },
    'flux_schnell_ui.json': (r) => {
        const [g] = steps(r, 'image.generate');
        check(g && g.params.model === 'flux-schnell' && g.params.steps === 4 && g.params.guidance === 3.5 && g.params.seed === 12345, 'FLUX schnell, 4 steps, guidance 3.5, its seed');
        check(g.params.resolution === '1024x768' && /fox/.test(g.params.prompt), 'its size and words');
    },
    'flux_dev_checkpoint.json': (r) => {
        const [g] = steps(r, 'image.generate');
        check(g && g.params.model === 'flux-schnell' && g.params.guidance === 3.5, 'FLUX dev read as the FLUX here, its guidance from FluxGuidance');
    },
    'qwen_image.json': (r) => {
        const [g] = steps(r, 'image.generate');
        check(g && g.params.model === 'qwen-image-2.1' && g.params.resolution === '1328x1328', 'Qwen-Image at 1328');
    },
    'sdxl_txt2img.json': (r) => {
        const [g] = steps(r, 'image.generate');
        check(g && g.params.model === 'sd15' && g.params.resolution === '832x1216', 'SDXL portrait: SD 1.5 stands in, size kept');
    },
    'wan_image_to_video.json': (r) => {
        check(r.unsupported.includes('WanImageToVideo'), 'image-to-video: said not to be here yet');
    },
};

const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
let whole = 0;
for (const f of files) {
    console.log(f);
    const r = load(f);
    if (expect[f]) expect[f](r); else { failures++; console.error(`  [FAIL] no expectations for ${f}`); }
    if (!r.unsupported.length) whole++;
    for (const n of r.notes) console.log(`    note: ${n}`);
}
const share = Math.round(whole / files.length * 100);
console.log(`translated whole: ${whole}/${files.length} (${share}%)`);
if (failures) throw new Error(`${failures} workflow import checks failed`);
console.log('ALL test_workflow_import CHECKS PASSED');
