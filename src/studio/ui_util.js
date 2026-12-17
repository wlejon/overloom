// Overloom Studio — small shared helpers for the windowed UI.

'use strict';

function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** "850 ms", "4.2 s", "1 min 05 s". */
function formatDuration(ms) {
    const v = Math.max(0, Number(ms) || 0);
    if (v < 1000) return `${Math.round(v)} ms`;
    if (v < 60000) return `${(v / 1000).toFixed(1)} s`;
    const m = Math.floor(v / 60000);
    const s = Math.floor((v % 60000) / 1000);
    return `${m} min ${String(s).padStart(2, '0')} s`;
}

/** "0:07" style clock for elapsed time and audio positions. */
function formatClock(sec) {
    const v = Math.max(0, Number(sec) || 0);
    const m = Math.floor(v / 60);
    const s = Math.floor(v % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
}

function isMac() {
    return typeof process !== 'undefined' && process.platform === 'darwin';
}

/** "Ctrl+K" or "⌘K" for the host platform. */
function modKey(key) {
    return isMac() ? `⌘${key}` : `Ctrl+${key}`;
}

/** Creates an element from an HTML string (first element child). */
function html(str) {
    const t = document.createElement('div');
    t.innerHTML = str.trim();
    return t.firstElementChild;
}

/** 1st, 2nd, 3rd, 11th, 22nd. */
function ordinal(n) {
    const teen = n % 100 >= 11 && n % 100 <= 13;
    const suffix = teen ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
    return `${n}${suffix}`;
}

module.exports = {
    ordinal,
    escapeHtml,
    formatDuration,
    formatClock,
    modKey,
    html,
};
