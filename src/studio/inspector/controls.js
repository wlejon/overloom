// Overloom Studio — Inspector controls: one builder per parameter type.
// `ctx` supplies what a control needs from the app:
//   edit(node, key, value, { live, coalesce })  write a value (with undo), live = instant preview
//   installedModels(modality) -> [{ id, name, nodeId, nodeLabel }]
//   addModel({ modality, want, onAdded(id) })   open the Add a model dialog (want: the id asked for)
//   describeControls(modelId) -> Promise<{ pack, variant }>  the model's control pack (model_controls.js)
//   rerender()                                  draw the inspector again
//   foldState                                   Map of which control folds are open
//   upstreamLabel(node, port) -> string|null     what is wired into a port, named (null: nothing)
//   wiredFrom(node, port) -> string|null         the step and output wired into a port ("Script · Lines")
//   liveOptions(node, key) -> [string]|null      a select's options now (the apps playing sound, the cameras)
//   nodeOutput(node, port) -> Promise<value|null> the value wired into a port (runs the step making it)
//   journey(node, key) -> JourneyRunner          the pad's journey runner (live/journey.js), one per pad
//   action(node, key)                            an action setting's button was pressed (Render)
//   onStage(node, key) / toggleOnStage(node, key) a widget shown large on the Stage, or not
// `opts.large` asks for the Stage's large form of a widget (a published view).

'use strict';

const path = require('path');
const { escapeHtml } = require('../ui_util.js');
const { modelControlsControl } = require('./model_controls.js');
const { PadWidget } = require('../widgets/pad_widget.js');
const { formatClock } = require('../live/journey.js');
const { MapWidget } = require('../widgets/map_widget.js');
const { TableWidget } = require('../widgets/table_widget.js');
const { TimelineWidget } = require('../widgets/timeline_widget.js');
const { sourcesOf } = require('../../models/blueprints/video_edit.js');

function labelRow(label, extra = '') {
    return `<div class="control-label"><span>${escapeHtml(label)}</span>${extra}</div>`;
}

function hintHtml(hint) {
    return hint ? `<div class="control-hint">${escapeHtml(hint)}</div>` : '';
}

function resolutionLabel(opt) {
    const m = /^(\d+)x(\d+)$/.exec(String(opt));
    if (!m) return String(opt);
    const w = Number(m[1]);
    const h = Number(m[2]);
    const shape = w === h ? 'square' : (w > h ? 'wide' : 'tall');
    return `${w} × ${h} · ${shape}`;
}

function formatNum(v, step) {
    const n = Number(v);
    if (!Number.isFinite(n)) return String(v);
    const frac = String(step).split('.')[1];
    const decimals = step && step < 1 ? Math.min(3, frac ? frac.length : 2) : 0;
    return n.toFixed(decimals);
}

const WIDGETS = new Set(['pad', 'map', 'table', 'timeline', 'action', 'status']);

function buildControl(node, pDesc, opts, ctx) {
    const el = buildControlBody(node, pDesc, opts, ctx);
    // A widget can be put on the Stage, large, under what the Stage shows.
    if (WIDGETS.has(pDesc.type) && !opts.large && ctx.toggleOnStage) {
        const on = ctx.onStage(node, pDesc.key);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `btn btn-sm control-stage-toggle${on ? ' on' : ''}`;
        b.textContent = on ? 'On the Stage ✓' : 'Put on the Stage';
        b.addEventListener('click', () => ctx.toggleOnStage(node, pDesc.key));
        const row = el.querySelector('.control-label');
        if (row) row.appendChild(b); else el.insertBefore(b, el.firstChild);
    }
    return el;
}

