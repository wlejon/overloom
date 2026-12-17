// Overloom — control packs: what a model can be steered by beyond its prompt
// (packs/README.md). A pack is a folder with pack.json and the data files it
// names; the published copies live in the Hugging Face dataset
// wlejon/bro-controls, one folder per family, and install beside the models in
// <models>/.controls/<pack>/ on the machine that runs them.
//
//   packIdForFamily(family) / packIdForClass(modelClass)  which pack a model uses
//   installPack(store, packId, opts)   download it (and any bank it borrows from another repo)
//   openPack(store, packId)            the loaded pack, or null when it is not installed
//   describePack(pack)                 what the inspector draws: controls without vectors
//
// Bank formats are read here; what a control does to a model is its family's
// runner (src/models/families/).

'use strict';

const fs = require('fs');
const path = require('path');
const { listRepo, resolveUrl, hfToken, hfEndpoint } = require('../fabric/hf_repo.js');

const PACK_REPO = 'datasets/wlejon/bro-controls';
const PACK_OF_FAMILY = { krea2: 'krea2', 'qwen-image': 'qwen-image-2.1', tts: 'qwen-tts' };
const PACK_OF_CLASS = { Krea2: 'krea2', QwenImage21: 'qwen-image-2.1' };

function packIdForFamily(family) { return PACK_OF_FAMILY[family] || null; }
function packIdForClass(modelClass) { return PACK_OF_CLASS[modelClass] || null; }

function controlsRoot(store) { return path.join(store.getPrimaryInstallDir(), '.controls'); }
function packDir(store, packId) { return path.join(controlsRoot(store), packId); }
// A bank borrowed from another repo lands under _repos/<repo>/<file>.
function borrowedPath(dir, bank) { return path.join(dir, '_repos', ...bank.repo.split('/'), ...bank.file.split('/')); }

function readJson(p) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
}

/**
 * Download pack `packId` into the store's .controls folder: every file of its
 * folder in the controls dataset, then each bank pack.json borrows from
 * another repo. Staged and renamed into place, so a half-installed pack is
 * never read.
 */
const installing = new Map(); // dir -> the install under way, which a second ask joins

function installPack(store, packId, opts = {}) {
    const dir = packDir(store, packId);
    if (!installing.has(dir)) {
        installing.set(dir, installPackNow(store, packId, opts).finally(() => installing.delete(dir)));
    }
    return installing.get(dir);
}

async function installPackNow(store, packId, opts) {
    const download = require('download');
    const ep = store.hfEndpoint || hfEndpoint();
    const token = hfToken();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const repo = store.controlsRepo || PACK_REPO;
    const dir = packDir(store, packId);
    const stage = `${dir}.part`;
    fs.mkdirSync(stage, { recursive: true });
    // What the installed copy was made of: { '<repo>:<path>': oid }. A file
    // whose oid is unchanged is copied from it rather than downloaded again.
    const before = (readJson(path.join(dir, 'installed.json')) || {}).files || {};
    const record = {};

    const fetchFiles = async (fromRepo, files, destOf) => {
        for (const f of files) {
            const dest = destOf(f);
            const id = `${fromRepo}:${f.path}`;
            record[id] = f.oid || '';
            const old = path.join(dir, path.relative(stage, dest));
            if (f.oid && before[id] === f.oid && fs.existsSync(old)) {
                fs.mkdirSync(path.dirname(dest), { recursive: true });
                fs.copyFileSync(old, dest);
                continue;
            }
            if (fs.existsSync(dest) && fs.statSync(dest).size === f.size && !f.oid) continue;
            await download(resolveUrl(ep, fromRepo, 'main', f.path), dest, {
                headers, size: f.size, sha256: f.sha256 || undefined, signal: opts.signal,
            });
        }
    };

    const listing = await listRepo(repo, { prefix: packId, endpoint: ep, token, signal: opts.signal });
    if (!listing.files.some((f) => f.path === `${packId}/pack.json`)) {
        const err = new Error(`There is no control pack named ${packId}.`);
        err.code = 'not-found';
        throw err;
    }
    await fetchFiles(repo, listing.files, (f) => path.join(stage, ...f.path.slice(packId.length + 1).split('/')));

    const manifest = readJson(path.join(stage, 'pack.json'));
    if (!manifest) throw new Error(`${packId}/pack.json is not JSON.`);
    for (const bank of Object.values(manifest.banks || {})) {
        if (!bank.repo || !bank.file) continue;
        const wanted = [bank.file, bank.attribution].filter(Boolean);
        const folder = bank.file.includes('/') ? bank.file.slice(0, bank.file.lastIndexOf('/')) : '';
        const other = await listRepo(bank.repo, { prefix: folder, endpoint: ep, token, signal: opts.signal });
        const files = other.files.filter((f) => wanted.includes(f.path));
        if (!files.some((f) => f.path === bank.file)) throw new Error(`${bank.repo} has no ${bank.file}.`);
        await fetchFiles(bank.repo, files, (f) => path.join(stage, '_repos', ...bank.repo.split('/'), ...f.path.split('/')));
    }

    fs.writeFileSync(path.join(stage, 'installed.json'), JSON.stringify({ repo, files: record }, null, 1));
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(stage, dir);
    packs.delete(dir);
    return { id: packId, path: dir };
}

