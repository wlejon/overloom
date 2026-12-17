// Overloom Fabric — Hardware Topology Probe & Live Telemetry.
// Works identically in Main, Worker, and bro-server.

'use strict';

const os = require('os');

let _tensorInited = false;

function ensureTensorInit() {
    if (typeof bro === 'undefined' || !bro.tensor) return false;
    if (!_tensorInited) {
        try {
            if (typeof bro.tensor.init === 'function') bro.tensor.init();
        } catch (_) {}
        _tensorInited = true;
    }
    return Boolean(bro.tensor.available);
}

function probeLocalHardware(nodeId = 'local', label = 'Local Machine') {
    const hasTensor = ensureTensorInit();
    const t = hasTensor ? bro.tensor : null;
    const backend = t ? (t.backend || 'cpu') : 'cpu';
    const deviceCount = t && typeof t.deviceCount === 'number' ? Math.max(1, t.deviceCount) : 1;

    const totalRam = typeof os.totalmem === 'function' ? os.totalmem() : 0;
    const freeRam = typeof os.freemem === 'function' ? os.freemem() : 0;
    const cpus = typeof os.cpus === 'function' ? os.cpus() : [];
    const hostname = typeof os.hostname === 'function' ? os.hostname() : 'localhost';
    const platform = typeof os.platform === 'function' ? os.platform() : 'unknown';

    // Detect unified-memory architecture (Apple Silicon Metal or large-RAM Vulkan APU).
    const isAppleMetal = backend === 'metal';
    const isLikelyUnifiedVulkan = backend === 'vulkan' && totalRam >= 48 * 1024 * 1024 * 1024 && deviceCount === 1;
    const unifiedMemory = isAppleMetal || isLikelyUnifiedVulkan;

    const devices = [];
    for (let i = 0; i < deviceCount; i++) {
        let stats = { currentBytes: 0, peakBytes: 0, allocCount: 0, freeCount: 0 };
        if (t && typeof t.memoryStats === 'function') {
            try {
                // On Vulkan/CUDA/Metal single-device, pass backend string or device index.
                stats = t.memoryStats(deviceCount > 1 ? i : backend) || stats;
            } catch (_) {
                try { stats = t.memoryStats() || stats; } catch (__) {}
            }
        }
        // Conservative usable budget estimate: 70% of RAM for unified, 12 GiB default heuristic for discrete if unknown.
        const budgetBytes = backend === 'cpu'
            ? Math.floor(totalRam * 0.5)
            : (unifiedMemory
                ? Math.floor(totalRam * 0.65)
                : 12 * 1024 * 1024 * 1024);

        devices.push({
            index: i,
            id: `${nodeId}:dev${i}`,
            name: backend === 'cpu'
                ? `${cpus[0] ? cpus[0].model : 'CPU'} (${cpus.length}T)`
                : `${backend.toUpperCase()} Device ${i}${unifiedMemory ? ' (Unified)' : ''}`,
            backend,
            unifiedMemory,
            currentBytes: stats.currentBytes || 0,
            peakBytes: stats.peakBytes || 0,
            allocCount: stats.allocCount || 0,
            budgetBytes,
        });
    }

    return {
        id: nodeId,
        label,
        kind: nodeId === 'local' ? 'local' : 'remote',
        status: 'online',
        hostname,
        platform,
        backend,
        unifiedMemory,
        cpuCores: cpus.length || 1,
        ramTotalBytes: totalRam,
        ramFreeBytes: freeRam,
        devices,
        timestamp: Date.now(),
    };
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = bytes;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

module.exports = {
    ensureTensorInit,
    probeLocalHardware,
    formatBytes,
};
