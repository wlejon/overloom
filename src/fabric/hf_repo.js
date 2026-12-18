// Overloom Fabric — models from Hugging Face or a folder on disk.
//
// What someone types to add a model is one of:
//   a Hugging Face repo     Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign, owner/repo@revision
//   a Hugging Face URL      https://huggingface.co/owner/repo[/tree/<revision>/...]
//   a folder (or a .gguf / .safetensors file) on the machine that will run it
// parseModelSource() tells them apart; listRepo() lists a repo's files through
// the Hub API; planFiles() picks the files bro can load (safetensors and GGUF,
// one copy of each weight); classify() names what the model makes and whether
// one of Overloom's workspaces can run it.
//
// Gated and private repos need an access token: HF_TOKEN, or the one the
// Hugging Face CLI saved at login ($HF_HOME/token, ~/.cache/huggingface/token).

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function env(name) {
    try { return (typeof process !== 'undefined' && process.env && process.env[name]) || ''; } catch (_) { return ''; }
}

function hfEndpoint() {
    return (env('HF_ENDPOINT') || 'https://huggingface.co').replace(/\/+$/, '');
}

/** The access token this machine has for the Hub, or ''. */
function hfToken() {
    const direct = env('HF_TOKEN') || env('HUGGING_FACE_HUB_TOKEN');
    if (direct) return direct.trim();
    const home = typeof os.homedir === 'function' ? os.homedir() : '';
    const hfHome = env('HF_HOME') || (home ? path.join(home, '.cache', 'huggingface') : '');
    const file = env('HF_TOKEN_PATH') || (hfHome ? path.join(hfHome, 'token') : '');
    try {
        if (file && fs.existsSync(file)) return String(fs.readFileSync(file, 'utf8')).trim();
    } catch (_) {}
    return '';
}

const REPO_PART = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REVISION = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;

function isRepoId(s) {
    const parts = String(s).split('/');
    return parts.length === 2 && REPO_PART.test(parts[0]) && REPO_PART.test(parts[1]) && !s.includes('..');
}

/**
 * What a typed or pasted model source names.
 * @returns {{kind:'hf', repo:string, revision:string} | {kind:'path', path:string} | {kind:'invalid', reason:string}}
 */