// ── bank readers ─────────────────────────────────────────────────────────────

/**
 * A BCD1 file (brodiffusion cond_control.h): 'BCD1', u32 count, u32 dim, then
 * per direction u32 name length, the UTF-8 name, a float32 scale (the natural
 * injection norm) and dim float32s of unit direction. With namesOnly, the
 * vectors are skipped.
 * @returns {{names, dim, scales: Map, vectors: Map|null}}
 */
function readBcd1(file, namesOnly) {
    const buf = fs.readFileSync(file);
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (magic !== 'BCD1') throw new Error(`${path.basename(file)} is not a BCD1 direction file.`);
    const count = dv.getUint32(4, true);
    const dim = dv.getUint32(8, true);
    const names = [];
    const scales = new Map();
    const vectors = namesOnly ? null : new Map();
    const dec = new TextDecoder();
    let off = 12;
    for (let i = 0; i < count; i++) {
        const n = dv.getUint32(off, true);
        off += 4;
        const name = dec.decode(bytes.subarray(off, off + n));
        off += n;
        names.push(name);
        scales.set(name, dv.getFloat32(off, true));
        off += 4;
        if (vectors) vectors.set(name, new Float32Array(bytes.buffer.slice(bytes.byteOffset + off, bytes.byteOffset + off + dim * 4)));
        off += dim * 4;
    }
    return { names, dim, scales, vectors };
}

class Pack {
    constructor(dir, manifest) {
        this.dir = dir;
        this.manifest = manifest;
        this.id = path.basename(dir);
        this._banks = new Map();
    }

    /** The file a bank reads, on this machine. */
    bankPath(bankId) {
        const b = (this.manifest.banks || {})[bankId];
        if (!b || !b.file) return null;
        return b.repo ? borrowedPath(this.dir, b) : path.join(this.dir, ...b.file.split('/'));
    }

    sidePath(name) { return name ? path.join(this.dir, ...name.split('/')) : null; }

