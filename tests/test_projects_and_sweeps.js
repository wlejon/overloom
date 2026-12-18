// Overloom Verification — project files saved and opened, a sound effect and the WAV
// encoder, and branch sweeps ranked by a critic or charted by a meter.
// Run: bro-headless --grant declared . tests/test_projects_and_sweeps.js

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { FabricHub } = require('../src/fabric/transport.js');
const { runBranchSweep } = require('../src/fabric/sweep.js');
const { saveProjectFile, loadProjectFile } = require('../src/ir/project_io.js');
const { encodeWav16 } = require('../src/ir/adapters/wav_export.js');
const { FlowGraph } = require('../src/ir/graph.js');
const { proceduralFlow } = require('./procedural_flow.js');

async function main() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'overloom-m2-test-'));
    const hub = new FabricHub({ useWorker: false });

    try {
        await hub.init();

        // 1. Project save / load round-trip
        {
            const g = proceduralFlow();
            g.name = 'Studio Roundtrip Test';
            g.recordTake('Take Alpha', { metrics: { totalElapsedMs: 123 } });
            const projPath = path.join(tmpDir, 'test.overloom.json');
            saveProjectFile(g, projPath);
            const loaded = loadProjectFile(projPath);
            assert(loaded.graph.name === 'Studio Roundtrip Test', 'project name restored');
            assert(loaded.graph.nodes.size === g.nodes.size, 'project nodes restored');
            assert(loaded.graph.takes.length === 1 && loaded.graph.takes[0].label === 'Take Alpha', 'project takes restored');
            console.log('[ok] Project .overloom.json save/load round-trip');
        }

        // 2. WAV 16-bit PCM encoding + Audio FX blueprint
        {
            const g = new FlowGraph({ name: 'Audio Chain' });
            g.addNode({ id: 'a1', blueprint: 'audio.synth_pad', params: { rootHz: 110, durationSec: 1.0, harmonics: 0.5, pulseHz: 2.0 } });
            g.addNode({ id: 'fx1', blueprint: 'audio.mix_fx', params: { delayMs: 120, feedback: 0.35, tone: 0.6, gain: 1.0 } });
            g.addEdge({ fromNode: 'a1', fromPort: 'audio', toNode: 'fx1', toPort: 'audio' });
            const res = await hub.runFlow(g);
            const aud = res.results.fx1.audio;
            assert(aud && aud.payload.samples.length === 22050, 'Audio FX produced 1s PCM');
            const wav = encodeWav16(aud.payload.samples, aud.sampleRate, 1);
            assert(wav.byteLength === 44 + 22050 * 2, 'WAV byte length exact');
            assert(wav[0] === 82 && wav[1] === 73 && wav[2] === 70 && wav[3] === 70, 'RIFF header');
            console.log('[ok] Audio FX + 16-bit WAV encoder');
        }

        // 3. Branch & Cull Sweep Engine (4-variation ranked sweep)
        {
            const g = proceduralFlow();
            g.setNodeParam('field_1', 'width', 128);
            g.setNodeParam('field_1', 'height', 128);
            g.setNodeParam('scene_1', 'width', 128);
            g.setNodeParam('scene_1', 'height', 128);
            let seen = 0;
            const sweep = await runBranchSweep(hub, g, {
                count: 4,
                targetNodeId: 'field_1',
                paramKey: 'preset',
                mode: 'values',
                values: ['prism-silk', 'architectural-sun', 'orbital-rings', 'caustics'],
                onCandidate: () => { seen++; },
            });
            assert(seen === 4 && sweep.candidates.length === 4, `expected 4 sweep candidates, got ${sweep.candidates.length}`);
            assert(sweep.winner && typeof sweep.winner.score === 'number', 'sweep ranked winner with critic score');
            assert(sweep.candidates[0].score >= sweep.candidates[3].score, 'candidates sorted descending by critic score');
            console.log(`[ok] Branch & Cull Sweep Engine (4 presets ranked, winner=${sweep.winner.label} score=${sweep.winner.score})`);
        }

        // 3b. A range sweep charted by a meter: exposure up, brightness up, in value order.
        {
            const g = new FlowGraph({ name: 'Exposure sweep' });
            g.addNode({ id: 'field_1', blueprint: 'image.procedural_field', params: { width: 96, height: 96, preset: 'caustics' } });
            g.addNode({ id: 'grade_1', blueprint: 'image.gpu_grade', params: { exposure: 0 } });
            g.addNode({ id: 'bright_1', blueprint: 'meter.image', params: { stat: 'brightness' } });
            g.addEdge({ fromNode: 'field_1', fromPort: 'image', toNode: 'grade_1', toPort: 'image' });
            g.addEdge({ fromNode: 'grade_1', fromPort: 'image', toNode: 'bright_1', toPort: 'image' });
            g.stage.primaryNodeId = 'grade_1';
            const sweep = await runBranchSweep(hub, g, { mode: 'range', targetNodeId: 'grade_1', paramKey: 'exposure', from: -1, to: 1, count: 5, step: 0.05 });
            const vals = sweep.inOrder.map((c) => c.value);
            const bright = sweep.inOrder.map((c) => (c.measures.find((m) => m.label === 'brightness') || {}).value);
            assert(JSON.stringify(vals) === JSON.stringify([-1, -0.5, 0, 0.5, 1]), `swept values in order (${vals})`);
            assert(bright.every((b, i) => Number.isFinite(b) && (i === 0 || b > bright[i - 1])), `brightness rises with exposure (${bright.map((b) => b && b.toFixed(3))})`);
            assert(sweep.inOrder.every((c) => c.product && c.product.kind === 'image' && c.rgba && c.rgba.length === 96 * 96 * 4), 'each variation keeps its picture');
            console.log(`[ok] range sweep with a meter (exposure -1..1 -> brightness ${bright.map((b) => b.toFixed(3)).join(' ')})`);
        }

    } finally {
        hub.close();
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
}

let _done = false;
let _err = null;
main().then(() => {
    console.log('ALL test_projects_and_sweeps CHECKS PASSED');
    _done = true;
}).catch((err) => {
    console.error('test_projects_and_sweeps FAILED:', err && err.stack ? err.stack : err);
    _err = err;
    _done = true;
});
assert(waitUntil(() => _done, 240000), 'test_projects_and_sweeps timed out');
if (_err) assert(false, String(_err && _err.message ? _err.message : _err));
