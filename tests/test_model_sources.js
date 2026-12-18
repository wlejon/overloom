// Overloom Verification — adding models: what a typed source names, which of a
// repo's files install, what a model is, linked folders, <owner>/<repo>
// installs, and a whole install from a stand-in Hugging Face Hub on loopback.
// Run: bro-headless --grant declared . tests/test_model_sources.js

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { parseModelSource, planFiles, classify, repoFolder } = require('../src/fabric/hf_repo.js');
const { ModelStore } = require('../src/fabric/store.js');
const { handleModelCall } = require('../src/fabric/model_rpc.js');

function eq(a, b, what) {
    const sa = JSON.stringify(a);
    const sb = JSON.stringify(b);
    assert(sa === sb, `${what}: expected ${sb}, got ${sa}`);
}

function parsing() {
    eq(parseModelSource('Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign'), { kind: 'hf', repo: 'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign', revision: 'main' }, 'bare repo');
    eq(parseModelSource('  acme/model@v2.0 '), { kind: 'hf', repo: 'acme/model', revision: 'v2.0' }, 'repo@revision');
    eq(parseModelSource('hf:acme/model'), { kind: 'hf', repo: 'acme/model', revision: 'main' }, 'hf: prefix');
    eq(parseModelSource('https://huggingface.co/acme/model'), { kind: 'hf', repo: 'acme/model', revision: 'main' }, 'URL');
    eq(parseModelSource('https://huggingface.co/acme/model/tree/dev/transformer'), { kind: 'hf', repo: 'acme/model', revision: 'dev' }, 'tree URL');
    eq(parseModelSource('hf.co/acme/model/blob/main/config.json'), { kind: 'hf', repo: 'acme/model', revision: 'main' }, 'hf.co blob URL');
    assert(parseModelSource('https://huggingface.co/datasets/acme/data').kind === 'invalid', 'a dataset is not a model');
    assert(parseModelSource('https://huggingface.co/spaces/acme/demo').kind === 'invalid', 'a Space is not a model');
    assert(parseModelSource('').kind === 'invalid', 'empty');
    assert(parseModelSource('just-a-word').kind === 'invalid', 'one word');
    const abs = path.resolve(os.tmpdir(), 'some model');
    eq(parseModelSource(`"${abs}"`), { kind: 'path', path: abs }, 'quoted absolute path');
    assert(parseModelSource('models/thing\\x').kind !== 'hf', 'a backslash path is no repo');
    eq(repoFolder('acme/model', 'main'), 'acme/model', 'folder at main');
    eq(repoFolder('acme/model', 'refs/pr/3'), 'acme/model@refs--pr--3', 'folder at a revision');
    console.log('[ok] model sources parse');
}