    /** A bank's data, read once: `{ format, names, dim, vectors?, json?, meta?, verdicts? }`. */
    bank(bankId, opts = {}) {
        const key = `${bankId}${opts.namesOnly ? ':names' : ''}`;
        if (this._banks.has(key)) return this._banks.get(key);
        const desc = (this.manifest.banks || {})[bankId];
        if (!desc) return null;
        const out = { format: desc.format, space: desc.space, names: [], dim: 0 };
        const file = this.bankPath(bankId);
        if (desc.format === 'bcd1') {
            const r = readBcd1(file, Boolean(opts.namesOnly));
            Object.assign(out, r);
        } else if (file) {
            const json = readJson(file);
            if (!json) throw new Error(`${this.id}: bank ${bankId} (${desc.file}) is missing or not JSON.`);
            out.json = json;
            if (desc.format === 'keyed-dirs') {
                out.names = Array.isArray(json.emotions) ? json.emotions.slice() : Object.keys(json.full || {});
                out.dim = json.dim || 0;
            } else if (desc.format === 'taps-dirs') {
                out.names = Object.keys(json.axes || {});
                out.dim = json.span || 0;
            } else if (desc.format === 'pca-basis') {
                out.names = Array.isArray(json.names) ? json.names.slice() : [];
                out.dim = json.dim || 0;
            }
        }
        if (desc.meta) out.meta = readJson(this.sidePath(desc.meta)) || {};
        if (desc.verdicts) {
            const v = readJson(this.sidePath(desc.verdicts));
            out.verdicts = (v && v.verdicts) || {};
        }
        this._banks.set(key, out);
        return out;
    }

    control(id) { return (this.manifest.controls || []).find((c) => c.id === id) || null; }
}

const packs = new Map(); // dir -> Pack
const refreshed = new Set(); // dirs brought up to date this run

/** The installed pack `packId`, or null. */
function openPack(store, packId) {
    if (!packId) return null;
    const dir = packDir(store, packId);
    if (packs.has(dir)) return packs.get(dir);
    const manifest = readJson(path.join(dir, 'pack.json'));
    if (!manifest) return null;
    const p = new Pack(dir, manifest);
    packs.set(dir, p);
    return p;
}

// ── the surface the inspector draws ─────────────────────────────────────────

const SLIDER_FIELDS = ['min', 'max', 'step', 'neutral'];

function pick(src, keys) {
    const o = {};
    for (const k of keys) if (src[k] !== undefined) o[k] = src[k];
    return o;
}

