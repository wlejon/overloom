// Overloom Studio — a model's controls: what its control pack (packs/) lets a
// person turn beyond the prompt, drawn from the pack's description as the
// machine that has the model answers it (describeControls). The values live in
// one param, an object of { controlKey: value }; a control at its neutral value
// is left out, so an empty object is the model as published.
//
//   dial            a slider (double-click returns it to neutral)
//   directions      one slider per direction, grouped by category; a
//                   browsable bank (the unnamed atoms) adds them one at a time
//   map             a point among named anchors (the voice map), or for a
//                   derived map (the accent) a language and an amount
//   phrase          a word and its strength (Krea 2's expression)
//   reference       how much of the connected reference rides along
//   clone           a note: connect a voice clip

'use strict';

const { escapeHtml } = require('../ui_util.js');

const COST_NOTE = {
    render: '',
    render2x: 'Costs a second pass.',
    scrub: 'Cheap to change.',
    stream: 'Heard in the next take.',
};

function fmt(v, step) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '';
    const s = String(step || 0.01);
    const d = s.includes('.') ? Math.min(3, s.split('.')[1].length) : 0;
    return n.toFixed(d);
}

class ModelControlsView {
    constructor(wrap, node, pDesc, ctx) {
        this.wrap = wrap;
        this.node = node;
        this.pDesc = pDesc;
        this.ctx = ctx;
        this.open = ctx.foldState || new Map();
    }

    values() {
        const v = this.node.params[this.pDesc.key];
        return v && typeof v === 'object' ? v : {};
    }

    set(key, value, neutral) {
        const next = Object.assign({}, this.values());
        const isNeutral = value === undefined || value === null ||
            (typeof value === 'number' && neutral !== undefined && Math.abs(value - neutral) < 1e-9);
        if (isNeutral) delete next[key];
        else next[key] = value;
        this.ctx.edit(this.node, this.pDesc.key, next, { coalesce: true });
        this._count();
    }

    _count() {
        const n = Object.keys(this.values()).length;
        const el = this.wrap.querySelector('.mc-count');
        if (el) el.textContent = n ? `${n} set` : '';
        const reset = this.wrap.querySelector('.mc-reset');
        if (reset) reset.disabled = n === 0;
    }

    render(model) {
        this.wrap.classList.add('model-controls');
        this.wrap.innerHTML = `
            <div class="control-label"><span>${escapeHtml(this.pDesc.label || 'Model controls')}</span>
                <span class="mc-head-right"><span class="mc-count"></span><button class="btn btn-sm mc-reset" title="Put every control back">Reset</button></span></div>
            <div class="mc-body"><div class="control-hint">Reading this model's controls…</div></div>`;
        this.body = this.wrap.querySelector('.mc-body');
        this.wrap.querySelector('.mc-reset').addEventListener('click', () => {
            this.ctx.edit(this.node, this.pDesc.key, {}, {});
            this.ctx.rerender();
        });
        this._count();
        if (!model) {
            this.body.innerHTML = '<div class="control-hint">Pick a model first.</div>';
            return;
        }
        // Already read: filled now, so a re-render does not flash "Reading…".
        const known = this.ctx.peekControls ? this.ctx.peekControls(model) : undefined;
        if (known) {
            this._fill(known);
            return;
        }
        this.ctx.describeControls(model).then((res) => this._fill(res), (e) => {
            this.body.innerHTML = `<div class="control-hint">Its controls could not be read: ${escapeHtml(e.message || String(e))}</div>`;
        });
    }

