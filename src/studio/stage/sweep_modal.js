// Overloom Studio — Variations: runs the flow once per value of one setting (the seed,
// or any number in the flow over a range), shows what each made side by side (a
// picture, or audio to play), charts every measure in the flow (meter steps, the
// Visual Critic) against the value, and puts the chosen one on the Stage.

'use strict';

const { drawRgbaTo2DCanvas } = require('../gpu_viewport.js');
const { StudioAudioPlayer } = require('../audio_player.js');

const SERIES = ['#f59e0b', '#38bdf8', '#a3e635', '#f472b6'];

class SweepModal {
    /**
     * @param {HTMLElement} rootEl
     * @param {{onRunSweep, onPromote, blueprintOf?: (node) => Object}} callbacks
     */
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.running = false;
        this.lastSweep = null;
        this.graph = null;
        this.player = new StudioAudioPlayer();

        this.root.innerHTML = `
            <div class="modal-card sweep-modal">
                <div class="modal-head">
                    <span class="modal-title">Variations</span>
                    <button class="btn btn-sm btn-ghost" id="sweep-close">Close</button>
                </div>
                <div class="sweep-controls">
                    <span class="muted">Vary</span>
                    <select id="sweep-target"></select>
                    <span class="sweep-range">
                        from <input type="number" id="sweep-from" step="any">
                        to <input type="number" id="sweep-to" step="any">
                    </span>
                    <select id="sweep-count">
                        <option value="4">4 times</option>
                        <option value="6">6 times</option>
                        <option value="8">8 times</option>
                        <option value="12">12 times</option>
                    </select>
                    <button class="btn btn-primary btn-sm" id="sweep-run-btn">Make variations</button>
                    <span class="critic-row" id="sweep-status" style="margin-left:auto"></span>
                </div>
                <div class="sweep-chart-wrap" id="sweep-chart-wrap"><canvas class="sweep-chart" id="sweep-chart"></canvas><div class="sweep-legend" id="sweep-legend"></div></div>
                <div class="sweep-grid" id="sweep-grid">
                    <div class="sweep-empty">Make a few versions side by side, then pick the one to keep. Add a meter step to the flow to chart how each one measures.</div>
                </div>
            </div>
        `;

        const q = (s) => this.root.querySelector(s);
        this.targetSel = q('#sweep-target');
        this.fromIn = q('#sweep-from');
        this.toIn = q('#sweep-to');
        this.rangeEl = q('.sweep-range');
        this.countSel = q('#sweep-count');
        this.runBtn = q('#sweep-run-btn');
        this.statusEl = q('#sweep-status');
        this.gridEl = q('#sweep-grid');
        this.chartWrap = q('#sweep-chart-wrap');
        this.chart = q('#sweep-chart');
        this.legend = q('#sweep-legend');
        this.chartWrap.style.display = 'none';

