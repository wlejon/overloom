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

function queryGpu(fn, key) {
    try {
        if (typeof bro === 'undefined' || !bro.gpu || typeof bro.gpu[fn] !== 'function') return null;
        return bro.gpu[fn](key) || null;
    } catch (_) {
        return null;
    }
}

function probeLocalHardware(nodeId = 'local', label = 'This machine') {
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
        // The card's own name and VRAM when bro.gpu can report them; otherwise a budget estimate
        // (65% of RAM on unified memory, 12 GiB on a discrete card).
        const gpuKey = deviceCount > 1 ? `${backend}:${i}` : backend;
        const gpuName = backend !== 'cpu' ? queryGpu('deviceName', gpuKey) : null;
        const gpuMem = backend !== 'cpu' ? queryGpu('memoryInfo', gpuKey) : null;
        const budgetBytes = backend === 'cpu'
            ? Math.floor(totalRam * 0.5)
            : (unifiedMemory
                ? Math.floor(totalRam * 0.65)
                : ((gpuMem && gpuMem.totalBytes) || 12 * 1024 * 1024 * 1024));

        devices.push({
            index: i,
            id: `${nodeId}:dev${i}`,
            name: backend === 'cpu'
                ? `${cpus[0] ? cpus[0].model : 'CPU'} (${cpus.length}T)`
                : (gpuName || `${backend.toUpperCase()} GPU ${i}`),
            backend,
            unifiedMemory,
            // Models allocate natively, outside bro.tensor's pool: the device-wide figure counts them.
            currentBytes: Math.max(stats.currentBytes || 0,
                gpuMem && gpuMem.totalBytes ? gpuMem.totalBytes - (gpuMem.freeBytes || 0) : 0),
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
