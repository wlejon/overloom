// Overloom Studio — Servers & Models drawer, docked on the right.
// Machines: this one and each saved GPU server, one card each (its GPU and memory, or how
// it stands and what to do about it); a server is added from a short form opened on demand.
// Models: those on the chosen machine, each with the steps it gives a flow as chips (a
// click puts the step on the canvas); models no step reads yet are listed apart, and the
// ones that can be downloaded behind a toggle.

'use strict';

const { formatBytes } = require('../../fabric/hardware.js');
const { escapeHtml } = require('../ui_util.js');

const KIND = { image: 'Images', clip: 'Video', audio: 'Sound', scene3d: '3D', text: 'Language', data: 'Other' };
// What a model is, where its files say only its family (the store's guess from the folder).
const FAMILY = { lora: 'LoRAs: a style or subject for a picture model', controlnet: 'ControlNet: a picture model guided by a shape' };
const SERVER_COMMAND = 'bro-server --grant declared ./overloom -- --host 0.0.0.0 --port 7740 --token <secret>';

const STATE = {
    connected: { dot: 'ok', text: 'Connected' },
    connecting: { dot: 'busy', text: 'Connecting…' },
    reconnecting: { dot: 'busy', text: 'Reconnecting…' },
    failed: { dot: 'bad', text: 'Not reachable' },
    disconnected: { dot: '', text: 'Disconnected' },
    idle: { dot: '', text: 'Not connected' },
};

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

function button(label, cls, fn, title) {
    const b = el('button', `btn btn-sm ${cls || ''}`, label);
    if (title) b.title = title;
    b.addEventListener('click', fn);
    return b;
}

class ComputeDrawer {
    constructor(backdropEl, callbacks = {}) {
        this.backdrop = backdropEl;
        this.callbacks = callbacks;
        this.showMissing = false;
        this.formOpen = false;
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
                        <div class="drawer-section-head">
                            <span class="section-title">Machines</span>
                            <button class="btn btn-sm btn-ghost" id="btn-refresh-hw" title="Ask every machine again">Refresh</button>
                        </div>
                        <div id="machines" class="drawer-stack"></div>
                        <button class="btn btn-sm btn-ghost drawer-more" id="btn-server-form">+ Add a GPU server</button>
                        <div class="machine-card server-form" id="server-form" style="display:none">
                            <div class="server-form-row">
                                <input type="text" id="remote-url" placeholder="host:7740" spellcheck="false" />
                                <input type="password" id="remote-token" placeholder="Token" />
                                <button class="btn btn-primary btn-sm" id="btn-connect-remote">Connect</button>
                            </div>
                            <div class="server-cmd"><span class="muted">On the server</span><code class="mono" id="server-cmd"></code><button class="btn btn-sm btn-ghost" id="btn-copy-cmd">Copy</button></div>
                        </div>
                        <label class="check-row" id="prefer-remote-row" style="display:none"><input type="checkbox" id="prefer-remote-toggle" /> Heavy models run on a server when one is connected</label>
                    </div>

                    <div class="drawer-section">
                        <div class="drawer-section-head">
                            <span class="section-title">Models</span>
                            <span class="drawer-head-right">
                                <select id="provision-target-node" title="Whose models"></select>
                                <button class="btn btn-primary btn-sm" id="btn-add-model" title="A Hugging Face repo, a huggingface.co link, or a folder on disk">Add a model…</button>
                            </span>
                        </div>
                        <div id="models-catalog-list" class="drawer-stack"></div>
                    </div>
                </div>
            </div>
        `;

        const q = (sel) => this.backdrop.querySelector(sel);
        q('#server-cmd').textContent = SERVER_COMMAND;
        this.backdrop.addEventListener('click', (e) => { if (e.target === this.backdrop) this.close(); });
        q('#drawer-close').addEventListener('click', () => this.close());
        q('#btn-refresh-hw').addEventListener('click', () => { if (this.callbacks.onRefresh) this.callbacks.onRefresh(); });
        q('#btn-server-form').addEventListener('click', () => this._toggleForm(!this.formOpen));
        q('#btn-connect-remote').addEventListener('click', () => this._submitAdd());
        q('#remote-token').addEventListener('keydown', (e) => { if (e.key === 'Enter') this._submitAdd(); });
        q('#remote-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') this._submitAdd(); });
        q('#btn-copy-cmd').addEventListener('click', () => {
            try { navigator.clipboard.writeText(SERVER_COMMAND); q('#btn-copy-cmd').textContent = 'Copied'; } catch (_) {}
        });
        q('#prefer-remote-toggle').addEventListener('change', (e) => {
            if (this.connections) this.connections.setPreferRemote(e.target.checked);
        });
        q('#provision-target-node').addEventListener('change', () => { this.targetChosen = true; this._renderCatalog(); });
        q('#btn-add-model').addEventListener('click', () => {
            if (this.callbacks.onAddModel) this.callbacks.onAddModel({ nodeId: this._target() });
        });
    }

    isOpen() { return this.backdrop.classList.contains('open'); }
    open() { this.backdrop.classList.add('open'); }
    close() { this.backdrop.classList.remove('open'); }

    _target() { return this.backdrop.querySelector('#provision-target-node').value || 'local'; }

    _toggleForm(open) {
        this.formOpen = open;
        this.backdrop.querySelector('#server-form').style.display = open ? 'flex' : 'none';
        this.backdrop.querySelector('#btn-server-form').textContent = open ? '− Add a GPU server' : '+ Add a GPU server';
        this.backdrop.querySelector('#btn-copy-cmd').textContent = 'Copy';
        if (open) setTimeout(() => this.backdrop.querySelector('#remote-url').focus(), 0);
    }

    _submitAdd() {
        const url = this.backdrop.querySelector('#remote-url').value.trim();
        const token = this.backdrop.querySelector('#remote-token').value.trim();
        if (!url || !this.connections) return;
        const normalized = /^wss?:\/\//.test(url) ? url : `ws://${url}${/:\d+$/.test(url) ? '' : ':7740'}`;
        this.backdrop.querySelector('#remote-url').value = '';
        this.backdrop.querySelector('#remote-token').value = '';
        this._toggleForm(false);
        this.connections.connect(normalized, token).then((ok) => {
            if (this.callbacks.onConnected && ok) this.callbacks.onConnected(normalized);
        });
    }

