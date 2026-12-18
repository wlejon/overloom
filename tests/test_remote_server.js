// Overloom Verification — Remote Compute Server (bro-server protocol), Auth, adding a
// Hugging Face model on the server, Private Asset Push, and Hybrid Local+Remote Flow Execution.
// Run: bro-headless --grant declared . tests/test_remote_server.js

'use strict';

const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const { sha256Hex } = require('../src/ir/hash.js');
const { startOverloomServer } = require('../src/fabric/remote_server.js');
const { FabricHub } = require('../src/fabric/transport.js');
const { FlowGraph } = require('../src/ir/graph.js');
const { proceduralFlow } = require('./procedural_flow.js');

async function main() {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'overloom-remote-test-'));
    const mockPayload = new Uint8Array(64 * 1024);
    for (let i = 0; i < mockPayload.length; i++) mockPayload[i] = (i * 37 + 13) & 0xff;
    const expectedSha = await sha256Hex(mockPayload);

    // 1. A stand-in Hugging Face Hub with one repo, for adding a model on the server.
    const httpServer = http.createServer((req, res) => {
        if (req.url.split('?')[0] === '/api/models/acme/mock/tree/main') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([
                { type: 'file', path: 'config.json', size: 2 },
                { type: 'file', path: 'model.safetensors', size: 134, lfs: { oid: expectedSha, size: mockPayload.byteLength } },
            ]));
        } else if (req.url === '/acme/mock/resolve/main/config.json') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '2' });
            res.end('{}');
        } else if (req.url === '/acme/mock/resolve/main/model.safetensors') {
            res.writeHead(200, {
                'Content-Type': 'application/octet-stream',
                'Content-Length': String(mockPayload.byteLength),
            });
            res.end(Buffer.from(mockPayload));
        } else {
            res.writeHead(404);
            res.end('not found');
        }
    });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const httpPort = httpServer.address().port;

    // 2. Start Overloom headless compute server on ephemeral port with token auth
    const srv = startOverloomServer({
        host: '127.0.0.1',
        port: 0,
        token: 'overloom-secret-token',
        label: 'Test Remote GPU',
        installDir: path.join(tmpRoot, 'remote-models'),
        hfEndpoint: `http://127.0.0.1:${httpPort}`,
    });
    await new Promise((resolve) => srv.wss.on('listening', resolve));
    const wsPort = srv.address().port;
    const wsUrl = `ws://127.0.0.1:${wsPort}`;

    const hub = new FabricHub({ useWorker: true, workerScript: 'worker.js' });
    try {
        await hub.init();

        // 3. Reject invalid token
        let authFailed = false;
        try {
            await hub.connectRemote(wsUrl, 'wrong-token');
        } catch (_) {
            authFailed = true;
        }
        assert(authFailed, 'invalid auth token must be rejected');
        console.log('[ok] Remote server rejects invalid auth token');

        // 4. Connect with valid token
        const authRes = await hub.connectRemote(wsUrl, 'overloom-secret-token');
        const remoteId = authRes.nodeId;
        assert(remoteId && hub.router.listNodes().length === 2, 'hub sees both local and remote nodes');
        console.log(`[ok] Connected remote node ${remoteId} at ${wsUrl}`);

        // 5. Add a Hugging Face model on the server: it downloads there (sha256 checked) and its catalog updates.
        let progressEvents = 0;
        const unsub = hub.onEvent((evt) => {
            if (evt.type === 'model:progress' && evt.nodeId === remoteId && evt.jobId === 'remote-add') progressEvents++;
        });
        const seen = await hub.inspectModel(remoteId, 'acme/mock');
        assert(seen.source === 'hf' && seen.files === 2 && seen.bytes === mockPayload.byteLength + 2, `inspected on the server: ${JSON.stringify(seen)}`);
        const prov = await hub.addModel(remoteId, 'acme/mock', { jobId: 'remote-add' });
        unsub();
        assert(prov.added && prov.added.cached === false, 'remote model added fresh');
        assert(fs.existsSync(path.join(prov.added.path, 'model.safetensors')), 'downloaded file exists on remote');
        assert((hub.catalogs.get(remoteId) || []).some((m) => m.id === 'acme/mock' && m.installed), 'remote catalog lists it');
        assert(progressEvents > 0, `expected progress events, got ${progressEvents}`);
        console.log(`[ok] Hugging Face model added on the server, sha256 checked (${progressEvents} progress events)`);

        // 6. Private asset push (local -> remote peer)
        const loraBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
        const pushRes = await hub.remotes.get(remoteId).pushAsset('custom-lora', 'style_v1.safetensors', loraBytes);
        assert(pushRes.bytes === 8 && fs.existsSync(pushRes.path), 'private asset pushed to remote store');
        console.log('[ok] Private local asset pushed to remote peer');

        // 7. Hybrid Local + Remote execution:
        //    Pin Procedural Field + 3D Camera to REMOTE server, keep Composite + GPU Grade LOCAL!
        const g = proceduralFlow();
        g.setNodeParam('field_1', 'width', 256);
        g.setNodeParam('field_1', 'height', 256);
        g.setNodePlacement('field_1', { mode: 'pin', nodeId: remoteId, deviceIndex: 0 });
        g.setNodePlacement('scene_1', { mode: 'pin', nodeId: remoteId, deviceIndex: 0 });
        g.setNodePlacement('grade_1', { mode: 'pin', nodeId: 'local', deviceIndex: 0 });

        const res = await hub.runFlow(g);
        assert(!res.cancelled, 'hybrid run completed');
        assert(res.routePlan.field_1.nodeId === remoteId, 'field_1 routed to remote');
        assert(res.routePlan.scene_1.nodeId === remoteId, 'scene_1 routed to remote');
        assert(res.routePlan.grade_1.nodeId === 'local', 'grade_1 kept local');
        assert(res.results.grade_1 && res.results.grade_1.image.width === 256, 'hybrid output delivered cleanly');
        assert(res.results.critic_1 && res.results.critic_1.report.payload.score > 0.3, 'hybrid critic evaluated');
        console.log(`[ok] Hybrid Local+Remote execution passed (${res.metrics.totalElapsedMs}ms)`);

        // 8. A model on the server, by its own step (remote Sana 600M -> local GPU Grade):
        //    a thin client without the weights, connected to a GPU server that has them.
        const remoteCat = hub.catalogs.get(remoteId) || [];
        if (remoteCat.some((m) => m.id === 'sana-600m' && m.installed) && hub.blueprints.has('model:sana-600m:picture')) {
            const gImg = new FlowGraph({ name: 'remote picture' });
            gImg.addNode({ id: 'gen_1', blueprint: 'model:sana-600m:picture', params: { prompt: 'a lighthouse at dawn', size: '512x512', steps: 8, seed: 42 } });
            gImg.addNode({ id: 'grade_1', blueprint: 'image.gpu_grade', params: { exposure: 0.05 } });
            gImg.addEdge({ fromNode: 'gen_1', fromPort: 'image', toNode: 'grade_1', toPort: 'image' });
            // The local node has no models: the router sends gen_1 to the server, grade_1 stays here.
            hub.router.setInstalledModels('local', []);
            gImg.setNodePlacement('gen_1', { mode: 'auto', nodeId: null, deviceIndex: null });
            gImg.setNodePlacement('grade_1', { mode: 'pin', nodeId: 'local', deviceIndex: 0 });

            let previewCount = 0;
            const unsubPrev = hub.onEvent((evt) => {
                if (evt.type === 'node:preview') previewCount++;
            });
            const imgRes = await hub.runFlow(gImg);
            unsubPrev();

            assert(!imgRes.cancelled, 'hybrid Sana run completed');
            assert(imgRes.routePlan.gen_1.nodeId === remoteId, `gen_1 must auto-route to remote (got ${imgRes.routePlan.gen_1.nodeId})`);
            assert(imgRes.routePlan.grade_1.nodeId === 'local', 'grade_1 must stay local');
            assert(imgRes.results.grade_1 && imgRes.results.grade_1.image.width === 512, 'hybrid Sana -> local GPU Grade produced 512x512 image');
            const px = imgRes.results.grade_1.image.payload.rgba;
            assert(px && px.length === 512 * 512 * 4, 'hybrid graded RGBA buffer valid');
            let sum = 0;
            for (let i = 0; i < px.length; i += 64) sum += px[i];
            assert(sum > 0, 'hybrid Sana image is non-black');
            console.log(`[ok] Hybrid Remote Sana 600M -> Local GPU Grade passed (${imgRes.metrics.totalElapsedMs}ms, ${previewCount} live previews)`);
        } else {
            console.log('[skip] sana-600m not installed on test host');
        }

        // 9. A speech model on the server, by its own step: whichever one the server has.
        const speakStep = [...hub.blueprints.keys()].find((id) => /^model:.*:speak$/.test(id) && remoteCat.some((m) => m.installed && id === `model:${m.id}:speak`));
        if (speakStep) {
            const ttsModel = { id: speakStep.split(':')[1] };
            const gTts = new FlowGraph({ name: 'remote speech' });
            gTts.addNode({ id: 'tts_1', blueprint: speakStep, params: { text: 'Overloom audio fabric online.' } });
            gTts.setNodePlacement('tts_1', { mode: 'pin', nodeId: remoteId, deviceIndex: 0 });
            const ttsRes = await hub.runFlow(gTts);
            assert(!ttsRes.cancelled, 'remote Qwen3-TTS completed');
            const aud = ttsRes.results.tts_1 && ttsRes.results.tts_1.sound;
            assert(aud && aud.payload && aud.payload.samples && aud.payload.samples.length > 4000, 'remote Qwen3-TTS returned valid PCM audio');
            console.log(`[ok] Remote ${ttsModel.id} synthesized ${aud.payload.samples.length} samples @ ${aud.payload.sampleRate}Hz (${ttsRes.metrics.totalElapsedMs}ms)`);
        } else {
            console.log('[skip] qwen3-tts not installed on test host');
        }
    } finally {
        hub.close();
        await srv.close();
        await new Promise((resolve) => httpServer.close(() => resolve()));
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    }
}

let _done = false;
let _err = null;
main().then(() => {
    console.log('ALL test_remote_server CHECKS PASSED');
    _done = true;
}).catch((err) => {
    console.error('test_remote_server FAILED:', err && err.stack ? err.stack : err);
    _err = err;
    _done = true;
});
assert(waitUntil(() => _done, 180000), 'test_remote_server timed out');
if (_err) assert(false, String(_err && _err.message ? _err.message : _err));