function buildControlBody(node, pDesc, opts, ctx) {
    const label = opts.label || pDesc.label;
    const hint = opts.hint || pDesc.hint || '';
    const val = node.params[pDesc.key] !== undefined ? node.params[pDesc.key] : pDesc.default;
    const wrap = document.createElement('div');
    wrap.className = 'control-group';
    wrap.dataset.param = `${node.id}.${pDesc.key}`;

    // A setting named like an input is that input's value while nothing is wired there.
    const from = ctx.wiredFrom && pDesc.type !== 'model' ? ctx.wiredFrom(node, pDesc.key) : null;
    if (from) {
        wrap.innerHTML = `${labelRow(label)}<div class="control-from">From ${escapeHtml(from)}</div>`;
        return wrap;
    }
    if (opts.role === 'source') return sourceControl(wrap, node, pDesc, label, hint, val, ctx);
    if (pDesc.type === 'model') return modelControl(wrap, node, pDesc, label, hint, val, ctx);
    if (pDesc.type === 'controls') return modelControlsControl(wrap, node, opts.label ? Object.assign({}, pDesc, { label }) : pDesc, ctx);
    if (pDesc.type === 'pad') return padControl(wrap, node, pDesc, label, hint, val, ctx, opts);
    if (pDesc.type === 'map') return mapControl(wrap, node, pDesc, label, hint, val, ctx, opts);
    if (pDesc.type === 'table') {
        wrap.innerHTML = `${labelRow(label)}<div class="table-host"></div>${hintHtml(hint)}`;
        new TableWidget(wrap.querySelector('.table-host'), {
            columns: pDesc.columns,
            rows: val,
            onChange: (rows, { coalesce }) => ctx.edit(node, pDesc.key, rows, { coalesce }),
        });
        return wrap;
    }
    if (pDesc.type === 'timeline') return timelineControl(wrap, node, pDesc, label, hint, val, ctx, opts);
    if (pDesc.key === 'seed') return seedControl(wrap, node, pDesc, label, hint, val, ctx);

    const isNumeric = pDesc.type === 'range' ||
        (pDesc.type === 'number' && Number.isFinite(pDesc.min) && Number.isFinite(pDesc.max) && pDesc.max - pDesc.min <= 1000);
    if (isNumeric) return sliderControl(wrap, node, pDesc, label, hint, val, ctx);

    if (pDesc.type === 'select') return selectControl(wrap, node, pDesc, label, hint, val, ctx);

    // A button: something the step does when asked (render the edit), not a value.
    // Its words can be another setting's (a Button's name).
    if (pDesc.type === 'action') {
        const words = (pDesc.labelFrom && String(node.params[pDesc.labelFrom] || '').trim()) || label;
        const key = pDesc.labelFrom && String(node.params.key || '').trim();
        wrap.innerHTML = `<button class="control-action${opts.large ? ' large' : ''}" type="button">${escapeHtml(words)}${key ? `<kbd>${escapeHtml(key.toUpperCase())}</kbd>` : ''}</button>${opts.large ? '' : hintHtml(hint)}`;
        wrap.querySelector('button').addEventListener('click', () => ctx.action && ctx.action(node, pDesc.key));
        return wrap;
    }

    // What a streaming step is doing (the songs on air and coming), kept current while it
    // streams: wrap.follow(handle) is called each tick with the step's running handle.
    if (pDesc.type === 'status') return statusControl(wrap, label, opts);

    if (pDesc.type === 'boolean') {
        wrap.innerHTML = `<label class="check-row"><input type="checkbox" ${val ? 'checked' : ''} /><span>${escapeHtml(label)}</span></label>${hintHtml(hint)}`;
        const cb = wrap.querySelector('input');
        cb.addEventListener('change', () => ctx.edit(node, pDesc.key, cb.checked, { live: true }));
        return wrap;
    }

    if (pDesc.type === 'textarea') {
        wrap.innerHTML = `${labelRow(label)}<textarea rows="3"></textarea>${hintHtml(hint)}`;
        const ta = wrap.querySelector('textarea');
        ta.value = String(val || '');
        ta.addEventListener('input', () => ctx.edit(node, pDesc.key, ta.value, { coalesce: true }));
        return wrap;
    }

    if (pDesc.type === 'number') {
        wrap.innerHTML = `${labelRow(label)}<input type="number" step="${pDesc.step ?? 1}" />${hintHtml(hint)}`;
        const inp = wrap.querySelector('input');
        inp.value = String(val);
        inp.addEventListener('change', () => ctx.edit(node, pDesc.key, parseFloat(inp.value), {}));
        return wrap;
    }

    wrap.innerHTML = `${labelRow(label)}<input type="text" />${hintHtml(hint)}`;
    const inp = wrap.querySelector('input');
    inp.value = String(val || '');
    inp.addEventListener('input', () => ctx.edit(node, pDesc.key, inp.value, { coalesce: true }));
    return wrap;
}

