// Overloom Verification — Pure-JS PixArt-Sigma DiT (28L + T5-XXL), SD1.5 img2img/inpaint/schedulers/LoRA,
// Local LLM Prompt Director, Branch Sweep Engine, WAV Export, and Project Persistence.
// Run: bro-headless --grant declared . tests/test_dit_and_llm.js

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { FabricHub } = require('../src/fabric/transport.js');
const { runBranchSweep } = require('../src/fabric/sweep.js');
const { saveProjectFile, loadProjectFile } = require('../src/ir/project_io.js');
const { encodeWav16 } = require('../src/ir/adapters/wav_export.js');
const { createStarterFlow } = require('../src/models/registry.js');
const { FlowGraph } = require('../src/ir/graph.js');

async function main() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'overloom-m2-test-'));
    const hub = new FabricHub({ useWorker: false });

    try {
        await hub.init();

        // 1. Project save / load round-trip
        {
            const g = createStarterFlow('multimodal-studio');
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
            const g = createStarterFlow('multimodal-studio');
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

        // 4. Local LLM Prompt Director (real Qwen3-0.6B via bro.lm if installed)
        {
            const g = new FlowGraph({ name: 'LLM Test' });
            g.addNode({
                id: 'dir_1',
                blueprint: 'text.llm_director',
                params: {
                    model: 'Qwen3-0.6B',
                    brief: 'solitary wooden lighthouse on basalt cliffs at sunrise',
                    tone: 'cinematic',
                    maxTokens: 36,
                    seed: 7,
                },
            });
            const res = await hub.runFlow(g);
            const out = res.results.dir_1.text.payload.text;
            const engine = res.results.dir_1.meta.payload.engine;
            assert(typeof out === 'string' && out.length > 15, `expected expanded prompt, got '${out}'`);
            console.log(`[ok] LLM Prompt Director (engine=${engine}): "${out.slice(0, 90)}"`);
        }

        // 5. SD 1.5 img2img + painted mask inpainting + DPM-Solver++ + synthetic on-GPU LoRA hot-patch
        const localCat = hub.catalogs.get('local') || [];
        const hasLcm = localCat.some((m) => m.id === 'lcm-dreamshaper' && m.installed);
        if (hasLcm) {
            // Create a real tiny rank-2 LoRA safetensors targeting UNet conv_in.weight (320 x 4*3*3 = 320 x 36)
            const loraPath = path.join(tmpDir, 'test_sd15_lora.safetensors');
            const up = bro.tensor.createTensor(320, 2, 'fp32', 'cpu');
            const down = bro.tensor.createTensor(2, 36, 'fp32', 'cpu');
            const alpha = bro.tensor.createTensor(1, 1, 'fp32', 'cpu');
            const upData = new Float32Array(320 * 2).fill(0.01);
            const dnData = new Float32Array(2 * 36).fill(0.01);
            up.upload(upData); down.upload(dnData); alpha.upload(new Float32Array([2.0]));
            bro.tensor.saveSafetensors(loraPath, {
                'lora_unet_conv_in.lora_up.weight': up,
                'lora_unet_conv_in.lora_down.weight': down,
                'lora_unet_conv_in.alpha': alpha,
            });
            up.dispose(); down.dispose(); alpha.dispose();

            const g = new FlowGraph({ name: 'SD15 Img2Img Inpaint LoRA' });
            g.addNode({ id: 'src', blueprint: 'image.procedural_field', params: { width: 256, height: 256, preset: 'architectural-sun', seed: 9 } });
            g.addNode({ id: 'msk', blueprint: 'mask.shape', params: { width: 256, height: 256, shape: 'radial', radius: 0.35, feather: 0.15 } });
            g.addNode({ id: 'lora', blueprint: 'model.lora_stack', params: { path: loraPath, strength: 0.5 } });
            g.addNode({
                id: 'sd',
                blueprint: 'image.sd15_lcm',
                params: { model: 'lcm-dreamshaper', prompt: 'warm concrete courtyard', scheduler: 'dpmpp_2m', width: 256, height: 256, steps: 2, cfg: 1.5, strength: 0.6, seed: 11 },
            });
            g.addNode({ id: 'up', blueprint: 'image.upscale_sharp', params: { scale: '2', sharpen: 0.4 } });
            g.addEdge({ fromNode: 'src', fromPort: 'image', toNode: 'sd', toPort: 'initImage' });
            g.addEdge({ fromNode: 'msk', fromPort: 'mask', toNode: 'sd', toPort: 'mask' });
            g.addEdge({ fromNode: 'lora', fromPort: 'lora', toNode: 'sd', toPort: 'lora' });
            g.addEdge({ fromNode: 'sd', fromPort: 'image', toNode: 'up', toPort: 'image' });

            const res = await hub.runFlow(g);
            assert(res.results.sd.image.payload.lorasApplied === 1, `expected 1 LoRA tensor patched, got ${res.results.sd.image.payload.lorasApplied}`);
            assert(res.results.up.image.width === 512 && res.results.up.image.height === 512, '2x upscale produced 512x512');
            console.log(`[ok] SD 1.5 img2img + inpaint mask + DPM-Solver++ + CFG + LoRA hot-patch + 2x Upscale (${res.metrics.totalElapsedMs}ms)`);
        }

        // 6. Real Pure-JS 28-Layer PixArt-Sigma DiT + T5-XXL + AutoencoderKL VAE
        const hasPixart = localCat.some((m) => m.id === 'pixart-sigma' && m.installed);
        if (hasPixart) {
            const g = createStarterFlow('pixart-dit');
            g.setNodeParam('dit_1', 'width', 256);
            g.setNodeParam('dit_1', 'height', 256);
            g.setNodeParam('dit_1', 'steps', 2);
            g.setNodeParam('dit_1', 'cfg', 1.0);
            g.setNodeParam('dit_1', 'seed', 42);
            let previews = 0;
            const unsub = hub.onEvent((e) => { if (e.type === 'node:preview') previews++; });
            const res = await hub.runFlow(g);
            unsub();
            const img = res.results.grade_1.image;
            assert(img && img.width === 256 && img.height === 256, 'PixArt-Sigma DiT produced 256x256 image');
            assert(previews === 2, `expected 2 DiT step previews, got ${previews}`);
            let minV = 255, maxV = 0;
            for (let i = 0; i < img.payload.rgba.length; i += 4) {
                const v = img.payload.rgba[i];
                if (v < minV) minV = v;
                if (v > maxV) maxV = v;
            }
            assert(maxV - minV > 20, `PixArt-Sigma DiT output should have contrast (range=${maxV - minV})`);
            console.log(`[ok] Pure-JS 28-Layer PixArt-Sigma DiT + T5-XXL + VAE (${res.metrics.totalElapsedMs}ms, previews=${previews}, critic=${res.results.critic_1.report.payload.score})`);
        }
    } finally {
        hub.close();
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
}

let _done = false;
let _err = null;
main().then(() => {
    console.log('ALL test_dit_and_llm CHECKS PASSED');
    _done = true;
}).catch((err) => {
    console.error('test_dit_and_llm FAILED:', err && err.stack ? err.stack : err);
    _err = err;
    _done = true;
});
assert(waitUntil(() => _done, 240000), 'test_dit_and_llm timed out');
if (_err) assert(false, String(_err && _err.message ? _err.message : _err));