function planning() {
    const diffusers = planFiles([
        { path: 'model_index.json', size: 400 },
        { path: 'sana_600m.safetensors', size: 2e9 },
        { path: 'transformer/diffusion_pytorch_model.safetensors', size: 2e9 },
        { path: 'transformer/diffusion_pytorch_model.bin', size: 2e9 },
        { path: 'onnx/model.onnx', size: 1e9 },
        { path: 'text_encoder/model.safetensors', size: 5e8 },
        { path: 'tokenizer/tokenizer.model', size: 4e6 },
        { path: '.gitattributes', size: 1500 },
        { path: 'sample.png', size: 2e6 },
    ]);
    eq(diffusers.files.map((f) => f.path).sort(), [
        '.gitattributes', 'model_index.json', 'text_encoder/model.safetensors',
        'tokenizer/tokenizer.model', 'transformer/diffusion_pytorch_model.safetensors',
    ], 'diffusers plan');
    eq(diffusers.skipped.length, 4, 'diffusers skipped');

    // Sana's layout: fp32 and fp16 of each component; the fp16 set installs.
    const variants = planFiles([
        { path: 'model_index.json', size: 400 },
        { path: 'text_encoder/model-00001-of-00002.safetensors', size: 5e9 },
        { path: 'text_encoder/model-00002-of-00002.safetensors', size: 5e9 },
        { path: 'text_encoder/model.fp16-00001-of-00002.safetensors', size: 2.5e9 },
        { path: 'text_encoder/model.fp16-00002-of-00002.safetensors', size: 2.5e9 },
        { path: 'text_encoder/model.safetensors.index.json', size: 2e4 },
        { path: 'text_encoder/model.safetensors.index.fp16.json', size: 2e4 },
        { path: 'text_encoder/config.json', size: 900 },
        { path: 'transformer/diffusion_pytorch_model.safetensors', size: 2.4e9 },
        { path: 'transformer/diffusion_pytorch_model.fp16.safetensors', size: 1.2e9 },
        { path: 'vae/diffusion_pytorch_model.safetensors', size: 3e8 },
    ]);
    eq(variants.files.map((f) => f.path).sort(), [
        'model_index.json', 'text_encoder/config.json',
        'text_encoder/model.fp16-00001-of-00002.safetensors', 'text_encoder/model.fp16-00002-of-00002.safetensors',
        'text_encoder/model.safetensors.index.fp16.json',
        'transformer/diffusion_pytorch_model.fp16.safetensors', 'vae/diffusion_pytorch_model.safetensors',
    ], 'one precision per folder');

    const gguf = planFiles([
        { path: 'model-Q4_K_M.gguf', size: 4e8 },
        { path: 'model-Q8_0.gguf', size: 8e8 },
        { path: 'model-F16.gguf', size: 16e8 },
        { path: 'mmproj-F16.gguf', size: 1e8 },
        { path: 'imatrix_unsloth.gguf', size: 1e6 },
        { path: 'README.md', size: 2000 },
    ]);
    eq(gguf.ggufChoice, 'model-Q8_0.gguf', 'GGUF quant choice');
    eq(gguf.files.map((f) => f.path).sort(), ['README.md', 'mmproj-F16.gguf', 'model-Q8_0.gguf'], 'GGUF plan');
    console.log('[ok] repo file plans');
}

function classifying() {
    const st = [{ path: 'transformer/x.safetensors', size: 1 }];
    const sana = classify(st, { _class_name: 'SanaPipeline' }, null);
    eq([sana.modality, sana.family, sana.supported], ['image', 'sana', true], 'Sana');
    eq(classify(st, { _class_name: 'FluxPipeline' }, null).family, 'flux', 'Flux');
    eq(classify(st, { _class_name: 'QwenImage21Pipeline' }, null).supported, true, 'Qwen-Image 2.1');
    eq(classify(st, { _class_name: 'QwenImagePipeline' }, null).supported, false, 'Qwen-Image v1');
    eq(classify(st, { _class_name: 'StableDiffusionXLPipeline' }, null).supported, false, 'SDXL');
    eq(classify(st, { _class_name: 'StableDiffusionPipeline' }, null).family, 'sd15', 'SD 1.5');
    const tts = classify([{ path: 'model.safetensors', size: 1 }], null, { tts_model_type: 'voice_design' });
    eq([tts.modality, tts.supported], ['audio', true], 'Qwen3-TTS');
    const lm = classify([{ path: 'model.safetensors', size: 1 }], null, { architectures: ['Qwen3ForCausalLM'] });
    eq([lm.modality, lm.supported], ['text', true], 'causal LM');
    eq(classify([{ path: 'm-Q8_0.gguf', size: 1 }], null, null).modality, 'text', 'GGUF');
    const pt = classify([{ path: 'pytorch_model.bin', size: 1 }], null, { architectures: ['BertModel'] });
    assert(!pt.supported && /safetensors/.test(pt.note), 'PyTorch-only weights say why');
    console.log('[ok] model classification');
}

function writeTiny(dir, files) {
    for (const [rel, body] of Object.entries(files)) {
        const p = path.join(dir, ...rel.split('/'));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, body);
    }
}

