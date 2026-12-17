// Overloom Studio — Compute Fabric & Model Auto-Provisioning Drawer.
// Inspects local + remote bro-server GPUs, live VRAM budgets, resident weight cache,
// remote server connections, and one-click resumable model auto-provisioning.

'use strict';

const { formatBytes } = require('../../fabric/hardware.js');

class ComputeDrawer {
    constructor(backdropEl, callbacks = {}) {
        this.backdrop = backdropEl;
        this.callbacks = callbacks;
        this.activeDownload = null;

        this.backdrop.innerHTML = `
            <div class="compute-drawer">
                <div class="drawer-head">
                    <span class="inspector-title">Compute Fabric &amp; Models</span>
                    <button class="btn btn-sm" id="drawer-close">Close</button>
                </div>
                <div class="drawer-body">
                    <div class="hw-card">
                        <div class="mod-card-head">
                            <span>Connect Remote Compute Server</span>
                            <span class="badge" style="background:rgba(56,189,248,0.18);color:#38bdf8">WS</span>
                        </div>
                        <div style="display:flex;gap:6px">
                            <input type="text" id="remote-url" placeholder="ws://host:7740" value="ws://127.0.0.1:7740" />
                            <input type="text" id="remote-token" placeholder="Token (optional)" style="width:120px" />
                        </div>
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:2px">
                            <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:var(--ink-dim);cursor:pointer">
                                <input type="checkbox" id="prefer-remote-toggle" />
                                Offload heavy models to remote
                            </label>
                            <button class="btn btn-primary btn-sm" id="btn-connect-remote">Connect</button>
                        </div>
                    </div>

                    <div class="control-label"><span>Hardware Nodes</span><button class="btn btn-sm" id="btn-refresh-hw">Refresh</button></div>
                    <div id="hw-nodes-list" style="display:flex;flex-direction:column;gap:8px"></div>

                    <div class="section-divider">
                        <div class="control-label">
                            <span>Model Catalog &amp; Auto-Provisioner</span>
                            <select id="provision-target-node" class="template-select" style="width:130px"></select>
                        </div>
                    </div>
                    <div id="provision-progress-box" style="display:none" class="hw-card">
                        <div class="critic-row"><span id="prov-label">Downloading...</span><span id="prov-pct">0%</span></div>
                        <div class="vram-bar"><div class="vram-fill" id="prov-bar" style="width:0%"></div></div>
                    </div>
                    <div id="models-catalog-list" style="display:flex;flex-direction:column;gap:8px"></div>
                </div>
            </div>
        `;

        this.backdrop.addEventListener('click', (e) => {
            if (e.target === this.backdrop) this.close();
        });
        this.backdrop.querySelector('#drawer-close').addEventListener('click', () => this.close());
        this.backdrop.querySelector('#btn-refresh-hw').addEventListener('click', () => {
            if (this.callbacks.onRefresh) this.callbacks.onRefresh();
        });
        this.backdrop.querySelector('#btn-connect-remote').addEventListener('click', () => {
            const url = this.backdrop.querySelector('#remote-url').value.trim();
            const token = this.backdrop.querySelector('#remote-token').value.trim();
            if (url && this.callbacks.onConnectRemote) this.callbacks.onConnectRemote(url, token);
        });
        this.backdrop.querySelector('#prefer-remote-toggle').addEventListener('change', (e) => {
            if (this.callbacks.onPreferRemote) this.callbacks.onPreferRemote(e.target.checked);
        });
        this.backdrop.querySelector('#provision-target-node').addEventListener('change', () => {
            if (this._lastHub) this.render(this._lastHub);
        });
    }

    open() { this.backdrop.classList.add('open'); }
    close() { this.backdrop.classList.remove('open'); }
    toggle() { this.backdrop.classList.toggle('open'); }

    setProvisionProgress(progress) {
        const box = this.backdrop.querySelector('#provision-progress-box');
        if (!progress || progress.phase === 'ready') {
            box.style.display = 'none';
            return;
        }
        box.style.display = 'flex';
        this.backdrop.querySelector('#prov-label').textContent = `${progress.modelId}: ${progress.file || progress.phase}`;
        const pct = Number(progress.percent || 0).toFixed(1);
        this.backdrop.querySelector('#prov-pct').textContent = `${pct}%`;
        this.backdrop.querySelector('#prov-bar').style.width = `${pct}%`;
    }

