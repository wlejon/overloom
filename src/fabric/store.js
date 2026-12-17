// Overloom Fabric — Content-Addressed Model Store & Auto-Provisioner.
// Discovers installed checkpoints, inspects safetensors/GGUF headers without loading weights,
// and auto-provisions missing models over resumable streaming HTTP / Hugging Face / peer push.

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { sha256Hex } = require('../ir/hash.js');
const { ensureTensorInit } = require('./hardware.js');

// Declarative catalog of modern models for zero-manual-download provisioning.
const MODEL_MANIFESTS = {
    'qwen-image-2.1': {
        id: 'qwen-image-2.1',
        name: 'Qwen-Image 2.1 (7.1B MMDiT + Edit)',
        family: 'qwen-image',
        modality: 'image',
        estimatedBytes: 30900 * 1024 * 1024,
        quant: 'bf16',
        hfRepo: 'Qwen/Qwen-Image',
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
    }

    getSearchDirs() {
        return defaultSearchDirs(this.extraDirs);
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

        for (const root of dirs) {
            if (!fs.existsSync(root)) continue;
            let entries;
            try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { continue; }
            for (const ent of entries) {
                if (ent.name.startsWith('.')) continue;
                const full = path.join(root, ent.name);
                if (ent.isDirectory()) {
                    const { totalBytes, weightFiles } = dirSizeAndWeights(full, 2);
                    if (weightFiles.length === 0) continue;
                    const id = ent.name;
                    if (found.has(id)) continue;
                    const manifest = this.manifests[id] || null;
                    const sampleHeader = inspectWeightHeader(weightFiles[0].path);
                    const fam = manifest ? manifest.family : inferFamily(id, weightFiles);
                    const mod = manifest ? manifest.modality : inferModality(fam);
                    found.set(id, {
                        id,
                        name: manifest ? manifest.name : id,
                        family: fam,
                        modality: mod,
                        path: full,
                        bytes: totalBytes,
                        files: weightFiles.length,
                        dtypes: sampleHeader ? sampleHeader.dtypes : [],
                        tensorCount: sampleHeader ? sampleHeader.tensorCount : 0,
                        installed: true,
                    });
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
                provisionable: (m.files || []).length > 0,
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
     * Auto-provisions a model by manifest ID or explicit file spec { id, files: [{ rel, url, sha256 }] }.
     * Resumes partial downloads with HTTP Range, verifies SHA-256 when specified, and renames atomically.
     */
    async provision(modelIdOrSpec, opts = {}) {
        const spec = typeof modelIdOrSpec === 'string'
            ? this.manifests[modelIdOrSpec]
            : modelIdOrSpec;
        const modelId = typeof modelIdOrSpec === 'string' ? modelIdOrSpec : (spec && spec.id);
        if (!modelId) throw new Error('Model provision requires a model id or manifest');

        const existing = this.find(modelId);
        if (existing && !opts.force) {
            return { id: modelId, path: existing, cached: true };
        }

        if (this.activeDownloads.has(modelId)) {
            return this.activeDownloads.get(modelId).promise;
        }

        if (!spec || !Array.isArray(spec.files) || spec.files.length === 0) {
            // Try bro.models.fetch as a fallback on main realm
            if (typeof bro !== 'undefined' && bro.models && typeof bro.models.fetch === 'function') {
                const dir = await bro.models.fetch(modelId, {
                    signal: opts.signal,
                    onProgress: (p) => {
                        if (opts.onProgress) {
                            opts.onProgress({
                                modelId,
                                file: p.file || '',
                                doneBytes: p.done || 0,
                                totalBytes: p.total || 0,
                                percent: p.total ? (p.done / p.total) * 100 : 0,
                                phase: 'downloading',
                            });
                        }
                    },
                });
                this.scanInstalled();
                return { id: modelId, path: dir, cached: false };
            }
            throw new Error(`No downloadable file manifest registered for model '${modelId}'`);
        }

        const ac = new AbortController();
        if (opts.signal) {
            if (opts.signal.aborted) ac.abort(opts.signal.reason);
            else opts.signal.addEventListener('abort', () => ac.abort(opts.signal.reason), { once: true });
        }

        const installRoot = opts.targetDir || this.getPrimaryInstallDir();
        const stageDir = path.join(installRoot, '.staging', modelId);
        const finalDir = path.join(installRoot, modelId);

        const job = (async () => {
            fs.mkdirSync(stageDir, { recursive: true });
            const headersBase = {};
            if (opts.hfToken) headersBase.Authorization = `Bearer ${opts.hfToken}`;

            let completedFiles = 0;
            const totalFiles = spec.files.length;

            for (const entry of spec.files) {
                if (ac.signal.aborted) throw new Error('Provision aborted');
                const targetFile = path.join(stageDir, entry.rel);
                const partFile = targetFile + '.part';
                fs.mkdirSync(path.dirname(targetFile), { recursive: true });

                if (!fs.existsSync(targetFile)) {
                    let existingBytes = 0;
                    if (fs.existsSync(partFile)) {
                        try { existingBytes = fs.statSync(partFile).size; } catch (_) {}
                    }
                    const headers = Object.assign({}, headersBase);
                    if (existingBytes > 0) headers.Range = `bytes=${existingBytes}-`;

                    const res = await fetch(entry.url, { headers, signal: ac.signal });
                    if (!res.ok && res.status !== 206) {
                        throw new Error(`HTTP ${res.status} downloading ${entry.url}`);
                    }
                    const resuming = res.status === 206 && existingBytes > 0;
                    const contentLen = parseInt(res.headers.get('content-length') || '0', 10) || 0;
                    const totalBytes = resuming ? existingBytes + contentLen : contentLen;
                    let doneBytes = resuming ? existingBytes : 0;

                    const fd = fs.openSync(partFile, resuming ? 'a' : 'w');
                    try {
                        if (res.body && typeof res.body.getReader === 'function') {
                            const reader = res.body.getReader();
                            while (true) {
                                const { value, done } = await reader.read();
                                if (done) break;
                                const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
                                fs.writeSync(fd, u8, 0, u8.byteLength, null);
                                doneBytes += u8.byteLength;
                                if (opts.onProgress) {
                                    opts.onProgress({
                                        modelId,
                                        file: entry.rel,
                                        fileIndex: completedFiles,
                                        fileCount: totalFiles,
                                        doneBytes,
                                        totalBytes,
                                        percent: totalBytes > 0 ? Math.min(100, (doneBytes / totalBytes) * 100) : 0,
                                        phase: 'downloading',
                                    });
                                }
                            }
                        } else {
                            const buf = new Uint8Array(await res.arrayBuffer());
                            fs.writeSync(fd, buf, 0, buf.byteLength, null);
                            doneBytes += buf.byteLength;
                        }
                        fs.fsyncSync(fd);
                    } finally {
                        fs.closeSync(fd);
                    }

                    if (entry.sha256) {
                        if (opts.onProgress) {
                            opts.onProgress({ modelId, file: entry.rel, doneBytes, totalBytes, percent: 100, phase: 'verifying' });
                        }
                        const raw = new Uint8Array(fs.readFileSync(partFile));
                        const actual = await sha256Hex(raw);
                        if (actual.toLowerCase() !== entry.sha256.toLowerCase()) {
                            try { fs.unlinkSync(partFile); } catch (_) {}
                            throw new Error(`SHA-256 mismatch for ${entry.rel}: expected ${entry.sha256}, got ${actual}`);
                        }
                    }

                    fs.renameSync(partFile, targetFile);
                }
                completedFiles++;
            }

            if (fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true });
            fs.mkdirSync(path.dirname(finalDir), { recursive: true });
            fs.renameSync(stageDir, finalDir);
            this.scanInstalled();

            if (opts.onProgress) {
                opts.onProgress({
                    modelId,
                    file: '',
                    fileIndex: totalFiles,
                    fileCount: totalFiles,
                    doneBytes: 1,
                    totalBytes: 1,
                    percent: 100,
                    phase: 'ready',
                });
            }
            return { id: modelId, path: finalDir, cached: false };
        })();

        this.activeDownloads.set(modelId, { promise: job, abortController: ac });
        try {
            return await job;
        } finally {
            this.activeDownloads.delete(modelId);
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
    if (s.includes('lcm') || s.includes('sd15') || s.includes('unet')) return 'sd15-legacy';
    return 'generic';
}

function inferModality(family) {
    if (family === 'qwen-image' || family === 'sana' || family === 'flux' || family === 'krea2' || family === 'pixart' || family === 'sd15-legacy') return 'image';
    if (family === 'video-dit') return 'clip';
    if (family === 'tts') return 'audio';
    if (family === 'triposplat') return 'scene3d';
    if (family === 'llm') return 'text';
    return 'data';
}

module.exports = {
    MODEL_MANIFESTS,
    ModelStore,
    defaultSearchDirs,
    inspectWeightHeader,
};
