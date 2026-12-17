// Overloom Studio — Takes filmstrip. Every run that records a Take keeps its output, so
// picking a Take shows it at once and puts its settings back, without running anything.

'use strict';

const { drawRgbaTo2DCanvas } = require('../gpu_viewport.js');
const { escapeHtml, formatDuration } = require('../ui_util.js');

class TakesStrip {
    constructor(rootEl, callbacks = {}) {
        this.root = rootEl;
        this.callbacks = callbacks;
    }

    /** `outputs`: Map<takeId, output> where output.thumb is { rgba, width, height } or null. */
    render(graph, outputs) {
        this.root.innerHTML = '<span class="takes-label">Takes</span>';
        if (graph.takes.length === 0) {
            const empty = document.createElement('span');
            empty.className = 'takes-empty';
            empty.textContent = 'Each run you make is kept here.';
            this.root.appendChild(empty);
            return;
        }
        for (let i = graph.takes.length - 1; i >= 0; i--) {
            const take = graph.takes[i];
            const out = outputs.get(take.id);
            const card = document.createElement('div');
            card.className = 'take-card' + (take.id === graph.activeTakeId ? ' active' : '');
            card.dataset.takeId = take.id;
            card.title = describeTake(take, out);
            if (out && out.thumb && out.thumb.rgba) {
                const c = document.createElement('canvas');
                c.className = 'take-thumb';
                drawRgbaTo2DCanvas(c, out.thumb.rgba, out.thumb.width, out.thumb.height);
                card.appendChild(c);
            } else {
                const g = document.createElement('div');
                if (out && out.kind === 'audio') {
                    g.className = 'take-glyph';
                    g.textContent = '♪';
                } else {
                    // Kept settings only (an opened project): picking it runs it again.
                    g.className = 'take-glyph take-glyph-rerun';
                    g.textContent = 'Pick to run again';
                }
                card.appendChild(g);
            }
            const ms = take.metrics && take.metrics.totalElapsedMs != null ? formatDuration(take.metrics.totalElapsedMs) : '';
            const meta = document.createElement('div');
            meta.className = 'take-meta';
            meta.innerHTML = `<span class="take-title">${escapeHtml(take.label)}</span><span class="take-sub">${escapeHtml(ms)}</span>`;
            card.appendChild(meta);
            const del = document.createElement('button');
            del.className = 'take-del';
            del.title = 'Remove this take';
            del.textContent = '✕';
            del.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.callbacks.onDelete) this.callbacks.onDelete(take.id);
            });
            card.appendChild(del);
            card.addEventListener('click', () => {
                if (this.callbacks.onSelect) this.callbacks.onSelect(take.id);
            });
            this.root.appendChild(card);
        }
    }
}

function describeTake(take, out) {
    const when = new Date(take.timestamp || Date.now());
    const hh = String(when.getHours()).padStart(2, '0');
    const mm = String(when.getMinutes()).padStart(2, '0');
    const parts = [`${take.label} · ${hh}:${mm}`];
    if (out && out.where) parts.push(`ran on ${out.where}`);
    if (!out) parts.push('output not kept (opened from a file); picking it runs it again');
    return parts.join('\n');
}

module.exports = { TakesStrip };
