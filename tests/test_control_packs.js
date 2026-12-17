// Overloom Verification — control packs: installing one from a stand-in
// Hugging Face Hub (with a bank borrowed from another repo), reading its banks,
// describing it for the inspector, and what the Krea 2, Qwen-Image and
// Qwen3-TTS runners do with a set of values, on recording stand-in models; and
// the vector nodes (designed voices, mixes, sums, loading a sound file).
// Run: bro-headless --grant declared . tests/test_control_packs.js

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { ModelStore } = require('../src/fabric/store.js');
const { handleModelCall } = require('../src/fabric/model_rpc.js');
const { openPack, readBcd1, describePack, installPack } = require('../src/models/packs.js');
const { renderKrea2, controlBudget, spliceAdjective, SUPPORTED: KREA_SUPPORTED } = require('../src/models/families/krea2.js');
const { armQwenImage } = require('../src/models/families/qwen_image.js');
const { qwenTtsOptions } = require('../src/models/families/qwen_tts.js');
const { createDefaultRegistry } = require('../src/models/registry.js');
const { imageStats } = require('../src/models/blueprints/meters.js');
const { mintDirection, listVectors } = require('../src/models/blueprints/mint.js');
const { rangeValues, measuresOf } = require('../src/fabric/sweep.js');
const { createVector, createMediaValue, canConnectPorts } = require('../src/ir/types.js');
const { encodeWav16 } = require('../src/ir/adapters/wav_export.js');

function eq(a, b, what) {
    const sa = JSON.stringify(a);
    const sb = JSON.stringify(b);
    assert(sa === sb, `${what}: expected ${sb}, got ${sa}`);
}
function near(a, b, what) { assert(Math.abs(a - b) < 1e-5, `${what}: expected ${b}, got ${a}`); }

const enc = (s) => new TextEncoder().encode(typeof s === 'string' ? s : JSON.stringify(s));

function bcd1(dim, dirs) {
    const names = Object.keys(dirs);
    let size = 12;
    for (const n of names) size += 4 + enc(n).length + 4 + dim * 4;
    const out = new Uint8Array(size);
    const dv = new DataView(out.buffer);
    out.set(enc('BCD1'), 0);
    dv.setUint32(4, names.length, true);
    dv.setUint32(8, dim, true);
    let off = 12;
    for (const n of names) {
        const nb = enc(n);
        dv.setUint32(off, nb.length, true);
        off += 4;
        out.set(nb, off);
        off += nb.length;
        dv.setFloat32(off, 2.5, true);
        off += 4;
        for (let d = 0; d < dim; d++) { dv.setFloat32(off, dirs[n][d], true); off += 4; }
    }
    return out;
}

