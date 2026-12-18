// Overloom canvas — one node, drawn with everything about it on it: its inputs (each one
// unwired is set right there: words in a box, a number on a slider, a choice), where a
// wired input comes from, its outputs with what they hold now, and how far along it is.
// A control surface (a pad, a button, a timeline) is the node's own face.
//
// `ctx` supplies: blueprint(id), wiredInto(node, port) -> 'Step · Output' | null,
// edit(node, key, value, { coalesce }), output(nodeId) -> { port: value } | null,
// status(nodeId) -> { state, done, total, label, ms, error } | null, action(node, key),
// keep(node, port, value), folds (Set of 'nodeId/group' open), refold(nodeId),
// widget(node, param, host) -> builds a surface's control (pad, map, timeline, table).

'use strict';

const { getModalityInfo } = require('../../ir/types.js');
const { valueView } = require('./value_view.js');

const WIDGETS = new Set(['pad', 'map', 'table', 'timeline', 'action', 'status']);

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

function fmtNum(v, step) {
    const s = Number(step) || 0.01;
    const d = s >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(s)));
    return Number(v).toFixed(d);
}

/** The editor for setting `p` of `node`, set in place. */
function editor(node, p, ctx) {
    const val = node.params[p.key] !== undefined ? node.params[p.key] : p.default;
    const set = (v, coalesce = true) => ctx.edit(node, p.key, v, { coalesce });
    if (p.type === 'textarea' || p.type === 'text') {
        const t = el(p.type === 'textarea' ? 'textarea' : 'input', 'ed ed-text');
        if (p.type === 'text') t.type = 'text';
        t.value = val == null ? '' : String(val);
        t.placeholder = p.doc || '';
        if (p.type === 'textarea') t.rows = Math.min(5, Math.max(2, Math.ceil(t.value.length / 34)));
        t.addEventListener('input', () => set(t.value));
        t.addEventListener('mousedown', (e) => e.stopPropagation());
        t.addEventListener('keydown', (e) => e.stopPropagation());
        return t;
    }
    if (p.type === 'range' || p.type === 'number') {
        const wrap = el('div', 'ed ed-num');
        const r = el('input');
        r.type = 'range';
        r.min = p.min ?? 0; r.max = p.max ?? 1; r.step = p.step ?? 0.01;
        r.value = val;
        const box = el('input', 'ed-num-box');
        box.type = 'number';
        box.step = p.step ?? 0.01;
        box.value = fmtNum(val, p.step);
        r.addEventListener('input', () => { box.value = fmtNum(r.value, p.step); set(Number(r.value)); });
        box.addEventListener('change', () => { r.value = box.value; set(Number(box.value), false); });
        for (const x of [r, box]) { x.addEventListener('mousedown', (e) => e.stopPropagation()); x.addEventListener('keydown', (e) => e.stopPropagation()); }
        // A wide range (a seed) is a box alone.
        if ((p.max ?? 1) - (p.min ?? 0) > 100000) r.remove();
        wrap.append(r, box);
        return wrap;
    }
    if (p.type === 'select') {
        const s = el('select', 'ed ed-select');
        for (const o of p.options || []) {
            const opt = el('option', '', String(o));
            opt.value = String(o);
            s.appendChild(opt);
        }
        s.value = String(val);
        s.addEventListener('change', () => set(s.value, false));
        s.addEventListener('mousedown', (e) => e.stopPropagation());
        return s;
    }
    if (p.type === 'toggle' || p.type === 'boolean') {
        const c = el('input', 'ed ed-toggle');
        c.type = 'checkbox';
        c.checked = Boolean(val);
        c.addEventListener('change', () => set(c.checked, false));
        c.addEventListener('mousedown', (e) => e.stopPropagation());
        return c;
    }
    return el('span', 'ed-none', '');
}

function dot(dir, modality) {
    const d = el('span', `pdot ${dir}`);
    d.style.background = getModalityInfo(modality).color;
    return d;
}

function inputRow(node, port, param, ctx) {
    const row = el('div', 'cin');
    row.dataset.port = port ? port.name : '';
    row.dataset.nodeId = node.id;
    if (port) row.appendChild(dot('in', port.modality));
    else row.appendChild(el('span', 'pdot none'));
    const label = el('span', 'cin-label', (port && port.label) || (param && param.label) || '');
    if ((port && port.doc) || (param && param.doc)) label.title = (port && port.doc) || param.doc;
    row.appendChild(label);
    const from = port ? ctx.wiredInto(node, port.name) : null;
    // A setting another input stands in for, while that one is wired (style words, a blend).
    const bp = ctx.blueprint(node.blueprint);
    const by = param && param.replacedBy && ctx.wiredInto(node, param.replacedBy)
        ? ((bp && (bp.inputs || []).find((p) => p.name === param.replacedBy)) || {}).label || param.replacedBy : null;
    if (from) {
        row.appendChild(el('span', 'cin-from', `← ${from}`));
        row.classList.add('wired');
    } else if (by) {
        row.appendChild(el('span', 'cin-from', `from ${by}`));
        row.classList.add('replaced');
    } else if (param) {
        row.appendChild(editor(node, param, ctx));
        if (param.type === 'textarea') row.classList.add('tall');
    }
    return row;
}

