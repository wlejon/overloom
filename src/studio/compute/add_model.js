// Overloom Studio — the Add a model dialog.
// One field takes a Hugging Face repo (owner/name, owner/name@revision), a
// huggingface.co link, or a folder or weight file on disk; Browse… picks a
// folder on this machine. Check asks the chosen machine what it is (what it
// makes, its size, whether a workspace runs it); Add downloads it there (a
// repo) or links it (a folder), with progress and Cancel. When it is in, the
// catalogs refresh and `onAdded(id)` selects it where the dialog was opened.

'use strict';

const { formatBytes } = require('../../fabric/hardware.js');
const { escapeHtml } = require('../ui_util.js');

const MODALITY_WORDS = {
    image: 'images', clip: 'video', audio: 'voices', scene3d: '3D scenes', text: 'text', data: 'other models',
};

let jobCounter = 0;

class AddModelDialog {
    /**
     * @param {HTMLElement} backdropEl  a .modal-backdrop
     * @param {object} deps { hub, onChanged() }
     */
    constructor(backdropEl, deps) {
        this.backdrop = backdropEl;
        this.deps = deps;
        this.opts = {};
        this.info = null;
        this.jobId = null;
        this.backdrop.innerHTML = `
            <div class="modal-card add-model-card">
                <div class="modal-head">
                    <span class="modal-title">Add a model</span>
                    <button class="btn btn-sm btn-ghost" data-close title="Close (Esc)">Close</button>
                </div>
                <div class="add-model-body">
                    <div class="control-row">
                        <input type="text" id="am-source" spellcheck="false"
                            placeholder="Efficient-Large-Model/Sana_600M_1024px_diffusers, a huggingface.co link, or a folder" />
                        <button class="btn" id="am-browse" title="Pick a model folder on this machine">Browse…</button>
                    </div>
                    <div class="add-model-where">
                        <span class="muted">On</span>
                        <select id="am-node"></select>
                    </div>
                    <div class="control-hint" id="am-hint">A Hugging Face model downloads into the machine's model folder; a folder already on disk is used where it is.</div>
                    <div class="add-model-info" id="am-info"></div>
                    <div class="machine-card" id="am-progress" style="display:none">
                        <div class="critic-row"><span id="am-prog-label"></span><span id="am-prog-pct"></span></div>
                        <div class="vram-bar"><div class="vram-fill" id="am-prog-bar" style="width:0%"></div></div>
                    </div>
                    <div class="add-model-actions">
                        <button class="btn" id="am-check">Check</button>
                        <button class="btn btn-primary" id="am-add" disabled>Add</button>
                    </div>
                </div>
            </div>
        `;
        const q = (s) => this.backdrop.querySelector(s);
        this.el = {
            source: q('#am-source'), browse: q('#am-browse'), node: q('#am-node'), hint: q('#am-hint'),
            info: q('#am-info'), progress: q('#am-progress'), progLabel: q('#am-prog-label'),
            progPct: q('#am-prog-pct'), progBar: q('#am-prog-bar'), check: q('#am-check'), add: q('#am-add'),
        };
        this.backdrop.addEventListener('click', (e) => { if (e.target === this.backdrop && !this.jobId) this.close(); });
        q('[data-close]').addEventListener('click', () => this.close());
        this.el.source.addEventListener('input', () => this._invalidate());
        this.el.source.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { if (this.info && !this.el.add.disabled) this._add(); else this._check(); }
        });
        this.el.node.addEventListener('change', () => { this._invalidate(); this._syncBrowse(); });
        this.el.browse.addEventListener('click', () => this._browse());
        this.el.check.addEventListener('click', () => this._check());
        this.el.add.addEventListener('click', () => this._add());
    }

    isOpen() { return this.backdrop.classList.contains('open'); }

    /**
     * @param {object} [opts] { nodeId, modality, onAdded(id), source, folder }
     *   source/folder: a catalog model's repo, filled in and checked at once,
     *   installed under the catalog id `folder` while the field still holds it.
     */
    open(opts = {}) {
        if (this.jobId) { this.backdrop.classList.add('open'); return; }
        this.opts = opts;
        const nodes = this.deps.hub.router.listNodes();
        this.el.node.innerHTML = nodes.map((n) => `<option value="${escapeHtml(n.id)}">${escapeHtml(n.label)}</option>`).join('');
        const remote = nodes.find((n) => n.kind === 'remote');
        this.el.node.value = opts.nodeId && nodes.some((n) => n.id === opts.nodeId) ? opts.nodeId : (remote ? remote.id : 'local');
        this.el.source.value = opts.source || '';
        this._invalidate();
        this._syncBrowse();
        this.backdrop.classList.add('open');
        setTimeout(() => this.el.source.focus(), 0);
        if (opts.source) this._check();
    }

    /** The catalog id to install under, while the field holds the source it came with. */
    _folder() {
        return this.opts.folder && this.el.source.value.trim() === this.opts.source ? this.opts.folder : undefined;
    }

    close() {
        if (this.jobId) {
            this.deps.hub.cancelModelAdd(this.el.node.value, this.jobId).catch(() => {});
            return;  // closes when the cancelled download returns
        }
        this.backdrop.classList.remove('open');
    }

    /** A 'model:progress' event from any machine. */
    onProgress(evt) {
        if (!this.jobId || evt.jobId !== this.jobId || !evt.progress) return;
        const p = evt.progress;
        const pct = p.total > 0 ? Math.min(100, (p.done / p.total) * 100) : 0;
        this.el.progLabel.textContent = `${formatBytes(p.done || 0)} of ${formatBytes(p.total || 0)} · ${p.finished || 0} of ${p.files || 0} files`;
        this.el.progPct.textContent = `${pct.toFixed(1)}%`;
        this.el.progBar.style.width = `${pct.toFixed(1)}%`;
    }

    _syncBrowse() {
        // A folder picker only sees this machine's disks.
        const local = this.el.node.value === 'local';
        this.el.browse.disabled = !local || typeof showOpenFolderDialogAsync !== 'function';
        this.el.browse.title = local ? 'Pick a model folder on this machine' : 'Type the folder\'s path on that machine';
    }

    _invalidate() {
        this.info = null;
        this.el.add.disabled = true;
        this.el.add.textContent = 'Add';
        this.el.info.innerHTML = '';
        this.el.info.className = 'add-model-info';
    }

    async _browse() {
        const dir = await showOpenFolderDialogAsync();
        if (!dir) return;
        this.el.source.value = Array.isArray(dir) ? dir[0] : dir;
        this._check();
    }

    async _check() {
        const source = this.el.source.value.trim();
        if (!source || this.jobId) return;
        this._invalidate();
        this.el.check.disabled = true;
        this.el.info.innerHTML = '<span class="muted">Checking…</span>';
        try {
            const info = await this.deps.hub.inspectModel(this.el.node.value, source, { folder: this._folder() });
            if (this.el.source.value.trim() !== source) return;  // typed on meanwhile
            this.info = info;
            this._showInfo(info);
        } catch (e) {
            this.el.info.className = 'add-model-info bad';
            this.el.info.textContent = String(e.message || e);
        } finally {
            this.el.check.disabled = false;
        }
    }

    _showInfo(info) {
        const what = info.supported
            ? `<span class="badge ok">${escapeHtml(info.label)}</span>`
            : `<span class="badge bad">${escapeHtml(info.label)}</span>`;
        const wants = this.opts.modality && info.modality !== this.opts.modality && info.supported
            ? `<div class="server-error">This makes ${escapeHtml(MODALITY_WORDS[info.modality] || info.modality)}, not ${escapeHtml(MODALITY_WORDS[this.opts.modality] || this.opts.modality)}.</div>`
            : '';
        const size = info.source === 'hf'
            ? `${formatBytes(info.bytes)} in ${info.files} file${info.files === 1 ? '' : 's'}` +
              (info.skipped && info.skipped.length ? ` <span class="muted">(${info.skipped.length} other file${info.skipped.length === 1 ? '' : 's'} left out: ${escapeHtml(summarizeSkipped(info.skipped))})</span>` : '')
            : `${formatBytes(info.bytes || 0)} on disk, used where it is`;
        this.el.info.className = 'add-model-info';
        this.el.info.innerHTML = `
            <div class="critic-row"><span class="model-row-name">${escapeHtml(info.source === 'hf' ? info.repo : info.path)}</span>${what}</div>
            <div class="critic-row"><span class="muted">${size}</span></div>
            ${info.note ? `<div class="control-hint">${escapeHtml(info.note)}</div>` : ''}
            ${wants}
        `;
        if (info.installed) {
            this.el.add.textContent = 'Use it';
            this.el.add.disabled = false;
        } else {
            const anyway = info.supported ? '' : ' anyway';
            this.el.add.textContent = info.source === 'hf' ? `Download${anyway} (${formatBytes(info.bytes)})` : `Add${anyway}`;
            this.el.add.disabled = false;
        }
        if (!info.supported) this.el.add.classList.remove('btn-primary');
        else this.el.add.classList.add('btn-primary');
    }

    async _add() {
        if (!this.info || this.jobId) return;
        const info = this.info;
        const nodeId = this.el.node.value;
        const done = (id) => {
            this.backdrop.classList.remove('open');
            if (this.deps.onChanged) this.deps.onChanged();
            if (this.opts.onAdded && info.supported && (!this.opts.modality || info.modality === this.opts.modality)) this.opts.onAdded(id);
        };
        if (info.installed) { done(info.id); return; }

        this.jobId = `add-${Date.now()}-${++jobCounter}`;
        this.el.add.disabled = true;
        this.el.check.disabled = true;
        this.el.source.disabled = true;
        this.el.node.disabled = true;
        this.el.progress.style.display = info.source === 'hf' ? 'flex' : 'none';
        this.el.progLabel.textContent = 'Starting…';
        this.el.progPct.textContent = '';
        this.el.progBar.style.width = '0%';
        this.backdrop.querySelector('[data-close]').textContent = 'Cancel';
        try {
            const res = await this.deps.hub.addModel(nodeId, this.el.source.value.trim(), { jobId: this.jobId, folder: this._folder() });
            this._endJob();
            done(res.added.id);
        } catch (e) {
            this._endJob();
            if (e.code === 'cancelled') {
                this.el.info.className = 'add-model-info';
                this.el.info.innerHTML = '<span class="muted">Cancelled. What was downloaded is kept; Add again carries on from there.</span>';
                this.el.add.disabled = false;
            } else {
                this.el.info.className = 'add-model-info bad';
                this.el.info.textContent = String(e.message || e);
                this.el.add.disabled = false;
            }
        }
    }

    _endJob() {
        this.jobId = null;
        this.el.check.disabled = false;
        this.el.source.disabled = false;
        this.el.node.disabled = false;
        this.el.progress.style.display = 'none';
        this.backdrop.querySelector('[data-close]').textContent = 'Close';
    }
}

function summarizeSkipped(skipped) {
    const counts = new Map();
    for (const s of skipped) counts.set(s.why, (counts.get(s.why) || 0) + 1);
    return [...counts.entries()].map(([why, n]) => (n > 1 ? `${n}× ${why}` : why)).join('; ');
}

module.exports = { AddModelDialog };