// A small pack per family, in the published layout.
function packFiles() {
    const krea = {
        format: 'overloom-control-pack/1', family: 'krea2',
        spaces: { fused: { dim: 4 }, taps: { dim: 12 } },
        banks: {
            axes: { file: 'axes.bcd1', format: 'bcd1', space: 'fused', meta: 'meta.json' },
            atoms: { file: 'atoms.bcd1', format: 'bcd1', space: 'fused', verdicts: 'verdicts.json' },
            mouth: { file: 'mouth.json', format: 'taps-dirs', space: 'taps' },
        },
        controls: [
            { id: 'dial.pregate', kind: 'dial', label: 'detail density', min: 0.6, max: 2, step: 0.05, neutral: 1, blocks: [1, 3] },
            { id: 'dial.prescale', kind: 'dial', min: 0.7, max: 1.5, neutral: 1 },
            { id: 'dial.band', kind: 'dial', layers: [1], min: 0.5, max: 3.5, neutral: 1 },
            { id: 'axes', kind: 'directions', bank: 'axes', min: -6, max: 6, neutral: 0 },
            { id: 'atoms', kind: 'directions', bank: 'atoms', min: -6, max: 6, neutral: 0, browse: true },
            { id: 'mouth', kind: 'directions', bank: 'mouth', keys: ['open'], gain: 2, min: -3, max: 3, neutral: 0 },
            { id: 'spatial', kind: 'spatial' },
        ],
    };
    const tts = {
        format: 'overloom-control-pack/1', family: 'qwen-tts',
        banks: {
            voice: { file: 'voice.json', format: 'pca-basis', space: 'xvector' },
            emotion: { repo: 'datasets/wlejon/brosoundml-data', file: 'qwen-tts/emotion_basis.json', format: 'keyed-dirs', space: 'xvector' },
        },
        controls: [
            { id: 'voice', kind: 'map', bank: 'voice', variants: ['base', 'customvoice'] },
            { id: 'emotion', kind: 'directions', bank: 'emotion', min: 0, max: 5, neutral: 0, variants: ['base', 'customvoice'] },
            { id: 'accent', kind: 'map', bank: 'accent', home: 'english' },
        ],
    };
    return {
        'datasets/wlejon/bro-controls': {
            'krea2/pack.json': enc(krea),
            'krea2/axes.bcd1': bcd1(4, { 'color.key': [1, 0, 0, 0], 'light.hardness': [0, 1, 0, 0], 'spare': [0, 0, 1, 0] }),
            'krea2/meta.json': enc({ 'light.hardness': { label: 'soft ↔ hard', category: 'Light', order: 1 },
                'color.key': { label: 'dark ↔ bright', category: 'Color', order: 0 } }),
            'krea2/atoms.bcd1': bcd1(4, { 'sae.7': [0, 0, 0, 1], 'sae.9': [0, 0, 0, -1] }),
            'krea2/verdicts.json': enc({ verdicts: { 9: { v: 'hijack', note: 'inserts a man' } } }),
            'krea2/mouth.json': enc({ span: 12, gain: 3, axes: { open: Array.from({ length: 12 }, (_, i) => (i === 5 ? 1 : 0)) } }),
            'qwen-tts/pack.json': enc(tts),
            'qwen-tts/voice.json': enc({ dim: 3, k: 2, mean: [1, 1, 1], std: [2, 10], comps: [[1, 0, 0], [0, 1, 0]],
                names: ['low', 'high'], anchors: [[-1, 0], [1, 0.5]], axisName: ['V1', 'V2'] }),
        },
        'datasets/wlejon/brosoundml-data': {
            'qwen-tts/emotion_basis.json': enc({ emotions: ['HAP', 'SAD'], label: { HAP: 'happy', SAD: 'sad' },
                defaultAlpha: { HAP: 2.5 }, full: { HAP: [0, 0, 1], SAD: [0, -1, 0] } }),
        },
    };
}

function startHub(repos, fetched = []) {
    const server = http.createServer((req, res) => {
        const url = decodeURIComponent(req.url.split('?')[0]);
        const tree = /^\/api\/(datasets\/[^/]+\/[^/]+)\/tree\/main(?:\/(.*))?$/.exec(url);
        if (tree && repos[tree[1]]) {
            const under = tree[2] ? `${tree[2]}/` : '';
            const list = Object.entries(repos[tree[1]]).filter(([p]) => p.startsWith(under))
                .map(([p, body]) => ({ type: 'file', path: p, size: body.length,
                    oid: crypto.createHash('sha1').update(body).digest('hex'),
                    lfs: { oid: crypto.createHash('sha256').update(body).digest('hex'), size: body.length } }));
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(list));
            return;
        }
        const file = /^\/(datasets\/[^/]+\/[^/]+)\/resolve\/main\/(.+)$/.exec(url);
        if (file && repos[file[1]] && repos[file[1]][file[2]]) {
            const body = repos[file[1]][file[2]];
            fetched.push(file[2]);
            res.writeHead(200, { 'content-length': String(body.length) });
            res.end(Buffer.from(body));
            return;
        }
        res.writeHead(404, { 'x-error-code': 'RepoNotFound' });
        res.end('no');
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// A folder the store takes for an installed model of `family`.
function fakeModel(dir, files) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), text);
    }
}