/** Builds the element for `node`. */
function nodeView(node, ctx) {
    const bp = ctx.blueprint(node.blueprint) || { title: node.blueprint, inputs: [], outputs: [], params: [] };
    const st = ctx.status(node.id);
    const root = el('div', 'cnode');
    root.dataset.nodeId = node.id;
    if (st && st.state) root.classList.add(st.state);
    if (bp.model) root.classList.add('is-model');
    if (bp.kind === 'stream') root.classList.add('is-stream');
    // A timeline needs the room to be edited on its node.
    if ((bp.params || []).some((p) => p.type === 'timeline')) root.classList.add('wide');

    const head = el('div', 'cnode-head');
    if (bp.model) {
        head.append(el('span', 'cnode-model', bp.model.name), el('span', 'cnode-step', bp.title.split(' · ').slice(1).join(' · ')));
    } else {
        head.append(el('span', 'cnode-step', node.title || bp.title));
    }
    const stText = !st ? '' : st.state === 'running' ? (st.label || 'running') : st.state === 'error' ? 'failed' :
        st.state === 'cached' ? 'kept' : st.ms ? (st.ms >= 1000 ? `${(st.ms / 1000).toFixed(1)} s` : `${st.ms} ms`) : '';
    head.appendChild(el('span', 'cnode-status', stText));
    root.appendChild(head);
    if (st && st.state === 'running' && st.total) {
        const bar = el('div', 'cnode-progress');
        const fill = el('div');
        fill.style.width = `${Math.round(100 * Math.min(1, (st.done || 0) / st.total))}%`;
        bar.appendChild(fill);
        root.appendChild(bar);
    }

    const params = bp.params || [];
    const paramOf = new Map(params.map((p) => [p.key, p]));
    const wired = new Set((bp.inputs || []).filter((p) => ctx.wiredInto(node, p.name)).map((p) => p.name));
    const shown = (p) => !p.after || wired.has(p.after);

    const body = el('div', 'cnode-ins');
    const folds = new Map(); // group -> [rows]
    const place = (row, p) => {
        const group = p && (p.group || (p.more ? 'more' : ''));
        if (!group) { body.appendChild(row); return; }
        if (!folds.has(group)) folds.set(group, []);
        folds.get(group).push(row);
    };
    // Inputs first (with their in-place setting), then settings no input stands for.
    for (const port of bp.inputs || []) {
        const param = paramOf.get(port.name) || null;
        if (param && !shown(param)) continue;
        place(inputRow(node, port, param, ctx), param);
    }
    for (const p of params) {
        if ((bp.inputs || []).some((port) => port.name === p.key) || !shown(p)) continue;
        if (WIDGETS.has(p.type)) {
            const host = el('div', 'cnode-widget');
            ctx.widget(node, p, host);
            place(host, p);
            continue;
        }
        if (p.type === 'controls' || p.type === 'model') continue;
        place(inputRow(node, null, p, ctx), p);
    }
    for (const [group, rows] of folds) {
        const open = ctx.folds.has(`${node.id}/${group}`);
        const h = el('div', `cnode-fold${open ? ' open' : ''}`, `${open ? '▾' : '▸'} ${group === 'more' ? 'more' : group} · ${rows.length}`);
        h.addEventListener('mousedown', (e) => e.stopPropagation());
        h.addEventListener('click', () => {
            const k = `${node.id}/${group}`;
            if (ctx.folds.has(k)) ctx.folds.delete(k); else ctx.folds.add(k);
            ctx.refold(node.id);
        });
        body.appendChild(h);
        if (open) for (const r of rows) body.appendChild(r);
    }
    if (body.childNodes.length) root.appendChild(body);

    const outs = el('div', 'cnode-outs');
    const values = ctx.output(node.id) || {};
    for (const port of bp.outputs || []) {
        const row = el('div', 'cout');
        row.dataset.port = port.name;
        row.dataset.nodeId = node.id;
        const v = values[port.name];
        const label = el('span', 'cout-label', port.label || port.name);
        row.append(label, dot('out', port.modality));
        outs.appendChild(row);
        // Words typed on a part with no inputs are already on it, in its box.
        const typed = v && (v.modality === 'text' || (v.modality === 'list' && v.payload && v.payload.of === 'text'));
        const echo = typed && !(bp.inputs || []).length;
        if (v && !echo) {
            // A step that ran once per item of a list (and has a seed) retakes each item alone.
            const perItem = v.modality === 'list' && ctx.ranPerItem && ctx.ranPerItem(node) && (bp.params || []).some((p) => p.key === 'seed');
            const view = valueView(v, perItem ? { retake: (key) => ctx.retake(node, key), takeOf: (key) => ctx.takeOf(node, key) } : {});
            view.classList.add('cout-value');
            view.dataset.port = port.name;
            if (!v.payload || !v.payload.live) {
                const keep = el('button', 'cout-keep', 'Keep');
                keep.title = 'Keep this as a take';
                keep.addEventListener('mousedown', (e) => e.stopPropagation());
                keep.addEventListener('click', (e) => { e.stopPropagation(); ctx.keep(node, port.name, v); });
                view.appendChild(keep);
            }
            outs.appendChild(view);
        }
    }
    if (outs.childNodes.length) root.appendChild(outs);
    if (st && st.state === 'error' && st.error) root.appendChild(el('div', 'cnode-error', st.error));
    return root;
}

module.exports = { nodeView, editor };
