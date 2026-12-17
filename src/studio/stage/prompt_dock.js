// Overloom Studio — the prompt dock under the Stage: the workspace's main text (prompt,
// script, idea) with Run beside it. Ctrl/⌘+Enter runs from inside the box.

'use strict';

const { escapeHtml, modKey } = require('../ui_util.js');

class PromptDock {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
        this.binding = null; // { node, key, label }
        this.root.innerHTML = `
            <div class="prompt-box">
                <div class="prompt-main">
                    <span class="prompt-label" id="prompt-label">Prompt</span>
                    <textarea class="prompt-input" id="prompt-input" rows="2" spellcheck="true"></textarea>
                </div>
                <div class="prompt-actions">
                    <button class="btn btn-primary" id="prompt-run">Run</button>
                    <span class="prompt-hint">${escapeHtml(modKey('Enter'))}</span>
                </div>
            </div>
        `;
        this.labelEl = this.root.querySelector('#prompt-label');
        this.input = this.root.querySelector('#prompt-input');
        this.runBtn = this.root.querySelector('#prompt-run');

        this.input.addEventListener('input', () => {
            if (this.binding && this.callbacks.onEdit) this.callbacks.onEdit(this.binding.node, this.binding.key, this.input.value);
        });
        this.input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                if (this.callbacks.onRun) this.callbacks.onRun();
            }
        });
        this.runBtn.addEventListener('click', () => {
            if (this.callbacks.onRun) this.callbacks.onRun();
        });
    }

    visible() { return this.root.classList.contains('visible'); }

    /** Binds the dock to `node.params[key]`, or hides it when `binding` is null. */
    bind(binding) {
        this.binding = binding;
        this.root.classList.toggle('visible', Boolean(binding));
        if (!binding) return;
        this.labelEl.textContent = binding.label;
        const v = binding.node.params[binding.key];
        if (document.activeElement !== this.input || this.input.value !== String(v || '')) {
            this.input.value = String(v || '');
        }
    }

    setRunning(running) {
        this.runBtn.textContent = running ? 'Running…' : (this.actionLabel || 'Run');
        this.runBtn.disabled = running;
    }

    /** What the button says instead of Run (a live step: Play, then Steer), or null for Run. */
    setActionLabel(label) {
        this.actionLabel = label;
        if (!this.runBtn.disabled) this.runBtn.textContent = label || 'Run';
    }

    focus() { this.input.focus(); }
}

module.exports = { PromptDock };
