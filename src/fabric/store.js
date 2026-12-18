// Overloom Fabric — a machine's models.
// Finds installed checkpoints in the model folders (a model is a folder, or a
// Hugging Face repo installed as <owner>/<repo>), lists folders linked from
// elsewhere on the machine, inspects safetensors/GGUF headers without loading
// weights, and installs models from Hugging Face (model_install.js).

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { ensureTensorInit } = require('./hardware.js');
const { classifyLocal } = require('./hf_repo.js');
const { inspectSource, addFromSource } = require('./model_install.js');

const LINKS_FILE = 'linked-models.json';

// A folder that is a model by itself: weights or a model description at its top.
function looksLikeModel(dir) {
    let entries;
    try { entries = fs.readdirSync(dir); } catch (_) { return false; }
    return entries.some((n) => n === 'model_index.json' || n === 'config.json' || n === '.gitattributes' ||
        /\.(safetensors|gguf)$/i.test(n));
}

// Declarative catalog of modern models for zero-manual-download provisioning.
const MODEL_MANIFESTS = {
    'qwen-image-2.1': {
        id: 'qwen-image-2.1',
        name: 'Qwen-Image 2.1 (7.1B MMDiT + Edit)',
        family: 'qwen-image',
        modality: 'image',
        estimatedBytes: 30900 * 1024 * 1024,
        quant: 'bf16',
        hfRepo: 'Qwen/Qwen-Image-2.1',
        files: [],
    },
    'sana-1600m': {
        id: 'sana-1600m',
        name: 'Sana 1.6B (Gemma-2 Linear DiT)',
        family: 'sana',
        modality: 'image',
        estimatedBytes: 7200 * 1024 * 1024,
        quant: 'fp16',
        hfRepo: 'Efficient-Large-Model/Sana_1600M_1024px_diffusers',
        files: [],
    },
    'sana-600m': {
        id: 'sana-600m',
        name: 'Sana 600M (Fast Linear DiT)',
        family: 'sana',
        modality: 'image',
        estimatedBytes: 6800 * 1024 * 1024,
        quant: 'fp16',
        hfRepo: 'Efficient-Large-Model/Sana_600M_512px_diffusers',
        files: [],
    },
    'flux-schnell-fp8': {
        id: 'flux-schnell-fp8',
        name: 'FLUX.1 Schnell (FP8 E4M3, 4-step)',
        family: 'flux',
        modality: 'image',
        estimatedBytes: 11900 * 1024 * 1024,
        quant: 'fp8_e4m3',
        hfRepo: 'black-forest-labs/FLUX.1-schnell',
        files: [],
    },
    'qwen3-tts-1.7b-voicedesign': {
        id: 'qwen3-tts-1.7b-voicedesign',
        name: 'Qwen3-TTS 1.7B VoiceDesign',
        family: 'tts',
        modality: 'audio',
        estimatedBytes: 4200 * 1024 * 1024,
        quant: 'bf16',
        hfRepo: 'Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign',
        files: [],
    },
    'triposplat': {
        id: 'triposplat',
        name: 'TripoSplat (Image to 3D Gaussian Splat)',
        family: 'triposplat',
        modality: 'scene3d',
        estimatedBytes: 4150 * 1024 * 1024,
        quant: 'fp16',
        hfRepo: 'VAST-AI/TripoSplat',
        files: [],
    },
};

function defaultSearchDirs(extraDirs = []) {
    const dirs = [];
    const add = (d) => {
        if (!d || typeof d !== 'string') return;
        const abs = path.resolve(d);
        if (!dirs.includes(abs)) dirs.push(abs);
    };

    for (const d of extraDirs) add(d);
    if (typeof process !== 'undefined' && process.env && process.env.OVERLOOM_MODELS_DIR) {
        for (const seg of process.env.OVERLOOM_MODELS_DIR.split(path.delimiter)) add(seg);
    }
    if (typeof bro !== 'undefined' && bro.models && Array.isArray(bro.models.dirs)) {
        for (const d of bro.models.dirs) add(d);
    }
    if (typeof bro !== 'undefined' && bro.app && bro.app.dataDir) {
        add(path.join(bro.app.dataDir, 'models'));
    }
    const home = typeof os.homedir === 'function' ? os.homedir() : '';
    if (home) {
        add(path.join(home, '.local', 'share', 'overloom', 'models'));
        add(path.join(home, 'models'));
        add(path.join(home, 'projects', 'brodiffusion', 'weights'));
        add(path.join(home, 'projects', 'brolm', 'weights'));
        add(path.join(home, 'projects', 'brovisionml', 'weights'));
    }
    return dirs;
}