// A puck on a square (vector.pad): its corners are named by what is wired to them.
// opts.large: the Stage's published view of it.
function padControl(wrap, node, pDesc, label, hint, val, ctx, opts = {}) {
    wrap.innerHTML = `${opts.large ? '' : labelRow(label)}<div class="pad-host"></div>${opts.large ? '' : hintHtml(hint)}`;
    // A corner is named by its first phrase ("lo-fi hip hop", not the whole style).
    const corners = (pDesc.corners || ['a', 'b', 'c', 'd']).map((port) => {
        const name = ctx.upstreamLabel ? ctx.upstreamLabel(node, port) : port;
        return name ? name.split(',')[0].trim() : null;
    });
    const runner = ctx.journey ? ctx.journey(node, pDesc.key) : null;
    const pad = new PadWidget(wrap.querySelector('.pad-host'), {
        value: val,
        corners,
        large: Boolean(opts.large),
        onChange: (v) => ctx.edit(node, pDesc.key, v, { coalesce: true }),
        onJourney: runner ? (path) => {
            const cur = node.params[pDesc.key] || {};
            const prev = cur.journey || {};
            runner.reset();
            ctx.edit(node, pDesc.key, Object.assign({}, cur, { journey: { path, minutes: prev.minutes || 3, loop: Boolean(prev.loop) } }), {});
            pad.setValue(node.params[pDesc.key]);
            bar.refresh();
        } : null,
        progress: runner ? () => runner.f : null,
    });
    const bar = runner ? journeyBar(wrap, node, pDesc, ctx, pad, runner) : null;
    if (runner) {
        const off = runner.listen(() => {
            if (!wrap.isConnected) { off(); return; }
            pad.setValue(node.params[pDesc.key]);
            bar.refresh();
        });
    }
    return wrap;
}

// Under a pad: draw a journey, travel it over some minutes, loop it, clear it.
function journeyBar(wrap, node, pDesc, ctx, pad, runner) {
    const el = document.createElement('div');
    el.className = 'journey-bar';
    el.innerHTML = `
        <button class="btn btn-sm" data-draw title="Draw a path for the puck to travel (or Shift-drag on the pad)">Draw journey</button>
        <button class="btn btn-sm btn-primary" data-go>Travel</button>
        <select data-min title="How long the journey takes">${[1, 2, 3, 5, 10, 20, 30].map((m) => `<option value="${m}">${m} min</option>`).join('')}</select>
        <label class="journey-loop"><input type="checkbox" data-loop> Loop</label>
        <button class="btn btn-sm btn-ghost" data-clear title="Remove the journey">Clear</button>
        <span class="journey-left"></span>`;
    wrap.appendChild(el);
    const q = (s) => el.querySelector(s);
    const journey = () => (node.params[pDesc.key] || {}).journey || null;
    const setJourney = (patch) => {
        const cur = node.params[pDesc.key] || {};
        ctx.edit(node, pDesc.key, Object.assign({}, cur, { journey: Object.assign({}, cur.journey, patch) }), {});
        pad.setValue(node.params[pDesc.key]);
    };
    q('[data-draw]').addEventListener('click', () => pad.setDrawing(!pad.drawing));
    pad.opts.onDrawing = (on) => q('[data-draw]').classList.toggle('active', on);
    q('[data-go]').addEventListener('click', () => { if (runner.playing) runner.stop(); else runner.start(); refresh(); });
    q('[data-min]').addEventListener('change', (e) => setJourney({ minutes: Number(e.target.value) }));
    q('[data-loop]').addEventListener('change', (e) => setJourney({ loop: e.target.checked }));
    q('[data-clear]').addEventListener('click', () => {
        runner.reset();
        const cur = Object.assign({}, node.params[pDesc.key] || {});
        delete cur.journey;
        ctx.edit(node, pDesc.key, cur, {});
        pad.setValue(cur);
        refresh();
    });
    function refresh() {
        const j = journey();
        for (const s of ['[data-go]', '[data-min]', '[data-loop]', '[data-clear]']) q(s).disabled = !j;
        q('[data-go]').textContent = runner.playing ? 'Stop journey' : runner.f > 0 && runner.f < 1 ? 'Resume' : 'Travel';
        if (j) { q('[data-min]').value = String(j.minutes || 3); q('[data-loop]').checked = Boolean(j.loop); }
        q('.journey-left').textContent = j ? (runner.playing || runner.f > 0 ? `${formatClock(runner.remaining())} left` : formatClock((j.minutes || 3) * 60)) : 'Shift-drag on the pad to draw one';
    }
    refresh();
    return { refresh };
}

