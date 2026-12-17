// Overloom Studio — Inspector.
// On the Stage it shows the workspace's controls in sections: the basics, named
// groups (the Look's instant grading, a live step's Feel), and a folded Advanced group. The main prompt lives in the Stage's
// prompt dock instead. In Flow or Split it shows the selected step: where it runs, all
// of its parameters, and its GPU shader when it has one.

'use strict';

const { buildControl } = require('./controls.js');
const { escapeHtml } = require('../ui_util.js');

// Named sections a workspace can put promoted controls in (promoted item.group).
const GROUPS = {
    look: { title: 'Look', note: 'Look changes show instantly, without running again.' },
    feel: { title: 'Feel', note: 'Change these while it plays: energy is heard within a second, the rest from the next part it can still change.' },
};

class Inspector {
    constructor(rootEl, app) {
        this.app = app;
        rootEl.innerHTML = `
            <div class="inspector-head">
                <span class="inspector-title" id="inspector-title">Controls</span>
                <span class="inspector-sub" id="inspector-sub"></span>
            </div>
            <div class="inspector-body" id="inspector-body"></div>
        `;
        this.titleEl = rootEl.querySelector('#inspector-title');
        this.subEl = rootEl.querySelector('#inspector-sub');
        this.body = rootEl.querySelector('#inspector-body');
        this.advancedOpen = false;
        this.foldState = new Map();
    }

    _ctx() {
        return {
            edit: (node, key, value, opts) => this.app.editParam(node, key, value, opts),
            installedModels: (mod) => this.app.collectInstalledModels(mod),
            addModel: (opts) => this.app.openAddModel(opts),
            describeControls: (model) => this.app.describeModelControls(model),
            peekControls: (model) => this.app.peekModelControls(model),
            rerender: () => this.render(),
            upstreamLabel: (node, port) => this.app.upstreamLabel(node, port),
            wiredFrom: (node, port) => this.app.wiredFrom(node, port),
            liveOptions: (node, key) => this.app.liveOptions(node, key),
            nodeOutput: (node, port) => this.app.upstreamValue(node, port),
            journey: (node, key) => this.app.journeyFor(node, key),
            action: (node, key) => this.app.nodeAction(node, key),
            onStage: (node, key) => this.app.isOnStage(node.id, key),
            toggleOnStage: (node, key) => this.app.toggleOnStage(node.id, key),
            seek: (t) => this.app.seekStreams(t),
            foldState: this.foldState,
        };
    }

    render() {
        const app = this.app;
        const graph = app.graph;
        this.body.innerHTML = '';
        if (app.lens === 'stage' && !app.glassBoxNodeId && graph.promoted.length > 0) {
            this._renderWorkspace();
            return;
        }
        const node = graph.getNode(app.selectedNodeId);
        if (!node) {
            this.titleEl.textContent = 'Inspector';
            this.subEl.textContent = '';
            this.body.innerHTML = '<div class="control-hint">Select a step in the Flow to see its settings.</div>';
            return;
        }
        this._renderNode(node);
    }

    _resolve(item) {
        const node = this.app.graph.getNode(item.nodeId);
        if (!node) return null;
        const bp = this.app.hub.blueprints.get(node.blueprint);
        const pDesc = bp && (bp.params || []).find((p) => p.key === item.key);
        return pDesc ? { node, pDesc } : null;
    }

    _section(title, items) {
        const sec = document.createElement('div');
        sec.className = 'inspector-section';
        if (title) {
            const t = document.createElement('div');
            t.className = 'section-title';
            t.textContent = title;
            sec.appendChild(t);
        }
        for (const el of items) sec.appendChild(el);
        return sec;
    }