function dirSizeAndWeights(dirPath, maxDepth = 2) {
    let totalBytes = 0;
    const weightFiles = [];
    function walk(cur, depth) {
        if (depth > maxDepth) return;
        let entries;
        try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (_) { return; }
        for (const ent of entries) {
            if (ent.name.startsWith('.')) continue;
            const full = path.join(cur, ent.name);
            if (ent.isDirectory()) {
                walk(full, depth + 1);
            } else if (ent.isFile()) {
                try {
                    const st = fs.statSync(full);
                    totalBytes += st.size;
                    if (ent.name.endsWith('.safetensors') || ent.name.endsWith('.gguf')) {
                        weightFiles.push({ path: full, rel: path.relative(dirPath, full), size: st.size });
                    }
                } catch (_) {}
            }
        }
    }
    walk(dirPath, 0);
    return { totalBytes, weightFiles };
}

function inspectWeightHeader(filePath) {
    if (!ensureTensorInit() || !bro.tensor) return null;
    try {
        if (filePath.endsWith('.safetensors') && typeof bro.tensor.openSafetensors === 'function') {
            const sf = bro.tensor.openSafetensors(filePath);
            const hdr = sf.header ? sf.header() : {};
            const meta = sf.metadata ? sf.metadata() : {};
            sf.close();
            const dtypes = new Set();
            let count = 0;
            for (const [k, info] of Object.entries(hdr)) {
                if (k === '__metadata__') continue;
                count++;
                if (info && info.dtype) dtypes.add(info.dtype);
            }
            return { format: 'safetensors', tensorCount: count, dtypes: Array.from(dtypes), metadata: meta };
        }
        if (filePath.endsWith('.gguf') && typeof bro.tensor.openGguf === 'function') {
            const gf = bro.tensor.openGguf(filePath);
            const names = gf.names ? gf.names() : [];
            gf.close();
            return { format: 'gguf', tensorCount: names.length, dtypes: ['gguf'] };
        }
    } catch (_) {}
    return null;
}

class ModelStore {
    constructor(opts = {}) {
        this.extraDirs = Array.isArray(opts.extraDirs) ? opts.extraDirs.slice() : [];
        this.installDir = opts.installDir || null;
        this.manifests = Object.assign({}, MODEL_MANIFESTS, opts.manifests || {});
        this.installed = new Map(); // id -> descriptor
        this.activeDownloads = new Map(); // id -> { promise, abortController }
        this.linked = null; // absolute paths, loaded on first use
        this.hfEndpoint = opts.hfEndpoint || null; // else HF_ENDPOINT, else huggingface.co
    }

    // ── Linked folders: models used where they are ───────────────────────────
    _linksPath() {
        return path.join(this.getPrimaryInstallDir(), LINKS_FILE);
    }

    _loadLinks() {
        if (this.linked) return this.linked;
        this.linked = [];
        try {
            const list = JSON.parse(fs.readFileSync(this._linksPath(), 'utf8'));
            if (Array.isArray(list)) this.linked = list.filter((p) => typeof p === 'string' && path.isAbsolute(p));
        } catch (_) {}
        return this.linked;
    }

    _saveLinks() {
        fs.mkdirSync(path.dirname(this._linksPath()), { recursive: true });
        fs.writeFileSync(this._linksPath(), JSON.stringify(this.linked, null, 2));
    }

    isLinked(p) {
        return this._loadLinks().includes(path.resolve(p));
    }

    /** The catalog id of the model at `p` (a linked folder goes by its name), or ''. */
    idOfPath(p) {
        const abs = path.resolve(p);
        for (const [id, m] of this.installed) if (m.path && path.resolve(m.path) === abs) return id;
        return '';
    }

    /** Remember a model folder (or file) elsewhere on this machine. */
    link(p) {
        const abs = path.resolve(p);
        if (!this._loadLinks().includes(abs)) {
            this.linked.push(abs);
            this._saveLinks();
        }
        this.scanInstalled();
        return abs;
    }

    /** Forget a linked folder (its files stay). */
    unlink(p) {
        const abs = path.resolve(p);
        this._loadLinks();
        this.linked = this.linked.filter((x) => x !== abs);
        this._saveLinks();
        this.scanInstalled();
    }

    inspect(text, opts = {}) {
        return inspectSource(this, text, opts);
    }

    add(text, opts = {}) {
        return addFromSource(this, text, opts);
    }

    getSearchDirs() {
        // Where this store installs is always among where it looks.
        const dirs = defaultSearchDirs(this.extraDirs);
        const own = this.getPrimaryInstallDir();
        return dirs.some((d) => path.resolve(d) === own) ? dirs : [own, ...dirs];
    }