async function installAndDescribe(root) {
    const repos = packFiles();
    const fetched = [];
    const { server, port } = await startHub(repos, fetched);
    try {
        const installDir = path.join(root, 'models');
        fakeModel(path.join(installDir, 'krea-2-turbo'), {
            'model_index.json': JSON.stringify({ _class_name: 'Krea2Pipeline' }),
            'transformer/diffusion_pytorch_model.safetensors': 'x'.repeat(64),
        });
        fakeModel(path.join(installDir, 'tts-base'), {
            'config.json': JSON.stringify({ tts_model_type: 'base' }),
            'model.safetensors': 'x'.repeat(64),
        });
        const store = new ModelStore({ installDir, hfEndpoint: `http://127.0.0.1:${port}` });
        store.getSearchDirs = () => [installDir];

        const res = await handleModelCall(store, 'describeControls', { model: 'krea-2-turbo' }, () => {}, 'local');
        assert(res.pack, `krea2 pack described: ${JSON.stringify(res)}`);
        const ids = res.pack.controls.map((c) => c.key);
        assert(ids.includes('axes') && ids.includes('dial.band') && !ids.includes('spatial'),
            `only the controls the runner applies: ${ids}`);
        const axes = res.pack.controls.find((c) => c.key === 'axes');
        eq(axes.items.map((i) => i.key), ['axes:color.key', 'axes:light.hardness'], 'named axes, in meta order, unlabelled ones left out');
        eq([axes.items[1].label, axes.items[1].group], ['soft ↔ hard', 'Light'], 'axis label and category from meta');
        const atoms = res.pack.controls.find((c) => c.key === 'atoms');
        eq(atoms.items.map((i) => [i.name, i.verdict || '']), [['sae.7', ''], ['sae.9', 'hijack']], 'atoms carry verdicts');
        assert(fs.existsSync(path.join(installDir, '.controls', 'krea2', 'axes.bcd1')), 'pack files under .controls');
        assert(!store.scanInstalled().some((m) => m.id.includes('.controls')), 'the packs are not models');

        const tts = await handleModelCall(store, 'describeControls', { model: 'tts-base' }, () => {}, 'local');
        eq(tts.variant, 'base', `TTS variant from config.json (${JSON.stringify(tts)})`);
        const emo = tts.pack.controls.find((c) => c.key === 'emotion');
        eq(emo.items.map((i) => [i.key, i.label, i.preset ?? null]), [['emotion:HAP', 'happy', 2.5], ['emotion:SAD', 'sad', null]],
            'emotion directions from the borrowed bank');
        const voice = tts.pack.controls.find((c) => c.key === 'voice');
        eq([voice.k, voice.anchors.map((a) => a.name)], [2, ['low', 'high']], 'voice map anchors');
        assert(fs.existsSync(path.join(installDir, '.controls', 'qwen-tts', '_repos', 'datasets', 'wlejon', 'brosoundml-data',
            'qwen-tts', 'emotion_basis.json')), 'borrowed bank under _repos');

        const none = await handleModelCall(store, 'describeControls', { model: 'nothing-here' }, () => {}, 'local');
        eq([none.pack, none.code], [null, 'not-installed'], 'no model, no pack');

        // A pack republished: installing again fetches only the files that changed.
        const krea = repos['datasets/wlejon/bro-controls'];
        const manifest = JSON.parse(new TextDecoder().decode(krea['krea2/pack.json']));
        manifest.title = 'Krea 2, revised';
        krea['krea2/pack.json'] = new TextEncoder().encode(JSON.stringify(manifest));
        fetched.length = 0;
        const [a, b] = [installPack(store, 'krea2'), installPack(store, 'krea2')];
        assert(a === b, 'a second install while one runs joins it');
        await a;
        eq(fetched, ['krea2/pack.json'], 'only the changed manifest is downloaded again');
        eq(openPack(store, 'krea2').manifest.title, 'Krea 2, revised', 'the revised manifest is read');
        assert(fs.existsSync(path.join(installDir, '.controls', 'krea2', 'axes.bcd1')), 'unchanged banks kept');
        return store;
    } finally {
        server.close();
    }
}

function banks(store) {
    const pack = openPack(store, 'krea2');
    const b = readBcd1(pack.bankPath('axes'));
    eq([b.dim, b.names], [4, ['color.key', 'light.hardness', 'spare']], 'bcd1 header');
    eq(Array.from(b.vectors.get('light.hardness')), [0, 1, 0, 0], 'bcd1 vector');
    eq(b.scales.get('spare'), 2.5, 'bcd1 scale');
    eq(describePack(pack).controls.some((c) => c.key === 'spatial'), true, 'describe without a runner keeps every control');
    near(controlBudget(1), 10.8, 'stack budget at band 1');
    near(controlBudget(0.5), 4.95, 'stack budget at band 0.5');
    eq(spliceAdjective('a studio portrait of a woman with red hair', 'laughing'),
        'a studio portrait of a laughing woman with red hair', 'expression word goes before the subject');
    assert(KREA_SUPPORTED.includes('expression'), 'krea2 applies expression');
    console.log('[ok] banks read');
}

