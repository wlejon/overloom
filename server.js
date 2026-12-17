// Overloom — Headless Compute Server Entry (`bro-server /home/j/projects/overloom`).
// Runs the exact same Fabric + JS Model Blueprints as windowed mode with zero DOM/UI overhead.
//
// Usage:
//   bro-server --grant declared /home/j/projects/overloom -- --port 7740 --host 0.0.0.0 --token secret

'use strict';

const { startOverloomServer } = require('./src/fabric/remote_server.js');
const { formatBytes } = require('./src/fabric/hardware.js');

function parseArgs(argv) {
    const out = {
        host: '127.0.0.1',
        port: 7740,
        token: '',
        label: '',
        modelDirs: [],
        installDir: null,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--host' && i + 1 < argv.length) out.host = argv[++i];
        else if (a === '--port' && i + 1 < argv.length) out.port = parseInt(argv[++i], 10);
        else if (a === '--token' && i + 1 < argv.length) out.token = argv[++i];
        else if (a === '--label' && i + 1 < argv.length) out.label = argv[++i];
        else if (a === '--models-dir' && i + 1 < argv.length) out.modelDirs.push(argv[++i]);
        else if (a === '--install-dir' && i + 1 < argv.length) out.installDir = argv[++i];
    }
    if (!out.token && typeof process !== 'undefined' && process.env && process.env.OVERLOOM_TOKEN) {
        out.token = process.env.OVERLOOM_TOKEN;
    }
    return out;
}

const argv = (typeof globalThis !== 'undefined' && Array.isArray(globalThis.scriptArgs) && globalThis.scriptArgs.length > 0)
    ? globalThis.scriptArgs
    : ((typeof bro !== 'undefined' && bro.app && Array.isArray(bro.app.argv) && bro.app.argv.length > 0)
        ? bro.app.argv
        : ((typeof process !== 'undefined' && Array.isArray(process.argv)) ? process.argv.slice(2) : []));
const opts = parseArgs(argv);

const server = startOverloomServer(opts);
server.wss.on('listening', () => {
    const addr = server.address();
    const hw = server.store.scanInstalled();
    console.log(`[overloom-server] listening on ws://${addr.address}:${addr.port}`);
    console.log(`[overloom-server] nodeId=${server.nodeId} auth=${opts.token ? 'token' : 'open'} models=${hw.filter((m) => m.installed).length}`);
    if (typeof bro !== 'undefined' && bro.tensor && bro.tensor.available) {
        console.log(`[overloom-server] compute backend=${bro.tensor.backend} devices=${bro.tensor.deviceCount || 1} cacheBudget=${formatBytes(server.weightCache.budgetBytes)}`);
    }
});

server.wss.on('error', (err) => {
    console.error('[overloom-server] error:', err && err.message ? err.message : err);
});