    render(hub, connections) {
        this.hub = hub;
        this.connections = connections;
        const servers = connections ? connections.list() : [];
        this.backdrop.querySelector('#prefer-remote-toggle').checked = Boolean(connections && connections.preferRemote);
        this.backdrop.querySelector('#prefer-remote-row').style.display = servers.length ? '' : 'none';
        this._renderMachines(servers);
        this._renderTargets();
        this._renderCatalog();
    }

    // ── Machines ─────────────────────────────────────────────────────────────
    _gpu(n) {
        const dev = n.devices && n.devices[0] ? n.devices[0] : { name: n.backend, currentBytes: 0, budgetBytes: 0 };
        const used = Math.max(dev.currentBytes || 0, 0);
        const pct = dev.budgetBytes > 0 ? Math.min(100, (used / dev.budgetBytes) * 100) : 0;
        const cache = this.hub.caches.get(n.id);
        const warm = cache && cache.count ? `${cache.count} loaded` : 'nothing loaded';
        const wrap = el('div', 'machine-gpu');
        wrap.innerHTML = `
            <div class="critic-row"><span>${escapeHtml((dev.name || '').replace(/\s*\([^)]*\)/g, ''))}${dev.unifiedMemory ? ' · shared memory' : ''}</span><span class="mono">${formatBytes(used)} / ${formatBytes(dev.budgetBytes)}</span></div>
            <div class="vram-bar"><div class="vram-fill" style="width:${pct.toFixed(1)}%"></div></div>
            <div class="critic-row muted"><span>${escapeHtml([n.hostname, n.ramTotalBytes ? `${formatBytes(n.ramTotalBytes)} RAM` : ''].filter(Boolean).join(' · '))}</span><span>${warm}</span></div>
        `;
        return wrap;
    }

    _card(title, state, body, actions) {
        const card = el('div', `machine-card ${state.dot}`);
        const head = el('div', 'machine-head');
        const name = el('span', 'machine-name');
        name.append(el('span', `status-dot ${state.dot}`), el('span', '', title));
        head.append(name);
        const right = el('span', 'machine-actions');
        if (state.text) right.append(el('span', 'machine-state', state.text));
        for (const a of actions || []) right.append(a);
        head.append(right);
        card.append(head);
        if (body) card.append(body);
        return card;
    }