// A stand-in Krea 2 pipeline that records what it is asked.
function fakeKrea(steps) {
    const calls = [];
    const hidden = 2;
    const pipe = {
        calls,
        krea2NumLayers: () => 4,
        krea2HiddenSize: () => hidden,
        loadControlDictionary: (p, o) => calls.push(['dict', path.basename(p), o.merge]),
        clearControl: () => calls.push(['clear']),
        setControlBudget: (b) => calls.push(['budget', Number(b.toFixed(3))]),
        setControl: (m) => calls.push(['set', m]),
        controlNorm: () => ({ norm: 1, budget: 10, clamped: false, scale: 1 }),
        krea2SetGateScale: (t, i, lo, hi) => calls.push(['gate', t, i, lo, hi]),
        krea2SetGateMask: () => {},
        krea2EncodePromptTaps: () => ({
            embeds: { rows: 24, cols: 1, data: Float32Array.from({ length: 24 }, () => 1) },
            mask: { rows: 2, cols: 1, data: Float32Array.from([1, 0]) },
        }),
        krea2TimeMod: () => ({ mod: { data: Float32Array.from({ length: 6 * hidden }, (_, i) => i + 1) } }),
        krea2SetModDelta: (d, lo, hi) => calls.push(['mod', d ? Array.from(d.data) : null, lo, hi]),
        krea2PrimeFromTaps: (embeds, mask) => { calls.push(['primeTaps', Array.from(embeds.data)]); return state(); },
        prime: (prompt) => { calls.push(['prime', prompt]); return state(); },
    };
    function state() {
        let i = 0;
        return {
            get done() { return i >= steps; },
            get stepIndex() { return i; },
            krea2StepTimestep: () => 1 - i / steps,
            stepOnce: () => { i++; calls.push(['step', i]); },
            decode: () => ({ width: 8, height: 8, data: new Uint8Array(256) }),
        };
    }
    return pipe;
}

function kreaRunner(store) {
    const pack = openPack(store, 'krea2');
    const plain = fakeKrea(2);
    renderKrea2(plain, pack, { 'axes:color.key': 1.5, 'atoms:sae.7': -2 }, { prompt: 'a fox', opts: {} });
    eq(plain.calls.filter((c) => c[0] === 'dict'), [['dict', 'axes.bcd1', false], ['dict', 'atoms.bcd1', true]], 'fused banks loaded once, merged');
    eq(plain.calls.find((c) => c[0] === 'set'), ['set', { 'color.key': 1.5, 'sae.7': -2 }], 'fused directions in one setControl');
    assert(plain.calls.some((c) => c[0] === 'prime') && !plain.calls.some((c) => c[0] === 'primeTaps'), 'plain directions prime from the prompt');
    assert(!plain.calls.some((c) => c[0] === 'mod'), 'no dial, no mod delta');
    renderKrea2(plain, pack, {}, { prompt: 'a fox', opts: {} });
    eq(plain.calls.filter((c) => c[0] === 'dict').length, 2, 'banks are not reloaded');

    const taps = fakeKrea(2);
    renderKrea2(taps, pack, { 'dial.band': 2, 'mouth:open': 1 }, { prompt: 'a fox', opts: {} });
    const primed = taps.calls.find((c) => c[0] === 'primeTaps')[1];
    // token 0 is valid (12 layers x 1 col): layer 1 doubled by the band; mouth adds 1*2*3 at row 5.
    eq([primed[0], primed[1], primed[5], primed[12 + 5]], [1, 2, 7, 1], 'band scales layer 1, mouth adds to valid rows only');
    eq(taps.calls.find((c) => c[0] === 'budget'), ['budget', 10.8], 'budget follows the band, capped at 1');

    const dial = fakeKrea(3);
    renderKrea2(dial, pack, { 'dial.pregate': 1.5, 'dial.prescale': 0.5 }, { prompt: 'a fox', opts: {} });
    const mods = dial.calls.filter((c) => c[0] === 'mod');
    eq(mods.length, 4, 'a mod delta every step, then cleared');
    eq(mods[0], ['mod', [-0.5, -1, 0, 0, 2.5, 3, 0, 0, 0, 0, 0, 0], 1, 3], 'prescale on chunk 0, pregate on chunk 2, over the pack\'s blocks');
    eq(mods[3], ['mod', null, 1, 3], 'mod delta cleared after the render');
    eq(dial.calls.filter((c) => c[0] === 'gate').pop(), ['gate', 1, 1, 0, 4], 'gates back to 1 after the render');
    console.log('[ok] krea2 runner');
}