function storeFolders(root) {
    const installDir = path.join(root, 'models');
    writeTiny(path.join(installDir, 'acme', 'voice'), {
        '.gitattributes': '*.safetensors filter=lfs',
        'config.json': JSON.stringify({ tts_model_type: 'custom_voice' }),
        'model.safetensors': new Uint8Array(64),
    });
    writeTiny(path.join(installDir, 'plain-model'), { 'model.safetensors': new Uint8Array(64) });
    writeTiny(path.join(installDir, 'krea-2-loras'), { 'neondrip.safetensors': new Uint8Array(64) });
    const elsewhere = path.join(root, 'elsewhere', 'my-sana');
    writeTiny(elsewhere, {
        'model_index.json': JSON.stringify({ _class_name: 'SanaPipeline' }),
        'transformer/diffusion_pytorch_model.safetensors': new Uint8Array(64),
    });

    const store = new ModelStore({ installDir, extraDirs: [] });
    store.getSearchDirs = () => [installDir];
    let cat = store.scanInstalled().filter((m) => m.installed);
    const voice = cat.find((m) => m.id === 'acme/voice');
    assert(voice && voice.modality === 'audio' && voice.family === 'tts' && voice.name === 'voice', `owner/repo install scanned: ${JSON.stringify(voice)}`);
    assert(cat.some((m) => m.id === 'plain-model'), 'a plain model folder still scans');
    const loras = cat.find((m) => m.id === 'krea-2-loras');
    assert(loras && loras.family === 'lora' && loras.modality !== 'image', `a folder of LoRAs is not an image model: ${JSON.stringify(loras)}`);
    assert(store.find('acme/voice') === path.join(installDir, 'acme', 'voice'), 'find owner/repo');

    store.link(elsewhere);
    cat = store.listCatalog().filter((m) => m.installed);
    // A linked folder goes by its name, like a scanned one (a flow naming it opens elsewhere).
    const linked = cat.find((m) => m.id === 'my-sana');
    assert(linked && linked.linked && linked.path === elsewhere && linked.modality === 'image' && linked.family === 'sana' && linked.name === 'my-sana', `linked folder listed: ${JSON.stringify(linked)}`);
    assert(store.idOfPath(elsewhere) === 'my-sana', 'its id from its path');
    assert(store.find('my-sana') === elsewhere && store.find(elsewhere) === elsewhere, 'find a linked folder by its name or its path');

    const again = new ModelStore({ installDir });
    again.getSearchDirs = () => [installDir];
    assert(again.scanInstalled().some((m) => m.id === 'my-sana' && m.path === elsewhere), 'links persist');
    again.unlink(elsewhere);
    assert(!again.listCatalog().some((m) => m.path === elsewhere && m.installed), 'unlink forgets it');
    assert(fs.existsSync(path.join(elsewhere, 'model_index.json')), 'unlink keeps the files');
    console.log('[ok] owner/repo installs and linked folders');
}

// A stand-in Hub: two repos, one gated.
function startHub(files) {
    const hits = { resolve: 0 };
    const server = http.createServer((req, res) => {
        const url = req.url.split('?')[0];
        if (url === '/api/models/acme/tiny-sana/tree/main') {
            const list = Object.entries(files).map(([p, body]) => {
                const big = p.endsWith('.safetensors');
                return big
                    ? { type: 'file', path: p, size: 134, lfs: { oid: crypto.createHash('sha256').update(body).digest('hex'), size: body.length } }
                    : { type: 'file', path: p, size: body.length };
            });
            list.push({ type: 'directory', path: 'transformer' });
            list.push({ type: 'file', path: 'transformer/diffusion_pytorch_model.bin', size: 999999 });
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(list));
            return;
        }
        if (url.startsWith('/api/models/acme/gated/')) {
            res.writeHead(403, { 'x-error-code': 'GatedRepo' });
            res.end('gated');
            return;
        }
        const m = /^\/acme\/tiny-sana\/resolve\/main\/(.+)$/.exec(url);
        if (m && files[decodeURIComponent(m[1])] !== undefined) {
            if (m[1].endsWith('.safetensors')) hits.resolve++;
            const body = files[decodeURIComponent(m[1])];
            res.writeHead(200, { 'content-length': String(body.length) });
            res.end(Buffer.from(body));
            return;
        }
        res.writeHead(404, { 'x-error-code': 'RepoNotFound' });
        res.end('no');
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve({ server, hits, port: server.address().port }));
    });
}

