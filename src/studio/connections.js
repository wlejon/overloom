// Overloom Studio — saved GPU servers: remembered across launches, connected at boot,
// and reconnected with backoff when a connection drops (a server restart, a network blip).
// Servers are keyed by URL; the server's nodeId changes every time it restarts.

'use strict';

const STORE_KEY = 'overloom.servers';
const PREFER_KEY = 'overloom.preferRemote';
const RETRY_MS = [1500, 3000, 6000, 12000, 30000];

function readJson(key, fallback) {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
        return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
        return fallback;
    }
}

function writeJson(key, value) {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
}

class ConnectionManager {
    constructor(hub) {
        this.hub = hub;
        this.servers = readJson(STORE_KEY, []).filter((s) => s && typeof s.url === 'string');
        this.state = new Map(); // url -> { status, error, nodeId, attempt, timer }
        this.listeners = new Set();
        this.hub.preferRemoteForModels = readJson(PREFER_KEY, true) !== false;

        this.hub.onEvent((evt) => {
            if (evt.type !== 'peer:disconnected' || !evt.url) return;
            const st = this.state.get(evt.url);
            if (!st || st.status === 'disconnected') return;
            st.nodeId = null;
            this._scheduleRetry(evt.url, 'Connection lost');
        });
    }

    onChange(fn) {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
    }

    _changed() {
        for (const fn of this.listeners) {
            try { fn(); } catch (_) {}
        }
    }

    _save() {
        writeJson(STORE_KEY, this.servers.map((s) => ({ url: s.url, token: s.token || '', auto: s.auto !== false })));
    }

    get preferRemote() { return this.hub.preferRemoteForModels; }

    setPreferRemote(on) {
        this.hub.preferRemoteForModels = Boolean(on);
        writeJson(PREFER_KEY, Boolean(on));
        this._changed();
    }

    list() {
        return this.servers.map((s) => {
            const st = this.state.get(s.url) || { status: 'idle' };
            const node = st.nodeId ? this.hub.router.listNodes().find((n) => n.id === st.nodeId) : null;
            return {
                url: s.url,
                token: s.token || '',
                auto: s.auto !== false,
                status: st.status,
                error: st.error || null,
                nodeId: st.nodeId || null,
                node,
                retryInMs: st.retryAt ? Math.max(0, st.retryAt - Date.now()) : 0,
            };
        });
    }

    /** Every saved server marked for auto-connect, in parallel. */
    connectSaved() {
        return Promise.all(this.servers.filter((s) => s.auto !== false).map((s) => this.connect(s.url, s.token, { save: false })));
    }

    async connect(url, token = '', { save = true } = {}) {
        url = String(url || '').trim();
        if (!url) return false;
        if (save) {
            const existing = this.servers.find((s) => s.url === url);
            if (existing) {
                existing.token = token;
                existing.auto = true;
            } else {
                this.servers.push({ url, token, auto: true });
            }
            this._save();
        }
        const st = this._stateFor(url);
        if (st.status === 'connected') return true;
        if (st.timer) { clearTimeout(st.timer); st.timer = null; }
        st.status = st.attempt > 0 ? 'reconnecting' : 'connecting';
        st.error = null;
        st.retryAt = 0;
        this._changed();
        const ticket = (st.ticket || 0) + 1;
        st.ticket = ticket;
        // A disconnect, forget or newer connect while this one was opening supersedes it.
        const superseded = () => this.state.get(url) !== st || st.ticket !== ticket || st.status === 'disconnected';
        try {
            const auth = await this.hub.connectRemote(url, token);
            if (superseded()) {
                this.hub.disconnectRemote(auth.nodeId);
                return false;
            }
            st.status = 'connected';
            st.nodeId = auth.nodeId;
            st.attempt = 0;
            st.error = null;
            this._changed();
            return true;
        } catch (err) {
            if (!superseded()) this._scheduleRetry(url, err && err.message ? err.message : String(err));
            return false;
        }
    }

    disconnect(url) {
        const st = this._stateFor(url);
        if (st.timer) { clearTimeout(st.timer); st.timer = null; }
        const nodeId = st.nodeId;
        st.ticket = (st.ticket || 0) + 1;
        st.status = 'disconnected';
        st.nodeId = null;
        st.attempt = 0;
        st.retryAt = 0;
        const saved = this.servers.find((s) => s.url === url);
        if (saved) { saved.auto = false; this._save(); }
        if (nodeId) this.hub.disconnectRemote(nodeId);
        this._changed();
    }

    forget(url) {
        this.disconnect(url);
        this.servers = this.servers.filter((s) => s.url !== url);
        this.state.delete(url);
        this._save();
        this._changed();
    }

    /** Overall status for the top bar: the best connection wins. */
    summary() {
        const rows = this.list();
        const connected = rows.filter((r) => r.status === 'connected');
        if (connected.length > 0) return { status: 'connected', rows, connected };
        if (rows.some((r) => r.status === 'connecting' || r.status === 'reconnecting')) return { status: 'connecting', rows, connected };
        if (rows.some((r) => r.status === 'failed')) return { status: 'failed', rows, connected };
        return { status: 'none', rows, connected };
    }

    _stateFor(url) {
        let st = this.state.get(url);
        if (!st) {
            st = { status: 'idle', error: null, nodeId: null, attempt: 0, timer: null, retryAt: 0 };
            this.state.set(url, st);
        }
        return st;
    }

    _scheduleRetry(url, message) {
        const st = this._stateFor(url);
        const saved = this.servers.find((s) => s.url === url);
        st.error = message;
        if (!saved || saved.auto === false) {
            st.status = 'failed';
            this._changed();
            return;
        }
        const delay = RETRY_MS[Math.min(st.attempt, RETRY_MS.length - 1)];
        st.attempt += 1;
        st.status = 'failed';
        st.retryAt = Date.now() + delay;
        if (st.timer) clearTimeout(st.timer);
        st.timer = setTimeout(() => {
            st.timer = null;
            this.connect(url, saved.token, { save: false });
        }, delay);
        this._changed();
    }
}

module.exports = { ConnectionManager };
