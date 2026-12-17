// Overloom Studio — Command Palette (Ctrl+K).
// Instant keyboard navigation across lenses, templates, instruments, sweeps, and project actions.

'use strict';

class CommandPalette {
    constructor(backdropEl) {
        this.backdrop = backdropEl;
        this.commands = [];
        this.filtered = [];
        this.selectedIdx = 0;

        this.backdrop.innerHTML = `
            <div class="modal-card cmd-palette">
                <input type="text" class="cmd-input" id="cmd-input" placeholder="Type a command, template, or instrument..." />
                <div class="cmd-list" id="cmd-list"></div>
            </div>
        `;

        this.input = this.backdrop.querySelector('#cmd-input');
        this.listEl = this.backdrop.querySelector('#cmd-list');

        this.backdrop.addEventListener('click', (e) => {
            if (e.target === this.backdrop) this.close();
        });
        this.input.addEventListener('input', () => this._filter());
        this.input.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { this.close(); return; }
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                this.selectedIdx = Math.min(this.filtered.length - 1, this.selectedIdx + 1);
                this._renderList();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                this.selectedIdx = Math.max(0, this.selectedIdx - 1);
                this._renderList();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                const item = this.filtered[this.selectedIdx];
                if (item) {
                    this.close();
                    item.run();
                }
            }
        });
    }

    open(commands) {
        this.commands = Array.isArray(commands) ? commands : [];
        this.input.value = '';
        this.selectedIdx = 0;
        this._filter();
        this.backdrop.classList.add('open');
        setTimeout(() => this.input.focus(), 10);
    }

    close() {
        this.backdrop.classList.remove('open');
    }

    isOpen() {
        return this.backdrop.classList.contains('open');
    }

    _filter() {
        const q = this.input.value.trim().toLowerCase();
        this.filtered = q
            ? this.commands.filter((c) => `${c.title} ${c.group || ''} ${c.shortcut || ''}`.toLowerCase().includes(q))
            : this.commands.slice(0, 18);
        this.selectedIdx = 0;
        this._renderList();
    }

    _renderList() {
        this.listEl.innerHTML = '';
        if (this.filtered.length === 0) {
            this.listEl.innerHTML = '<div class="cmd-empty">No matching commands</div>';
            return;
        }
        this.filtered.forEach((cmd, idx) => {
            const row = document.createElement('div');
            row.className = 'cmd-item' + (idx === this.selectedIdx ? ' active' : '');
            row.innerHTML = `
                <div>
                    <span class="cmd-group">${escapeHtml(cmd.group || 'Action')}</span>
                    <span class="cmd-title">${escapeHtml(cmd.title)}</span>
                </div>
                <span class="cmd-key">${escapeHtml(cmd.shortcut || '')}</span>
            `;
            row.addEventListener('click', () => {
                this.close();
                cmd.run();
            });
            this.listEl.appendChild(row);
        });
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

module.exports = { CommandPalette };