    _fill(res) {
        this.body.innerHTML = '';
        if (!res || !res.pack) {
            const why = res && res.error ? `Its controls could not be fetched: ${res.error}`
                : res && res.code === 'not-installed' ? 'The model is not on a connected machine.'
                : 'This model has no controls beyond its settings.';
            this.body.innerHTML = `<div class="control-hint">${escapeHtml(why)}</div>`;
            return;
        }
        // A param can ask for some of the pack only (a voice node wants the voice, not the accent).
        const only = Array.isArray(this.pDesc.only) ? new Set(this.pDesc.only) : null;
        const controls = only ? res.pack.controls.filter((c) => only.has(c.key)) : res.pack.controls;
        const dials = new Map();
        for (const c of controls) {
            if (c.kind === 'dial') {
                const g = c.group || 'Dials';
                if (!dials.has(g)) dials.set(g, []);
                dials.get(g).push(c);
            }
        }
        for (const [g, list] of dials) this.body.appendChild(this._fold(g, list.map((c) => this._dial(c)), true));
        for (const c of controls) {
            let el = null;
            if (c.kind === 'directions') el = this._directions(c);
            else if (c.kind === 'map') el = c.derived ? this._derivedMap(c) : this._map(c);
            else if (c.kind === 'phrase') el = this._fold(c.label, [this._phrase(c)]);
            else if (c.kind === 'reference' && c.modality === 'image') el = this._fold(c.label, [this._reference(c)]);
            else if (c.kind === 'reference') el = this._fold(c.label, [this._note(c.doc || 'Connect a clip to the step\'s input to use it.')]);
            if (el) this.body.appendChild(el);
        }
    }

    _fold(title, children, defaultOpen = false) {
        const key = `${this.node.id}:${title}`;
        const isOpen = this.open.has(key) ? this.open.get(key) : defaultOpen;
        const fold = document.createElement('div');
        fold.className = 'mc-fold' + (isOpen ? '' : ' closed');
        fold.innerHTML = `<div class="mc-fold-head"><span>${escapeHtml(title)}</span><span>${isOpen ? '▾' : '▸'}</span></div><div class="mc-fold-body"></div>`;
        const body = fold.querySelector('.mc-fold-body');
        for (const c of children) if (c) body.appendChild(c);
        fold.querySelector('.mc-fold-head').addEventListener('click', () => {
            const now = fold.classList.toggle('closed');
            this.open.set(key, !now);
            fold.querySelector('.mc-fold-head span:last-child').textContent = now ? '▸' : '▾';
        });
        return fold;
    }

    _note(text) {
        const d = document.createElement('div');
        d.className = 'control-hint';
        d.textContent = text;
        return d;
    }

    _slider(key, label, spec, opts = {}) {
        const neutral = spec.neutral ?? 0;
        const cur = opts.value !== undefined ? opts.value : this.values()[key];
        const val = cur !== undefined ? Number(cur) : neutral;
        const row = document.createElement('div');
        row.className = 'mc-slider' + (val !== neutral ? ' set' : '');
        const tip = [opts.doc, COST_NOTE[spec.cost] || ''].filter(Boolean).join(' ');
        row.innerHTML = `
            <div class="mc-slider-label"><span class="mc-name"></span><span class="mc-val"></span></div>
            <input type="range" min="${spec.min}" max="${spec.max}" step="${spec.step ?? 0.01}" />`;
        row.querySelector('.mc-name').textContent = label;
        if (tip) row.title = tip;
        if (opts.badge) {
            const b = document.createElement('span');
            b.className = `mc-badge ${opts.badge}`;
            b.textContent = opts.badge;
            row.querySelector('.mc-slider-label').insertBefore(b, row.querySelector('.mc-val'));
        }
        const range = row.querySelector('input');
        const out = row.querySelector('.mc-val');
        range.value = String(val);
        out.textContent = fmt(val, spec.step);
        const write = (v) => {
            out.textContent = fmt(v, spec.step);
            row.classList.toggle('set', Math.abs(v - neutral) > 1e-9);
            if (opts.onChange) opts.onChange(v);
            else this.set(key, v, neutral);
        };
        range.addEventListener('input', () => write(parseFloat(range.value)));
        range.addEventListener('dblclick', () => { range.value = String(neutral); write(neutral); });
        return row;
    }

    _dial(c) {
        return this._slider(c.key, c.label, c, { doc: c.doc });
    }

    _directions(c) {
        if (c.browse) return this._browse(c);
        const groups = new Map();
        for (const it of c.items) {
            const g = it.group || c.label || 'Directions';
            if (!groups.has(g)) groups.set(g, []);
            groups.get(g).push(it);
        }
        const folds = [];
        for (const [g, items] of groups) {
            folds.push(this._fold(g, items.map((it) => this._slider(it.key, it.label, c, {
                doc: it.note || c.doc, badge: it.verdict && it.verdict !== 'keep' ? it.verdict : '',
            }))));
        }
        if (folds.length === 1) return folds[0];
        const wrap = document.createElement('div');
        wrap.className = 'mc-group';
        for (const f of folds) wrap.appendChild(f);
        return wrap;
    }

