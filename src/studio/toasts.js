// Overloom Studio — short notices at the bottom of the window, optionally with one action
// ("Show in folder", "Undo"). Errors stay longer; at most three show at once.

'use strict';

const MAX_TOASTS = 3;

class Toasts {
    constructor(rootEl) {
        this.root = rootEl;
        this.root.className = 'toast-stack';
        this.last = '';
    }

    /** `opts`: { kind: 'ok' | 'bad', action: { label, run }, ms }. */
    show(message, opts = {}) {
        this.last = String(message);
        const el = document.createElement('div');
        el.className = `toast ${opts.kind || ''}` + (opts.action ? '' : ' plain');
        const text = document.createElement('span');
        text.className = 'toast-text';
        text.textContent = message;
        el.appendChild(text);
        if (opts.action) {
            const b = document.createElement('button');
            b.className = 'btn btn-sm';
            b.textContent = opts.action.label;
            b.addEventListener('click', () => {
                try { opts.action.run(); } catch (_) {}
                el.remove();
            });
            el.appendChild(b);
        }
        this.root.appendChild(el);
        while (this.root.children.length > MAX_TOASTS) this.root.firstChild.remove();
        const ms = opts.ms || (opts.kind === 'bad' ? 7000 : (opts.action ? 6000 : 3200));
        setTimeout(() => el.remove(), ms);
        return el;
    }

    clear() {
        this.root.innerHTML = '';
    }
}

module.exports = { Toasts };
