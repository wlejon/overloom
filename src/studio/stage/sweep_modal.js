// Overloom Studio — Automated Branch & Cull Sweep Compare Grid Modal.
// Runs multi-variation sweeps, ranks candidates by Visual Critic score, and promotes winners to Stage.

'use strict';

const { drawRgbaTo2DCanvas } = require('../gpu_viewport.js');

class SweepModal {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.running = false;
        this.lastSweep = null;

        this.root.innerHTML = `
            <div class="modal-card sweep-modal">
                <div class="drawer-head">
                    <span class="inspector-title">Branch &amp; Cull Sweep Explorer</span>
                    <button class="btn btn-sm" id="sweep-close">Close</button>
                </div>
                <div class="sweep-controls">
                    <select id="sweep-mode" class="template-select" style="width:185px">
                        <option value="seeds">Sweep Seeds (4×)</option>
                        <option value="seeds6">Sweep Seeds (6×)</option>
                        <option value="presets">Sweep Field Presets (4×)</option>
                        <option value="exposure">Sweep Exposure (-0.4..+0.5)</option>
                    </select>
                    <button class="btn btn-primary btn-sm" id="sweep-run-btn">Run Sweep</button>
                    <span class="critic-row" id="sweep-status" style="margin-left:auto">Ready to explore variations</span>
                </div>
                <div class="sweep-grid" id="sweep-grid">
                    <div class="sweep-empty">Click <b>Run Sweep</b> to generate and auto-rank variations using Visual Critic.</div>
                </div>
            </div>
        `;

        this.modeSel = this.root.querySelector('#sweep-mode');
        this.runBtn = this.root.querySelector('#sweep-run-btn');
        this.statusEl = this.root.querySelector('#sweep-status');
        this.gridEl = this.root.querySelector('#sweep-grid');

        this.root.addEventListener('click', (e) => {
            if (e.target === this.root) this.close();
        });
        this.root.querySelector('#sweep-close').addEventListener('click', () => this.close());
        this.runBtn.addEventListener('click', () => this._triggerSweep());
    }

    open() { this.root.classList.add('open'); }
    close() { this.root.classList.remove('open'); }

    setStatus(msg) { this.statusEl.textContent = msg; }

    async _triggerSweep() {
        if (this.running || !this.callbacks.onRunSweep) return;
        this.running = true;
        this.runBtn.disabled = true;
        this.gridEl.innerHTML = '';
        const mode = this.modeSel.value;
        this.setStatus('Running sweep...');
        try {
            const spec = this._buildSpec(mode);
            const result = await this.callbacks.onRunSweep(spec, (cand, done, total) => {
                this.setStatus(`Generated ${done}/${total} (${cand.label})...`);
            });
            this.lastSweep = result;
            this.renderCandidates(result);
            this.setStatus(`Ranked ${result.candidates.length} takes in ${result.totalElapsedMs} ms`);
        } catch (err) {
            this.setStatus(`Sweep failed: ${err.message}`);
        } finally {
            this.running = false;
            this.runBtn.disabled = false;
        }
    }

    _buildSpec(mode) {
        if (mode === 'seeds6') return { mode: 'seeds', count: 6 };
        if (mode === 'presets') {
            return {
                mode: 'values',
                targetNodeId: 'field_1',
                paramKey: 'preset',
                values: ['prism-silk', 'architectural-sun', 'orbital-rings', 'caustics'],
            };
        }
        if (mode === 'exposure') {
            return {
                mode: 'values',
                targetNodeId: 'grade_1',
                paramKey: 'exposure',
                values: [-0.4, -0.1, 0.2, 0.5],
            };
        }
        return { mode: 'seeds', count: 4 };
    }

    renderCandidates(result) {
        this.gridEl.innerHTML = '';
        if (!result || !Array.isArray(result.candidates) || result.candidates.length === 0) {
            this.gridEl.innerHTML = '<div class="sweep-empty">No candidates produced.</div>';
            return;
        }
        result.candidates.forEach((cand, rank) => {
            const card = document.createElement('div');
            card.className = 'sweep-card' + (rank === 0 ? ' winner' : '');

            const cv = document.createElement('canvas');
            cv.className = 'sweep-canvas';
            cv.width = cand.width || 256;
            cv.height = cand.height || 256;
            if (cand.rgba && cand.width && cand.height) {
                drawRgbaTo2DCanvas(cv, cand.rgba, cand.width, cand.height);
            }

            const scorePct = cand.score != null ? `${(cand.score * 100).toFixed(1)}%` : '—';
            const badgeColor = rank === 0 ? '#f59e0b' : '#34d399';
            const badgeText = rank === 0 ? `#1 WINNER · ${scorePct}` : `#${rank + 1} · ${scorePct}`;

            const footer = document.createElement('div');
            footer.className = 'sweep-card-foot';
            footer.innerHTML = `
                <div class="mod-card-head">
                    <span style="color:var(--ink)">${escapeHtml(cand.label)}</span>
                    <span class="badge" style="background:${badgeColor}24;color:${badgeColor}">${badgeText}</span>
                </div>
                <div class="critic-row">
                    <span>${cand.elapsedMs} ms</span>
                    <button class="btn btn-sm btn-primary" data-promote>Promote to Stage</button>
                </div>
            `;
            footer.querySelector('[data-promote]').addEventListener('click', () => {
                if (this.callbacks.onPromote) this.callbacks.onPromote(cand);
                this.close();
            });

            card.appendChild(cv);
            card.appendChild(footer);
            this.gridEl.appendChild(card);
        });
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { SweepModal };
