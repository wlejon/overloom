// Overloom Studio — Variations: runs a few versions of the flow side by side (seeds, prompt
// strength or exposure), ranks them by the Visual Critic score when there is one, and puts
// the chosen one on the Stage.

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
                <div class="modal-head">
                    <span class="modal-title">Variations</span>
                    <button class="btn btn-sm btn-ghost" id="sweep-close">Close</button>
                </div>
                <div class="sweep-controls">
                    <span class="muted">Vary</span>
                    <select id="sweep-mode">
                        <option value="seeds">the seed, 4 times</option>
                        <option value="seeds6">the seed, 6 times</option>
                        <option value="guidance">prompt strength (2.5 to 7.5)</option>
                        <option value="exposure">exposure (−0.4 to +0.5)</option>
                    </select>
                    <button class="btn btn-primary btn-sm" id="sweep-run-btn">Make variations</button>
                    <span class="critic-row" id="sweep-status" style="margin-left:auto"></span>
                </div>
                <div class="sweep-grid" id="sweep-grid">
                    <div class="sweep-empty">Make a few versions side by side, then pick the one to keep.</div>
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

    /** Opens the modal; `graph` limits the modes to the steps this workspace has. */
    open(graph = null) {
        if (graph) {
            const has = (id) => Boolean(graph.getNode(id));
            for (const opt of this.modeSel.options) {
                opt.disabled = (opt.value === 'guidance' && !has('gen_1')) || (opt.value === 'exposure' && !has('grade_1'));
            }
            if (this.modeSel.selectedOptions[0] && this.modeSel.selectedOptions[0].disabled) this.modeSel.value = 'seeds';
        }
        this.root.classList.add('open');
    }

    isOpen() { return this.root.classList.contains('open'); }
    close() { this.root.classList.remove('open'); }

    setStatus(msg) { this.statusEl.textContent = msg; }

    async _triggerSweep() {
        if (this.running || !this.callbacks.onRunSweep) return;
        this.running = true;
        this.runBtn.disabled = true;
        this.gridEl.innerHTML = '';
        const mode = this.modeSel.value;
        this.setStatus('Making variations…');
        try {
            const spec = this._buildSpec(mode);
            const result = await this.callbacks.onRunSweep(spec, (cand, done, total) => {
                this.setStatus(`${done} of ${total} done`);
            });
            this.lastSweep = result;
            this.renderCandidates(result);
            this.setStatus(`${result.candidates.length} variations in ${(result.totalElapsedMs / 1000).toFixed(1)} s`);
        } catch (err) {
            this.setStatus(`Failed: ${err.message}`);
        } finally {
            this.running = false;
            this.runBtn.disabled = false;
        }
    }

    _buildSpec(mode) {
        if (mode === 'seeds6') return { mode: 'seeds', count: 6 };
        if (mode === 'guidance') {
            return {
                mode: 'values',
                targetNodeId: 'gen_1',
                paramKey: 'guidance',
                values: [2.5, 4.0, 5.5, 7.5],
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
            card.className = 'sweep-card' + (rank === 0 && cand.score != null ? ' winner' : '');

            const cv = document.createElement('canvas');
            cv.className = 'sweep-canvas';
            cv.width = cand.width || 256;
            cv.height = cand.height || 256;
            if (cand.rgba && cand.width && cand.height) {
                drawRgbaTo2DCanvas(cv, cand.rgba, cand.width, cand.height);
            }

            const scored = cand.score != null;
            const badge = scored
                ? `<span class="badge ${rank === 0 ? 'warn' : ''}">${rank === 0 ? 'Best · ' : ''}${(cand.score * 100).toFixed(0)}%</span>`
                : '';

            const footer = document.createElement('div');
            footer.className = 'sweep-card-foot';
            footer.innerHTML = `
                <div class="mod-card-head">
                    <span>${escapeHtml(String(cand.label).replace('=', ' '))}</span>
                    ${badge}
                </div>
                <div class="critic-row">
                    <span>${(cand.elapsedMs / 1000).toFixed(1)} s</span>
                    <button class="btn btn-sm btn-primary" data-promote>Use this one</button>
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
