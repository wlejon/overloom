// Overloom Fabric — Hardware Placement Router & Weight Residency Cache.
// Optimizes where each instrument executes (local GPU, multi-GPU device, or remote bro-server)
// and keeps hot weights resident without thrashing VRAM.

'use strict';

class WeightResidencyCache {
    constructor(opts = {}) {
        this.budgetBytes = opts.budgetBytes || 8 * 1024 * 1024 * 1024;
        this.entries = new Map(); // key -> { key, modelId, deviceIndex, bytes, pinned, lastUsedMs, value, dispose }
        this.totalBytes = 0;
        this.hits = 0;
        this.misses = 0;
        this.evictions = 0;
    }

    has(key) {
        return this.entries.has(key);
    }

    get(key) {
        const e = this.entries.get(key);
        if (!e) {
            this.misses++;
            return null;
        }
        this.hits++;
        e.lastUsedMs = Date.now();
        return e.value;
    }

    put(key, { modelId, deviceIndex = 0, bytes = 0, pinned = false, value, dispose = null }) {
        if (this.entries.has(key)) this.evict(key);
        this.ensureCapacity(bytes);
        const entry = {
            key,
            modelId: modelId || key,
            deviceIndex,
            bytes: Math.max(0, bytes),
            pinned: Boolean(pinned),
            lastUsedMs: Date.now(),
            value,
            dispose,
        };
        this.entries.set(key, entry);
        this.totalBytes += entry.bytes;
        return entry;
    }

    pin(key, pinned = true) {
        const e = this.entries.get(key);
        if (e) e.pinned = Boolean(pinned);
    }

    ensureCapacity(incomingBytes) {
        if (incomingBytes <= 0) return;
        while (this.totalBytes + incomingBytes > this.budgetBytes && this.entries.size > 0) {
            let victimKey = null;
            let oldest = Infinity;
            for (const [k, e] of this.entries.entries()) {
                if (e.pinned) continue;
                if (e.lastUsedMs < oldest) {
                    oldest = e.lastUsedMs;
                    victimKey = k;
                }
            }
            if (!victimKey) break;
            this.evict(victimKey);
        }
    }

    evict(key) {
        const e = this.entries.get(key);
        if (!e) return false;
        this.entries.delete(key);
        this.totalBytes = Math.max(0, this.totalBytes - e.bytes);
        this.evictions++;
        try {
            if (typeof e.dispose === 'function') e.dispose(e.value);
            else if (e.value && typeof e.value.dispose === 'function') e.value.dispose();
        } catch (_) {}
        return true;
    }

    clear(includePinned = false) {
        for (const [k, e] of Array.from(this.entries.entries())) {
            if (!includePinned && e.pinned) continue;
            this.evict(k);
        }
    }

    summary() {
        return {
            budgetBytes: this.budgetBytes,
            totalBytes: this.totalBytes,
            count: this.entries.size,
            hits: this.hits,
            misses: this.misses,
            evictions: this.evictions,
            resident: Array.from(this.entries.values()).map((e) => ({
                key: e.key,
                modelId: e.modelId,
                deviceIndex: e.deviceIndex,
                bytes: e.bytes,
                pinned: e.pinned,
                lastUsedMs: e.lastUsedMs,
            })),
        };
    }
}

class HardwareRouter {
    constructor() {
        this.nodes = new Map(); // nodeId -> HardwareNode + { residentKeys: Set<string>, activeJobs: number }
    }

    upsertNode(hwNode, residentKeys = [], installedModels = null) {
        const prev = this.nodes.get(hwNode.id);
        const inst = installedModels !== null
            ? new Set(installedModels)
            : (prev && prev.installedModels ? prev.installedModels : new Set());
        this.nodes.set(hwNode.id, Object.assign({}, hwNode, {
            residentKeys: new Set(residentKeys),
            installedModels: inst,
            activeJobs: prev ? prev.activeJobs : 0,
        }));
    }

    setInstalledModels(nodeId, modelIds = []) {
        const node = this.nodes.get(nodeId);
        if (node) node.installedModels = new Set(modelIds);
    }

    removeNode(nodeId) {
        this.nodes.delete(nodeId);
    }

    listNodes() {
        return Array.from(this.nodes.values()).map((n) => ({
            id: n.id,
            label: n.label,
            kind: n.kind,
            status: n.status,
            hostname: n.hostname,
            platform: n.platform,
            backend: n.backend,
            unifiedMemory: n.unifiedMemory,
            cpuCores: n.cpuCores,
            ramTotalBytes: n.ramTotalBytes,
            ramFreeBytes: n.ramFreeBytes,
            devices: n.devices,
            activeJobs: n.activeJobs,
            residentKeys: Array.from(n.residentKeys || []),
        }));
    }

