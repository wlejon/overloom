// Overloom Verification — IR, Provenance, Hardware Router, Worker Zero-Copy, and Real Pure-JS SD 1.5.
// Run: bro-headless --grant declared . tests/test_ir_and_fabric.js

'use strict';

const fs = require('fs');
const { canConnectPorts } = require('../src/ir/types.js');
const { FlowGraph } = require('../src/ir/graph.js');
const { encodePngWithProvenance, readPngProvenance } = require('../src/ir/adapters/png_provenance.js');
const { WeightResidencyCache, HardwareRouter } = require('../src/fabric/router.js');
const { FabricHub } = require('../src/fabric/transport.js');
const { createStarterFlow } = require('../src/models/registry.js');

async function main() {
    // 1. Multi-modal port & latent-space compatibility checks
    assert(canConnectPorts({ modality: 'image' }, { modality: 'image' }).ok, 'image -> image');
    assert(!canConnectPorts({ modality: 'audio' }, { modality: 'image' }).ok, 'audio -x-> image');
    assert(canConnectPorts({ modality: 'latent', space: 'sd15' }, { modality: 'latent', space: 'sd15' }).ok, 'sd15 -> sd15');
    assert(!canConnectPorts({ modality: 'latent', space: 'sd15' }, { modality: 'latent', space: 'flux' }).ok, 'sd15 -x-> flux');
    assert(canConnectPorts({ modality: 'mask' }, { modality: 'image' }).ok, 'mask -> image');
    console.log('[ok] IR modality & latent-space compatibility');

    // 2. WeightResidencyCache LRU eviction & pinning
    {
        let disposed = [];
        const cache = new WeightResidencyCache({ budgetBytes: 100 });
        cache.put('m1', { modelId: 'm1', bytes: 60, pinned: true, value: {}, dispose: () => disposed.push('m1') });
        cache.put('m2', { modelId: 'm2', bytes: 35, pinned: false, value: {}, dispose: () => disposed.push('m2') });
        cache.put('m3', { modelId: 'm3', bytes: 35, pinned: false, value: {}, dispose: () => disposed.push('m3') });
        assert(disposed.length === 1 && disposed[0] === 'm2', `expected m2 evicted, got ${disposed}`);
        assert(cache.has('m1') && cache.has('m3'), 'pinned m1 and new m3 kept');
        cache.clear(true);
        assert(disposed.includes('m1') && disposed.includes('m3'), 'clear(true) disposes all');
    }
    console.log('[ok] WeightResidencyCache LRU + pinning');

    // 3. HardwareRouter warm-weight affinity & remote offload scoring
    {
        const router = new HardwareRouter();
        router.upsertNode({
            id: 'local', label: 'Local', kind: 'local', status: 'online', backend: 'vulkan',
            devices: [{ index: 0, backend: 'vulkan', currentBytes: 0, budgetBytes: 16e9 }],
        }, ['lcm-dreamshaper@0']);
        router.upsertNode({
            id: 'remote_4090', label: '2x4090', kind: 'remote', status: 'online', backend: 'cuda',
            devices: [
                { index: 0, backend: 'cuda', currentBytes: 0, budgetBytes: 24e9 },
                { index: 1, backend: 'cuda', currentBytes: 0, budgetBytes: 24e9 },
            ],
        }, ['flux-dev@1']);

        const rWarm = router.routeNode(
            { id: 'n1', params: { model: 'lcm-dreamshaper' }, placement: { mode: 'auto' } },
            { kind: 'model', estimatedVramBytes: 3e9 }
        );
        assert(rWarm.nodeId === 'local' && rWarm.warmHit === true, `expected warm local hit, got ${JSON.stringify(rWarm)}`);

        const rFlux = router.routeNode(
            { id: 'n2', params: { model: 'flux-dev' }, placement: { mode: 'auto' } },
            { kind: 'model', estimatedVramBytes: 12e9 }
        );
        assert(rFlux.nodeId === 'remote_4090' && rFlux.deviceIndex === 1 && rFlux.warmHit === true,
            `expected warm remote_4090:dev1 hit, got ${JSON.stringify(rFlux)}`);

        const rDet = router.routeNode(
            { id: 'n3', params: {}, placement: { mode: 'auto' } },
            { kind: 'deterministic', preferLocal: true }
        );
        assert(rDet.nodeId === 'local', `deterministic op should stay local, got ${rDet.nodeId}`);

        // Installed-model auto-routing: remote Vulkan node has model installed while local CUDA does not -> auto-routes remote!
        const router2 = new HardwareRouter();
        router2.upsertNode({
            id: 'local', label: 'WinCUDA', kind: 'local', status: 'online', backend: 'cuda',
            devices: [{ index: 0, backend: 'cuda', currentBytes: 0, budgetBytes: 12e9 }],
        }, [], []);
        router2.upsertNode({
            id: 'halo', label: 'Halo', kind: 'remote', status: 'online', backend: 'vulkan',
            devices: [{ index: 0, backend: 'vulkan', currentBytes: 0, budgetBytes: 71e9 }],
        }, [], ['lcm-dreamshaper', 'pixart-sigma']);
        const rInstalled = router2.routeNode(
            { id: 'synth_1', params: { model: 'lcm-dreamshaper' }, placement: { mode: 'auto' } },
            { kind: 'model', estimatedVramBytes: 3.4e9 }
        );
        assert(rInstalled.nodeId === 'halo', `expected auto-route to node with installed model 'halo', got ${rInstalled.nodeId}`);
    }
    console.log('[ok] HardwareRouter placement & warm-weight affinity');

    // 4. PNG provenance round-trip + external workflow import
    {
        const g = createStarterFlow('multimodal-studio');
        const prov = g.createProvenance('grade_1', { seed: 42 });
        const rgba = new Uint8Array(16 * 16 * 4).fill(180);
        const pngBytes = encodePngWithProvenance(rgba, 16, 16, prov, { comment: 'Overloom test' });
        const readBack = readPngProvenance(pngBytes);
        assert(readBack.format === 'overloom', `expected overloom format, got ${readBack.format}`);
        assert(readBack.graph instanceof FlowGraph && readBack.graph.nodes.size === g.nodes.size, 'graph restored cleanly');

        // External workflow PNG import test
        const extPng = bro.image.encodePng(rgba, 16, 16, 4, {
            text: {
                prompt: JSON.stringify({
                    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'lcm-dreamshaper' } },
                    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'red fox in snow' } },
                    '3': { class_type: 'KSampler', inputs: { seed: 777, steps: 6, cfg: 1.8 } },
                }),
            },
        });
        const extRead = readPngProvenance(extPng);
        assert(extRead.format === 'external-graph', `expected external-graph, got ${extRead.format}`);
        assert(extRead.provenance.seed === 777 && extRead.provenance.positive === 'red fox in snow', 'external metadata parsed');
        assert(extRead.graph.getNode('synth_1').params.seed === 777, 'translated into native FlowGraph');
    }
    console.log('[ok] PNG provenance round-trip + external workflow import');

    // 5. Worker Zero-Copy FabricHub + Content-Addressed Memoization
    const hub = new FabricHub({ useWorker: true, workerScript: 'worker.js' });
    try {
        const initInfo = await hub.init();
        assert(initInfo.nodes.length >= 1 && initInfo.blueprints.length >= 9, 'FabricHub initialized with blueprints');

        const g = createStarterFlow('multimodal-studio');
        const r1 = await hub.runFlow(g);
        assert(!r1.cancelled, 'run 1 completed');
        assert(r1.metrics.nodesExecuted === g.nodes.size, `expected all ${g.nodes.size} nodes executed, got ${r1.metrics.nodesExecuted}`);
        assert(r1.results.grade_1 && r1.results.grade_1.image, 'grade_1 image produced');
        assert(r1.results.clip_1 && r1.results.clip_1.clip.payload.frames.length === 12, 'clip_1 12 frames produced');
        assert(r1.results.audio_1 && r1.results.audio_1.audio.payload.peaks.length === 96, 'audio_1 waveform produced');
        assert(r1.results.scene_1 && r1.results.scene_1.depth, 'scene_1 3D depth produced');
        assert(r1.results.critic_1 && r1.results.critic_1.report.payload.score > 0.3, 'critic_1 score produced');

        const transferredTen = r1.results.grade_1.image.payload.tensor;
        if (bro.tensor && bro.tensor.available) {
            assert(transferredTen && !transferredTen.disposed && transferredTen.rows === 512 * 512 && transferredTen.cols === 4,
                'zero-copy GpuTensor transferred live from Worker to Main');
            transferredTen.dispose();
        }

        // Run 2: tweak ONLY downstream GPU Grade exposure -> upstream nodes MUST hit content-addressed cache!
        g.setNodeParam('grade_1', 'exposure', 0.35);
        const r2 = await hub.runFlow(g);
        assert(r2.metrics.nodesCached >= 4, `expected >=4 upstream nodes cached, got ${r2.metrics.nodesCached}`);
        assert(r2.metrics.nodesExecuted <= 4, `expected only downstream nodes re-executed, got ${r2.metrics.nodesExecuted}`);
        if (r2.results.grade_1.image.payload.tensor) r2.results.grade_1.image.payload.tensor.dispose();
        console.log(`[ok] Worker zero-copy + memoization (run1=${r1.metrics.totalElapsedMs}ms, run2=${r2.metrics.totalElapsedMs}ms, cached=${r2.metrics.nodesCached})`);

        // 6. Real Pure-JS SD 1.5 / LCM end-to-end generation (if local weights present on this machine)
        const localCat = hub.catalogs.get('local') || [];
        const hasLcm = localCat.some((m) => m.id === 'lcm-dreamshaper' && m.installed);
        if (hasLcm) {
            const sdGraph = createStarterFlow('sd15-lcm');
            sdGraph.setNodeParam('synth_1', 'width', 256);
            sdGraph.setNodeParam('synth_1', 'height', 256);
            sdGraph.setNodeParam('synth_1', 'steps', 2);
            sdGraph.setNodeParam('synth_1', 'seed', 42);
            let previewsSeen = 0;
            const unsub = hub.onEvent((evt) => {
                if (evt.type === 'node:preview') previewsSeen++;
            });
            const rSd = await hub.runFlow(sdGraph);
            unsub();
            assert(!rSd.cancelled && rSd.results.grade_1 && rSd.results.grade_1.image, 'SD 1.5 LCM flow produced image');
            assert(previewsSeen === 2, `expected 2 live step previews, got ${previewsSeen}`);
            const img = rSd.results.grade_1.image;
            assert(img.width === 256 && img.height === 256, 'SD 1.5 output dimensions 256x256');
            // Verify non-constant real image pixels
            let minV = 255, maxV = 0;
            for (let i = 0; i < img.payload.rgba.length; i += 4) {
                const v = img.payload.rgba[i];
                if (v < minV) minV = v;
                if (v > maxV) maxV = v;
            }
            assert(maxV - minV > 30, `SD 1.5 output should have real contrast (range=${maxV - minV})`);
            if (img.payload.tensor) img.payload.tensor.dispose();
            if (rSd.results.synth_1 && rSd.results.synth_1.latent && rSd.results.synth_1.latent.payload.tensor) {
                rSd.results.synth_1.latent.payload.tensor.dispose();
            }
            console.log(`[ok] Pure-JS SD 1.5 / LCM real checkpoint (${rSd.metrics.totalElapsedMs}ms, previews=${previewsSeen}, critic=${rSd.results.critic_1.report.payload.score})`);
        } else {
            console.log('[skip] lcm-dreamshaper weights not present locally');
        }
    } finally {
        hub.close();
    }
}

let _done = false;
let _err = null;
main().then(() => {
    console.log('ALL test_ir_and_fabric CHECKS PASSED');
    _done = true;
}).catch((err) => {
    console.error('test_ir_and_fabric FAILED:', err && err.stack ? err.stack : err);
    _err = err;
    _done = true;
});
assert(waitUntil(() => _done, 180000), 'test_ir_and_fabric timed out');
if (_err) assert(false, String(_err && _err.message ? _err.message : _err));
