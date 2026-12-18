// Overloom canvas — a control surface as its node's face: a pad, a timeline, a
// table of rows, a button, a status that follows its step. Built from the widgets.

'use strict';

const { PadWidget } = require('../widgets/pad_widget.js');
const { TableWidget } = require('../widgets/table_widget.js');
const { TimelineWidget } = require('../widgets/timeline_widget.js');

/**
 * Builds setting `p` of `node` into `host`. `app` gives edit(node, key, value, opts),
 * action(node, key), wiredInto(node, port), nodeOutput(node, port) -> Promise<value>.
 */
function buildSurface(node, p, host, app) {
    const val = node.params[p.key] !== undefined ? node.params[p.key] : p.default;
    const edit = (v) => app.edit(node, p.key, v, { coalesce: true });
    host.classList.add(`surface-${p.type}`);
    if (p.type === 'pad') {
        const corners = (p.corners || ['a', 'b', 'c', 'd']).map((port) => {
            const name = app.wiredInto(node, port);
            return name ? name.split(' · ')[0] : null;
        });
        const pad = new PadWidget(host, { value: val, corners, onChange: edit });
        // Each corner named by what is in it (a style's words, a voice's name) once known.
        (p.corners || ['a', 'b', 'c', 'd']).forEach((port, i) => {
            if (!corners[i] || !app.nodeOutput) return;
            app.nodeOutput(node, port).then((v) => {
                const words = v && v.payload && v.payload.label;
                if (!words) return;
                pad.opts.corners[i] = String(words).split(',')[0].trim().slice(0, 28);
                pad.draw();
            }, () => {});
        });
    } else if (p.type === 'table') {
        const t = new TableWidget(host, { columns: p.columns, rows: val, onChange: edit });
        if (t.el && !t.el.parentNode) host.appendChild(t.el);
    } else if (p.type === 'timeline') {
        const tl = new TimelineWidget(host, { value: val, onChange: edit, onSeek: (s) => app.seek && app.seek(s) });
        host.timeline = tl;
        if (p.input) {
            const { sourcesOf } = require('../../models/blueprints/video_edit.js');
            app.nodeOutput(node, p.input).then((list) => tl.setSources(sourcesOf(list)), (e) => tl.setStatus(String(e.message || e)));
        }
    } else if (p.type === 'action') {
        const b = document.createElement('button');
        b.className = 'surface-button';
        const words = p.labelFrom ? String(node.params[p.labelFrom] || '') : '';
        b.textContent = words || p.label || 'Press';
        const key = node.params.key ? String(node.params.key) : '';
        if (key) {
            const k = document.createElement('kbd');
            k.textContent = key.toUpperCase();
            b.appendChild(k);
        }
        b.addEventListener('mousedown', (e) => e.stopPropagation());
        b.addEventListener('click', (e) => { e.stopPropagation(); app.action(node, p.key); });
        host.appendChild(b);
    } else if (p.type === 'status') {
        host.classList.add('status-lines');
        host.follow = (handle) => {
            const s = handle && typeof handle.status === 'function' ? handle.status() : null;
            const lines = (s && s.lines) || [];
            const sig = JSON.stringify(s);
            if (sig === host.__sig) return;
            host.__sig = sig;
            host.innerHTML = '';
            for (const l of lines) {
                const row = document.createElement('div');
                row.className = `status-line ${l.state || ''}`;
                row.textContent = `${l.what || ''}${l.note ? ` · ${l.note}` : ''}`;
                host.appendChild(row);
            }
            if (s && s.note) { const n = document.createElement('div'); n.className = 'status-note'; n.textContent = s.note; host.appendChild(n); }
        };
    }
    for (const e of ['mousedown', 'wheel']) host.addEventListener(e, (ev) => ev.stopPropagation());
    return host;
}

module.exports = { buildSurface };