    _renderMachines(servers) {
        const box = this.backdrop.querySelector('#machines');
        box.innerHTML = '';
        const local = this.hub.router.listNodes().find((n) => n.id === 'local');
        if (local) box.append(this._card('This machine', { dot: 'ok', text: '' }, this._gpu(local)));
        for (const r of servers) {
            const state = STATE[r.status] || STATE.idle;
            const live = r.status === 'connected' || r.status === 'connecting' || r.status === 'reconnecting' || (r.status === 'failed' && r.auto);
            const actions = [
                live ? button('Disconnect', 'btn-ghost', () => this.connections.disconnect(r.url))
                    : button('Connect', 'btn-primary', () => this.connections.connect(r.url, r.token, { save: true })),
                button('Forget', 'btn-ghost', () => this.connections.forget(r.url), 'Stop remembering this server'),
            ];
            let body = null;
            if (r.node) body = this._gpu(r.node);
            else if (r.error && r.status !== 'connected') body = el('div', 'server-error', r.error);
            const title = r.node ? r.node.label : r.url.replace(/^wss?:\/\//, '');
            box.append(this._card(title, { dot: state.dot, text: r.node ? '' : state.text }, body, actions));
        }
    }

    // ── Models ───────────────────────────────────────────────────────────────
    _renderTargets() {
        const sel = this.backdrop.querySelector('#provision-target-node');
        const prev = sel.value;
        const nodes = this.hub.router.listNodes();
        sel.innerHTML = '';
        for (const n of nodes) {
            const opt = el('option', '', n.id === 'local' ? 'This machine' : n.label);
            opt.value = n.id;
            sel.appendChild(opt);
        }
        // Whose models: asked only when there is more than one machine.
        sel.style.display = nodes.length > 1 ? '' : 'none';
        if (this.targetChosen && nodes.some((n) => n.id === prev)) sel.value = prev;
        else {
            const remote = nodes.find((n) => n.kind === 'remote');
            sel.value = remote ? remote.id : 'local';
        }
    }

    /** The steps a model gives a flow (models/arch), in the order its adapter lists them. */
    _stepsOf(m) {
        return [...this.hub.blueprints.values()].filter((bp) => bp.model && bp.model.id === m.id);
    }

    _modelRow(m, steps, targetNodeId) {
        const row = el('div', 'model-item');
        row.title = m.path || m.id;
        const top = el('div', 'model-item-top');
        const info = el('div', 'model-item-info');
        info.append(el('span', 'model-row-name', m.name || m.id));
        const kind = (m.label && m.label !== 'Unknown model' ? m.label : FAMILY[m.family]) || KIND[m.modality] || m.label || '';
        const meta = [m.bytes ? formatBytes(m.bytes) : '', kind, m.linked ? 'linked folder' : ''].filter(Boolean).join(' · ');
        info.append(el('span', 'model-row-meta', meta));
        top.append(info);
        if (m.installed && m.linked) {
            top.append(button('Forget', 'btn-ghost', () => {
                if (this.callbacks.onUnlinkModel) this.callbacks.onUnlinkModel(targetNodeId, m.path);
            }, 'Stop listing this folder (its files stay)'));
        } else if (!m.installed) {
            top.append(button(`Download${m.bytes ? ` ${formatBytes(m.bytes)}` : ''}`, '', () => {
                if (this.callbacks.onAddModel) this.callbacks.onAddModel({ nodeId: targetNodeId, source: m.hfRepo, folder: m.id });
            }));
        }
        row.append(top);
        if (steps.length) {
            const chips = el('div', 'step-chips');
            for (const bp of steps) {
                const name = bp.title.split(' · ').slice(1).join(' · ') || bp.title;
                const chip = button(name, 'step-chip', () => { if (this.callbacks.onAddStep) this.callbacks.onAddStep(bp.id); },
                    `${bp.description || ''}\nClick to put it on the canvas.`.trim());
                chip.classList.toggle('live', bp.kind === 'stream');
                chips.append(chip);
            }
            row.append(chips);
        }
        return row;
    }

    _group(box, title, count, hint) {
        const head = el('div', 'model-group-title');
        head.append(el('span', '', title), el('span', 'muted', ` · ${count}`));
        box.append(head);
        if (hint) box.append(el('div', 'control-hint', hint));
    }

    _renderCatalog() {
        if (!this.hub) return;
        const targetNodeId = this._target();
        const catalog = (this.hub.catalogs.get(targetNodeId) || []).filter((m) => m && m.family !== 'sd15-legacy');
        const box = this.backdrop.querySelector('#models-catalog-list');
        box.innerHTML = '';
        const installed = catalog.filter((m) => m.installed);
        const withSteps = [], without = [];
        for (const m of installed) {
            const steps = this._stepsOf(m);
            (steps.length ? withSteps : without).push({ m, steps });
        }
        const byKind = (a, b) => (a.m.modality || '').localeCompare(b.m.modality || '') || (a.m.name || a.m.id).localeCompare(b.m.name || b.m.id);

        if (!installed.length) box.append(el('div', 'control-hint', catalog.length ? 'No models here yet. Add one, or download one below.' : 'This machine reported no models.'));
        if (withSteps.length) {
            this._group(box, 'In flows', withSteps.length, 'Each step is a part: click one to put it on the canvas.');
            for (const x of withSteps.sort(byKind)) box.append(this._modelRow(x.m, x.steps, targetNodeId));
        }
        if (without.length) {
            this._group(box, 'No steps yet', without.length, 'On disk, but no step reads this kind of model yet.');
            for (const x of without.sort(byKind)) {
                const row = this._modelRow(x.m, [], targetNodeId);
                row.classList.add('dim');
                box.append(row);
            }
        }

        const missing = catalog.filter((m) => !m.installed && m.provisionable);
        if (missing.length) {
            const toggle = button(`${this.showMissing ? '▾' : '▸'} Can be downloaded · ${missing.length}`, 'btn-ghost drawer-more', () => {
                this.showMissing = !this.showMissing;
                this._renderCatalog();
            });
            box.append(toggle);
            if (this.showMissing) for (const m of missing) box.append(this._modelRow(m, [], targetNodeId));
        }
    }
}

module.exports = { ComputeDrawer };