function qwenImageRunner() {
    const calls = [];
    const pipe = new Proxy({}, {
        get: (_, k) => {
            if (k === 'qwenImage21NumLayers') return () => 32;
            if (k === 'qwenImage21HiddenSize') return () => 3;
            if (k === 'controlNorm') return () => ({ norm: 0 });
            if (k === '__overloomPack') return undefined;
            return (...a) => calls.push([k, ...a]);
        },
        set: () => true,
    });
    const pack = { dir: 'x', bankPath: () => 'axes.bcd1' };
    armQwenImage(pipe, pack, { 'axes:light.key': 2, 'gate.attnImg': 0.5, normOut: 0.1, prefixV: 0.4 });
    eq(calls.find((c) => c[0] === 'setControl'), ['setControl', { 'light.key': 2 }], 'qwen-image axes');
    eq(calls.find((c) => c[0] === 'qwenImage21AddGateScaleRows'), ['qwenImage21AddGateScaleRows', 1, 0.5, 1, 1, 0, 32], 'gate rows');
    eq(calls.find((c) => c[0] === 'qwenImage21AddPrefixKvScale'), ['qwenImage21AddPrefixKvScale', 0, 32, 1, 0.4, null], 'prefix V');
    const norm = calls.filter((c) => c[0] === 'qwenImage21SetNormOutScaleDelta').pop()[1];
    eq([norm.cols, Array.from(norm.data).map((v) => Number(v.toFixed(3)))], [3, [0.1, 0.1, 0.1]], 'norm_out delta');
    console.log('[ok] qwen-image runner');
}

function ttsRunner(store) {
    const pack = openPack(store, 'qwen-tts');
    const langs = { english: [1, 0], russian: [0, 1] };
    const base = { variant: 'base', languageEmbedding: (n) => Float32Array.from(langs[n]) };
    const o = qwenTtsOptions(base, pack, { voice: [1, 0.5], 'emotion:HAP': 2, accent: { language: 'russian', amount: 0.5 } });
    // mean [1,1,1] + 1*2*[1,0,0] + 0.5*10*[0,1,0] + 2*[0,0,1]
    eq(Array.from(o.xvector), [3, 6, 3], 'Base: the designed x-vector with emotion folded in');
    eq(Array.from(o.languageVector), [0.5, 0.5], 'accent halfway from English');
    eq(Array.from(qwenTtsOptions(base, pack, {}).xvector), [1, 1, 1], 'Base with nothing set speaks the mean voice');

    const cv = { variant: 'customvoice' };
    const c1 = qwenTtsOptions(cv, pack, { 'emotion:SAD': 1 });
    eq([c1.speakerVector, Array.from(c1.voiceSteer)], [undefined, [0, -1, 0]], 'CustomVoice: emotion steers the preset');
    const c2 = qwenTtsOptions(cv, pack, { voice: [0, 0] });
    eq(Array.from(c2.speakerVector), [1, 1, 1], 'CustomVoice: a designed voice replaces the preset');
    const vd = qwenTtsOptions({ variant: 'voicedesign' }, pack, { 'emotion:HAP': 2 });
    eq(Object.keys(vd), [], 'VoiceDesign takes only its instruction');

    const cloned = qwenTtsOptions({ variant: 'base', embedSpeaker: () => Float32Array.from([9, 9, 9]) }, pack,
        { 'emotion:HAP': 1 }, { cloneClip: { samples: new Float32Array(4), sampleRate: 24000 } });
    eq(Array.from(cloned.xvector), [9, 9, 10], 'a cloned voice carries the emotion too');
    const wired = qwenTtsOptions({ variant: 'base', embedSpeaker: () => Float32Array.from([9, 9, 9]) }, pack, { voice: [1, 0] },
        { voice: Float32Array.from([4, 4, 4]), cloneClip: { samples: new Float32Array(4), sampleRate: 24000 } });
    eq(Array.from(wired.xvector), [4, 4, 4], 'a wired voice is the voice, ahead of a clip and the map');
    eq(Array.from(qwenTtsOptions(cv, pack, {}, { voice: [5, 5, 5] }).speakerVector), [5, 5, 5], 'CustomVoice speaks a wired voice');
    console.log('[ok] qwen-tts runner');
}

