// Overloom canvas — adding a part: type to find it. The models on the machines come
// first, each with its own steps; then the parts every flow shares, by what they are
// (sources, surfaces, flow, effects, outputs). Enter adds the first match.

'use strict';

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

class AddMenu {
    constructor(host, onPick) {
        this.host = host;
        this.onPick = onPick;
        this.root = el('div', 'add-menu');
        this.root.innerHTML = '<input class="add-search" placeholder="Add a part: type a model or what it does"><div class="add-list"></div>';
        this.search = this.root.querySelector('.add-search');
        this.list = this.root.querySelector('.add-list');
        this.root.style.display = 'none';
        host.appendChild(this.root);
        this.search.addEventListener('input', () => this._fill());
        this.search.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Escape') this.close();
            if (e.key === 'Enter') { const first = this.list.querySelector('.add-item'); if (first) first.click(); }
        });
        this.root.addEventListener('mousedown', (e) => e.stopPropagation());
    }

    get open() { return this.root.style.display !== 'none'; }

    show(blueprints, at, screen) {
        this.blueprints = blueprints;
        this.at = at;
        this.root.style.display = '';
        const r = this.host.getBoundingClientRect();
        this.root.style.left = `${Math.max(8, Math.min(r.width - 380, (screen ? screen.x - r.left : r.width / 2 - 180)))}px`;
        this.root.style.top = `${Math.max(8, Math.min(r.height - 420, (screen ? screen.y - r.top : 80)))}px`;
        this.search.value = '';
        this._fill();
        this.search.focus();
    }

    close() { this.root.style.display = 'none'; }

    _fill() {
        const q = this.search.value.trim().toLowerCase();
        const match = (bp) => !q || `${bp.title} ${bp.description || ''} ${bp.category || ''} ${bp.model ? bp.model.name : ''}`.toLowerCase().includes(q);
        this.list.innerHTML = '';
        const models = new Map(); // model name -> [bp]
        const parts = new Map();  // category -> [bp]
        for (const bp of this.blueprints) {
            if (!match(bp)) continue;
            if (bp.model) {
                if (!models.has(bp.model.name)) models.set(bp.model.name, []);
                models.get(bp.model.name).push(bp);
            } else {
                const c = bp.category || 'Parts';
                if (!parts.has(c)) parts.set(c, []);
                parts.get(c).push(bp);
            }
        }
        const item = (bp, text) => {
            const it = el('div', 'add-item');
            it.append(el('span', 'add-name', text), el('span', 'add-doc', bp.description || ''));
            it.addEventListener('click', () => { this.close(); this.onPick(bp.id, this.at); });
            return it;
        };
        if (models.size) {
            this.list.appendChild(el('div', 'add-head', 'Models on your machines'));
            for (const [name, bps] of models) {
                const row = el('div', 'add-model');
                row.appendChild(el('span', 'add-model-name', name));
                for (const bp of bps) {
                    const b = el('button', 'add-step', bp.title.split(' · ').slice(1).join(' · '));
                    b.title = bp.description || '';
                    b.addEventListener('click', () => { this.close(); this.onPick(bp.id, this.at); });
                    row.appendChild(b);
                }
                this.list.appendChild(row);
            }
        }
        for (const [cat, bps] of parts) {
            this.list.appendChild(el('div', 'add-head', cat));
            for (const bp of bps) this.list.appendChild(item(bp, bp.title));
        }
        if (!this.list.childNodes.length) this.list.appendChild(el('div', 'add-empty', 'Nothing by that name.'));
    }
}

module.exports = { AddMenu };