    getPrimaryInstallDir() {
        if (this.installDir) return path.resolve(this.installDir);
        if (typeof bro !== 'undefined' && bro.app && bro.app.dataDir) {
            return path.join(bro.app.dataDir, 'models');
        }
        const home = typeof os.homedir === 'function' ? os.homedir() : os.tmpdir();
        return path.join(home, '.local', 'share', 'overloom', 'models');
    }

    scanInstalled() {
        const found = new Map();
        const dirs = this.getSearchDirs();

        const addDir = (id, full, linked) => {
            if (found.has(id)) return;
            const { totalBytes, weightFiles } = dirSizeAndWeights(full, 3);
            if (weightFiles.length === 0) return;
            const manifest = this.manifests[id] || null;
            const sampleHeader = inspectWeightHeader(weightFiles[0].path);
            const c = classifyLocal(full) || {};
            const known = c.family && c.family !== 'generic';
            const fam = manifest ? manifest.family : (known ? c.family : inferFamily(id, weightFiles));
            found.set(id, {
                id,
                name: manifest ? manifest.name : (id.includes('/') ? id.split('/').pop() : id),
                family: fam,
                modality: manifest ? manifest.modality : (known ? c.modality : inferModality(fam)),
                supported: manifest ? true : c.supported !== false || !known,
                label: c.label || '',
                path: full,
                bytes: totalBytes,
                files: weightFiles.length,
                dtypes: sampleHeader ? sampleHeader.dtypes : [],
                tensorCount: sampleHeader ? sampleHeader.tensorCount : 0,
                installed: true,
                linked: Boolean(linked),
            });
        };

        for (const root of dirs) {
            if (!fs.existsSync(root)) continue;
            let entries;
            try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { continue; }
            for (const ent of entries) {
                if (ent.name.startsWith('.')) continue;
                const full = path.join(root, ent.name);
                if (ent.isDirectory()) {
                    // <owner>/<repo>, as a Hugging Face install lays it out: an
                    // owner folder holds model folders and is not one itself.
                    if (!looksLikeModel(full)) {
                        let subs = [];
                        try { subs = fs.readdirSync(full, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')); } catch (_) {}
                        const models = subs.filter((d) => looksLikeModel(path.join(full, d.name)) &&
                            fs.readdirSync(path.join(full, d.name)).some((n) => n === '.gitattributes' || n === 'model_index.json' || n === 'config.json' || /\.gguf$/i.test(n)));
                        if (models.length > 0) {
                            for (const d of models) addDir(`${ent.name}/${d.name}`, path.join(full, d.name), false);
                            continue;
                        }
                    }
                    addDir(ent.name, full, false);
                } else if (ent.isFile() && (ent.name.endsWith('.safetensors') || ent.name.endsWith('.gguf'))) {
                    const id = ent.name.replace(/\.(safetensors|gguf)$/i, '');
                    if (found.has(id)) continue;
                    const st = fs.statSync(full);
                    const hdr = inspectWeightHeader(full);
                    const fam = inferFamily(id, [{ rel: ent.name }]);
                    found.set(id, {
                        id,
                        name: ent.name,
                        family: fam,
                        modality: inferModality(fam),
                        path: full,
                        bytes: st.size,
                        files: 1,
                        dtypes: hdr ? hdr.dtypes : [],
                        tensorCount: hdr ? hdr.tensorCount : 0,
                        installed: true,
                    });
                }
            }
        }

        // Linked folders and files. A folder goes by its name like a scanned one, so a flow
        // naming its steps opens on another machine that has it; by its path only when two
        // folders share a name.
        for (const p of this._loadLinks()) {
            if (found.has(p) || !fs.existsSync(p)) continue;
            if (fs.statSync(p).isDirectory()) {
                const base = path.basename(p);
                const taken = found.has(base) && found.get(base).path !== p;
                if (found.has(base) && !taken) continue;
                const id = taken ? p : base;
                addDir(id, p, true);
                if (found.has(id)) found.get(id).name = base;
                continue;
            }
            const c = classifyLocal(p) || {};
            found.set(p, {
                id: p,
                name: path.basename(p),
                family: c.family || 'generic',
                modality: c.modality || 'data',
                supported: c.supported !== false,
                label: c.label || '',
                path: p,
                bytes: c.bytes || 0,
                files: 1,
                dtypes: [],
                tensorCount: 0,
                installed: true,
                linked: true,
            });
        }

        this.installed = found;
        return this.listCatalog();
    }

    listCatalog() {
        const out = [];
        const seen = new Set();
        for (const [id, inst] of this.installed.entries()) {
            out.push(inst);
            seen.add(id);
        }
        for (const [id, m] of Object.entries(this.manifests)) {
            if (seen.has(id)) continue;
            out.push({
                id: m.id,
                name: m.name,
                family: m.family,
                modality: m.modality,
                path: null,
                bytes: m.estimatedBytes || 0,
                files: (m.files || []).length,
                dtypes: m.quant ? [m.quant] : [],
                installed: false,
                provisionable: Boolean(m.hfRepo),
                hfRepo: m.hfRepo || '',
            });
        }
        return out;
    }

    find(modelId) {
        if (this.installed.size === 0) this.scanInstalled();
        if (this.installed.has(modelId)) return this.installed.get(modelId).path;
        // Direct absolute path support
        if (typeof modelId === 'string' && path.isAbsolute(modelId) && fs.existsSync(modelId)) {
            return modelId;
        }
        for (const root of this.getSearchDirs()) {
            const candidate = path.join(root, modelId);
            if (fs.existsSync(candidate)) return candidate;
        }
        return null;
    }

    /**
     * Install a model from Hugging Face: a catalog id (its manifest names the
     * repo; it installs under that id) or anything add() takes. One install
     * of an id at a time: a second call while it runs shares it.
     * @param {object} [opts] { signal, onProgress }
     */
    async provision(modelIdOrSource, opts = {}) {
        const manifest = this.manifests[modelIdOrSource] || null;
        const key = String(modelIdOrSource);
        if (manifest && !manifest.hfRepo) throw new Error(`${manifest.name} has no download source.`);
        if (this.activeDownloads.has(key)) return this.activeDownloads.get(key).promise;
        const job = manifest
            ? this.add(manifest.hfRepo, Object.assign({}, opts, { folder: manifest.id }))
            : this.add(key, opts);
        this.activeDownloads.set(key, { promise: job });
        try {
            return await job;
        } finally {
            this.activeDownloads.delete(key);
        }
    }

    /**
     * Receives a private/custom weight file pushed from a peer (e.g. a local LoRA).
     */
    receivePushedFile(modelId, relPath, bytes) {
        const cleanRel = relPath.replace(/^[/\\]+/, '').replace(/\.\./g, '_');
        const dest = path.join(this.getPrimaryInstallDir(), modelId, cleanRel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        fs.writeFileSync(dest, u8);
        this.scanInstalled();
        return dest;
    }
}

function inferFamily(id, files) {
    const s = (id + ' ' + files.map((f) => f.rel).join(' ')).toLowerCase();
    // A folder of LoRAs (no model_index.json or config.json of its own) adapts a model; it is not one.
    if (/lora/.test(String(id).toLowerCase()) && !files.some((f) => /(^|[\\/])(model_index|config)\.json$/i.test(f.rel))) return 'lora';
    if (/controlnet/.test(String(id).toLowerCase())) return 'controlnet';
    if (s.includes('qwen-image')) return 'qwen-image';
    if (s.includes('triposplat')) return 'triposplat';
    if (s.includes('qwen3-tts')) return 'tts';
    if (s.includes('tts') || s.includes('omnivoice') || s.includes('kokoro')) return 'tts-other';
    if (s.includes('asr') || s.includes('parakeet')) return 'asr';
    if (s.includes('wan') || s.includes('ltx') || s.includes('hunyuan')) return 'video-dit';
    if (s.includes('sana')) return 'sana';
    if (s.includes('flux')) return 'flux';
    if (s.includes('krea')) return 'krea2';
    if (s.includes('pixart')) return 'pixart';
    if (s.includes('t5-xxl') || s.includes('umt5') || s.includes('clip')) return 'encoder';
    if (s.includes('qwen') || s.includes('llama') || s.includes('gemma') || s.includes('mistral')) return 'llm';
    // A diffusers SD 1.5 folder runs in the Image Generator; a bare one only in the JS LCM step.
    if (s.includes('lcm') || s.includes('sd15') || s.includes('unet')) {
        return files.some((f) => /(^|[\\/])model_index\.json$/i.test(f.rel)) ? 'sd15' : 'sd15-legacy';
    }
    return 'generic';
}

function inferModality(family) {
    if (family === 'qwen-image' || family === 'sana' || family === 'flux' || family === 'krea2' || family === 'pixart' || family === 'sd15' || family === 'sd15-legacy') return 'image';
    if (family === 'video-dit') return 'clip';
    if (family === 'tts') return 'audio';
    if (family === 'triposplat') return 'scene3d';
    if (family === 'llm') return 'text';
    if (family === 'controlnet' || family === 'lora') return 'control';
    return 'data';
}

module.exports = {
    MODEL_MANIFESTS,
    ModelStore,
    defaultSearchDirs,
    inspectWeightHeader,
};
