// Overloom Fabric — adding a model to a machine's store.
//
// inspectSource(store, text) says what a typed source is before anything is
// downloaded: the repo's files, the ones that would be installed and their
// size, and what kind of model it is (hf_repo.js). addFromSource(store, text)
// then installs it:
//   * a Hugging Face repo downloads into <install dir>/<owner>/<repo> (or the
//     folder a caller names), each file through require('download') on a
//     native thread: resumed from a .part when a former try stopped, checked
//     against the Hub's sha256 for weight files, and the folder renamed into
//     place only when every file is in;
//   * a folder or file on this machine is linked, not copied: the store
//     remembers its path and lists it with the installed models.

'use strict';

const fs = require('fs');
const path = require('path');
const {
    parseModelSource, repoFolder, listRepo, readRepoJson, checkFileAccess, planFiles, classify, classifyLocal, hfToken, hfEndpoint,
} = require('./hf_repo.js');

const PARALLEL_FILES = 3;

function sourceError(message, code) {
    const e = new Error(message);
    e.code = code;
    return e;
}

/**
 * What `text` names, without installing it.
 * @returns {Promise<object>} { source: 'hf'|'path', id, name, modality, family, supported, label, note,
 *   bytes, files, skipped?, repo?, revision?, path?, installed }
 */
async function inspectSource(store, text, opts = {}) {
    const src = parseModelSource(text);
    if (src.kind === 'invalid') throw sourceError(src.reason, 'invalid');

    if (src.kind === 'path') {
        if (!fs.existsSync(src.path)) throw sourceError(`There is no ${src.path} on this machine.`, 'not-found');
        const c = classifyLocal(src.path);
        return Object.assign({
            source: 'path',
            id: store.idOfPath(src.path) || src.path,
            name: path.basename(src.path),
            path: src.path,
            installed: store.isLinked(src.path),
        }, c);
    }

    const hub = { token: hfToken(), endpoint: store.hfEndpoint || hfEndpoint(), signal: opts.signal };
    const listing = await listRepo(src.repo, Object.assign({ revision: src.revision }, hub));
    if (listing.files.length === 0) throw sourceError(`${src.repo} has no files.`, 'not-found');
    const has = (p) => listing.files.some((f) => f.path === p);
    const [modelIndex, config] = await Promise.all([
        has('model_index.json') ? readRepoJson(src.repo, src.revision, 'model_index.json', hub) : null,
        has('config.json') ? readRepoJson(src.repo, src.revision, 'config.json', hub) : null,
    ]);
    const plan = planFiles(listing.files);
    // Reading either JSON proved access; else one byte of a file does.
    if (!has('model_index.json') && !has('config.json') && plan.files.length > 0) {
        const smallest = plan.files.slice().sort((a, b) => a.size - b.size)[0];
        await checkFileAccess(src.repo, src.revision, smallest.path, hub);
    }
    const c = classify(plan.files, modelIndex, config);
    const id = opts.folder || repoFolder(src.repo, src.revision);
    return Object.assign({
        source: 'hf',
        id,
        name: src.repo.split('/')[1],
        repo: src.repo,
        revision: src.revision,
        repoBytes: listing.bytes,
        plan: plan.files,
        skipped: plan.skipped,
        installed: Boolean(store.find(id)),
        tokenUsed: Boolean(hub.token),
    }, c, { bytes: plan.bytes, files: plan.files.length });
}

/**
 * Install (or link) `text` on this machine.
 * @param {object} [opts] { folder, signal, onProgress({ id, done, total, file, files, phase }) }
 * @returns {Promise<{id, path, cached}>}
 */
async function addFromSource(store, text, opts = {}) {
    const info = await inspectSource(store, text, opts);
    if (info.source === 'path') {
        store.link(info.path);
        return { id: store.idOfPath(info.path) || info.id, path: info.path, cached: false };
    }
    const existing = store.find(info.id);
    if (existing) return { id: info.id, path: existing, cached: true };
    return installRepo(store, info, opts);
}

async function installRepo(store, info, opts) {
    const download = require('download');
    const root = store.getPrimaryInstallDir();
    const finalDir = path.join(root, ...info.id.split('/'));
    const stageDir = path.join(root, '.staging', ...info.id.split('/'));
    fs.mkdirSync(stageDir, { recursive: true });

    const token = hfToken();
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const total = info.bytes;
    const doneOf = new Map();  // file -> bytes on disk
    let finished = 0;
    let lastFile = '';
    const report = (phase) => {
        if (!opts.onProgress) return;
        let done = 0;
        for (const v of doneOf.values()) done += v;
        opts.onProgress({ id: info.id, done, total, file: lastFile, files: info.files, finished, phase });
    };

    const queue = info.plan.slice().sort((a, b) => b.size - a.size);  // the big ones first, so they overlap
    const ac = new AbortController();
    if (opts.signal) {
        if (opts.signal.aborted) ac.abort(opts.signal.reason);
        else opts.signal.addEventListener('abort', () => ac.abort(opts.signal.reason), { once: true });
    }
    let failure = null;
    const worker = async () => {
        while (queue.length && !failure) {
            const f = queue.shift();
            const dest = path.join(stageDir, ...f.path.split('/'));
            if (fs.existsSync(dest) && fs.statSync(dest).size === f.size) {
                doneOf.set(f.path, f.size);
                finished++;
                report('downloading');
                continue;
            }
            lastFile = f.path;
            const url = `${store.hfEndpoint || hfEndpoint()}/${info.repo}/resolve/${encodeURIComponent(info.revision)}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
            try {
                await download(url, dest, {
                    headers,
                    size: f.size,
                    sha256: f.sha256 || undefined,
                    signal: ac.signal,
                    onProgress: (p) => { doneOf.set(f.path, p.done); report('downloading'); },
                });
            } catch (e) {
                if (!failure) failure = e;
                ac.abort();
                return;
            }
            doneOf.set(f.path, f.size);
            finished++;
            report('downloading');
        }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_FILES, queue.length || 1) }, worker));
    if (failure) {
        if (opts.signal && opts.signal.aborted) throw sourceError('Download cancelled', 'cancelled');
        const e = sourceError(`Downloading ${info.repo} failed: ${String(failure.message || failure).replace(/^download: /, '')}`,
            failure.code || 'network');
        throw e;
    }

    // Every file is in: the folder into place in one rename.
    fs.mkdirSync(path.dirname(finalDir), { recursive: true });
    if (fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(stageDir, finalDir);
    store.scanInstalled();
    report('ready');
    return { id: info.id, path: finalDir, cached: false };
}

module.exports = { inspectSource, addFromSource };