    render(hub) {
        this._lastHub = hub;
        const prefToggle = this.backdrop.querySelector('#prefer-remote-toggle');
        if (prefToggle) prefToggle.checked = Boolean(hub.preferRemoteForModels);
        const nodes = hub.router.listNodes();
        const nodesEl = this.backdrop.querySelector('#hw-nodes-list');
        const targetSel = this.backdrop.querySelector('#provision-target-node');
        const prevTarget = targetSel.value || 'local';

        nodesEl.innerHTML = '';
        targetSel.innerHTML = '';

        for (const n of nodes) {
            const opt = document.createElement('option');
            opt.value = n.id;
            opt.textContent = `Target: ${n.label}`;
            targetSel.appendChild(opt);

            const cache = hub.caches.get(n.id);
            const dev0 = n.devices && n.devices[0] ? n.devices[0] : { name: n.backend, currentBytes: 0, peakBytes: 0, budgetBytes: 1 };
            const usedPct = dev0.budgetBytes > 0 ? Math.min(100, (dev0.currentBytes / dev0.budgetBytes) * 100) : 0;

            const card = document.createElement('div');
            card.className = 'hw-card';
            card.innerHTML = `
                <div class="mod-card-head">
                    <span style="color:var(--ink)">${escapeHtml(n.label)} (${escapeHtml(n.hostname)})</span>
                    <div style="display:flex;gap:5px;align-items:center">
                        <span class="badge" style="background:rgba(52,211,153,0.18);color:#34d399">${escapeHtml(n.backend.toUpperCase())}</span>
                        ${n.kind === 'remote' ? `<button class="btn btn-sm btn-danger" data-disconnect="${escapeHtml(n.id)}">Disconnect</button>` : ''}
                    </div>
                </div>
                <div class="critic-row">
                    <span>${escapeHtml(dev0.name)}</span>
                    <span>${formatBytes(dev0.currentBytes)} / ${formatBytes(dev0.budgetBytes)}</span>
                </div>
                <div class="vram-bar"><div class="vram-fill" style="width:${usedPct.toFixed(1)}%"></div></div>
                <div class="critic-row">
                    <span>Peak: ${formatBytes(dev0.peakBytes)} · RAM: ${formatBytes(n.ramTotalBytes)}</span>
                    <span>Warm Models: ${cache ? cache.count : 0}</span>
                </div>
            `;
            const disBtn = card.querySelector('[data-disconnect]');
            if (disBtn) {
                disBtn.addEventListener('click', () => {
                    if (this.callbacks.onDisconnectRemote) this.callbacks.onDisconnectRemote(n.id);
                });
            }
            nodesEl.appendChild(card);
        }

        if (nodes.some((n) => n.id === prevTarget)) targetSel.value = prevTarget;

        const targetNodeId = targetSel.value || 'local';
        const catalog = hub.catalogs.get(targetNodeId) || hub.catalogs.get('local') || [];
        const catEl = this.backdrop.querySelector('#models-catalog-list');
        catEl.innerHTML = '';

        for (const m of catalog) {
            const card = document.createElement('div');
            card.className = 'model-card';
            const statusColor = m.installed ? '#34d399' : '#f59e0b';
            const statusBg = m.installed ? 'rgba(52,211,153,0.16)' : 'rgba(245,158,11,0.16)';
            card.innerHTML = `
                <div class="mod-card-head">
                    <span style="color:var(--ink)">${escapeHtml(m.name || m.id)}</span>
                    <span class="badge" style="background:${statusBg};color:${statusColor}">${m.installed ? 'INSTALLED' : 'REMOTE'}</span>
                </div>
                <div class="critic-row">
                    <span>${escapeHtml(m.family || 'model')} · ${(m.dtypes || []).join(', ') || 'fp16'}</span>
                    <span>${formatBytes(m.bytes || 0)} (${m.files || 0} files)</span>
                </div>
            `;
            if (!m.installed && m.provisionable) {
                const btn = document.createElement('button');
                btn.className = 'btn btn-sm';
                btn.textContent = `Auto-Provision to ${targetNodeId}`;
                btn.addEventListener('click', () => {
                    if (this.callbacks.onProvisionModel) this.callbacks.onProvisionModel(targetNodeId, m.id);
                });
                card.appendChild(btn);
            }
            catEl.appendChild(card);
        }
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { ComputeDrawer };
