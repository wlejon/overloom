// Overloom Fabric — Headless Remote Compute Server (runs under `bro-server`).
// Speaks the exact same Fabric RPC & streaming protocol over WebSocketServer,
// supporting token auth, hardware telemetry, remote execution, live PNG previews,
// and on-demand model auto-provisioning on the remote GPU machine.

'use strict';

const { probeLocalHardware, ensureTensorInit } = require('./hardware.js');
const { ModelStore } = require('./store.js');
const { WeightResidencyCache } = require('./router.js');
const { FlowExecutor } = require('./executor.js');
const { createDefaultRegistry } = require('../models/registry.js');
const { encodeSplatCloud } = require('../ir/splat_cloud.js');
const { handleModelCall } = require('./model_rpc.js');
const { addModelBlueprints } = require('../models/arch/index.js');
const { SessionHost } = require('./sessions.js');

function bytesToBase64(u8) {
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
        return Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
    }
    let bin = '';
    for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
    return btoa(bin);
}

function base64ToBytes(b64) {
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
        const b = Buffer.from(b64, 'base64');
        return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

/**
 * Converts a GpuTensor RGBA32F ([w*h, 4]) or RGBA8 Uint8Array to PNG bytes for wire transport.
 */
function encodeImagePayloadToPng(payload, width, height) {
    if (!payload) return null;
    if (payload.pngBytes instanceof Uint8Array) return payload.pngBytes;

    let rgba = null;
    if (payload.rgba instanceof Uint8Array) {
        rgba = payload.rgba;
    } else if (payload.tensor && !payload.tensor.disposed) {
        const floats = payload.tensor.download();
        rgba = new Uint8Array(width * height * 4);
        for (let i = 0; i < rgba.length && i < floats.length; i++) {
            const v = floats[i];
            rgba[i] = v <= 0 ? 0 : (v >= 1 ? 255 : Math.round(v * 255));
        }
    }
    if (!rgba) return null;
    if (typeof bro !== 'undefined' && bro.image && typeof bro.image.encodePng === 'function') {
        return bro.image.encodePng(rgba, width, height, 4);
    }
    return null;
}

function serializeMediaForWire(mediaValue) {
    if (!mediaValue || typeof mediaValue !== 'object') return mediaValue;
    const out = Object.assign({}, mediaValue);
    const p = mediaValue.payload;
    if (!p || typeof p !== 'object') return out;

    if (mediaValue.modality === 'list' && Array.isArray(p.items)) {
        out.payload = Object.assign({}, p, { items: p.items.map(serializeMediaForWire) });
    } else if (mediaValue.modality === 'image' || mediaValue.modality === 'mask') {
        const w = mediaValue.width || p.width || 0;
        const h = mediaValue.height || p.height || 0;
        const png = encodeImagePayloadToPng(p, w, h);
        out.payload = {
            width: w,
            height: h,
            pngBase64: png ? bytesToBase64(png) : null,
            stats: p.stats || null,
        };
    } else if (mediaValue.modality === 'clip') {
        const frames = Array.isArray(p.frames) ? p.frames.map((f) => {
            const png = encodeImagePayloadToPng(f, mediaValue.width || f.width, mediaValue.height || f.height);
            return {
                index: f.index,
                width: f.width || mediaValue.width,
                height: f.height || mediaValue.height,
                pngBase64: png ? bytesToBase64(png) : null,
            };
        }) : [];
        out.payload = { frames, fps: mediaValue.fps || p.fps || 24 };
    } else if (mediaValue.modality === 'audio') {
        // Send compact float32 waveform summary + optional PCM base64
        const pcm = p.samples instanceof Float32Array
            ? new Uint8Array(p.samples.buffer, p.samples.byteOffset, p.samples.byteLength)
            : null;
        out.payload = {
            sampleRate: mediaValue.sampleRate || p.sampleRate || 44100,
            channels: mediaValue.channels || p.channels || 1,
            peaks: p.peaks || [],
            script: p.script || '',
            model: p.model || '',
            pcmBase64: pcm && pcm.byteLength <= 64 * 1024 * 1024 ? bytesToBase64(pcm) : null,
        };
    } else if (mediaValue.modality === 'scene3d') {
        const w = mediaValue.width || p.width || 0;
        const h = mediaValue.height || p.height || 0;
        const png = encodeImagePayloadToPng(p, w, h);
        out.payload = {
            width: w,
            height: h,
            camera: p.camera || null,
            objects: p.objects || [],
            splatCount: p.splatCount || 0,
            plyPath: p.plyPath || null,
            pngBase64: png ? bytesToBase64(png) : null,
            cloudWire: encodeSplatCloud(p.cloud, bytesToBase64),
        };
    } else if (p.tensor) {
        out.payload = {
            remoteTensorRef: mediaValue.contentHash,
            shape: p.tensor.shape || [p.tensor.rows, p.tensor.cols],
            dtype: typeof p.tensor.dtype === 'function' ? p.tensor.dtype() : 'fp32',
        };
    }
    return out;
}

function deserializeMediaFromWire(mediaValue) {
    if (!mediaValue || typeof mediaValue !== 'object') return mediaValue;
    const out = Object.assign({}, mediaValue);
    const p = mediaValue.payload;
    if (!p || typeof p !== 'object') return out;
    if (p.pngBase64 && typeof bro !== 'undefined' && bro.image && typeof bro.image.decodeOriented === 'function') {
        const pngBytes = base64ToBytes(p.pngBase64);
        const decoded = bro.image.decodeOriented(pngBytes);
        out.width = decoded.width;
        out.height = decoded.height;
        out.payload = Object.assign({}, p, {
            rgba: decoded.pixels || decoded.data || decoded,
            pngBytes,
            width: decoded.width,
            height: decoded.height,
        });
        delete out.payload.pngBase64;
    }
    return out;
}

function startOverloomServer(options = {}) {
    ensureTensorInit();

    const host = options.host || '127.0.0.1';
    const port = typeof options.port === 'number' ? options.port : 7740;
    const token = options.token || '';
    const nodeId = options.nodeId || `remote_${Date.now().toString(36)}`;
    const label = options.label || `Overloom Server (${host}:${port})`;

    const registry = createDefaultRegistry();
    const store = new ModelStore({
        extraDirs: options.modelDirs || [],
        installDir: options.installDir || null,
        hfEndpoint: options.hfEndpoint || null,
    });
    const hwInit = probeLocalHardware(nodeId, label);
    const primaryBudget = hwInit.devices[0] ? hwInit.devices[0].budgetBytes : 12 * 1024 * 1024 * 1024;
    const weightCache = new WeightResidencyCache({ budgetBytes: primaryBudget });
    const executor = new FlowExecutor({ registry, store, weightCache });

    const wss = new WebSocketServer({ host, port });

    function sendJson(ws, obj) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(obj));
        }
    }

    wss.on('connection', (ws) => {
        let authed = !token;
        console.log('[overloom-server] client connected');
        // A client's live steps are its own and end when it leaves.
        const sessions = new SessionHost({
            registry, store, weightCache, executor, wire: true,
            emit: (event) => sendJson(ws, { kind: 'event', event: Object.assign({ nodeOrigin: nodeId }, event) }),
        });

        ws.onclose = () => {
            console.log('[overloom-server] client disconnected');
            sessions.stopAll();
        };

        ws.onmessage = async (ev) => {
            let msg;
            try {
                msg = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data));
            } catch (_) {
                sendJson(ws, { kind: 'error', error: 'Invalid JSON frame' });
                return;
            }

            const { reqId, method, params } = msg;

            if (method === 'auth') {
                if (!token || (params && params.token === token)) {
                    authed = true;
                    const hw = probeLocalHardware(nodeId, label);
                    const catalog = store.scanInstalled();
                    addModelBlueprints(registry, catalog, store);
                    sendJson(ws, {
                        kind: 'response',
                        reqId,
                        ok: true,
                        result: {
                            authed: true,
                            nodeId,
                            hardware: hw,
                            cache: weightCache.summary(),
                            catalog,
                            blueprints: registry.describeAll(),
                        },
                    });
                } else {
                    sendJson(ws, { kind: 'response', reqId, ok: false, error: 'Invalid authentication token' });
                    ws.close(4001, 'Unauthorized');
                }
                return;
            }

            if (!authed) {
                sendJson(ws, { kind: 'response', reqId, ok: false, error: 'Authentication required' });
                return;
            }

            try {
                if (method === 'probe') {
                    sendJson(ws, {
                        kind: 'response',
                        reqId,
                        ok: true,
                        result: {
                            hardware: probeLocalHardware(nodeId, label),
                            cache: weightCache.summary(),
                            blueprints: registry.describeAll(),
                        },
                    });
                    return;
                }

                const modelResult = await handleModelCall(store, method, params,
                    (event) => sendJson(ws, { kind: 'event', event }), nodeId, registry);
                const sessionResult = modelResult === undefined ? await sessions.call(method, params) : undefined;
                if (sessionResult !== undefined) {
                    sendJson(ws, { kind: 'response', reqId, ok: true, result: sessionResult });
                    return;
                }
                if (modelResult !== undefined) {
                    sendJson(ws, { kind: 'response', reqId, ok: true, result: modelResult });
                    return;
                }

                if (method === 'pushAsset') {
                    const bytes = base64ToBytes(params.bytesBase64 || '');
                    const dest = store.receivePushedFile(params.modelId, params.relPath, bytes);
                    sendJson(ws, {
                        kind: 'response',
                        reqId,
                        ok: true,
                        result: { path: dest, bytes: bytes.byteLength, catalog: store.listCatalog() },
                    });
                    return;
                }

                if (method === 'cancelRun') {
                    if (params && params.runId) executor.cancelRun(params.runId);
                    else executor.cancelAll();
                    sendJson(ws, { kind: 'response', reqId, ok: true, result: { ok: true } });
                    return;
                }

                if (method === 'clearCache') {
                    executor.clearMemo();
                    if (params && params.includeWeights) weightCache.clear(Boolean(params.includePinned));
                    sendJson(ws, { kind: 'response', reqId, ok: true, result: { cache: weightCache.summary() } });
                    return;
                }

                if (method === 'runFlow') {
                    const { graph, runId, targetNodeIds, deviceMap, bypassCache, externalOutputs } = params || {};
                    console.log(`[overloom-server] runFlow runId=${runId} targets=${JSON.stringify(targetNodeIds || 'all')}`);
                    const decodedExt = {};
                    if (externalOutputs) {
                        for (const [nid, portMap] of Object.entries(externalOutputs)) {
                            decodedExt[nid] = {};
                            for (const [pname, mval] of Object.entries(portMap)) {
                                decodedExt[nid][pname] = deserializeMediaFromWire(mval);
                            }
                        }
                    }

                    const execRes = await executor.execute(graph, {
                        runId,
                        targetNodeIds,
                        deviceMap,
                        bypassCache,
                        externalOutputs: decodedExt,
                        onEvent: (evt) => {
                            const wireEvt = Object.assign({ nodeOrigin: nodeId }, evt);
                            if (evt.type === 'node:preview' && evt.preview) {
                                const w = evt.preview.width || 0;
                                const h = evt.preview.height || 0;
                                const png = encodeImagePayloadToPng(evt.preview, w, h);
                                wireEvt.preview = {
                                    step: evt.preview.step,
                                    totalSteps: evt.preview.totalSteps,
                                    width: w,
                                    height: h,
                                    pngBase64: png ? bytesToBase64(png) : null,
                                };
                                if (evt.preview.tensor && typeof evt.preview.tensor.dispose === 'function' && !evt.preview.tensor.disposed) {
                                    try { evt.preview.tensor.dispose(); } catch (_) {}
                                }
                            }
                            sendJson(ws, { kind: 'event', event: wireEvt });
                        },
                    });

                    const wireResults = {};
                    for (const [nid, portMap] of execRes.results.entries()) {
                        wireResults[nid] = {};
                        for (const [pname, mval] of Object.entries(portMap)) {
                            wireResults[nid][pname] = serializeMediaForWire(mval);
                        }
                    }

                    console.log(`[overloom-server] runFlow done runId=${runId} elapsed=${execRes.metrics && execRes.metrics.totalElapsedMs}ms`);
                    sendJson(ws, {
                        kind: 'response',
                        reqId,
                        ok: true,
                        result: {
                            runId: execRes.runId,
                            cancelled: execRes.cancelled,
                            metrics: execRes.metrics,
                            results: wireResults,
                            hardware: probeLocalHardware(nodeId, label),
                            cache: weightCache.summary(),
                        },
                    });
                    return;
                }

                throw new Error(`Unknown server RPC method: ${method}`);
            } catch (err) {
                const errMsg = err ? String(err.message || err) : 'Server execution error';
                console.error(`[overloom-server] RPC error (${method}): ${errMsg}`);
                sendJson(ws, {
                    kind: 'response',
                    reqId,
                    ok: false,
                    error: errMsg,
                    code: err && err.code ? String(err.code) : undefined,
                });
            }
        };
    });

    return {
        wss,
        nodeId,
        store,
        weightCache,
        executor,
        registry,
        address: () => wss.address(),
        close: () => new Promise((resolve) => wss.close(() => resolve())),
    };
}

module.exports = {
    startOverloomServer,
    bytesToBase64,
    base64ToBytes,
    serializeMediaForWire,
    deserializeMediaFromWire,
};