// The vector nodes: a designed voice, mixes and sums, a sound file loaded, and
// what refuses to combine.
async function vectorNodes(store, root) {
    const reg = createDefaultRegistry();
    const run = (id, params, inputs = {}) => reg.get(id).run({
        params, inputs, store, deviceIndex: 0, emitProgress: () => {}, emitPreview: () => {}, checkCancelled: () => {},
    });
    const voice = (await run('vector.voice', { model: 'tts-base', controls: { voice: [1, 0.5], 'emotion:HAP': 2 } })).voice;
    eq([voice.modality, voice.space, voice.payload.values], ['vector', 'qwen-tts.xvector', [3, 6, 3]], 'a designed voice as a vector');
    const mean = (await run('vector.voice', { model: 'tts-base', controls: {} })).voice;
    const mix = (await run('vector.mix', { amount: 0.25 }, { a: mean, b: voice })).vector;
    eq([mix.space, mix.payload.values], ['qwen-tts.xvector', [1.5, 2.25, 1.5]], 'a quarter of the way from the mean voice');
    const away = (await run('vector.sum', { weightA: 1, weightB: -1 }, { a: voice, b: mean })).vector;
    eq(away.payload.values, [2, 5, 2], 'a voice less the mean: its direction');
    eq((await run('vector.sum', { weightA: 2 }, { a: mean })).vector.payload.values, [2, 2, 2], 'a vector scaled alone');
    const other = createVector('qwen-tts.language', [1, 2, 3]);
    let refused = '';
    try { await run('vector.mix', { amount: 0.5 }, { a: mean, b: other }); } catch (e) { refused = e.message; }
    assert(/qwen-tts.xvector.*qwen-tts.language/.test(refused), `vectors of two spaces do not mix: ${refused}`);
    const tts = reg.get('audio.qwen_tts').inputs.find((p) => p.name === 'voice');
    assert(canConnectPorts(reg.get('vector.mix').outputs[0], tts).ok, 'a mix wires into the speech step\'s voice');
    assert(!canConnectPorts({ modality: 'vector', space: 'qwen-tts.language' }, tts).ok, 'a language row does not');

    // The corner pad: bilinear weights over the wired corners; row norms carried through convex blends.
    const corner = (vals, norms, label) => createVector('yue2.tags', vals, { rowNorms: norms, label });
    const ca = corner([1, 0, 0, 0], [1, 1], 'lo-fi hip hop, dusty drums'), cb = corner([0, 1, 0, 0], [3, 1], 'synthwave');
    const cc = corner([0, 0, 1, 0], [1, 5], 'ambient'), cd = corner([0, 0, 0, 1], [1, 1], 'jazz');
    const centre = (await run('vector.pad', { puck: { x: 0.5, y: 0.5 } }, { a: ca, b: cb, c: cc, d: cd })).vector;
    eq([centre.space, centre.payload.values, centre.payload.rowNorms], ['yue2.tags', [0.25, 0.25, 0.25, 0.25], [1.5, 2]], 'the centre is a quarter of each, norms too');
    const edge = (await run('vector.pad', { puck: { x: 0.5, y: 0 } }, { a: ca, b: cb, c: cc, d: cd })).vector;
    eq([edge.payload.values, edge.payload.label], [[0.5, 0.5, 0, 0], 'lo-fi hip hop 50% · synthwave 50%'], 'the top edge\'s middle is half of its two corners, named by first phrase');
    const two = (await run('vector.pad', { puck: { x: 0, y: 0.5 } }, { a: ca, b: cb })).vector;
    eq(two.payload.values, [1, 0, 0, 0], 'an unwired corner gives its share to the wired ones');
    const mixed = (await run('vector.mix', { amount: 0.5 }, { a: ca, b: cb })).vector;
    eq(mixed.payload.rowNorms, [2, 1], 'a mix blends row norms');
    assert(!(await run('vector.sum', { weightA: 1, weightB: -1 }, { a: ca, b: cb })).vector.payload.rowNorms, 'a sum is no blend: it carries none');
    let padRefused = '';
    try { await run('vector.pad', { puck: { x: 0.5, y: 0.5 } }, { a: ca, b: mean }); } catch (e) { padRefused = e.message; }
    assert(/yue2.tags.*qwen-tts.xvector/.test(padRefused), `the pad refuses two spaces: ${padRefused}`);
    // The map: a spot on a landmark is mostly that landmark; the blend carries its norms.
    const { mapWeights, mapReach } = require('../src/models/blueprints/vectors.js');
    const { pcaCoords, fitPlane } = require('../src/models/blueprints/music_atlas.js');
    const xy = [[0.1, 0.1], [0.2, 0.1], [0.9, 0.9], [0.5, 0.5]];
    const onFirst = mapWeights(xy, [{ x: 0.1, y: 0.1 }]);
    assert(onFirst[0] > 0.6 && onFirst[2] < 1e-6, `a spot on a landmark is mostly it (${onFirst.map((v) => v.toFixed(2))})`);
    const twoSpots = mapWeights(xy, [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }]);
    assert(Math.abs(twoSpots.reduce((a, b) => a + b, 0) - 1) < 1e-9 && twoSpots[2] > 0.45, 'two spots count alike');
    assert(mapReach(xy) > 0.015 && mapReach(xy) <= 0.09, 'the reach follows the spacing');
    const landmarks = createMediaValue('data', {
        kind: 'landmarks', space: 'yue2.tags', names: ['a', 'b', 'c', 'd'], xy,
        vectors: [[1, 0], [0, 1], [1, 1], [0, 0]], rowNorms: [[1], [3], [5], [7]],
    });
    const spotted = (await run('vector.map', { spots: [{ x: 0.9, y: 0.9 }] }, { landmarks })).vector;
    eq([spotted.space, spotted.payload.values.map((v) => Math.round(v * 100) / 100), spotted.payload.label.split(' ')[0]], ['yue2.tags', [1, 1], 'c'], 'a spot alone at a landmark is that landmark');
    assert(Math.abs(spotted.payload.rowNorms[0] - 5) < 1e-6, 'and its norms');
    // PCA: points along one line land along one axis; fitPlane keeps the order and the plane.
    const line = [[0, 0, 0], [1, 2, 0], [2, 4, 0], [3, 6, 0.01]];
    const along = pcaCoords(line, 2).map((c) => c[0]);
    assert(along.every((v, i) => i === 0 || Math.sign(v - along[i - 1]) === Math.sign(along[1] - along[0])), 'the first axis runs along the line');
    const plane = fitPlane([[0, 0], [1, 0], [100, 0], [2, 1]]);
    assert(plane.every(([x, y]) => x >= 0.06 && x <= 0.94 && y >= 0.06 && y <= 0.94) && plane[1][0] > 0.15, `a far point (linear alone: x 0.07) does not squeeze the rest (${JSON.stringify(plane)})`);

    const { tagEmbedsOf } = require('../src/models/blueprints/live_music.js');
    const block = new Float32Array(12 * 2048).fill(0.5);
    const shell = createVector('yue2.tags', block, { rowNorms: new Array(12).fill(64) });
    const scaled = tagEmbedsOf(shell);
    assert(Math.abs(Math.hypot(...scaled.subarray(0, 2048)) - 64) < 1e-3, 'YuE2 gets each tag row back on its blended norm');
    assert(tagEmbedsOf(mean) === null, 'a vector of another size is not a tags block');

    const wav = path.join(root, 'tone.wav');
    const tone = new Float32Array(1600).map((_, i) => 0.5 * Math.sin(i / 5));
    fs.writeFileSync(wav, encodeWav16(tone, 16000, 1));
    const sound = (await run('audio.load_file', { path: wav })).audio;
    eq([sound.payload.sampleRate, sound.payload.samples.length, sound.durationSec], [16000, 1600, 0.1], 'a sound file loads at its own rate');
    assert(Math.abs(sound.payload.samples[40] - tone[40]) < 1 / 16384, 'its samples, to 16-bit precision');
    console.log('[ok] vector nodes');

    // Meters: a measure each, cosine in one space only, picture stats.
    const vm = (await run('meter.vector_cosine', {}, { a: createVector('t.s', [1, 0, 0]), b: createVector('t.s', [1, 1, 0]) })).measure.payload;
    assert(vm.kind === 'measure' && Math.abs(vm.value - Math.SQRT1_2) < 1e-6, `vector match is the cosine (${vm.value})`);
    let threw = false;
    try { await run('meter.vector_cosine', {}, { a: createVector('t.s', [1, 0]), b: createVector('t.other', [1, 0]) }); } catch (_) { threw = true; }
    assert(threw, 'two spaces are not compared');
    const rgba = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) rgba.set(i % 2 ? [255, 0, 0, 255] : [0, 0, 0, 255], 4 * i);
    const st = imageStats(rgba, 4, 4);
    assert(Math.abs(st.brightness - 0.2126 / 2) < 1e-6 && st.saturation === 0.5 && st.sharpness > 0 && st.colourfulness > 0, `picture stats (${JSON.stringify(st)})`);
    const pm = (await run('meter.image', { stat: 'contrast' }, { image: createMediaValue('image', { rgba, width: 4, height: 4 }, { width: 4, height: 4 }) })).measure.payload;
    assert(pm.label === 'contrast' && Math.abs(pm.value - 0.1063) < 1e-3 && pm.detail.brightness > 0, `a picture meter reports its one stat (${pm.value})`);

    // Sweep helpers: values over a range, and measures told apart by their steps' titles.
    eq(rangeValues(0, 1, 5), [0, 0.25, 0.5, 0.75, 1], 'a range of five');
    eq(rangeValues(-1, 1, 4, 0.5), [-1, -0.5, 0.5, 1], 'rounded to the step');
    const m = (v) => createMediaValue('data', { kind: 'measure', value: v, label: 'voice match', higher: 'better' });
    const titles = { getNode: (id) => ({ m1: { title: 'Like A' }, m2: { title: 'Like B' } })[id] };
    const ms = measuresOf({ m1: { measure: m(0.9) }, m2: { measure: m(0.4) }, c: { report: createMediaValue('data', { score: 0.7 }) } }, titles);
    eq(ms.map((x) => [x.label, x.value]), [['Like A', 0.9], ['Like B', 0.4], ['critic score', 0.7]], 'measures, named apart');
    console.log('[ok] meters and sweep helpers');

    // Mint: B − A at three lengths; a named one is kept and comes back by name.
    eq(Array.from(mintDirection([1, 0], [1, 2], 'raw')), [0, 2], 'raw is B − A');
    eq(Array.from(mintDirection([1, 0], [1, 2], 'unit')), [0, 1], 'unit has length 1');
    const matched = mintDirection([3, 4], [3, 4 + 1], 'match'); // |A| 5, |B| ~5.83
    assert(Math.abs(Math.hypot(...matched) - (5 + Math.hypot(3, 5)) / 2) < 1e-5, 'match is as long as A and B on average');
    const vstore = { getPrimaryInstallDir: () => path.join(root, 'vec-models') };
    const runIn = (id, params, inputs = {}) => reg.get(id).run({ params, inputs, store: vstore, deviceIndex: 0, emitProgress: () => {}, checkCancelled: () => {} });
    const calm = createVector('t.voice', [1, 1, 0], { label: 'calm' }), glad = createVector('t.voice', [1, 3, 0], { label: 'glad' });
    const minted = (await runIn('vector.mint', { mode: 'raw', name: 'Calm to Glad' }, { a: calm, b: glad })).direction;
    eq([minted.space, minted.payload.label, minted.payload.values], ['t.voice', 'Calm to Glad', [0, 2, 0]], 'minted, in the examples\' space');
    eq(listVectors(vstore).map((v) => [v.name, v.space, v.dim]), [['Calm to Glad', 't.voice', 3]], 'kept on the machine');
    const back = (await runIn('vector.saved', { name: 'calm to glad' })).vector;
    eq([back.space, back.payload.values], ['t.voice', [0, 2, 0]], 'brought back by name');
    let msg = '';
    try { await runIn('vector.saved', { name: 'nope' }); } catch (e) { msg = e.message; }
    assert(msg.includes('Calm to Glad'), `a missing name lists what is kept (${msg})`);
    msg = '';
    try { await runIn('vector.mint', {}, { a: calm, b: createVector('t.other', [1, 1, 1]) }); } catch (e) { msg = e.message; }
    assert(msg.includes('t.other'), 'two spaces do not make a direction');
    console.log('[ok] mint, keep and bring back a direction');
}

async function main() {
    const root = path.join(os.tmpdir(), `overloom-control-packs-${Date.now()}`);
    fs.mkdirSync(root, { recursive: true });
    try {
        const store = await installAndDescribe(root);
        console.log('[ok] packs install and describe');
        banks(store);
        kreaRunner(store);
        qwenImageRunner();
        ttsRunner(store);
        await vectorNodes(store, root);
    } finally {
        try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
    }
    console.log('test_control_packs: all passed');
}

let done = false;
let failure = null;
main().catch((e) => {
    console.error(e && e.stack ? e.stack : e);
    failure = e;
}).then(() => { done = true; });
assert(waitUntil(() => done, 60000), 'test_control_packs timed out');
if (failure) assert(false, String(failure && failure.message ? failure.message : failure));
