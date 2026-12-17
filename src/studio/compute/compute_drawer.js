// Overloom Studio — Servers & Models drawer.
// Saved GPU servers (connect, disconnect, forget, add), this machine, routing preference,
// and the model catalog of any machine grouped by what each model makes.

'use strict';

const { formatBytes } = require('../../fabric/hardware.js');
const { escapeHtml } = require('../ui_util.js');

const MODALITY_GROUPS = [
    { id: 'image', title: 'Images' },
    { id: 'clip', title: 'Video' },
    { id: 'audio', title: 'Voice & audio' },
    { id: 'scene3d', title: '3D' },
    { id: 'text', title: 'Language' },
    { id: 'data', title: 'Helpers (vision, speech recognition, encoders)' },
];

class ComputeDrawer {
    constructor(backdropEl, callbacks = {}) {
        this.backdrop = backdropEl;
        this.callbacks = callbacks;
        this.showMissing = false;
        this.hub = null;
        this.connections = null;

        this.backdrop.innerHTML = `
            <div class="compute-drawer">
                <div class="drawer-head">
                    <span class="drawer-title">Servers &amp; Models</span>
                    <button class="btn btn-sm btn-ghost" id="drawer-close" title="Close (Esc)">Close</button>
                </div>
                <div class="drawer-body">
                    <div class="drawer-section">
                        <div class="drawer-section-head"><span class="section-title">GPU servers</span></div>
                        <div id="servers-list" style="display:flex;flex-direction:column;gap:8px"></div>
                        <div class="hw-card server-form">
                            <div class="mod-card-head"><span>Add a server</span></div>
                            <input type="text" id="remote-url" placeholder="ws://host:7740" />
                            <div class="server-form-row">
                                <input type="password" id="remote-token" placeholder="Token (if the server has one)" />
                                <button class="btn btn-primary" id="btn-connect-remote">Connect</button>
                            </div>
                            <div class="control-hint">Start one with <span class="mono">bro-server --grant declared ./overloom -- --host 0.0.0.0 --port 7740 --token …</span>. Servers you add are remembered and reconnect on their own.</div>
                        </div>
                        <label class="check-row"><input type="checkbox" id="prefer-remote-toggle" /> Run heavy models on a server when one is connected</label>
                    </div>

                    <div class="drawer-section">
                        <div class="drawer-section-head">
                            <span class="section-title">This machine</span>
                            <button class="btn btn-sm btn-ghost" id="btn-refresh-hw">Refresh</button>
                        </div>
                        <div id="local-card"></div>
                    </div>

                    <div class="drawer-section">
                        <div class="drawer-section-head">
                            <span class="section-title">Models</span>
                            <select id="provision-target-node" style="width:auto;max-width:220px"></select>
                        </div>
                        <button class="btn btn-primary model-add" id="btn-add-model" title="A Hugging Face repo, a huggingface.co link, or a folder on disk">Add a model…</button>
                        <label class="check-row"><input type="checkbox" id="show-missing" /> Show models that can be downloaded</label>
                        <div id="provision-progress-box" style="display:none" class="hw-card">
                            <div class="critic-row"><span id="prov-label">Downloading</span><span id="prov-pct">0%</span></div>
                            <div class="vram-bar"><div class="vram-fill" id="prov-bar" style="width:0%"></div></div>
                        </div>
                        <div id="models-catalog-list" style="display:flex;flex-direction:column;gap:5px"></div>
                    </div>
                </div>
            </div>
        `;

        const q = (sel) => this.backdrop.querySelector(sel);
        this.backdrop.addEventListener('click', (e) => { if (e.target === this.backdrop) this.close(); });
        q('#drawer-close').addEventListener('click', () => this.close());
        q('#btn-refresh-hw').addEventListener('click', () => { if (this.callbacks.onRefresh) this.callbacks.onRefresh(); });
        q('#btn-connect-remote').addEventListener('click', () => this._submitAdd());
        q('#remote-token').addEventListener('keydown', (e) => { if (e.key === 'Enter') this._submitAdd(); });
        q('#remote-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') this._submitAdd(); });
        q('#prefer-remote-toggle').addEventListener('change', (e) => {
            if (this.connections) this.connections.setPreferRemote(e.target.checked);
        });
        q('#provision-target-node').addEventListener('change', () => { this.targetChosen = true; this._renderCatalog(); });
        q('#btn-add-model').addEventListener('click', () => {
            if (this.callbacks.onAddModel) this.callbacks.onAddModel({ nodeId: q('#provision-target-node').value || 'local' });
        });
        q('#show-missing').addEventListener('change', (e) => {
            this.showMissing = e.target.checked;
            this._renderCatalog();
        });
    }

    isOpen() { return this.backdrop.classList.contains('open'); }
    open() { this.backdrop.classList.add('open'); }
    close() { this.backdrop.classList.remove('open'); }

    _submitAdd() {
        const url = this.backdrop.querySelector('#remote-url').value.trim();
        const token = this.backdrop.querySelector('#remote-token').value.trim();
        if (!url || !this.connections) return;
        const normalized = /^wss?:\/\//.test(url) ? url : `ws://${url}${/:\d+$/.test(url) ? '' : ':7740'}`;
        this.backdrop.querySelector('#remote-url').value = '';
        this.backdrop.querySelector('#remote-token').value = '';
        this.connections.connect(normalized, token).then((ok) => {
            if (this.callbacks.onConnected && ok) this.callbacks.onConnected(normalized);
        });
    }

    /** A download's progress: { id, done, total, phase }; null or phase 'ready' hides it. */
    setProvisionProgress(progress) {
        const box = this.backdrop.querySelector('#provision-progress-box');
        if (!progress || progress.phase === 'ready') {
            box.style.display = 'none';
            return;
        }
        box.style.display = 'flex';
        const pct = progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : 0;
        this.backdrop.querySelector('#prov-label').textContent =
            `${progress.id}: ${formatBytes(progress.done || 0)} of ${formatBytes(progress.total || 0)}`;
        this.backdrop.querySelector('#prov-pct').textContent = `${pct.toFixed(1)}%`;
        this.backdrop.querySelector('#prov-bar').style.width = `${pct.toFixed(1)}%`;
    }

    render(hub, connections) {
        this.hub = hub;
        this.connections = connections;
        this.backdrop.querySelector('#prefer-remote-toggle').checked = Boolean(connections && connections.preferRemote);
        this._renderServers();
        this._renderLocal();
        this._renderTargets();
        this._renderCatalog();
    }

    _deviceBlock(n) {
        const dev0 = n.devices && n.devices[0] ? n.devices[0] : { name: n.backend, currentBytes: 0, peakBytes: 0, budgetBytes: 1 };
        const used = Math.max(dev0.currentBytes || 0, 0);
        const pct = dev0.budgetBytes > 0 ? Math.min(100, (used / dev0.budgetBytes) * 100) : 0;
        const cache = this.hub.caches.get(n.id);
        const warm = cache && cache.count ? `${cache.count} model${cache.count === 1 ? '' : 's'} loaded` : 'no models loaded';
        return `
            <div class="critic-row"><span>${escapeHtml(dev0.name)}${dev0.unifiedMemory ? ' · shared memory' : ''}</span><span>${formatBytes(used)} of ${formatBytes(dev0.budgetBytes)}</span></div>
            <div class="vram-bar"><div class="vram-fill" style="width:${pct.toFixed(1)}%"></div></div>
            <div class="critic-row"><span class="muted">${escapeHtml(n.hostname || '')} · ${formatBytes(n.ramTotalBytes)} RAM</span><span class="muted">${warm}</span></div>
        `;
    }

    _renderServers() {
        const el = this.backdrop.querySelector('#servers-list');
        el.innerHTML = '';
        const rows = this.connections ? this.connections.list() : [];
        if (rows.length === 0) {
            el.innerHTML = '<div class="control-hint">No servers yet. Add one below to run models on another machine\'s GPU.</div>';
            return;
        }
        for (const r of rows) {
            const card = document.createElement('div');
            card.className = 'server-card' + (r.status === 'connected' ? ' connected' : '') + (r.status === 'failed' ? ' failed' : '');
            const badge = {
                connected: '<span class="badge ok">Connected</span>',
                connecting: '<span class="badge warn">Connecting…</span>',
                reconnecting: '<span class="badge warn">Reconnecting…</span>',
                failed: `<span class="badge bad">${r.retryInMs ? 'Retrying' : 'Not reachable'}</span>`,
                disconnected: '<span class="badge">Disconnected</span>',
                idle: '<span class="badge">Not connected</span>',
            }[r.status] || '';
            const title = r.node ? r.node.label : r.url;
            card.innerHTML = `
                <div class="mod-card-head"><span>${escapeHtml(title)}</span>${badge}</div>
                ${r.node ? this._deviceBlock(r.node) : `<div class="critic-row"><span class="muted mono">${escapeHtml(r.url)}</span></div>`}
                ${r.error && r.status !== 'connected' ? `<div class="server-error">${escapeHtml(r.error)}</div>` : ''}
                <div class="server-actions"></div>
            `;
            const actions = card.querySelector('.server-actions');
            const addBtn = (label, cls, fn) => {
                const b = document.createElement('button');
                b.className = `btn btn-sm ${cls}`;
                b.textContent = label;
                b.addEventListener('click', fn);
                actions.appendChild(b);
            };
            if (r.status === 'connected' || r.status === 'connecting' || r.status === 'reconnecting' || (r.status === 'failed' && r.auto)) {
                addBtn('Disconnect', '', () => this.connections.disconnect(r.url));
            } else {
                addBtn('Connect', 'btn-primary', () => this.connections.connect(r.url, r.token, { save: true }));
            }
            addBtn('Forget', 'btn-ghost', () => this.connections.forget(r.url));
            el.appendChild(card);
        }
    }

    _renderLocal() {
        const el = this.backdrop.querySelector('#local-card');
        const local = this.hub.router.listNodes().find((n) => n.id === 'local');
        if (!local) { el.innerHTML = ''; return; }
        const installed = (this.hub.catalogs.get('local') || []).filter((m) => m.installed).length;
        el.innerHTML = `
            <div class="hw-card">
                <div class="mod-card-head"><span>${escapeHtml(local.label)}</span><span class="badge ${installed ? 'ok' : ''}">${installed} model${installed === 1 ? '' : 's'}</span></div>
                ${this._deviceBlock(local)}
            </div>
        `;
    }

    _renderTargets() {
        const sel = this.backdrop.querySelector('#provision-target-node');
        const prev = sel.value;
        sel.innerHTML = '';
        const nodes = this.hub.router.listNodes();
        for (const n of nodes) {
            const opt = document.createElement('option');
            opt.value = n.id;
            opt.textContent = n.label;
            sel.appendChild(opt);
        }
        if (this.targetChosen && nodes.some((n) => n.id === prev)) sel.value = prev;
        else {
            const remote = nodes.find((n) => n.kind === 'remote');
            sel.value = remote ? remote.id : 'local';
        }
    }

    _renderCatalog() {
        if (!this.hub) return;
        const targetNodeId = this.backdrop.querySelector('#provision-target-node').value || 'local';
        const catalog = this.hub.catalogs.get(targetNodeId) || [];
        const el = this.backdrop.querySelector('#models-catalog-list');
        el.innerHTML = '';
        const shown = catalog.filter((m) => m && m.family !== 'sd15-legacy' && (m.installed || (this.showMissing && m.provisionable)));
        if (shown.length === 0) {
            el.innerHTML = `<div class="control-hint">${catalog.length ? 'No models installed here yet.' : 'This machine reported no models.'}</div>`;
            return;
        }
        for (const g of MODALITY_GROUPS) {
            const items = shown.filter((m) => (m.modality || 'data') === g.id ||
                (g.id === 'data' && !MODALITY_GROUPS.some((x) => x.id === m.modality)));
            if (items.length === 0) continue;
            const head = document.createElement('div');
            head.className = 'model-group-title';
            head.textContent = `${g.title} · ${items.length}`;
            el.appendChild(head);
            for (const m of items) {
                const row = document.createElement('div');
                row.className = 'model-row';
                row.innerHTML = `
                    <div style="min-width:0;display:flex;flex-direction:column">
                        <span class="model-row-name">${escapeHtml(m.name || m.id)}</span>
                        <span class="model-row-meta">${[m.bytes ? formatBytes(m.bytes) : '', m.name && m.name !== m.id ? escapeHtml(m.id) : ''].filter(Boolean).join(' · ')}</span>
                        ${m.installed && m.supported === false ? `<span class="model-row-meta">${escapeHtml(m.label || 'Unknown model')}: no workspace runs it yet</span>` : ''}
                    </div>
                `;
                row.title = m.path || m.id;
                if (m.installed) {
                    const b = document.createElement('span');
                    b.className = 'badge ' + (m.supported === false ? '' : 'ok');
                    b.textContent = m.linked ? 'Linked' : 'Installed';
                    row.appendChild(b);
                    if (m.linked) {
                        const forget = document.createElement('button');
                        forget.className = 'btn btn-sm btn-ghost';
                        forget.textContent = 'Forget';
                        forget.title = 'Stop listing this folder (its files stay)';
                        forget.addEventListener('click', () => {
                            if (this.callbacks.onUnlinkModel) this.callbacks.onUnlinkModel(targetNodeId, m.path);
                        });
                        row.appendChild(forget);
                    }
                } else {
                    const btn = document.createElement('button');
                    btn.className = 'btn btn-sm';
                    btn.textContent = 'Download';
                    btn.addEventListener('click', () => {
                        if (this.callbacks.onProvisionModel) this.callbacks.onProvisionModel(targetNodeId, m.id);
                    });
                    row.appendChild(btn);
                }
                el.appendChild(row);
            }
        }
    }
}

module.exports = { ComputeDrawer };