    /**
     * Picks the best (nodeId, deviceIndex) for a given Flow node and blueprint.
     * Balances warm weight residency, upstream data locality, GPU availability, and VRAM headroom.
     */
    routeNode(irNode, blueprint, ctx = {}) {
        const online = Array.from(this.nodes.values()).filter((n) => n.status === 'online');
        if (online.length === 0) {
            return { nodeId: 'local', deviceIndex: 0, reason: 'default-local', warmHit: false };
        }

        // 1. Explicit user placement pin
        const pin = irNode.placement || {};
        if (pin.mode === 'pin' && pin.nodeId && this.nodes.has(pin.nodeId)) {
            const pinnedNode = this.nodes.get(pin.nodeId);
            if (pinnedNode.status === 'online') {
                const devIdx = typeof pin.deviceIndex === 'number'
                    ? Math.min(pin.deviceIndex, Math.max(0, (pinnedNode.devices || []).length - 1))
                    : 0;
                return { nodeId: pinnedNode.id, deviceIndex: devIdx, reason: 'user-pin', warmHit: false };
            }
        }

        const preferLocal = blueprint && (blueprint.preferLocal === true || blueprint.kind === 'deterministic');
        const heavyAi = blueprint && blueprint.kind === 'model';
        // A model's own step names its model; an older part names it in a setting.
        const reqModelKey = blueprint && blueprint.model && blueprint.model.id ? String(blueprint.model.id)
            : (irNode.params && irNode.params.model) ? String(irNode.params.model) : '';
        const estBytes = (blueprint && blueprint.estimatedVramBytes) || 0;
        const upstreamNodeIds = Array.isArray(ctx.upstreamNodeIds) ? ctx.upstreamNodeIds : [];
        const anyNodeHasModel = Boolean(reqModelKey && online.some((n) => n.installedModels && n.installedModels.has(reqModelKey)));

        let best = null;
        for (const node of online) {
            const devs = node.devices && node.devices.length > 0
                ? node.devices
                : [{ index: 0, backend: node.backend || 'cpu', currentBytes: 0, budgetBytes: 4e9 }];

            for (const dev of devs) {
                let score = 0;
                const reasons = [];
                let warmHit = false;

                if (reqModelKey && node.residentKeys && node.residentKeys.has(`${reqModelKey}@${dev.index}`)) {
                    score += 1000;
                    warmHit = true;
                    reasons.push('warm-weights');
                }
                if (anyNodeHasModel) {
                    if (node.installedModels && node.installedModels.has(reqModelKey)) {
                        score += 800;
                        reasons.push('model-installed');
                    } else {
                        score -= 600;
                        reasons.push('model-missing');
                    }
                }
                if (upstreamNodeIds.includes(node.id)) {
                    score += 250;
                    reasons.push('data-locality');
                }
                if (preferLocal && node.kind === 'local') {
                    score += 350;
                    reasons.push('local-interactive');
                }
                if (heavyAi) {
                    if (dev.backend !== 'cpu') {
                        score += 300;
                        reasons.push(`gpu-${dev.backend}`);
                    }
                    if (dev.backend === 'cuda') score += 80;
                    const headroom = (dev.budgetBytes || 0) - (dev.currentBytes || 0);
                    if (estBytes > 0 && headroom < estBytes) {
                        score -= 400;
                        reasons.push('tight-vram');
                    } else if (headroom > 0) {
                        score += Math.min(120, Math.floor(headroom / (1024 * 1024 * 1024)) * 4);
                    }
                    // Prefer offloading heavy AI to remote server when user enabled preferRemoteForModels
                    if (ctx.preferRemoteForModels && node.kind === 'remote') {
                        score += 500;
                        reasons.push('remote-offload');
                    }
                } else if (node.kind === 'local') {
                    score += 150;
                }

                // Light load balancing across busy nodes/devices
                score -= (node.activeJobs || 0) * 60;

                if (!best || score > best.score) {
                    best = {
                        nodeId: node.id,
                        deviceIndex: dev.index,
                        score,
                        warmHit,
                        reason: reasons.join('+') || 'auto',
                    };
                }
            }
        }

        return best || { nodeId: 'local', deviceIndex: 0, reason: 'fallback', warmHit: false };
    }
}

module.exports = {
    WeightResidencyCache,
    HardwareRouter,
};