// Spots on a map (vector.map) of the landmarks wired into pDesc.input, which it
// asks for by running the step that makes them.
function mapControl(wrap, node, pDesc, label, hint, val, ctx, opts = {}) {
    wrap.innerHTML = `${opts.large ? '' : labelRow(label)}<div class="map-host"></div>${opts.large ? '' : hintHtml(hint || 'Drag a spot · click to add one · double-click to remove')}`;
    const map = new MapWidget(wrap.querySelector('.map-host'), {
        value: val,
        max: pDesc.max || 4,
        large: Boolean(opts.large),
        onChange: (v) => ctx.edit(node, pDesc.key, v, { coalesce: true }),
    });
    if (!ctx.nodeOutput) {
        map.setStatus('No landmarks');
    } else {
        ctx.nodeOutput(node, pDesc.input).then((value) => {
            const p = value && value.payload;
            if (p && Array.isArray(p.xy)) map.setLandmarks({ names: p.names, xy: p.xy });
            else map.setStatus('Wire landmarks (a Style Atlas) into the map');
        }, (e) => map.setStatus(`The landmarks failed: ${e.message || e}`));
    }
    return wrap;
}

// A step's status while it streams: lines (each with what it is: on air, ready, being
// made) and a note (starting, a problem). Shows how to start it until it does.
function statusControl(wrap, label, opts = {}) {
    wrap.classList.add('status-control');
    wrap.innerHTML = `${opts.large ? '' : labelRow(label)}<div class="status-lines"><div class="status-note">Plays when the flow streams (Run).</div></div>`;
    const host = wrap.querySelector('.status-lines');
    let shown = '';
    wrap.follow = (handle) => {
        const s = handle && typeof handle.status === 'function' ? handle.status() : null;
        if (!s) return;
        const html = (s.lines || []).map((l) => `<div class="status-line ${escapeHtml(l.kind || '')}"><span class="status-what">${escapeHtml(l.what || '')}</span><span class="status-text">${escapeHtml(l.text)}</span></div>`).join('') +
            (s.note ? `<div class="status-note">${escapeHtml(s.note)}</div>` : '');
        if (html !== shown) { shown = html; host.innerHTML = html; }
    };
    return wrap;
}

// A Timeline step's edit: tracks of what is wired into pDesc.input, laid out as it plays.
function timelineControl(wrap, node, pDesc, label, hint, val, ctx, opts = {}) {
    wrap.innerHTML = `${opts.large ? '' : labelRow(label)}<div class="timeline-host"></div>`;
    const tl = new TimelineWidget(wrap.querySelector('.timeline-host'), {
        value: val,
        large: Boolean(opts.large),
        onChange: (v) => ctx.edit(node, pDesc.key, v, { coalesce: true }),
        onSeek: (t) => ctx.seek && ctx.seek(t),
    });
    wrap.timeline = tl;
    if (!ctx.nodeOutput) tl.setStatus('Nothing wired in');
    else {
        ctx.nodeOutput(node, pDesc.input).then((list) => tl.setSources(sourcesOf(list)),
            (e) => tl.setStatus(`What is wired in failed: ${e.message || e}`));
    }
    return wrap;
}