        this.root.addEventListener('click', (e) => { if (e.target === this.root) this.close(); });
        q('#sweep-close').addEventListener('click', () => this.close());
        this.runBtn.addEventListener('click', () => this._triggerSweep());
        this.targetSel.addEventListener('change', () => this._targetChanged());
    }

    /** Opens the modal over `graph`: what can be varied is its seeds and numbers. */
    open(graph = null) {
        if (graph) {
            // Another workspace starts from its own pick; the same one keeps what was set.
            if (graph !== this.graph) this.targetSel.innerHTML = '';
            this.graph = graph;
            this._fillTargets(graph);
            this._readControls(graph);
        }
        this.root.classList.add('open');
    }

    isOpen() { return this.root.classList.contains('open'); }
    close() { this.player.stop(); this.root.classList.remove('open'); }
    setStatus(msg) { this.statusEl.textContent = msg; }

    /**
     * The settings a sweep can vary: the seed, the workspace's own controls under
     * the names the inspector gives them, then every number of every step.
     */
    targets(graph) {
        const all = this._stepTargets(graph);
        const promoted = new Map();
        for (const p of graph.promoted || []) promoted.set(`${p.nodeId}::${p.key}`, p.label);
        const own = [];
        const rest = [];
        for (const t of all) {
            if (t.id !== 'seed' && promoted.has(t.id) && promoted.get(t.id)) own.push(Object.assign({}, t, { label: promoted.get(t.id), own: true }));
            else rest.push(t);
        }
        return [rest[0], ...own, ...rest.slice(1)];
    }

    _stepTargets(graph) {
        const out = [{ id: 'seed', label: 'the seed' }];
        for (const node of graph.nodes.values()) {
            const bp = this.callbacks.blueprintOf ? this.callbacks.blueprintOf(node) : null;
            if (!bp || !Array.isArray(bp.params)) continue;
            const title = (node.title && node.title !== node.blueprint ? node.title : bp.title) || node.id;
            for (const p of bp.params) {
                if (p.type === 'controls') { out.push(...this._controlTargets(node, p, title)); continue; }
                if (p.type !== 'range' && p.type !== 'number') continue;
                if (p.key === 'seed') continue;
                const cur = Number(node.params && node.params[p.key] != null ? node.params[p.key] : p.default);
                let from = Number.isFinite(p.min) ? p.min : cur - Math.abs(cur) * 0.5;
                let to = Number.isFinite(p.max) ? p.max : cur + Math.abs(cur) * 0.5 + (cur === 0 ? 1 : 0);
                out.push({ id: `${node.id}::${p.key}`, nodeId: node.id, key: p.key, label: `${title} · ${p.label || p.key}`, from, to, step: p.step || 0 });
            }
        }
        return out;
    }

    /**
     * A model's controls as targets: its dials and named directions (and any direction
     * of a large bank that is set), once its control pack has been read (_readControls).
     */
    _controlTargets(node, p, title) {
        const model = p.modelParam ? node.params[p.modelParam] : node.params.model;
        const pack = this._packs && this._packs.get(model);
        if (!pack || !Array.isArray(pack.controls)) return [];
        const only = Array.isArray(p.only) ? new Set(p.only) : null;
        const values = node.params[p.key] || {};
        const out = [];
        const add = (key, label, spec) => {
            const from = Number.isFinite(spec.min) ? spec.min : -1, to = Number.isFinite(spec.max) ? spec.max : 1;
            out.push({ id: `${node.id}::${p.key}::${key}`, nodeId: node.id, key: p.key, subKey: key, label: `${title} · ${label}`, from, to, step: spec.step || 0 });
        };
        for (const c of pack.controls) {
            if (only && !only.has(c.key)) continue;
            if (c.kind === 'dial') add(c.key, c.label || c.key, c);
            else if (c.kind === 'directions') {
                for (const it of c.items || []) {
                    if (c.browse && values[it.key] === undefined) continue;
                    add(it.key, `${c.label || 'Direction'}: ${it.label || it.name || it.key}`, c);
                }
            }
        }
        return out;
    }

    /** Reads the control packs of the models in `graph`, then adds their controls as targets. */
    _readControls(graph) {
        if (!this.callbacks.describeControls) return;
        this._packs = this._packs || new Map();
        const models = new Set();
        for (const node of graph.nodes.values()) {
            const bp = this.callbacks.blueprintOf ? this.callbacks.blueprintOf(node) : null;
            for (const p of (bp && bp.params) || []) {
                if (p.type !== 'controls') continue;
                const m = p.modelParam ? node.params[p.modelParam] : node.params.model;
                if (m && !this._packs.has(m)) models.add(m);
            }
        }
        for (const m of models) {
            this._packs.set(m, null);
            Promise.resolve(this.callbacks.describeControls(m)).then((res) => {
                this._packs.set(m, res && res.pack ? res.pack : null);
                if (res && res.pack && this.graph === graph) this._fillTargets(graph);
            }, () => {});
        }
    }

    _fillTargets(graph) {
        const prev = this.targetSel.value;
        this._targets = this.targets(graph);
        this.targetSel.innerHTML = this._targets.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.label)}</option>`).join('');
        if (this._targets.some((t) => t.id === prev)) {
            // Refilled as a model's controls arrive: what was picked, and its range, stay.
            this.targetSel.value = prev;
            return;
        }
        // A workspace with a control of its own to vary opens on it (Voice Blend's A <-> B).
        const own = this._targets.find((t) => t.own);
        if (own) this.targetSel.value = own.id;
        this._targetChanged();
    }

    _targetChanged() {
        const t = (this._targets || []).find((x) => x.id === this.targetSel.value);
        const numeric = t && t.id !== 'seed';
        this.rangeEl.style.display = numeric ? '' : 'none';
        if (numeric) { this.fromIn.value = String(t.from); this.toIn.value = String(t.to); }
    }

    /** Picks what to vary: `id` 'seed' or 'nodeId::key', over [from, to], `count` times. */
    setTarget(id, { from, to, count } = {}) {
        this.targetSel.value = id;
        this._targetChanged();
        if (from != null) this.fromIn.value = String(from);
        if (to != null) this.toIn.value = String(to);
        if (count != null) this.countSel.value = String(count);
    }

    _buildSpec() {
        const t = (this._targets || []).find((x) => x.id === this.targetSel.value);
        const count = parseInt(this.countSel.value, 10) || 4;
        if (!t || t.id === 'seed') return { mode: 'seeds', count };
        return { mode: 'range', targetNodeId: t.nodeId, paramKey: t.key, subKey: t.subKey || null, label: t.label.split(' · ').pop(), from: parseFloat(this.fromIn.value), to: parseFloat(this.toIn.value), step: t.step, count };
    }

    async _triggerSweep() {
        if (this.running || !this.callbacks.onRunSweep) return null;
        this.running = true;
        this.runBtn.disabled = true;
        this.player.stop();
        this.gridEl.innerHTML = '';
        this.chartWrap.style.display = 'none';
        this.setStatus('Making variations…');
        try {
            const result = await this.callbacks.onRunSweep(this._buildSpec(), (cand, done, total) => {
                this.setStatus(`${done} of ${total} done`);
            });
            this.lastSweep = result;
            this.renderCandidates(result);
            this.setStatus(`${result.candidates.length} variations in ${(result.totalElapsedMs / 1000).toFixed(1)} s`);
            return result;
        } catch (err) {
            this.setStatus(`Failed: ${err.message}`);
            return null;
        } finally {
            this.running = false;
            this.runBtn.disabled = false;
        }
    }

    /** Every measure's name across the candidates, in first-seen order. */
    _measureNames(cands) {
        const names = [];
        for (const c of cands) for (const m of c.measures || []) if (!names.includes(m.label)) names.push(m.label);
        return names;
    }

    renderCandidates(result) {
        this.gridEl.innerHTML = '';
        const cands = result && (result.inOrder || result.candidates);
        if (!cands || cands.length === 0) {
            this.gridEl.innerHTML = '<div class="sweep-empty">No variations were made.</div>';
            return;
        }
        const names = this._measureNames(cands);
        const best = result.winner && result.winner.score != null ? result.winner : null;
        if (result.mode === 'range' && names.length) this._drawChart(cands, names.slice(0, SERIES.length), best);

        for (const cand of cands) {
            const card = document.createElement('div');
            card.className = 'sweep-card' + (cand === best ? ' winner' : '');
            const prod = cand.product;
            if (prod && prod.kind === 'audio') {
                const row = document.createElement('div');
                row.className = 'sweep-audio';
                row.innerHTML = `<button class="btn btn-sm" data-play>Play</button><span>${(prod.samples.length / prod.sampleRate).toFixed(1)} s</span>`;
                row.querySelector('[data-play]').addEventListener('click', () => this.player.play(prod.samples, prod.sampleRate));
                card.appendChild(row);
            } else {
                const cv = document.createElement('canvas');
                cv.className = 'sweep-canvas';
                cv.width = cand.width || 256;
                cv.height = cand.height || 256;
                if (cand.rgba && cand.width && cand.height) drawRgbaTo2DCanvas(cv, cand.rgba, cand.width, cand.height);
                card.appendChild(cv);
            }
            const ms = (cand.measures || []).map((m) => {
                const i = names.indexOf(m.label);
                const dot = i >= 0 && i < SERIES.length && result.mode === 'range' ? `<i style="background:${SERIES[i]}"></i>` : '';
                return `<span class="sweep-measure">${dot}${escapeHtml(m.label)} <b>${fmt(m.value)}${escapeHtml(m.unit || '')}</b></span>`;
            }).join('');
            const footer = document.createElement('div');
            footer.className = 'sweep-card-foot';
            footer.innerHTML = `
                <div class="mod-card-head">
                    <span>${escapeHtml(labelOf(cand))}</span>
                    ${cand === best ? '<span class="badge warn">Best</span>' : ''}
                </div>
                ${ms ? `<div class="sweep-measures">${ms}</div>` : ''}
                <div class="critic-row">
                    <span class="muted">made in ${(cand.elapsedMs / 1000).toFixed(1)} s</span>
                    <button class="btn btn-sm btn-primary" data-promote>Use this one</button>
                </div>
            `;
            footer.querySelector('[data-promote]').addEventListener('click', () => {
                if (this.callbacks.onPromote) this.callbacks.onPromote(cand);
                this.close();
            });
            card.appendChild(footer);
            this.gridEl.appendChild(card);
        }
    }

    /** Each measure against the value, on its own scale (its range in the legend). */
    _drawChart(cands, names, best) {
        this.chartWrap.style.display = '';
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const W = Math.max(320, (this.chartWrap.clientWidth || 820) - 32), H = 170; // inside the wrap's 16 px padding
        this.chart.width = Math.round(W * dpr);
        this.chart.height = Math.round(H * dpr);
        this.chart.style.width = `${W}px`;
        this.chart.style.height = `${H}px`;
        const g = this.chart.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, W, H);
        const xs = cands.map((c) => Number(c.value));
        const x0 = Math.min(...xs), x1 = Math.max(...xs);
        const L = 44, R = 14, T = 12, B = 24;
        const px = (v) => L + (x1 > x0 ? (v - x0) / (x1 - x0) : 0.5) * (W - L - R);
        g.strokeStyle = '#252a36';
        g.lineWidth = 1;
        g.font = '11px sans-serif';
        g.fillStyle = '#a3abbe';
        for (const c of cands) {
            const x = Math.round(px(Number(c.value))) + 0.5;
            g.beginPath(); g.moveTo(x, T); g.lineTo(x, H - B); g.stroke();
        }
        g.textAlign = 'center';
        const ticks = cands.length <= 8 ? cands : [cands[0], cands[Math.floor(cands.length / 2)], cands[cands.length - 1]];
        for (const c of ticks) g.fillText(fmt(Number(c.value)), px(Number(c.value)), H - 7);
        if (best) {
            g.strokeStyle = 'rgba(245,158,11,0.45)';
            g.setLineDash([3, 3]);
            const x = Math.round(px(Number(best.value))) + 0.5;
            g.beginPath(); g.moveTo(x, T); g.lineTo(x, H - B); g.stroke();
            g.setLineDash([]);
        }
        const legend = [];
        names.forEach((name, i) => {
            const pts = cands.map((c) => {
                const m = (c.measures || []).find((mm) => mm.label === name);
                return m ? [Number(c.value), m.value] : null;
            }).filter(Boolean);
            if (!pts.length) return;
            const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]));
            // A measure that barely moves is drawn flat, not stretched to the chart's height.
            const moves = hi - lo > 1e-4 * Math.max(1, Math.abs(hi), Math.abs(lo));
            const py = (v) => H - B - (moves ? (v - lo) / (hi - lo) : 0.5) * (H - T - B);
            g.strokeStyle = SERIES[i];
            g.fillStyle = SERIES[i];
            g.lineWidth = 2;
            g.beginPath();
            pts.forEach(([x, y], k) => { if (k) g.lineTo(px(x), py(y)); else g.moveTo(px(x), py(y)); });
            g.stroke();
            for (const [x, y] of pts) { g.beginPath(); g.arc(px(x), py(y), 3, 0, Math.PI * 2); g.fill(); }
            const range = moves && fmt(lo) === fmt(hi) ? `${lo.toPrecision(4)} – ${hi.toPrecision(4)}` : moves ? `${fmt(lo)} – ${fmt(hi)}` : fmt(lo);
            legend.push(`<span><i style="background:${SERIES[i]}"></i>${escapeHtml(name)} <span class="muted">${range}</span></span>`);
        });
        this.legend.innerHTML = legend.join('');
    }
}

function labelOf(cand) {
    if (cand.paramKey === 'seed') return `seed ${cand.value}`;
    return `${cand.valueLabel || cand.subKey || cand.paramKey} ${fmt(Number(cand.value))}`;
}

function fmt(v) {
    if (!Number.isFinite(v)) return String(v);
    const a = Math.abs(v);
    if (a !== 0 && (a < 0.01 || a >= 1e5)) return v.toExponential(2);
    return String(Number(v.toFixed(a < 1 ? 3 : 2)));
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { SweepModal };