    _renderWorkspace() {
        const app = this.app;
        const ws = app.currentWorkspace();
        this.titleEl.textContent = ws ? ws.title : (app.graph.name || 'Controls');
        this.subEl.textContent = app.workspaceStatusLine();

        const ctx = this._ctx();
        const main = [];
        const groups = new Map(); // group -> controls, in the order first met
        const advanced = [];
        const dockShowsPrompt = app.stageView.promptDockVisible();
        for (const item of app.graph.promoted) {
            if (item.role === 'prompt' && dockShowsPrompt) continue;
            const r = this._resolve(item);
            if (!r) continue;
            const el = buildControl(r.node, r.pDesc, item, ctx);
            if (item.advanced) advanced.push(el);
            else if (GROUPS[item.group]) {
                if (!groups.has(item.group)) groups.set(item.group, []);
                groups.get(item.group).push(el);
            } else main.push(el);
        }
        if (main.length) this.body.appendChild(this._section('', main));
        for (const [g, els] of groups) {
            const sec = this._section(GROUPS[g].title, els);
            const note = document.createElement('div');
            note.className = 'control-hint';
            note.textContent = GROUPS[g].note;
            sec.insertBefore(note, sec.children[1]);
            this.body.appendChild(sec);
        }
        if (advanced.length) {
            const fold = document.createElement('div');
            fold.className = 'inspector-section fold' + (this.advancedOpen ? '' : ' closed');
            fold.innerHTML = `<div class="fold-head"><span>Advanced</span><span>${this.advancedOpen ? '▾' : '▸'}</span></div><div class="fold-body"></div>`;
            const body = fold.querySelector('.fold-body');
            for (const el of advanced) body.appendChild(el);
            fold.querySelector('.fold-head').addEventListener('click', () => {
                this.advancedOpen = !this.advancedOpen;
                fold.classList.toggle('closed', !this.advancedOpen);
                fold.querySelector('.fold-head span:last-child').textContent = this.advancedOpen ? '▾' : '▸';
            });
            this.body.appendChild(fold);
        }
    }

    _renderNode(node) {
        const app = this.app;
        const bp = app.hub.blueprints.get(node.blueprint);
        const glass = app.glassBoxNodeId === node.id;
        this.titleEl.textContent = node.title;
        this.subEl.textContent = bp ? (bp.description || bp.title || '') : node.blueprint;

        // Where it runs
        const place = document.createElement('div');
        place.className = 'control-group';
        const nodes = app.hub.router.listNodes();
        const opts = ['<option value="auto">Wherever it fits best</option>']
            .concat(nodes.map((n) => `<option value="pin:${escapeHtml(n.id)}">Always on ${escapeHtml(n.label)}</option>`))
            .join('');
        place.innerHTML = `<div class="control-label"><span>Runs on</span></div><select>${opts}</select>`;
        const sel = place.querySelector('select');
        sel.value = node.placement && node.placement.mode === 'pin' && node.placement.nodeId ? `pin:${node.placement.nodeId}` : 'auto';
        sel.addEventListener('change', () => app.setNodePlacement(node.id, sel.value));

        const primary = document.createElement('button');
        const isPrimary = app.graph.stage.primaryNodeId === node.id;
        primary.className = 'btn btn-sm' + (isPrimary ? ' active' : '');
        primary.textContent = isPrimary ? 'Shown on the Stage' : 'Show this step on the Stage';
        primary.disabled = isPrimary;
        primary.addEventListener('click', () => app.setPrimaryNode(node.id));
        this.body.appendChild(this._section('', [place, primary]));

        // A hidden setting is edited on the Stage (a timeline's edit), not as a field.
        const shown = bp && Array.isArray(bp.params) ? bp.params.filter((p) => !p.hidden) : [];
        if (shown.length) {
            const ctx = this._ctx();
            const controls = shown.map((p) => buildControl(node, p, { label: p.label }, ctx));
            this.body.appendChild(this._section('Settings', controls));
        }

        if (node.inlineSource || (bp && bp.defaultInlineSource)) {
            const sec = document.createElement('div');
            sec.className = 'inspector-section';
            sec.innerHTML = `
                <div class="section-title">GPU shader (.bk)</div>
                <textarea class="code-editor" spellcheck="false"></textarea>
                <div class="bk-diag"></div>
                <button class="btn btn-sm btn-primary">Compile &amp; apply</button>
            `;
            const ta = sec.querySelector('textarea');
            ta.value = node.inlineSource || bp.defaultInlineSource;
            const diag = sec.querySelector('.bk-diag');
            sec.querySelector('button').addEventListener('click', () => {
                const err = app.applyShader(node, ta.value);
                diag.textContent = err || '';
                diag.classList.toggle('visible', Boolean(err));
            });
            if (glass) setTimeout(() => ta.focus(), 0);
            this.body.appendChild(sec);
        }
    }
}

module.exports = { Inspector };