    // A large unnamed bank: pick a direction to add a slider for it.
    _browse(c) {
        const list = document.createElement('div');
        list.className = 'mc-browse';
        const shown = () => c.items.filter((it) => this.values()[it.key] !== undefined);
        const draw = (extra) => {
            list.innerHTML = '';
            const items = shown();
            if (extra && !items.includes(extra)) items.push(extra);
            for (const it of items) {
                list.appendChild(this._slider(it.key, it.name, c, {
                    doc: it.note || '', badge: it.verdict && it.verdict !== 'keep' ? it.verdict : '',
                }));
            }
        };
        const sel = document.createElement('select');
        const kept = c.items.filter((it) => it.verdict === 'keep');
        const rest = c.items.filter((it) => it.verdict !== 'keep');
        sel.innerHTML = '<option value="">Add a discovered direction…</option>' +
            kept.concat(rest).map((it) => `<option value="${escapeHtml(it.key)}">${escapeHtml(it.name)}${it.verdict ? ` · ${escapeHtml(it.verdict)}` : ''}</option>`).join('');
        sel.addEventListener('change', () => {
            const it = c.items.find((x) => x.key === sel.value);
            sel.value = '';
            if (it) draw(it);
        });
        draw(null);
        const note = this._note(`${c.items.length} directions nobody has named. Ones marked hijack redraw the scene instead of restyling it.`);
        return this._fold(c.label || 'Discovered', [note, sel, list]);
    }

    // A point among named anchors (the voice map): the first two axes on a pad;
    // clicking an anchor takes all of its coordinates.
    _map(c) {
        const W = 248, H = 150, PAD = 12;
        const pts = c.anchors.map((a) => [Number(a.coords[0]) || 0, Number(a.coords[1]) || 0]);
        let x0 = Math.min(...pts.map((p) => p[0]), -1) - 0.5, x1 = Math.max(...pts.map((p) => p[0]), 1) + 0.5;
        let y0 = Math.min(...pts.map((p) => p[1]), -1) - 0.5, y1 = Math.max(...pts.map((p) => p[1]), 1) + 0.5;
        const toPx = (p) => [PAD + (p[0] - x0) / (x1 - x0) * (W - 2 * PAD), H - PAD - (p[1] - y0) / (y1 - y0) * (H - 2 * PAD)];
        const fromPx = (px, py) => [x0 + (px - PAD) / (W - 2 * PAD) * (x1 - x0), y0 + (H - PAD - py) / (H - 2 * PAD) * (y1 - y0)];
        const cv = document.createElement('canvas');
        cv.width = W;
        cv.height = H;
        cv.className = 'mc-map';
        const g = cv.getContext('2d');
        const current = () => {
            const v = this.values()[c.key];
            return Array.isArray(v) ? v : null;
        };
        const draw = () => {
            g.clearRect(0, 0, W, H);
            g.fillStyle = '#171a22';
            g.fillRect(0, 0, W, H);
            g.font = '10px sans-serif';
            const boxes = [];
            c.anchors.forEach((a, i) => {
                const [px, py] = toPx(pts[i]);
                g.fillStyle = '#6c7589';
                g.beginPath();
                g.arc(px, py, 3, 0, Math.PI * 2);
                g.fill();
                // A name that would overlap one already drawn is left to its dot.
                const w = g.measureText(a.name).width;
                const box = [px + 5, py - 6, px + 5 + w, py + 4];
                if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return;
                boxes.push(box);
                g.fillStyle = '#a3abbe';
                g.fillText(a.name, px + 5, py + 3);
            });
            const cur = current();
            const [hx, hy] = toPx(cur ? [cur[0] || 0, cur[1] || 0] : [0, 0]);
            g.strokeStyle = cur ? '#f59e0b' : '#a3abbe';
            g.lineWidth = 2;
            g.beginPath();
            g.arc(hx, hy, 6, 0, Math.PI * 2);
            g.stroke();
        };
        let dragging = false;
        const place = (e) => {
            const r = cv.getBoundingClientRect();
            const px = (e.clientX - r.left) * (W / r.width), py = (e.clientY - r.top) * (H / r.height);
            const hit = c.anchors.findIndex((a, i) => {
                const [ax, ay] = toPx(pts[i]);
                return Math.hypot(ax - px, ay - py) < 8;
            });
            let next;
            if (hit >= 0) {
                next = c.anchors[hit].coords.map(Number);
            } else {
                const [x, y] = fromPx(px, py);
                next = (current() || new Array(c.k).fill(0)).slice();
                next[0] = Number(x.toFixed(3));
                next[1] = Number(y.toFixed(3));
            }
            this.set(c.key, next);
            draw();
        };
        cv.addEventListener('mousedown', (e) => { dragging = true; place(e); });
        cv.addEventListener('mousemove', (e) => { if (dragging) place(e); });
        cv.addEventListener('mouseup', () => { dragging = false; });
        cv.addEventListener('mouseleave', () => { dragging = false; });
        draw();
        const hint = this._note('Each dot is a real speaker. Click one to take that voice, or drag between them to blend.');
        return this._fold(c.label, [cv, hint], true);
    }