function parseModelSource(text) {
    let s = String(text || '').trim().replace(/^["']|["']$/g, '');
    if (!s) return { kind: 'invalid', reason: 'Type a Hugging Face repo (owner/name) or a folder.' };

    // A URL on the Hub.
    const url = /^(?:https?:\/\/)?(?:www\.)?(?:huggingface\.co|hf\.co)\/(.+)$/i.exec(s);
    if (url) {
        const segs = url[1].split(/[?#]/)[0].split('/').filter(Boolean);
        if (segs[0] === 'datasets' || segs[0] === 'spaces') {
            return { kind: 'invalid', reason: `That is a Hugging Face ${segs[0] === 'datasets' ? 'dataset' : 'Space'}, not a model.` };
        }
        if (segs.length < 2) return { kind: 'invalid', reason: 'A Hugging Face model URL names an owner and a model.' };
        const repo = `${segs[0]}/${segs[1]}`;
        let revision = 'main';
        if ((segs[2] === 'tree' || segs[2] === 'blob' || segs[2] === 'resolve') && segs[3]) revision = decodeURIComponent(segs[3]);
        if (!isRepoId(repo)) return { kind: 'invalid', reason: `${repo} is not a Hugging Face model name.` };
        return { kind: 'hf', repo, revision };
    }

    // hf:owner/repo, owner/repo, owner/repo@revision
    const bare = s.replace(/^hf:/i, '');
    const at = bare.indexOf('@');
    const repoPart = at >= 0 ? bare.slice(0, at) : bare;
    const revPart = at >= 0 ? bare.slice(at + 1) : 'main';
    const looksLikePath = /^([A-Za-z]:[\\/]|[\\/]|~|\.{1,2}[\\/])/.test(s) || s.includes('\\');
    if (!looksLikePath && isRepoId(repoPart)) {
        if (!REVISION.test(revPart)) return { kind: 'invalid', reason: `${revPart} is not a revision name.` };
        return { kind: 'hf', repo: repoPart, revision: revPart };
    }

    if (looksLikePath) {
        const home = typeof os.homedir === 'function' ? os.homedir() : '';
        const p = s.startsWith('~') && home ? path.join(home, s.slice(1)) : s;
        if (!path.isAbsolute(p)) return { kind: 'invalid', reason: 'Give the folder\'s full path.' };
        return { kind: 'path', path: path.resolve(p) };
    }
    return { kind: 'invalid', reason: 'Type a Hugging Face repo like owner/name, a huggingface.co link, or a folder\'s full path.' };
}

/** The folder an install of `repo` at `revision` goes to, relative to a models directory. */
function repoFolder(repo, revision = 'main') {
    return revision && revision !== 'main' ? `${repo}@${revision.replace(/\//g, '--')}` : repo;
}

function hubError(res, repo, token) {
    const code = res.headers && typeof res.headers.get === 'function' ? (res.headers.get('x-error-code') || '') : '';
    const page = `${hfEndpoint()}/${repo}`;
    let err;
    if (code === 'GatedRepo') {
        err = new Error(token
            ? `${repo} is gated and your Hugging Face account has not been given access yet. Accept its terms at ${page}, then try again.`
            : `${repo} is gated. Accept its terms at ${page}, then give this machine a Hugging Face token (set HF_TOKEN, or run \`hf auth login\`).`);
        err.code = 'gated';
    } else if (code === 'RepoNotFound' || res.status === 404 || res.status === 401) {
        err = new Error(token
            ? `${repo} is not on Hugging Face, or your token cannot see it.`
            : `${repo} is not on Hugging Face. If it is private, give this machine a Hugging Face token (set HF_TOKEN, or run \`hf auth login\`).`);
        err.code = 'not-found';
    } else if (code === 'RevisionNotFound') {
        err = new Error(`${repo} has no such revision.`);
        err.code = 'not-found';
    } else if (res.status === 403) {
        err = new Error(`Hugging Face refused access to ${repo} (HTTP 403). Check the token's permissions.`);
        err.code = 'auth';
    } else {
        err = new Error(`Hugging Face answered HTTP ${res.status} for ${repo}.`);
        err.code = 'network';
    }
    return err;
}

function authHeaders(token) {
    return token ? { Authorization: `Bearer ${token}` } : {};
}

// A repo is `owner/name` (a model) or `datasets/owner/name` (a dataset): the
// Hub lists them under /api/models/ and /api/datasets/, and serves a model's
// files at /owner/name/resolve/ and a dataset's at /datasets/owner/name/resolve/.
function repoApiPath(repo) {
    return repo.startsWith('datasets/') ? repo : `models/${repo}`;
}

/**
 * Every file in a repo, or (opts.prefix) every file under one folder of it.
 * @returns {Promise<{repo, revision, files: {path, size, sha256, oid}[], bytes}>}
 *   (oid: the file's git blob id, which changes whenever its contents do)
 */
async function listRepo(repo, opts = {}) {
    const revision = opts.revision || 'main';
    const token = opts.token !== undefined ? opts.token : hfToken();
    const ep = opts.endpoint || hfEndpoint();
    const under = opts.prefix ? `/${opts.prefix.split('/').map(encodeURIComponent).join('/')}` : '';
    let url = `${ep}/api/${repoApiPath(repo)}/tree/${encodeURIComponent(revision)}${under}?recursive=true`;
    const files = [];
    for (let page = 0; url && page < 100; page++) {
        let res;
        try {
            res = await fetch(url, { headers: authHeaders(token), signal: opts.signal });
        } catch (e) {
            const err = new Error(`Could not reach Hugging Face: ${e.message}`);
            err.code = 'network';
            throw err;
        }
        if (!res.ok) throw hubError(res, repo, token);
        const entries = await res.json();
        for (const e of Array.isArray(entries) ? entries : []) {
            if (!e || e.type !== 'file' || !e.path) continue;
            const lfs = e.lfs && typeof e.lfs === 'object' ? e.lfs : null;
            files.push({
                path: e.path,
                size: Number((lfs && lfs.size) || e.size || 0),
                sha256: lfs && typeof lfs.oid === 'string' ? lfs.oid : '',
                oid: typeof e.oid === 'string' ? e.oid : '',
            });
        }
        const link = res.headers && typeof res.headers.get === 'function' ? (res.headers.get('link') || '') : '';
        const next = /<([^>]+)>;\s*rel="next"/.exec(link);
        url = next ? (next[1].startsWith('http') ? next[1] : ep + next[1]) : '';
    }
    return { repo, revision, files, bytes: files.reduce((a, f) => a + f.size, 0) };
}

function resolveUrl(ep, repo, revision, file) {
    return `${ep}/${repo}/resolve/${encodeURIComponent(revision || 'main')}/${file.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * A small JSON file of a repo (model_index.json, config.json), or null when it
 * is not JSON. Throws when the files cannot be read at all: a gated repo the
 * token has no access to lists its files but serves none of them.
 */
async function readRepoJson(repo, revision, file, opts = {}) {
    const token = opts.token !== undefined ? opts.token : hfToken();
    const ep = opts.endpoint || hfEndpoint();
    const res = await fetch(resolveUrl(ep, repo, revision, file), { headers: authHeaders(token), signal: opts.signal });
    if (res.status === 401 || res.status === 403) throw hubError(res, repo, token);
    if (!res.ok) return null;
    try { return await res.json(); } catch (_) { return null; }
}

/** Throws (as readRepoJson) when the repo's files cannot be downloaded with this token. */
async function checkFileAccess(repo, revision, file, opts = {}) {
    const token = opts.token !== undefined ? opts.token : hfToken();
    const ep = opts.endpoint || hfEndpoint();
    const headers = Object.assign({ Range: 'bytes=0-0' }, authHeaders(token));
    const res = await fetch(resolveUrl(ep, repo, revision, file), { headers, signal: opts.signal });
    if (res.status === 401 || res.status === 403) throw hubError(res, repo, token);
    try { await res.arrayBuffer(); } catch (_) {}
}

// Weight formats bro does not load.
const FOREIGN_WEIGHTS = /\.(bin|pt|pth|ckpt|msgpack|h5|onnx|onnx_data|ot|tflite|pb|mlmodel|npz)$/i;
const FOREIGN_DIRS = /(^|\/)(onnx|openvino|coreml|flax|tf|tensorflow|mlx)(\/|$)/i;
const GGUF_PREFERENCE = ['Q8_0', 'Q6_K', 'Q5_K_M', 'Q4_K_M', 'Q4_0', 'BF16', 'F16'];

/**
 * The files to install: safetensors and GGUF weights plus the configs,
 * tokenizers and small files beside them. A diffusers repo's single-file
 * checkpoints at its root (a second copy of the weights in its folders) are
 * left out; of several precisions of one folder's weights (model.fp16.safetensors
 * beside model.safetensors) the smallest is taken, and of a GGUF repo's
 * quantizations one.
 * @returns {{files: object[], skipped: {path, why}[], bytes: number, ggufChoice: string}}
 */
// A weight file's precision variant ('' for the plain one), as diffusers names
// them: model.fp16.safetensors, model.fp16-00001-of-00002.safetensors,
// model.safetensors.index.fp16.json.
const VARIANT = /\.(fp16|bf16|fp32|fp8|int8)(?=(-\d+-of-\d+)?\.safetensors$)|\.safetensors\.index\.(fp16|bf16|fp32|fp8|int8)\.json$/i;
function weightVariant(p) {
    const m = VARIANT.exec(p);
    return m ? (m[1] || m[3]).toLowerCase() : '';
}
const isWeightOrIndex = (p) => /\.safetensors$|\.safetensors\.index(\.[a-z0-9]+)?\.json$/i.test(p);

// The variants not to install: a folder holding several precisions of the same
// weights keeps its smallest (the loaders read every .safetensors in a folder).
function unwantedVariants(files) {
    const byDir = new Map(); // dir -> variant -> bytes
    for (const f of files) {
        if (!/\.safetensors$/i.test(f.path)) continue;
        const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
        if (!byDir.has(dir)) byDir.set(dir, new Map());
        const v = byDir.get(dir);
        const name = weightVariant(f.path);
        v.set(name, (v.get(name) || 0) + f.size);
    }
    const drop = new Map(); // dir -> Set of variants
    for (const [dir, variants] of byDir) {
        if (variants.size < 2) continue;
        const keep = [...variants.entries()].sort((a, b) => a[1] - b[1])[0][0];
        drop.set(dir, new Set([...variants.keys()].filter((v) => v !== keep)));
    }
    return drop;
}

function planFiles(files) {
    const isDiffusers = files.some((f) => f.path === 'model_index.json');
    const dropVariants = unwantedVariants(files);
    const ggufs = files.filter((f) => /\.gguf$/i.test(f.path) && !/mmproj|imatrix/i.test(f.path));
    let ggufChoice = '';
    if (ggufs.length > 1) {
        for (const q of GGUF_PREFERENCE) {
            const hit = ggufs.find((f) => f.path.toUpperCase().includes(q.toUpperCase()));
            if (hit) { ggufChoice = hit.path; break; }
        }
        if (!ggufChoice) ggufChoice = ggufs.slice().sort((a, b) => a.size - b.size)[0].path;
    }
    const keep = [];
    const skipped = [];
    for (const f of files) {
        let why = '';
        if (FOREIGN_DIRS.test(f.path)) why = 'another framework\'s export';
        else if (/(^|\/)imatrix[^/]*\.(dat|gguf)$/i.test(f.path)) why = 'quantization calibration data';
        else if (FOREIGN_WEIGHTS.test(f.path)) why = 'a weight format bro does not load';
        else if (isDiffusers && !f.path.includes('/') && /\.safetensors$/i.test(f.path)) why = 'a single-file copy of the weights in the folders';
        else if (isWeightOrIndex(f.path) && dropVariants.size) {
            const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
            const drop = dropVariants.get(dir);
            if (drop && drop.has(weightVariant(f.path))) why = 'another precision of the same weights';
        }
        else if (ggufChoice && /\.gguf$/i.test(f.path) && f.path !== ggufChoice && !/mmproj/i.test(f.path)) why = 'another quantization';
        else if (/\.(png|jpe?g|gif|webp|mp4|wav|mp3)$/i.test(f.path) && f.size > 256 * 1024) why = 'a sample image or clip';
        if (why) skipped.push({ path: f.path, why });
        else keep.push(f);
    }
    return { files: keep, skipped, bytes: keep.reduce((a, f) => a + f.size, 0), ggufChoice };
}

// What bro.diffusion.loadModel runs, by model_index.json's _class_name
// (brodiffusion model_config.cpp); the ones it does not are named.
function diffusersFamily(className) {
    const c = String(className || '');
    if (/XL|StableDiffusion3|Cascade|Kandinsky|Wan|LTX|Hunyuan|Cog|Video/i.test(c)) return { family: 'diffusers', supported: false };
    if (/StableDiffusion/i.test(c)) return { family: 'sd15', supported: true };
    if (/Flux/i.test(c)) return { family: 'flux', supported: true };
    if (/Sana/i.test(c)) return { family: 'sana', supported: true };
    if (/PixArt/i.test(c)) return { family: 'pixart', supported: true };
    if (/Krea2/i.test(c)) return { family: 'krea2', supported: true };
    if (/QwenImage21/i.test(c)) return { family: 'qwen-image', supported: true };
    return { family: 'diffusers', supported: false };
}

/**
 * What a model is, from its file list and (when it has them) its
 * model_index.json and config.json.
 * @returns {{modality: string, family: string, supported: boolean, label: string, note: string}}
 */
function classify(files, modelIndex, config) {
    const paths = files.map((f) => f.path);
    const has = (re) => paths.some((p) => re.test(p));
    if (modelIndex) {
        const cls = modelIndex._class_name || 'an unknown pipeline';
        const d = diffusersFamily(cls);
        return {
            modality: 'image',
            family: d.family,
            supported: d.supported,
            label: `Image model (${cls})`,
            note: d.supported ? '' : `Overloom's image generator does not run ${cls} models yet.`,
        };
    }
    const arch = config && Array.isArray(config.architectures) ? config.architectures.join(' ') : '';
    if (/YuE2ForCausalLM/.test(arch)) {
        return { modality: 'music', family: 'yue2', supported: true, label: 'Music model (YuE2)', note: '' };
    }
    if (/YuE2VAE/.test(arch)) {
        return { modality: 'data', family: 'yue2-vae', supported: true, label: 'YuE2 audio codec',
            note: 'YuE2 songs are sung through it; on its own it encodes a sound.' };
    }
    if (/Parakeet/.test(arch)) {
        return { modality: 'text', family: 'asr', supported: true, label: `Speech recognition (${config.architectures[0]})`, note: '' };
    }
    if (config && (config.tts_model_type || /tts/i.test(String(config.model_type || '')))) {
        const isQwen = Boolean(config.tts_model_type);
        return {
            modality: 'audio',
            family: isQwen ? 'tts' : 'tts-other',
            supported: isQwen,
            label: isQwen ? `Voice model (Qwen3-TTS, ${config.tts_model_type})` : 'Voice model',
            note: isQwen ? '' : 'Overloom reads voice models of the Qwen3-TTS architecture.',
        };
    }
    if (has(/(^|\/)diffusion_models\/triposplat/i)) {
        return { modality: 'scene3d', family: 'triposplat', supported: true, label: '3D model (TripoSplat)', note: '' };
    }
    if (has(/\.gguf$/i)) {
        return { modality: 'text', family: 'llm', supported: true, label: 'Language model (GGUF)', note: '' };
    }
    if (config && Array.isArray(config.architectures) && config.architectures.some((a) => /ForCausalLM|ForConditionalGeneration/.test(a))) {
        return { modality: 'text', family: 'llm', supported: true, label: `Language model (${config.architectures[0]})`, note: '' };
    }
    // Helpers whose kind their config says, though no step reads them yet: what they do.
    const type = String((config && config.model_type) || '');
    const types = config ? JSON.stringify(config).match(/"model_type":\s*"([^"]+)"/g) || [] : [];
    const kindOf = (re) => re.test(type) || types.some((t) => re.test(t));
    const helper = (family, label) => ({ modality: 'data', family, supported: false, label, note: 'No step reads this kind of model yet.' });
    if (kindOf(/\bclip\b|"clip"/)) return helper('clip-encoder', 'Pictures and words compared (CLIP)');
    if (kindOf(/owlv2|owlvit/)) return helper('owlv2', 'Finds things named in words (OWLv2)');
    if (kindOf(/sam2/)) return helper('sam2', 'Cuts out what is pointed at (SAM 2)');
    if (config && Array.isArray(config.sources) && config.samplerate) return helper('demucs', `Splits a song into ${config.sources.join(', ')} (Demucs)`);
    if (!has(/\.(safetensors|gguf)$/i)) {
        return {
            modality: 'data', family: 'generic', supported: false, label: 'Unknown model',
            note: has(FOREIGN_WEIGHTS) ? 'It has only PyTorch, ONNX or other weights; bro loads safetensors and GGUF.' : 'It has no weight files.',
        };
    }
    return { modality: 'data', family: 'generic', supported: false, label: 'Unknown model', note: 'Overloom cannot tell what kind of model this is.' };
}

/** classify() for a folder (or a single weight file) on this machine. */
function classifyLocal(p) {
    let st;
    try { st = fs.statSync(p); } catch (_) { return null; }
    if (st.isFile()) {
        const files = [{ path: path.basename(p), size: st.size }];
        return Object.assign(classify(files, null, null), { bytes: st.size, files: 1 });
    }
    const files = [];
    (function walk(dir, rel, depth) {
        if (depth > 3) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
        for (const e of entries) {
            if (e.name.startsWith('.')) continue;
            const full = path.join(dir, e.name);
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) walk(full, r, depth + 1);
            else if (e.isFile()) {
                let size = 0;
                try { size = fs.statSync(full).size; } catch (_) {}
                files.push({ path: r, size });
            }
        }
    })(p, '', 0);
    const readJson = (name) => {
        try { return JSON.parse(fs.readFileSync(path.join(p, name), 'utf8')); } catch (_) { return null; }
    };
    return Object.assign(classify(files, readJson('model_index.json'), readJson('config.json')), {
        bytes: files.reduce((a, f) => a + f.size, 0),
        files: files.length,
    });
}

module.exports = {
    hfEndpoint,
    hfToken,
    parseModelSource,
    repoFolder,
    listRepo,
    resolveUrl,
    readRepoJson,
    checkFileAccess,
    planFiles,
    classify,
    classifyLocal,
    isRepoId,
};