async function hubInstall(root) {
    const weights = new Uint8Array(300000);
    for (let i = 0; i < weights.length; i++) weights[i] = (i * 31 + 7) & 255;
    const files = {
        'model_index.json': new TextEncoder().encode(JSON.stringify({ _class_name: 'SanaPipeline' })),
        'transformer/config.json': new TextEncoder().encode('{"x":1}'),
        'transformer/diffusion_pytorch_model.safetensors': weights,
    };
    const { server, hits, port } = await startHub(files);
    try {
        const installDir = path.join(root, 'hub-models');
        const store = new ModelStore({ installDir, hfEndpoint: `http://127.0.0.1:${port}` });
        store.getSearchDirs = () => [installDir];

        const info = await store.inspect('https://huggingface.co/acme/tiny-sana');
        eq([info.source, info.id, info.modality, info.family, info.supported, info.files], ['hf', 'acme/tiny-sana', 'image', 'sana', true, 3], 'inspect');
        eq(info.bytes, files['model_index.json'].length + files['transformer/config.json'].length + weights.length, 'planned bytes');
        assert(info.skipped.some((s) => s.path.endsWith('.bin')), 'the .bin is left out');

        let gated = null;
        try { await store.inspect('acme/gated'); } catch (e) { gated = e; }
        assert(gated && gated.code === 'gated' && /gated/.test(gated.message), `gated repo explains itself: ${gated && gated.message}`);
        let missing = null;
        try { await store.inspect('acme/nothing'); } catch (e) { missing = e; }
        assert(missing && missing.code === 'not-found', 'a missing repo says so');

        // Through the RPC handler, as the Worker and servers answer it.
        const events = [];
        const res = await handleModelCall(store, 'addModel', { source: 'acme/tiny-sana', jobId: 'j1' }, (e) => events.push(e), 'local');
        eq(res.added.id, 'acme/tiny-sana', 'added id');
        const dir = path.join(installDir, 'acme', 'tiny-sana');
        const got = new Uint8Array(fs.readFileSync(path.join(dir, 'transformer', 'diffusion_pytorch_model.safetensors')));
        assert(got.length === weights.length && got[12345] === weights[12345], 'weights on disk');
        assert(!fs.existsSync(path.join(dir, 'transformer', 'diffusion_pytorch_model.bin')), 'no .bin');
        assert(!fs.existsSync(path.join(installDir, '.staging', 'acme', 'tiny-sana')), 'staging folder moved into place');
        assert(events.length > 0 && events.every((e) => e.type === 'model:progress' && e.jobId === 'j1'), 'progress events carry the job');
        const last = events[events.length - 1].progress;
        eq([last.phase, last.done, last.total], ['ready', info.bytes, info.bytes], 'last progress');
        const entry = res.catalog.find((m) => m.id === 'acme/tiny-sana');
        assert(entry && entry.installed && entry.modality === 'image' && entry.supported, 'in the catalog, runnable');

        const before = hits.resolve;
        const second = await store.add('acme/tiny-sana');
        assert(second.cached && hits.resolve === before, 'a second add downloads no weights');

        // A catalog id whose manifest names the repo installs under that id.
        store.manifests['my-sana'] = { id: 'my-sana', name: 'My Sana', family: 'sana', modality: 'image', hfRepo: 'acme/tiny-sana' };
        assert(store.listCatalog().find((m) => m.id === 'my-sana').provisionable, 'a manifest with a repo is provisionable');
        const prov = await store.provision('my-sana');
        assert(prov.path === path.join(installDir, 'my-sana') && fs.existsSync(path.join(prov.path, 'model_index.json')), 'provision by catalog id');
    } finally {
        server.close();
    }
    console.log('[ok] install from a Hugging Face Hub');
}

async function main() {
    const root = path.join(os.tmpdir(), `overloom-model-sources-${Date.now()}`);
    fs.mkdirSync(root, { recursive: true });
    try {
        parsing();
        planning();
        classifying();
        storeFolders(root);
        await hubInstall(root);
    } finally {
        try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
    }
    console.log('test_model_sources: all passed');
}

let done = false;
let failure = null;
main().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    failure = e;
}).then(() => { done = true; });
assert(waitUntil(() => done, 60000), 'test_model_sources timed out');
if (failure) assert(false, String(failure && failure.message ? failure.message : failure));