    // A map the model itself supplies (the accent): which language's accent, and how much.
    _derivedMap(c) {
        const cur = this.values()[c.key] || null;
        const wrap = document.createElement('div');
        wrap.className = 'control-group';
        const langs = c.languages || [c.home];
        const sel = document.createElement('select');
        sel.innerHTML = langs.map((l) => `<option value="${escapeHtml(l)}">${escapeHtml(l === c.home ? `${l} (none)` : l)}</option>`).join('');
        sel.value = cur ? cur.language : c.home;
        const amt = c.amount || { min: 0, max: 2, step: 0.05, neutral: 1 };
        const write = (language, amount) => {
            if (language === c.home && Math.abs(amount - 1) < 1e-9) this.set(c.key, undefined);
            else this.set(c.key, { language, amount });
        };
        let amount = cur ? Number(cur.amount) : 1;
        sel.addEventListener('change', () => write(sel.value, amount));
        wrap.appendChild(sel);
        wrap.appendChild(this._slider(`${c.key}.amount`, 'amount', amt, {
            value: amount, onChange: (v) => { amount = v; write(sel.value, v); },
        }));
        if (c.doc) wrap.appendChild(this._note(c.doc));
        return this._fold(c.label, [wrap]);
    }

    _phrase(c) {
        const cur = this.values()[c.key] || null;
        const wrap = document.createElement('div');
        wrap.className = 'control-group';
        const presets = c.presets || {};
        const sel = document.createElement('select');
        sel.innerHTML = Object.entries(presets).map(([name, word]) => `<option value="${escapeHtml(word)}">${escapeHtml(name)}</option>`).join('') +
            '<option value="">another word…</option>';
        const text = document.createElement('input');
        text.type = 'text';
        text.placeholder = 'a word for the subject';
        let word = cur ? cur.word : (Object.values(presets)[0] || '');
        let alpha = cur ? Number(cur.alpha) : 0;
        const known = Object.values(presets).includes(word);
        sel.value = known ? word : '';
        text.value = known ? '' : word;
        text.style.display = known ? 'none' : '';
        const write = () => {
            if (!word || !alpha) this.set(c.key, undefined);
            else this.set(c.key, { word, alpha });
        };
        sel.addEventListener('change', () => {
            text.style.display = sel.value ? 'none' : '';
            if (sel.value) word = sel.value;
            write();
        });
        text.addEventListener('input', () => { word = text.value.trim(); write(); });
        wrap.appendChild(sel);
        wrap.appendChild(text);
        wrap.appendChild(this._slider(`${c.key}.alpha`, 'strength', c, { value: alpha, onChange: (v) => { alpha = v; write(); } }));
        if (c.doc) wrap.appendChild(this._note(c.doc));
        return wrap;
    }

    _reference(c) {
        const wrap = document.createElement('div');
        wrap.className = 'control-group';
        wrap.appendChild(this._slider(c.key, 'share of the picture', c, { doc: c.doc }));
        wrap.appendChild(this._note('Connect an image to the step\'s reference input; 1.0 with an empty prompt renders the picture.'));
        return wrap;
    }
}

function modelControlsControl(wrap, node, pDesc, ctx) {
    const view = new ModelControlsView(wrap, node, pDesc, ctx);
    view.render(node.params[pDesc.modelParam || 'model']);
    return wrap;
}

module.exports = { modelControlsControl };
