// Overloom Studio — the workspaces a user starts from, and the launcher that picks one.
// Each workspace keeps its own session (graph, Takes and their outputs) while the app runs,
// so switching away and back loses nothing.

'use strict';

const { escapeHtml } = require('./ui_util.js');

const WORKSPACES = [
    {
        id: 'create-image',
        title: 'Create Image',
        icon: '▣',
        description: 'Describe a picture and generate it, then grade, mask and compare variations.',
        needs: [{ modality: 'image', label: 'an image model' }],
    },
    {
        id: 'edit-image',
        title: 'Edit Image',
        icon: '✎',
        description: 'Drop in a photo and say what to change: relight it, restyle it, swap the backdrop.',
        needs: [{ model: 'qwen-image-2.1', label: 'Qwen-Image 2.1' }],
    },
    {
        id: 'voice-speech',
        title: 'Voice & Speech',
        icon: '♪',
        description: 'Write a script, describe the voice, and get studio speech you can play and export.',
        needs: [{ modality: 'audio', label: 'a voice model' }],
    },
    {
        id: 'image-dials',
        title: 'Image Dials',
        icon: '◎',
        description: 'A picture measured as you turn a model\'s dials: make variations over any control and chart how stylized CLIP finds it, how sharp and how colourful.',
        needs: [{ modality: 'image', label: 'an image model with controls (Krea 2)' }],
    },
    {
        id: 'voice-blend',
        title: 'Voice Blend',
        icon: '⇄',
        description: 'Two voices and a blend between them, spoken and measured: make variations over the blend to chart how alike each is to A and to B.',
        needs: [{ model: '0.6B-Base', label: 'Qwen3-TTS 0.6B Base' }],
    },
    {
        id: 'voice-direction',
        title: 'Voice Direction',
        icon: '➚',
        description: 'Mint a change from two examples (calm to cheerful), carry it to another speaker, and chart how it sounds and whether the speaker stays as you turn it up.',
        needs: [{ model: '0.6B-Base', label: 'Qwen3-TTS 0.6B Base' }],
    },
    {
        id: 'endless-music',
        title: 'Endless Music',
        icon: '∞',
        description: 'Music that never ends and goes where you steer it: change the style or a knob while it plays.',
        needs: [{ modality: 'music', label: 'YuE2 (the music model and its VAE)' }],
    },
    {
        id: 'song-radio',
        title: 'Song Radio',
        icon: '♫',
        description: 'Whole songs one after another in a station\'s style, with a voice or your own words: skip, or ask for more like the one playing.',
        needs: [{ modality: 'music', label: 'YuE2 (the music model and its VAE)' }],
    },
    {
        id: 'music-pad',
        title: 'Music Pad',
        icon: '◩',
        description: 'Four styles on the corners of a pad: drag the puck between them while the music plays and it moves there.',
        needs: [{ modality: 'music', label: 'YuE2 (the music model and its VAE)' }],
    },
    {
        id: 'music-map',
        title: 'Music Map',
        icon: '⌖',
        description: 'Dozens of styles laid out by how the model hears them: put spots down among them and the music goes there.',
        needs: [{ modality: 'music', label: 'YuE2 (the music model and its VAE)' }],
    },
    {
        id: 'llm-directed',
        title: 'Directed Image',
        icon: '✦',
        description: 'Give a short idea; a language model writes the full art direction and the image follows.',
        needs: [{ modality: 'text', label: 'a language model' }, { modality: 'image', label: 'an image model' }],
    },
    {
        id: 'image-to-3d',
        title: 'Image to 3D',
        icon: '◆',
        description: 'Describe an object; it is pictured, cut out and rebuilt as a 3D model you can orbit and export.',
        needs: [{ modality: 'image', label: 'an image model' }, { modality: 'scene3d', label: 'TripoSplat' }],
    },
];

function getWorkspace(id) {
    return WORKSPACES.find((w) => w.id === id) || null;
}

/**
 * What a workspace still needs, given installed models: { ready, missing: [labels], where: [node labels] }.
 * `installed` is [{ id, modality, nodeLabel }].
 */
function workspaceReadiness(ws, installed) {
    const missing = [];
    const where = new Set();
    for (const need of ws.needs) {
        const hits = installed.filter((m) => (need.model ? m.id === need.model : m.modality === need.modality));
        if (hits.length === 0) missing.push(need.label);
        else for (const h of hits) where.add(h.nodeLabel);
    }
    return { ready: missing.length === 0, missing, where: Array.from(where) };
}

class WorkspaceLauncher {
    constructor(backdropEl, callbacks = {}) {
        this.backdrop = backdropEl;
        this.callbacks = callbacks;
        this.backdrop.innerHTML = `
            <div class="modal-card launcher">
                <div class="modal-head">
                    <span class="modal-title">What do you want to make?</span>
                    <button class="btn btn-sm btn-ghost" data-close>Close</button>
                </div>
                <div class="launcher-grid"></div>
            </div>
        `;
        this.grid = this.backdrop.querySelector('.launcher-grid');
        this.backdrop.addEventListener('click', (e) => { if (e.target === this.backdrop) this.close(); });
        this.backdrop.querySelector('[data-close]').addEventListener('click', () => this.close());
    }

    isOpen() { return this.backdrop.classList.contains('open'); }
    close() { this.backdrop.classList.remove('open'); }

    /** `ctx`: { currentId, installed, sessions: Map<id, { takes }> }. */
    open(ctx) {
        this.grid.innerHTML = '';
        for (const ws of WORKSPACES) {
            const r = workspaceReadiness(ws, ctx.installed || []);
            const sess = ctx.sessions && ctx.sessions.get(ws.id);
            const takeCount = sess ? sess.takeCount : 0;
            const card = document.createElement('div');
            card.className = 'launcher-card' + (ws.id === ctx.currentId ? ' current' : '') + (r.ready ? '' : ' unavailable');
            const status = r.ready
                ? `<span class="badge ok">Ready${r.where.length ? ` · ${escapeHtml(r.where.join(', '))}` : ''}</span>`
                : `<span class="badge warn" title="Needs ${escapeHtml(r.missing.join(' and '))}">Needs ${escapeHtml(r.missing.join(' and '))}</span>`;
            card.innerHTML = `
                <div class="launcher-icon">${ws.icon}</div>
                <div class="launcher-name">${escapeHtml(ws.title)}</div>
                <div class="launcher-desc">${escapeHtml(ws.description)}</div>
                <div class="launcher-foot">${status}<span class="launcher-session">${ws.id === ctx.currentId ? 'Open now' : (takeCount ? `${takeCount} take${takeCount === 1 ? '' : 's'}` : '')}</span></div>
            `;
            card.addEventListener('click', () => {
                this.close();
                if (this.callbacks.onPick) this.callbacks.onPick(ws.id);
            });
            this.grid.appendChild(card);
        }
        this.backdrop.classList.add('open');
    }
}

module.exports = { WORKSPACES, getWorkspace, workspaceReadiness, WorkspaceLauncher };
