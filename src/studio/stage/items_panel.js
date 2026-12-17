// Overloom Studio — the items of a list a step made once per item (a script's spoken lines),
// one row each under the Stage's result: what the item is (the texts it was made from: its
// speaker and line), ▶ to hear it alone, Retake to make that item again, and ‹ › to step
// back and forth through its takes. Only the item retaken runs again.
//   host: { onRetake(nodeId, key), onStepTake(nodeId, key, dir) }

'use strict';

const { StudioAudioPlayer } = require('../audio_player.js');
const { escapeHtml } = require('../ui_util.js');

class ItemsPanel {
    constructor(rootEl, host) {
        this.root = rootEl;
        this.host = host;
        this.player = new StudioAudioPlayer();
        this.items = null;
        this.playingKey = null;
        this.el = document.createElement('div');
        this.el.className = 'items-panel';
        this.root.appendChild(this.el);
        this.hide();
    }

    hide() {
        this.player.stop();
        this.playingKey = null;
        this.items = null;
        this.el.style.display = 'none';
        this.el.innerHTML = '';
    }

    /**
     * items: { nodeId, title, retake: bool, rows: [{ key, texts: [string], audio, take, takes, busy }] }
     */
    show(items) {
        this.items = items;
        if (!items || !items.rows.length) { this.hide(); return; }
        this.el.style.display = '';
        const rows = items.rows.map((r, i) => {
            const [tag, ...rest] = r.texts.length > 1 ? r.texts : [null, ...r.texts];
            const takes = r.takes > 1 ? `<button class="item-step" data-dir="-1" title="The take before" ${r.take <= 0 ? 'disabled' : ''}>‹</button><span class="item-take">${r.take + 1}/${r.takes}</span><button class="item-step" data-dir="1" title="The take after" ${r.take >= r.takes - 1 ? 'disabled' : ''}>›</button>` : '';
            return `
            <div class="item-row${r.busy ? ' busy' : ''}" data-key="${escapeHtml(r.key)}">
                <button class="item-play" title="Hear this one" aria-label="Play item ${i + 1}" ${r.audio ? '' : 'disabled'}>▶</button>
                ${tag ? `<span class="item-tag">${escapeHtml(tag)}</span>` : ''}
                <span class="item-text">${escapeHtml(rest.join(' · ') || `Item ${i + 1}`)}</span>
                <span class="item-takes">${takes}</span>
                ${items.retake ? `<button class="btn btn-sm item-retake" title="Make this one again; the others stay">${r.busy ? 'Retaking…' : 'Retake'}</button>` : ''}
            </div>`;
        }).join('');
        this.el.innerHTML = `<div class="items-head">${escapeHtml(items.title)} · ${items.rows.length}</div>${rows}`;
        this.el.querySelectorAll('.item-row').forEach((rowEl) => {
            const key = rowEl.dataset.key;
            const row = items.rows.find((r) => r.key === key);
            rowEl.querySelector('.item-play').addEventListener('click', () => this.play(key));
            const rt = rowEl.querySelector('.item-retake');
            if (rt) rt.addEventListener('click', () => this.host.onRetake(items.nodeId, key));
            rowEl.querySelectorAll('.item-step').forEach((b) => b.addEventListener('click', () => this.host.onStepTake(items.nodeId, key, Number(b.dataset.dir))));
            if (key === this.playingKey && row) rowEl.classList.add('playing');
        });
    }

    play(key) {
        const row = this.items && this.items.rows.find((r) => r.key === key);
        if (!row || !row.audio) return;
        this.player.stop();
        this.playingKey = key;
        this._mark();
        this.player.play(row.audio.samples, row.audio.sampleRate, () => { this.playingKey = null; this._mark(); });
    }

    _mark() {
        this.el.querySelectorAll('.item-row').forEach((el) => el.classList.toggle('playing', el.dataset.key === this.playingKey));
    }
}

module.exports = { ItemsPanel };