function titleOf(name) {
    const s = String(name).replace(/^[a-z]+\./, '').replace(/[._-]+/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function directionItems(pack, c) {
    const bank = pack.bank(c.bank, { namesOnly: true });
    if (!bank) return [];
    let names = Array.isArray(c.keys) ? c.keys.slice() : bank.names.slice();
    const meta = bank.meta || {};
    const json = bank.json || {};
    if (Object.keys(meta).length && !c.browse) {
        names = names.filter((n) => meta[n]);
        names.sort((a, b) => (meta[a].order ?? 1e9) - (meta[b].order ?? 1e9));
    }
    return names.map((name) => {
        const m = meta[name] || {};
        const atom = /^sae\.(\d+)$/.exec(name);
        const verdict = bank.verdicts && atom ? bank.verdicts[atom[1]] : null;
        return {
            key: `${c.id}:${name}`,
            name,
            label: m.label || (json.label && json.label[name]) || titleOf(name),
            group: m.category || c.label || '',
            preset: json.defaultAlpha ? json.defaultAlpha[name] : undefined,
            verdict: verdict ? verdict.v : undefined,
            note: verdict ? verdict.note : undefined,
        };
    });
}

/**
 * Every control of `pack` as the inspector draws it. A `directions` control
 * becomes one entry with an item per direction (its slider key is
 * `<control>:<direction>`); vectors stay on the machine.
 */
function describePack(pack, opts = {}) {
    const variant = opts.variant || '';
    const supported = Array.isArray(opts.supported) ? new Set(opts.supported) : null;
    const out = [];
    for (const c of pack.manifest.controls || []) {
        if (variant && Array.isArray(c.variants) && !c.variants.includes(variant)) continue;
        if (supported && !supported.has(c.id)) continue;
        const base = { key: c.id, kind: c.kind, label: c.label || titleOf(c.id), group: c.group || '', doc: c.doc || '',
            acts: c.acts || '', cost: c.cost || '' };
        if (c.kind === 'directions') {
            const items = directionItems(pack, c);
            if (!items.length) continue;
            const bankDesc = pack.manifest.banks[c.bank] || {};
            out.push(Object.assign(base, pick(c, SLIDER_FIELDS), {
                label: c.label || '', items, browse: Boolean(c.browse), bankDoc: bankDesc.doc || '',
            }));
        } else if (c.kind === 'map') {
            const bank = pack.bank(c.bank, { namesOnly: true });
            const json = bank && bank.json;
            const anchors = json && Array.isArray(json.anchors) ? json.anchors : [];
            out.push(Object.assign(base, {
                k: json ? json.k : 0,
                axes: json && Array.isArray(json.axisName) ? json.axisName.slice(0, 2) : ['', ''],
                range: json && Array.isArray(json.range) ? json.range.slice(0, 2) : null,
                anchors: anchors.map((coords, i) => ({ name: (json.names || [])[i] || `#${i + 1}`, coords })),
                derived: Boolean((pack.manifest.banks[c.bank] || {}).derived),
                home: c.home || '',
                amount: c.amount || null,
                languages: Array.isArray(c.languages) ? c.languages.slice() : null,
            }));
        } else if (c.kind === 'dial' || c.kind === 'phrase' || c.kind === 'reference' || c.kind === 'adapter' || c.kind === 'faders') {
            out.push(Object.assign(base, pick(c, SLIDER_FIELDS), c.presets ? { presets: c.presets } : {},
                c.modality ? { modality: c.modality } : {}));
        } else {
            out.push(Object.assign(base, c.source ? { source: c.source } : {}));
        }
    }
    return { id: pack.id, family: pack.manifest.family, title: pack.manifest.title || pack.id, controls: out };
}

// A Qwen3-TTS checkpoint's variant as the runner names it, from config.json.
function ttsVariant(dir) {
    const cfg = dir ? readJson(path.join(dir, 'config.json')) : null;
    return cfg && cfg.tts_model_type ? String(cfg.tts_model_type).replace(/_/g, '') : '';
}

/**
 * The controls installed model `modelId` has, installing its pack the first
 * time. `{ pack: null }` when the model's family has none.
 * @returns {Promise<{pack: object|null, variant?: string, error?: string, code?: string}>}
 */
async function describeControlsFor(store, modelId, opts = {}) {
    if (store.installed.size === 0) store.scanInstalled();
    const entry = store.installed.get(modelId) || null;
    if (!entry) return { pack: null, code: 'not-installed' };
    const packId = packIdForFamily(entry.family);
    if (!packId) return { pack: null };
    let pack = openPack(store, packId);
    // An installed pack is brought up to date once a run, unchanged files
    // copied over; offline, the installed copy serves.
    const dir = packDir(store, packId);
    if (pack && !refreshed.has(dir)) {
        refreshed.add(dir);
        try {
            await installPack(store, packId, opts);
            pack = openPack(store, packId) || pack;
        } catch (_) {}
    }
    if (!pack) {
        refreshed.add(dir);
        try {
            await installPack(store, packId, opts);
        } catch (e) {
            return { pack: null, error: String(e.message || e), code: e.code || 'network' };
        }
        pack = openPack(store, packId);
        if (!pack) return { pack: null, error: `The ${packId} control pack did not install.` };
    }
    const variant = entry.family === 'tts' ? ttsVariant(entry.path) : '';
    const runner = require('./families/index.js').runnerFor(packId);
    return { pack: describePack(pack, { variant, supported: runner ? runner.SUPPORTED : null }), variant };
}

module.exports = {
    PACK_REPO,
    describeControlsFor,
    ttsVariant,
    packIdForFamily,
    packIdForClass,
    packDir,
    installPack,
    openPack,
    describePack,
    readBcd1,
};