function sliderControl(wrap, node, pDesc, label, hint, val, ctx) {
    const step = pDesc.step ?? 1;
    wrap.innerHTML = `
        ${labelRow(label)}
        <div class="slider-row">
            <input type="range" min="${pDesc.min}" max="${pDesc.max}" step="${step}" />
            <input type="number" min="${pDesc.min}" max="${pDesc.max}" step="${step}" />
        </div>
        ${hintHtml(hint)}
    `;
    const range = wrap.querySelector('input[type="range"]');
    const num = wrap.querySelector('input[type="number"]');
    range.value = String(val);
    num.value = formatNum(val, step);
    const live = pDesc.type === 'range';
    range.addEventListener('input', () => {
        const v = parseFloat(range.value);
        num.value = formatNum(v, step);
        ctx.edit(node, pDesc.key, v, { live, coalesce: true });
    });
    num.addEventListener('change', () => {
        let v = parseFloat(num.value);
        if (!Number.isFinite(v)) v = pDesc.default;
        v = Math.max(pDesc.min, Math.min(pDesc.max, v));
        range.value = String(v);
        num.value = formatNum(v, step);
        ctx.edit(node, pDesc.key, v, { live });
    });
    return wrap;
}

function selectControl(wrap, node, pDesc, label, hint, val, ctx) {
    // A list that changes with the machine (the apps playing sound, the cameras) is asked
    // for when drawn; the value set keeps its place even when it is not in the list now.
    let options = pDesc.options || [];
    if (pDesc.liveOptions && ctx.liveOptions) {
        try { options = ctx.liveOptions(node, pDesc.key) || options; } catch (_) {}
        if (val !== undefined && !options.map(String).includes(String(val))) options = options.concat([val]);
    }
    // Plain words read as words (steady -> Steady); ids such as dpmpp_2m stay as they are.
    const word = (s) => (/^[a-z][a-z -]*$/.test(s) ? s.charAt(0).toUpperCase() + s.slice(1) : s);
    const nameOf = (o) => (pDesc.optionLabels && pDesc.optionLabels[o]) || (pDesc.key === 'resolution' ? resolutionLabel(o) : word(String(o)));
    const shortEnough = options.length <= 4 && options.every((o) => nameOf(o).length <= 16);
    if (shortEnough) {
        wrap.innerHTML = `${labelRow(label)}<div class="seg"></div>${hintHtml(hint)}`;
        const seg = wrap.querySelector('.seg');
        for (const o of options) {
            const b = document.createElement('button');
            b.className = 'seg-btn' + (String(o) === String(val) ? ' active' : '');
            b.textContent = nameOf(o);
            b.addEventListener('click', () => {
                seg.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
                ctx.edit(node, pDesc.key, o, { live: true });
            });
            seg.appendChild(b);
        }
        return wrap;
    }
    const optsHtml = options.map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(nameOf(o))}</option>`).join('');
    wrap.innerHTML = `${labelRow(label)}<select>${optsHtml}</select>${hintHtml(hint)}`;
    const sel = wrap.querySelector('select');
    sel.value = String(val);
    sel.addEventListener('change', () => ctx.edit(node, pDesc.key, sel.value, { live: true }));
    return wrap;
}

function seedControl(wrap, node, pDesc, label, hint, val, ctx) {
    wrap.innerHTML = `
        ${labelRow(label)}
        <div class="control-row">
            <input type="number" min="0" step="1" />
            <button class="btn" title="Pick a new random seed">Shuffle</button>
        </div>
        ${hintHtml(hint || 'The same seed and settings give the same result. Change it for a different take.')}
    `;
    const inp = wrap.querySelector('input');
    inp.value = String(val);
    inp.addEventListener('change', () => ctx.edit(node, pDesc.key, Math.max(0, Math.round(parseFloat(inp.value) || 0)), {}));
    wrap.querySelector('button').addEventListener('click', () => {
        const s = Math.floor(Math.random() * 999999);
        inp.value = String(s);
        ctx.edit(node, pDesc.key, s, {});
    });
    return wrap;
}

function modelControl(wrap, node, pDesc, label, hint, val, ctx) {
    // familyFilter narrows by family (speech recognition is 'asr', whose modality is data).
    const installed = ctx.installedModels(pDesc.modalityFilter || null)
        .filter((m) => !pDesc.familyFilter || m.family === pDesc.familyFilter);
    // One entry per model id; list every machine that has it.
    const byId = new Map();
    for (const m of installed) {
        if (!byId.has(m.id)) byId.set(m.id, { id: m.id, name: m.name || m.id, where: [] });
        byId.get(m.id).where.push(m.nodeLabel);
    }
    const models = Array.from(byId.values());
    wrap.innerHTML = `${labelRow(label)}<div class="model-list"></div>${hintHtml(hint)}`;
    const list = wrap.querySelector('.model-list');
    if (!byId.has(val)) {
        const miss = document.createElement('div');
        miss.className = 'model-option missing active';
        miss.innerHTML = `<span class="model-option-name">${escapeHtml(val || 'None')}</span><span class="model-option-where">not on a connected machine</span>`;
        list.appendChild(miss);
    }
    if (models.length > 6) {
        const sel = document.createElement('select');
        sel.innerHTML = models.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} · ${escapeHtml(m.where.join(', '))}</option>`).join('');
        sel.value = String(val);
        sel.addEventListener('change', () => ctx.edit(node, pDesc.key, sel.value, {}));
        list.appendChild(sel);
        return wrap;
    }
    for (const m of models) {
        const opt = document.createElement('div');
        opt.className = 'model-option' + (m.id === val ? ' active' : '');
        opt.innerHTML = `<span class="model-option-name">${escapeHtml(m.name)}</span><span class="model-option-where">${escapeHtml(m.where.join(', '))}</span>`;
        opt.addEventListener('click', () => {
            list.querySelectorAll('.model-option').forEach((x) => x.classList.toggle('active', x === opt));
            ctx.edit(node, pDesc.key, m.id, {});
        });
        list.appendChild(opt);
    }
    if (models.length === 0) {
        const none = document.createElement('div');
        none.className = 'control-hint';
        none.textContent = 'No model of this kind on any connected machine yet.';
        list.appendChild(none);
    }
    if (ctx.addModel) {
        const add = document.createElement('button');
        add.className = 'btn model-add';
        add.textContent = 'Add a model…';
        add.title = 'A Hugging Face repo, a huggingface.co link, or a folder on disk';
        add.addEventListener('click', () => ctx.addModel({
            modality: pDesc.modalityFilter || null,
            want: val,
            onAdded: (id) => ctx.edit(node, pDesc.key, id, {}),
        }));
        list.appendChild(add);
    }
    return wrap;
}

function sourceControl(wrap, node, pDesc, label, hint, val, ctx) {
    const name = val ? path.basename(String(val)) : 'No photo chosen';
    wrap.innerHTML = `
        ${labelRow(label)}
        <div class="control-row">
            <input type="text" readonly />
            <button class="btn">Choose…</button>
        </div>
        ${hintHtml(hint || 'Or drop an image file anywhere on the window.')}
    `;
    const inp = wrap.querySelector('input');
    inp.value = name;
    inp.title = String(val || '');
    wrap.querySelector('button').addEventListener('click', () => {
        if (typeof showOpenFileDialog !== 'function') return;
        const files = showOpenFileDialog('Images|png;jpg;jpeg;webp;bmp');
        if (files && files.length) {
            inp.value = path.basename(files[0]);
            inp.title = files[0];
            ctx.edit(node, pDesc.key, files[0], {});
        }
    });
    return wrap;
}

module.exports = { buildControl, resolutionLabel };
