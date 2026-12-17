// Overloom Studio — live run progress over the Stage: what is happening now, on which
// machine, for how long, each step of the run, and a Cancel button.

'use strict';

const { escapeHtml, formatClock, formatDuration } = require('../ui_util.js');

class RunPanel {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.run = null;
        this.timer = null;
        this.root.innerHTML = `
            <div class="run-head">
                <div style="display:flex;flex-direction:column;min-width:0">
                    <span class="run-phase" id="run-phase">Starting</span>
                    <span class="run-where" id="run-where"></span>
                </div>
                <div style="display:flex;align-items:center;gap:10px">
                    <span class="run-elapsed" id="run-elapsed">0:00</span>
                    <button class="btn btn-sm btn-danger" id="run-cancel" title="Cancel (Esc)">Cancel</button>
                </div>
            </div>
            <div class="run-bar indeterminate" id="run-bar"><div class="run-bar-fill" id="run-bar-fill"></div></div>
            <div class="run-steps" id="run-steps"></div>
        `;
        this.phaseEl = this.root.querySelector('#run-phase');
        this.whereEl = this.root.querySelector('#run-where');
        this.elapsedEl = this.root.querySelector('#run-elapsed');
        this.barEl = this.root.querySelector('#run-bar');
        this.fillEl = this.root.querySelector('#run-bar-fill');
        this.stepsEl = this.root.querySelector('#run-steps');
        this.root.querySelector('#run-cancel').addEventListener('click', () => {
            if (this.callbacks.onCancel) this.callbacks.onCancel();
        });
    }

    /** `run`: { startedAt, steps: [{ nodeId, title, state, ms, where }], phase, where, pct }. */
    start(run) {
        this.run = run;
        this.root.classList.add('visible');
        if (this.timer) clearInterval(this.timer);
        this.timer = setInterval(() => this._tickElapsed(), 250);
        this.update();
    }

    stop() {
        this.run = null;
        this.root.classList.remove('visible');
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }

    _tickElapsed() {
        if (!this.run) return;
        this.elapsedEl.textContent = formatClock((Date.now() - this.run.startedAt) / 1000);
    }

    update() {
        const run = this.run;
        if (!run) return;
        this.phaseEl.textContent = run.phase || 'Working';
        this.whereEl.textContent = run.where ? `on ${run.where}` : '';
        this._tickElapsed();
        const hasPct = Number.isFinite(run.pct) && run.pct > 0;
        this.barEl.classList.toggle('indeterminate', !hasPct);
        this.fillEl.style.width = hasPct ? `${Math.min(100, run.pct)}%` : '';
        this.stepsEl.innerHTML = '';
        if (run.steps.length < 2) return;
        for (const s of run.steps) {
            const el = document.createElement('span');
            el.className = `run-step ${s.state || ''}`;
            const mark = s.state === 'done' ? '✓' : (s.state === 'cached' ? '↺' : (s.state === 'running' ? '●' : '○'));
            const t = s.state === 'running' && s.startedAt
                ? formatClock((Date.now() - s.startedAt) / 1000)
                : (s.ms ? formatDuration(s.ms) : '');
            el.innerHTML = `<span>${mark}</span><span>${escapeHtml(s.title)}</span>${t ? `<span class="run-step-time">${escapeHtml(t)}</span>` : ''}`;
            this.stepsEl.appendChild(el);
        }
    }
}

module.exports = { RunPanel };
