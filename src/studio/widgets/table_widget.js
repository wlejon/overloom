// Overloom Studio — a table of rows (a `table` param: a script's speaker and line per row).
// Each row keeps an id from when it was added, so what a step made for a row (a spoken
// line, its retakes) stays with that row while others are edited, added or removed.
// Enter in the last cell adds a row below; a row's × removes it.

'use strict';

const { escapeHtml } = require('../ui_util.js');

let rowSeq = 0;
function newRowId() {
    rowSeq++;
    return `r${Date.now().toString(36)}${rowSeq.toString(36)}`;
}

class TableWidget {
    /**
     * opts: { columns: [{ key, label, width? }], rows, onChange(rows, { coalesce }) }
     */
    constructor(host, opts) {
        this.host = host;
        this.columns = opts.columns || [{ key: 'text', label: 'Text' }];
        this.onChange = opts.onChange || (() => {});
        this.rows = (Array.isArray(opts.rows) ? opts.rows : []).map((r) => Object.assign({}, r, { id: r.id || newRowId() }));
        this.el = document.createElement('div');
        this.el.className = 'table-widget';
        host.appendChild(this.el);
        this.render();
    }

    _cols() {
        return this.columns.map((c) => (c.width ? `${Math.round(c.width * 100)}%` : '1fr')).join(' ') + ' 22px';
    }

    render() {
        const grid = `grid-template-columns: ${this._cols()}`;
        const head = this.columns.map((c) => `<span>${escapeHtml(c.label || c.key)}</span>`).join('');
        const rows = this.rows.map((r, i) => `
            <div class="table-row" data-row="${escapeHtml(r.id)}" style="${grid}">
                ${this.columns.map((c) => `<input type="text" data-col="${escapeHtml(c.key)}" value="${escapeHtml(String(r[c.key] ?? ''))}" aria-label="${escapeHtml(`${c.label || c.key} ${i + 1}`)}" />`).join('')}
                <button class="table-del" title="Remove this row" aria-label="Remove row ${i + 1}">×</button>
            </div>`).join('');
        this.el.innerHTML = `
            <div class="table-head" style="${grid}">${head}<span></span></div>
            ${rows}
            <button class="btn btn-sm table-add">+ Row</button>`;
        this.el.querySelectorAll('.table-row').forEach((rowEl) => {
            const id = rowEl.dataset.row;
            rowEl.querySelectorAll('input').forEach((inp) => {
                inp.addEventListener('input', () => {
                    const row = this.rows.find((r) => r.id === id);
                    if (!row) return;
                    row[inp.dataset.col] = inp.value;
                    this._emit(true);
                });
                inp.addEventListener('keydown', (ev) => {
                    if (ev.key !== 'Enter') return;
                    ev.preventDefault();
                    this.addRow(this.rows.findIndex((r) => r.id === id) + 1, { focusCol: this.columns[0].key, from: id });
                });
            });
            rowEl.querySelector('.table-del').addEventListener('click', () => this.removeRow(id));
        });
        this.el.querySelector('.table-add').addEventListener('click', () => this.addRow(this.rows.length, { focusCol: this.columns[0].key }));
    }

    /** A new empty row at `index`; returns its id. */
    addRow(index, { focusCol = null, values = null } = {}) {
        const row = { id: newRowId() };
        for (const c of this.columns) row[c.key] = values && values[c.key] !== undefined ? String(values[c.key]) : '';
        this.rows.splice(Math.max(0, Math.min(this.rows.length, index)), 0, row);
        this.render();
        this._emit(false);
        if (focusCol) {
            const inp = this.el.querySelector(`.table-row[data-row="${row.id}"] input[data-col="${focusCol}"]`);
            if (inp && inp.focus) inp.focus();
        }
        return row.id;
    }

    removeRow(id) {
        this.rows = this.rows.filter((r) => r.id !== id);
        this.render();
        this._emit(false);
    }

    _emit(coalesce) {
        this.onChange(this.rows.map((r) => Object.assign({}, r)), { coalesce });
    }
}

module.exports = { TableWidget, newRowId };
