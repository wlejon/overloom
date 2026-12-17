// Overloom Verification — IR, Provenance, Hardware Router, Worker Zero-Copy, and Real Pure-JS SD 1.5.
// Run: bro-headless --grant declared . tests/test_ir_and_fabric.js

'use strict';

const fs = require('fs');
const { canConnectPorts } = require('../src/ir/types.js');
const { FlowGraph } = require('../src/ir/graph.js');
const { encodePngWithProvenance, readPngProvenance } = require('../src/ir/adapters/png_provenance.js');
const { WeightResidencyCache, HardwareRouter } = require('../src/fabric/router.js');
const { FabricHub } = require('../src/fabric/transport.js');
const { createStarterFlow } = require('../src/models/registry.js');

// A live step with no model: a tone stream that records what it is handed.
async function sessionChecks() {
    const { createVector, vectorValues } = require('../src/ir/types.js');
    const { BlueprintRegistry } = require('../src/models/registry.js');
    const { FlowExecutor } = require('../src/fabric/executor.js');
    const { SessionHost, decodeStreamChunk } = require('../src/fabric/sessions.js');
    let constRuns = 0;
    let handle = null;
    const reg = new BlueprintRegistry();
    reg.register({
        id: 'test.const', version: '1', title: 'Const', kind: 'deterministic', modality: 'vector',
        inputs: [], outputs: [{ name: 'vector', modality: 'vector' }],
        params: [{ key: 'n', type: 'number', default: 1 }],
        async run(ctx) { constRuns++; return { vector: createVector('test', [Number(ctx.params.n)]) }; },
    });
    reg.register({
        id: 'test.tone', version: '1', title: 'Tone', kind: 'session', modality: 'audio',
        inputs: [{ name: 'level', modality: 'vector', optional: true }],
        outputs: [{ name: 'tone', modality: 'audio', stream: true }],
        streams: [{ port: 'tone', kind: 'audio', sampleRate: 8000, channels: 1 }],
        params: [{ key: 'pitch', type: 'number', default: 440 }],
        async start(ctx) {
            handle = {
                started: { pitch: ctx.params.pitch, level: vectorValues(ctx.inputs.level)[0] },
                applied: [], playheads: [], stopped: false,
                async update({ params, inputs }) {
                    await new Promise((r) => setTimeout(r, 30));
                    handle.applied.push([params.pitch, vectorValues(inputs.level)[0]]);
                },
                setPlayhead(samples, port) { handle.playheads.push([samples, port]); },
                act(action, args) { if (action === 'echo') return args; throw new Error('no such action'); },
                stop() { handle.stopped = true; },
            };
            const tone = new Float32Array(800);
            for (let i = 0; i < tone.length; i++) tone[i] = Math.sin(i * 2 * Math.PI * ctx.params.pitch / 8000);
            ctx.emitStream('tone', { channels: [tone], sampleRate: 8000, sample0: 0 });
            ctx.emitState({ pitch: ctx.params.pitch });
            return handle;
        },
    });
    const executor = new FlowExecutor({ registry: reg, store: null, weightCache: new WeightResidencyCache({ budgetBytes: 1 << 20 }) });
    const g = new FlowGraph({ name: 'tone' });
    g.addNode({ id: 'c', blueprint: 'test.const', params: { n: 1 } });
    g.addNode({ id: 't', blueprint: 'test.tone', params: { pitch: 440 } });
    g.addEdge({ fromNode: 'c', fromPort: 'vector', toNode: 't', toPort: 'level' });

    // An ordinary run computes what feeds the live step and leaves the step itself alone.
    const runEvents = [];
    const run = await executor.execute(g, { onEvent: (e) => runEvents.push(e) });
    assert(handle === null, 'a run does not start a live step');
    assert(runEvents.some((e) => e.type === 'node:done' && e.nodeId === 't' && e.live), 'the live step is marked live in a run');
    assert(vectorValues(run.results.get('c').vector)[0] === 1, 'its upstream ran');

    for (const wire of [false, true]) {
        handle = null;
        const events = [];
        const host = new SessionHost({ registry: reg, store: null, weightCache: null, executor, emit: (e) => events.push(e), wire });
        const started = await host.start({ sessionId: 's1', graph: g.toJSON(), nodeId: 't' });
        assert(started.streams.length === 1 && started.streams[0].port === 'tone', 'start reports the streams');
        assert(handle.started.pitch === 440 && handle.started.level === 1, 'it starts with its params and computed inputs');
        const chunkEvt = events.find((e) => e.type === 'session:stream');
        assert(chunkEvt && chunkEvt.sessionId === 's1' && chunkEvt.port === 'tone', 'stream chunks are tagged with the session and port');
        if (wire) assert(Array.isArray(chunkEvt.chunk.channels64) && !chunkEvt.chunk.channels, 'on a wire the chunk travels as base64');
        const chunk = decodeStreamChunk(chunkEvt.chunk);
        assert(chunk.channels[0] instanceof Float32Array && chunk.channels[0].length === 800, 'the chunk decodes to its samples');
        assert(Math.abs(chunk.channels[0][20] - Math.sin(20 * 2 * Math.PI * 440 / 8000)) < 1e-7, 'the samples are exact');
        assert(events.some((e) => e.type === 'session:state' && e.state.pitch === 440), 'state is emitted');

        // Three edits while the first is applied: the middle one is never applied.
        const edit = (pitch, n) => {
            g.getNode('t').params.pitch = pitch;
            g.getNode('c').params.n = n;
            return host.update({ sessionId: 's1', graph: g.toJSON() });
        };
        const ups = [edit(500, 2), edit(600, 3), edit(700, 4)];
        await Promise.all(ups);
        assert(JSON.stringify(handle.applied) === JSON.stringify([[500, 2], [700, 4]]),
            `latest value wins (applied ${JSON.stringify(handle.applied)})`);

        host.playhead({ sessionId: 's1', samples: 4000, port: 'tone' });
        assert(handle.playheads.length === 1 && handle.playheads[0][0] === 4000, 'the playhead reaches the step');
        const echoed = await host.act({ sessionId: 's1', action: 'echo', args: { x: 7 } });
        assert(echoed.ok && echoed.result.x === 7, 'actions return their result');

        const stopped = await host.call('stopSession', { sessionId: 's1' });
        assert(stopped.ok && handle.stopped, 'stop ends the step');
        assert(events.some((e) => e.type === 'session:ended' && e.sessionId === 's1' && !e.error), 'session:ended is emitted');
        assert((await host.call('listSessions')).sessions.length === 0, 'no sessions remain');
        assert((await host.update({ sessionId: 's1', graph: g.toJSON() })).code === 'no-session', 'an update after stop is refused');
        assert(host.call('runFlow', {}) instanceof Promise, 'call is async');
        assert((await host.call('runFlow', {})) === undefined, 'other methods are not the host\'s');

        let refused = false;
        try { await host.start({ sessionId: 's2', graph: g.toJSON(), nodeId: 'c' }); } catch (_) { refused = true; }
        assert(refused, 'a step that is not live cannot be started');
        g.getNode('t').params.pitch = 440;
        g.getNode('c').params.n = 1;
    }
    // The run (n=1), then n=2 and n=4 once each; the second pass finds all three memoized.
    assert(constRuns === 3, `upstream reruns only for new values (ran ${constRuns}×)`);
}

// The studio's stream player over a stand-in engine whose device has played `played` frames.
function streamPlayerChecks() {
    const { StreamPlayer } = require('../src/studio/live/stream_player.js');
    let played = 0, pushedFrames = 0;
    const engine = {
        sampleRate: 48000,
        createStream: () => 7,
        pushStreamSamples: (pb, inter) => { const n = Math.min(inter.length / 2, 4 * 48000 - (pushedFrames - played)); pushedFrames += n; return n; },
        getStreamStats: () => ({ playedFrames: played, bufferedFrames: pushedFrames - played, decodedFrames: pushedFrames, underrunFrames: 0 }),
        setPlaybackGain: () => {},
        closeStream: () => {},
    };
    const p = new StreamPlayer();
    p.ctx = engine;
    const chunk = (k) => {
        const L = new Float32Array(4800).fill(k + 1), R = new Float32Array(4800).fill(-(k + 1));
        return { channels: [L, R], sampleRate: 48000, sample0: k * 4800 };
    };
    for (let k = 0; k < 30; k++) p.push(chunk(k));               // 3 s received
    assert(pushedFrames === 3 * 48000, 'all of it fits the 4 s ring');
    played = 2 * 48000 + 2400;                                     // 2.05 s heard
    assert(p.tick() === played, 'the playhead is what the device played');
    const r = p.recent(1);
    assert(r.channels[0].length === 48000 && r.channels[1].length === 48000, 'the last second heard, both channels');
    assert(r.channels[0][47999] === 21 && r.channels[1][0] === -11, `it ends at the playhead, not what waits in the ring (${r.channels[0][47999]}, ${r.channels[1][0]})`);
    p.stop();
    assert(p.recent(1).channels[0][47999] === 21, 'what was heard stays after stop');
    p.reset();
    assert(p.recent(1) === null, 'reset forgets it');
}

// A list through a step that takes one item: it runs once per item, each item with its own
// memo and settings, so changing or retaking one line runs that line alone.
async function listChecks() {
    const { createList, createMediaValue, isListValue } = require('../src/ir/types.js');
    const { BlueprintRegistry } = require('../src/models/registry.js');
    const { FlowExecutor } = require('../src/fabric/executor.js');
    const reg = new BlueprintRegistry();
    let said = 0;
    reg.register({
        id: 'test.lines', version: '1', title: 'Lines', kind: 'deterministic', modality: 'text',
        inputs: [], outputs: [{ name: 'lines', modality: 'text', list: true }],
        params: [{ key: 'text', type: 'textarea', default: '' }, { key: 'ids', type: 'text', default: '' }],
        async run(ctx) {
            const lines = String(ctx.params.text).split('\n');
            const ids = String(ctx.params.ids).split(',');
            return { lines: createList('text', lines.map((t) => createMediaValue('text', { text: t })), ids) };
        },
    });
    reg.register({
        id: 'test.say', version: '1', title: 'Say', kind: 'model', modality: 'text',
        inputs: [{ name: 'text', modality: 'text' }], outputs: [{ name: 'said', modality: 'text' }],
        params: [{ key: 'seed', type: 'number', default: 1 }],
        async run(ctx) { said++; return { said: createMediaValue('text', { text: `${ctx.inputs.text.payload.text}/${ctx.params.seed}` }) }; },
    });
    reg.register({
        id: 'test.join', version: '1', title: 'Join', kind: 'deterministic', modality: 'text',
        inputs: [{ name: 'parts', modality: 'text', list: true }], outputs: [{ name: 'text', modality: 'text' }],
        params: [],
        async run(ctx) { return { text: createMediaValue('text', { text: ctx.inputs.parts.payload.items.map((v) => v.payload.text).join(' | ') }) }; },
    });
    const ex = new FlowExecutor({ registry: reg, store: null, weightCache: null });
    const g = new FlowGraph({ name: 'lists' });
    const lines = g.addNode({ id: 'lines', blueprint: 'test.lines', params: { text: 'hello\nthere\nfriend', ids: 'a,b,c' } });
    g.addNode({ id: 'say', blueprint: 'test.say', params: { seed: 1 } });
    g.addNode({ id: 'join', blueprint: 'test.join', params: {} });
    g.addEdge({ fromNode: 'lines', fromPort: 'lines', toNode: 'say', toPort: 'text' });
    g.addEdge({ fromNode: 'say', fromPort: 'said', toNode: 'join', toPort: 'parts' });
    const text = async () => (await ex.execute(g)).results.get('join').text.payload.text;
    assert(await text() === 'hello/1 | there/1 | friend/1' && said === 3, `each line said once (${said})`);
    const r = await ex.execute(g);
    assert(isListValue(r.results.get('say').said) && r.results.get('say').said.payload.keys.join() === 'a,b,c', 'the per-item output keeps the keys');
    g.getNode('say').itemParams = { b: { seed: 7 } };
    assert(await text() === 'hello/1 | there/7 | friend/1' && said === 4, `retaking line b runs it alone (${said})`);
    g.getNode('lines').params.text = 'hello\nthere\nfriends';
    assert(await text() === 'hello/1 | there/7 | friends/1' && said === 5, `editing line c runs it alone, b keeps its take (${said})`);
    g.getNode('lines').params = { text: 'new\nhello\nthere\nfriends', ids: 'd,a,b,c' };
    assert(await text() === 'new/1 | hello/1 | there/7 | friends/1' && said === 6, `a line inserted first runs alone, the rest keep theirs (${said})`);
    await castChecks();
}

// A cast reads a script with the list steps (models/blueprints/lists.js): the speakers pick
// each line's voice from the collected voices; a stand-in voice step "speaks" a line as a
// tone of its voice's pitch, as long as the line has words.
async function castChecks() {
    const { createVector, vectorValues, createMediaValue } = require('../src/ir/types.js');
    const { BlueprintRegistry } = require('../src/models/registry.js');
    const { FlowExecutor } = require('../src/fabric/executor.js');
    const L = require('../src/models/blueprints/lists.js');
    const reg = new BlueprintRegistry();
    for (const bp of [L.SCRIPT_BLUEPRINT, L.COLLECT_BLUEPRINT, L.PICK_BLUEPRINT, L.JOIN_AUDIO_BLUEPRINT]) reg.register(bp);
    let spoken = [];
    reg.register({
        id: 'test.voice', version: '1', title: 'Voice', kind: 'deterministic', modality: 'vector', inputs: [],
        outputs: [{ name: 'voice', modality: 'vector' }], params: [{ key: 'hz', type: 'number', default: 100 }],
        async run(ctx) { return { voice: createVector('test', [ctx.params.hz]) }; },
    });
    reg.register({
        id: 'test.speak', version: '1', title: 'Speak', kind: 'model', modality: 'audio',
        inputs: [{ name: 'script', modality: 'text' }, { name: 'voice', modality: 'vector' }],
        outputs: [{ name: 'audio', modality: 'audio' }], params: [{ key: 'seed', type: 'number', default: 1 }],
        async run(ctx) {
            const hz = vectorValues(ctx.inputs.voice)[0];
            const words = ctx.inputs.script.payload.text.split(' ').length;
            spoken.push(`${hz}:${ctx.inputs.script.payload.text}:${ctx.params.seed}`);
            return { audio: createMediaValue('audio', { sampleRate: 100, samples: new Float32Array(words * 10).fill(hz / 1000) }) };
        },
    });
    const ex = new FlowExecutor({ registry: reg, store: null, weightCache: null });
    const g = new FlowGraph({ name: 'cast' });
    g.addNode({ id: 'script', blueprint: 'list.script', params: { rows: [
        { id: 'r1', speaker: 'Mara', line: 'Did you hear that?' },
        { id: 'r2', speaker: 'Ode', line: 'Only the wind.' },
        { id: 'r3', speaker: 'mara ', line: 'It knocked twice.' },
        { id: 'r4', speaker: 'Ode', line: '  ' },
    ] } });
    g.addNode({ id: 'mara', blueprint: 'test.voice', params: { hz: 300 } });
    g.addNode({ id: 'ode', blueprint: 'test.voice', params: { hz: 120 } });
    g.addNode({ id: 'cast', blueprint: 'list.collect', params: { names: 'Mara, Ode' } });
    g.addNode({ id: 'pick', blueprint: 'list.pick', params: {} });
    g.addNode({ id: 'speak', blueprint: 'test.speak', params: { seed: 1 } });
    g.addNode({ id: 'join', blueprint: 'audio.join', params: { gap: 0.1 } });
    const wire = (a, ap, b, bp) => g.addEdge({ fromNode: a, fromPort: ap, toNode: b, toPort: bp });
    wire('mara', 'voice', 'cast', 'a');
    wire('ode', 'voice', 'cast', 'b');
    wire('cast', 'list', 'pick', 'from');
    wire('script', 'speakers', 'pick', 'name');
    wire('script', 'lines', 'speak', 'script');
    wire('pick', 'item', 'speak', 'voice');
    wire('speak', 'audio', 'join', 'parts');
    const join = async () => (await ex.execute(g)).results.get('join').audio.payload;
    let a = await join();
    assert(spoken.join('|') === '300:Did you hear that?:1|120:Only the wind.:1|300:It knocked twice.:1', `each line in its speaker's voice, the blank row left out (${spoken.join('|')})`);
    assert(a.samples.length === 40 + 10 + 30 + 10 + 30 && a.starts.join() === '0,0.5,0.9', `joined end to end with pauses (${a.samples.length}, ${a.starts})`);
    spoken = [];
    g.getNode('speak').itemParams = { r2: { seed: 9 } };
    await join();
    assert(spoken.join('|') === '120:Only the wind.:9', `retaking Ode's line speaks it alone (${spoken.join('|')})`);
    spoken = [];
    g.getNode('ode').params.hz = 150;
    await join();
    assert(spoken.join('|') === '150:Only the wind.:9', `recasting Ode speaks Ode's lines alone, keeping the retake (${spoken.join('|')})`);
}

// The streaming regime (fabric/streams.js): stream steps tick in the flow's order, a step
// ticks again only when what feeds it is new, a cached step's value is handed in, and a
// failing step stops the stream.
async function streamChecks() {
    const { StreamRunner } = require('../src/fabric/streams.js');
    const { BlueprintRegistry } = require('../src/models/registry.js');
    const reg = new BlueprintRegistry();
    let closed = 0;
    reg.register({
        id: 't.src', kind: 'stream', inputs: [], outputs: [{ name: 'n', modality: 'data', stream: true }], params: [],
        open() { let i = 0; return { tick() { i++; return i % 2 ? { n: i } : null; }, close() { closed++; } }; },
    });
    reg.register({
        id: 't.scale', kind: 'stream', inputs: [{ name: 'n' }, { name: 'k' }], outputs: [{ name: 'n', modality: 'data', stream: true }], params: [],
        open() { return { tick({ inputs, changed }) { if (inputs.n === undefined) return null; if (changed === false) return null; return { n: inputs.n * inputs.k }; }, close() { closed++; } }; },
    });
    reg.register({
        id: 't.boom', kind: 'stream', inputs: [{ name: 'n' }], outputs: [], params: [],
        open() { return { tick({ inputs }) { if (inputs.n > 3) throw new Error('boom'); return null; } }; },
    });
    reg.register({ id: 't.k', kind: 'deterministic', inputs: [], outputs: [{ name: 'k' }], params: [] });
    const g = new FlowGraph({ name: 'streams' });
    g.addNode({ id: 'scale', blueprint: 't.scale' });
    g.addNode({ id: 'src', blueprint: 't.src' });
    g.addNode({ id: 'k', blueprint: 't.k' });
    g.addEdge({ fromNode: 'src', fromPort: 'n', toNode: 'scale', toPort: 'n' });
    g.addEdge({ fromNode: 'k', fromPort: 'k', toNode: 'scale', toPort: 'k' });
    const seen = [];
    let failed = null;
    let k = 10;
    const r = new StreamRunner({
        registry: reg,
        valueOf: async (graph, node, port) => (port === 'k' ? k : null),
        onTick: (latest, stats) => seen.push(`${(latest.get('scale') || {}).n}${stats.fresh.has('scale') ? '' : '='}`),
        onError: (err, id) => { failed = `${id}: ${err.message}`; },
    });
    assert(StreamRunner.hasStreams(g, reg), 'a flow with stream steps streams');
    assert(await r.start(g), 'started');
    for (let i = 0; i < 4; i++) r.tick();
    assert(seen.join() === '10,10=,30,30=', `source first, scale only on new numbers, k from the cached step (${seen.join()})`);
    k = 100;
    await r.refreshCached();
    r.tick();
    assert(seen[seen.length - 1] === '500', `an edited cached step's value is used (${seen[seen.length - 1]})`);
    await r.stop();
    assert(closed === 2 && !r.running, 'stop closes every step');
    g.addNode({ id: 'boom', blueprint: 't.boom' });
    g.addEdge({ fromNode: 'src', fromPort: 'n', toNode: 'boom', toPort: 'n' });
    await r.start(g);
    for (let i = 0; i < 6 && r.running; i++) r.tick();
    assert(!r.running && failed === 'boom: boom', `a failing step stops the stream (${failed})`);

    // A render: every frame on the stream's own clock, to the longest step's length, then finish().
    const times = [];
    let finished = 0, openedFor = null;
    reg.register({
        id: 't.clock', kind: 'stream', inputs: [], outputs: [{ name: 't' }], params: [],
        open({ render }) { openedFor = render; return { length: 0.5, tick({ time, rendering }) { times.push(`${time.toFixed(2)}${rendering ? '' : '!'}`); return { t: time }; }, async finish() { finished++; } }; },
    });
    const gr = new FlowGraph({ name: 'render' });
    gr.addNode({ id: 'c', blueprint: 't.clock' });
    assert(await r.render(gr, { fps: 10 }), 'rendered');
    assert(times.join() === '0.00,0.10,0.20,0.30,0.40' && finished === 1 && openedFor && openedFor.fps === 10 && !r.running,
        `a render ticks every frame time once, tells the steps at open, and finishes (${times.join()})`);
}

// Events (models/blueprints/events.js) and a model's stream played in the page
// (music_stream.js): a Button's presses reach the engine as actions, Keep keeps a whole
// song or the last seconds heard, and the music is handed out in real time from what the
// engine made ahead, never ahead of it.
async function eventChecks() {
    const { StreamRunner } = require('../src/fabric/streams.js');
    const { createDefaultRegistry } = require('../src/models/registry.js');
    const reg = createDefaultRegistry();
    const acts = [], kept = [];
    let told = 0, updates = 0;
    const link = {
        chunks: [], state: null, events: [], ended: null,
        update() { updates++; }, act(a) { acts.push(a); return Promise.resolve(null); },
        playhead(s) { told = s; }, close() {},
    };
    const g = new FlowGraph({ name: 'radio' });
    g.addNode({ id: 'songs', blueprint: 'music.yue2_songs', params: { model: 'YuE2-3B', style: 'jazz' } });
    g.addNode({ id: 'skip', blueprint: 'event.button', params: { label: 'Skip' } });
    g.addNode({ id: 'keepb', blueprint: 'event.button', params: { label: 'Keep' } });
    g.addNode({ id: 'keep', blueprint: 'event.keep', params: { seconds: 1 } });
    g.addEdge({ fromNode: 'skip', fromPort: 'event', toNode: 'songs', toPort: 'skip' });
    g.addEdge({ fromNode: 'songs', fromPort: 'music', toNode: 'keep', toPort: 'what' });
    g.addEdge({ fromNode: 'keepb', fromPort: 'event', toNode: 'keep', toPort: 'when' });
    let failed = null;
    const r = new StreamRunner({
        registry: reg,
        valueOf: async () => null,
        onTick: () => {},
        onError: (err, id) => { failed = `${id}: ${err.message}`; },
        openSession: async () => link,
        keep: (v, label) => kept.push({ v, label }),
    });
    assert(await r.start(g), 'radio streams');
    const rate = 48000;
    const tone = (n, v) => new Float32Array(n).fill(v);
    // The engine has made 1.5 s; the page plays it in real time.
    link.chunks.push({ sample0: 0, channels: [tone(72000, 0.5), tone(72000, -0.5)] });
    link.state = { songs: [{ index: 0, tag: 'jazz #1', onAir: true, built: false, seconds: 180 }] };
    const handed = [];
    const step = (ms) => {
        const before = r.latest.get('songs') && r.latest.get('songs').music;
        r.tick(null);
        const after = r.latest.get('songs') && r.latest.get('songs').music;
        if (after && after !== before) handed.push(after.payload.channels[0].length);
    };
    // Ticks on a wall clock: fake it by moving startedAt (now is Date.now in the runner).
    const realNow = Date.now;
    let fake = realNow();
    Date.now = () => fake;
    try {
        r.tick(); // first tick sets the clock
        for (let i = 0; i < 10; i++) { fake += 100; step(); }
        const total = handed.reduce((a, b) => a + b, 0);
        assert(Math.abs(total - rate) <= 2, `a second of ticks hands out a second of music (${total})`);
        const m = r.latest.get('songs').music.payload;
        assert(m.channels.length === 2 && Math.abs(m.samples[0]) < 1e-6 && m.channels[0][0] === 0.5, 'stereo, with its mix as samples');
        assert(told === total, `the engine is told the playhead (${told})`);
        for (let i = 0; i < 10; i++) { fake += 100; step(); }
        const total2 = handed.reduce((a, b) => a + b, 0);
        assert(total2 === 72000, `never ahead of what the engine made (${total2})`);
        // Skip: a press reaches the engine as its action, once.
        r.handles.get('skip').press();
        fake += 100; step();
        fake += 100; step();
        assert(acts.join() === 'skip', `a Skip press is the engine's skip, once (${acts.join()})`);
        // Keep: the last second of what played, as a take.
        r.handles.get('keepb').press();
        fake += 100; step();
        assert(kept.length === 1 && Math.abs(kept[0].v.payload.channels[0].length - rate) <= 2 && kept[0].label === 'jazz #1',
            `Keep keeps the last second heard, named for the song (${kept.length && kept[0].v.payload.channels[0].length} ${kept.length && kept[0].label})`);
        // An edit to the step's settings reaches the engine once it settles.
        g.getNode('songs').params.energy = 0.5;
        fake += 100; step();
        fake += 300; step();
        assert(updates === 1, `a settled edit is handed to the engine (${updates})`);
        const st = r.handles.get('songs').status();
        assert(st.lines.length === 1 && st.lines[0].kind === 'on' && /jazz #1 · 3:00/.test(st.lines[0].text), `its status shows the song on air (${JSON.stringify(st.lines)})`);
        link.ended = 'out of memory';
        fake += 100; step();
        assert(!r.running && failed === 'songs: out of memory', `the engine ending stops the stream with its reason (${failed})`);
    } finally {
        Date.now = realNow;
        await r.stop();
    }
    const { BUTTON_BLUEPRINT } = require('../src/models/blueprints/events.js');
    const b = BUTTON_BLUEPRINT.open({ params: {} });
    assert(b.tick().event.payload.count === 0 && b.tick() === null, 'a Button hands out its count once, then only when pressed');
}

// The edit (models/blueprints/video_edit.js, timeline_player.js): sources laid out, fades.
function timelineChecks() {
    const { createList, createMediaValue } = require('../src/ir/types.js');
    const { layoutTracks, sourcesOf } = require('../src/models/blueprints/video_edit.js');
    const { presence, mixSound, fitInto } = require('../src/models/blueprints/timeline_player.js');
    const tone = (n, v) => createMediaValue('audio', { samples: new Float32Array(n).fill(v), sampleRate: 100 });
    const list = createList('audio', [tone(200, 0.5), tone(100, 0.25)], ['a', 'b']);
    const sources = sourcesOf(list);
    assert(sources.a.duration === 2 && sources.b.kind === 'audio', 'sources from a list, named by its keys');
    const fresh = layoutTracks(null, sources);
    assert(fresh.length === 1 && fresh[0].kind === 'audio' && fresh[0].items.map((it) => `${it.source}@${it.at}`).join() === 'a@0,b@2',
        'wired sounds are laid end to end on a sound track');
    const edited = layoutTracks({ tracks: [{ id: 'a1', kind: 'audio', items: [{ id: 'x', source: 'b', at: 0.5, in: 0, out: 1 }] }], removed: ['a'] }, sources);
    assert(edited[0].items.length === 1 && edited[0].items[0].at === 0.5, 'a removed source stays out; a placed one stays where it was put');
    const it = { at: 1, in: 0, out: 2, fade: 0.5 };
    assert(presence(it, 0.9) === 0 && presence(it, 1.25) === 0.5 && presence(it, 2) === 1 && Math.abs(presence(it, 2.75) - 0.5) < 1e-9, 'fades ramp at both ends');
    const mixed = mixSound({ duration: 3, sources, tracks: fresh });
    assert(mixed.length === 144000 && Math.abs(mixed[24000] - 0.5) < 1e-6 && Math.abs(mixed[120000] - 0.25) < 1e-6, 'the sound is mixed at 48 kHz where each item plays');
    const f = fitInto(480, 480, 1280, 720);
    assert(f.ow === 720 && f.oh === 720 && f.ox === 280 && f.oy === 0, 'a square clip fits a wide frame, centred');
}

// Song Radio's sheets (models/blueprints/vocalise.js songSheet) and its step's shape.
function songChecks() {
    const { songSheet, vocaliseSheet } = require('../src/models/blueprints/vocalise.js');
    const { YUE2_SONGS_BLUEPRINT } = require('../src/models/blueprints/song_radio.js');
    const inst = songSheet('none', 'lo-fi hip hop', 7);
    assert(inst.name === '' && /\[Instrumental\]/.test(inst.sheet) && !/\[Chorus\]/.test(inst.sheet), 'no voice: an instrumental shape');
    const hum = songSheet('humming', 'lo-fi hip hop', 7);
    assert(hum.name === 'humming' && /\[Chorus\]\n\S/.test(hum.sheet) && /\[Verse\]\n\S/.test(hum.sheet), 'humming: sung chorus and verses');
    assert(songSheet('humming', 'lo-fi hip hop', 7).sheet === hum.sheet, 'a seed makes the same sheet');
    assert(songSheet('humming', 'lo-fi hip hop', 8).sheet !== hum.sheet, 'the next seed another');
    const hyb = songSheet('hybrid', 'synthwave', 3);
    assert(/\[Chorus\]\n\S/.test(hyb.sheet) && !/\[Verse\]/.test(hyb.sheet), 'hybrid: a sung chorus, instrumental verses');
    assert(songSheet('auto', 'orchestral, epic', 1).name === 'choir', 'auto picks a palette from the style');
    const own = songSheet('humming', 'folk', 1, '[verse]\nmy own words');
    assert(own.name === 'lyrics' && own.sheet === '[verse]\nmy own words\n', 'words of your own take the voice\'s place');
    assert(vocaliseSheet('none', 'x', 1) === null, 'the endless sheet stays null for none');
    assert(YUE2_SONGS_BLUEPRINT.kind === 'stream' && typeof YUE2_SONGS_BLUEPRINT.start === 'function' && typeof YUE2_SONGS_BLUEPRINT.open === 'function' &&
        YUE2_SONGS_BLUEPRINT.inputs.some((p) => p.name === 'tags' && p.space === 'yue2.tags'), 'songs: a stream step with an engine, and takes tags');
    assert(YUE2_SONGS_BLUEPRINT.inputs.some((p) => p.name === 'skip' && p.modality === 'event' && p.action === 'skip'), 'songs: Skip is an event input');
    const g = createStarterFlow('song-radio', 'YuE2-3B');
    assert(g.nodes.get('songs_1').blueprint === 'music.yue2_songs' && g.stage.primaryNodeId === 'songs_1', 'song-radio template');
    const toSongs = g.incomingEdges('songs_1').map((e) => `${g.getNode(e.fromNode).blueprint}>${e.toPort}`).sort().join(' ');
    assert(toSongs === 'event.button>more event.button>skip', `song-radio: Buttons wired to Skip and More (${toSongs})`);
    assert(g.outgoingEdges('songs_1').some((e) => g.getNode(e.toNode).blueprint === 'live.speakers'), 'song-radio: the music goes to Speakers');
    // A song's tag names its style before "#n", as a pad's blend names it before its percentage.
    const askedOf = require('../src/models/sounds_like.js').askedStyleOf;
    assert(askedOf('jazz trio #3') === 'jazz trio' && askedOf('jazz trio 62% · ambient 38%') === 'jazz trio' && askedOf('lo-fi hip hop · humming #2') === 'lo-fi hip hop', 'asked style of a tag');
}

// A pad's journey on a fake clock: even resampling, the puck moved at most every 4 s, the end reached.
function journeyChecks() {
    const { resamplePath, isJourneyStroke, pointAt, JourneyRunner } = require('../src/studio/live/journey.js');
    const path = resamplePath([[0, 0], [0.5, 0], [0.5, 1]], 4); // length 1.5: points at 0, 0.5, 1.0, 1.5
    assert(JSON.stringify(path) === JSON.stringify([[0, 0], [0.5, 0], [0.5, 0.5], [0.5, 1]]), `evenly spaced (${JSON.stringify(path)})`);
    assert(!isJourneyStroke([[0, 0], [0.01, 0], [0.02, 0]]) && isJourneyStroke(path), 'a click is not a journey');
    assert(JSON.stringify(pointAt(path, 0.5)) === JSON.stringify([0.5, 0.25]), 'halfway along');
    let now = 0;
    const value = { x: 0.9, y: 0.9, journey: { path, minutes: 1, loop: false } };
    const moves = [];
    const r = new JourneyRunner({ value: () => value, move: (v) => { moves.push([v.x, v.y]); Object.assign(value, v); }, now: () => now });
    r.start();
    clearInterval(r.timer); // driven by hand below
    assert(moves.length === 1 && moves[0][0] === 0 && moves[0][1] === 0, 'it starts at the path\'s start');
    for (now = 1000; now <= 3000; now += 1000) r.tick();
    assert(moves.length === 1, 'no move before 4 s');
    now = 30000; r.tick();
    assert(moves.length === 2 && moves[1][0] === 0.5 && moves[1][1] === 0.25 && Math.abs(r.f - 0.5) < 1e-9, `halfway at 30 s of a minute (${moves[1]})`);
    assert(value.journey.path === path, 'the journey stays on the value');
    now = 61000; r.tick();
    assert(r.f === 1 && value.x === 0.5 && value.y === 1 && r.timer === 0, 'it ends at the end, and stops');
}

async function main() {
    // 1. Multi-modal port & latent-space compatibility checks
    assert(canConnectPorts({ modality: 'image' }, { modality: 'image' }).ok, 'image -> image');
    assert(!canConnectPorts({ modality: 'audio' }, { modality: 'image' }).ok, 'audio -x-> image');
    assert(canConnectPorts({ modality: 'latent', space: 'sd15' }, { modality: 'latent', space: 'sd15' }).ok, 'sd15 -> sd15');
    assert(!canConnectPorts({ modality: 'latent', space: 'sd15' }, { modality: 'latent', space: 'flux' }).ok, 'sd15 -x-> flux');
    assert(canConnectPorts({ modality: 'mask' }, { modality: 'image' }).ok, 'mask -> image');
    console.log('[ok] IR modality & latent-space compatibility');

    await sessionChecks();
    streamPlayerChecks();
    journeyChecks();
    songChecks();
    await listChecks();
    await streamChecks();
    await eventChecks();
    timelineChecks();
    console.log('[ok] events: Buttons reach a model stream as its actions, Keep keeps what played; the music is paced to the clock');
    console.log('[ok] streams: stream steps tick in order, only on new input, with cached values handed in; a failure stops them');
    console.log('[ok] lists: a step runs per item, each item its own memo and settings (retake one line, edit one, insert one)');
    console.log('[ok] song radio: sheets per voice and seed, words of your own, its step and template');
    console.log('[ok] journeys: a drawn path, travelled over its minutes, the puck moved every 4 s');
    console.log('[ok] stream player: ring feed, playhead, the last seconds heard (also after stop)');
    console.log('[ok] live sessions: executor skips them, latest-value updates, playhead, actions, stream wire, stop');

    // 2. WeightResidencyCache LRU eviction & pinning
    {
        let disposed = [];
        const cache = new WeightResidencyCache({ budgetBytes: 100 });
        cache.put('m1', { modelId: 'm1', bytes: 60, pinned: true, value: {}, dispose: () => disposed.push('m1') });
        cache.put('m2', { modelId: 'm2', bytes: 35, pinned: false, value: {}, dispose: () => disposed.push('m2') });
        cache.put('m3', { modelId: 'm3', bytes: 35, pinned: false, value: {}, dispose: () => disposed.push('m3') });
        assert(disposed.length === 1 && disposed[0] === 'm2', `expected m2 evicted, got ${disposed}`);
        assert(cache.has('m1') && cache.has('m3'), 'pinned m1 and new m3 kept');
        cache.clear(true);
        assert(disposed.includes('m1') && disposed.includes('m3'), 'clear(true) disposes all');
    }
    console.log('[ok] WeightResidencyCache LRU + pinning');

    // 3. HardwareRouter warm-weight affinity & remote offload scoring
    {
        const router = new HardwareRouter();
        router.upsertNode({
            id: 'local', label: 'Local', kind: 'local', status: 'online', backend: 'vulkan',
            devices: [{ index: 0, backend: 'vulkan', currentBytes: 0, budgetBytes: 16e9 }],
        }, ['lcm-dreamshaper@0']);
        router.upsertNode({
            id: 'remote_4090', label: '2x4090', kind: 'remote', status: 'online', backend: 'cuda',
            devices: [
                { index: 0, backend: 'cuda', currentBytes: 0, budgetBytes: 24e9 },
                { index: 1, backend: 'cuda', currentBytes: 0, budgetBytes: 24e9 },
            ],
        }, ['flux-dev@1']);

        const rWarm = router.routeNode(
            { id: 'n1', params: { model: 'lcm-dreamshaper' }, placement: { mode: 'auto' } },
            { kind: 'model', estimatedVramBytes: 3e9 }
        );
        assert(rWarm.nodeId === 'local' && rWarm.warmHit === true, `expected warm local hit, got ${JSON.stringify(rWarm)}`);

        const rFlux = router.routeNode(
            { id: 'n2', params: { model: 'flux-dev' }, placement: { mode: 'auto' } },
            { kind: 'model', estimatedVramBytes: 12e9 }
        );
        assert(rFlux.nodeId === 'remote_4090' && rFlux.deviceIndex === 1 && rFlux.warmHit === true,
            `expected warm remote_4090:dev1 hit, got ${JSON.stringify(rFlux)}`);

        const rDet = router.routeNode(
            { id: 'n3', params: {}, placement: { mode: 'auto' } },
            { kind: 'deterministic', preferLocal: true }
        );
        assert(rDet.nodeId === 'local', `deterministic op should stay local, got ${rDet.nodeId}`);

        // Installed-model auto-routing: remote Vulkan node has model installed while local CUDA does not -> auto-routes remote!
        const router2 = new HardwareRouter();
        router2.upsertNode({
            id: 'local', label: 'WinCUDA', kind: 'local', status: 'online', backend: 'cuda',
            devices: [{ index: 0, backend: 'cuda', currentBytes: 0, budgetBytes: 12e9 }],
        }, [], []);
        router2.upsertNode({
            id: 'halo', label: 'Halo', kind: 'remote', status: 'online', backend: 'vulkan',
            devices: [{ index: 0, backend: 'vulkan', currentBytes: 0, budgetBytes: 71e9 }],
        }, [], ['lcm-dreamshaper', 'pixart-sigma']);
        const rInstalled = router2.routeNode(
            { id: 'synth_1', params: { model: 'lcm-dreamshaper' }, placement: { mode: 'auto' } },
            { kind: 'model', estimatedVramBytes: 3.4e9 }
        );
        assert(rInstalled.nodeId === 'halo', `expected auto-route to node with installed model 'halo', got ${rInstalled.nodeId}`);
    }
    console.log('[ok] HardwareRouter placement & warm-weight affinity');

    // 4. PNG provenance round-trip + external workflow import
    {
        const g = createStarterFlow('multimodal-studio');
        const prov = g.createProvenance('grade_1', { seed: 42 });
        const rgba = new Uint8Array(16 * 16 * 4).fill(180);
        const pngBytes = encodePngWithProvenance(rgba, 16, 16, prov, { comment: 'Overloom test' });
        const readBack = readPngProvenance(pngBytes);
        assert(readBack.format === 'overloom', `expected overloom format, got ${readBack.format}`);
        assert(readBack.graph instanceof FlowGraph && readBack.graph.nodes.size === g.nodes.size, 'graph restored cleanly');

        // External workflow PNG import test
        const extPng = bro.image.encodePng(rgba, 16, 16, 4, {
            text: {
                prompt: JSON.stringify({
                    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'lcm-dreamshaper' } },
                    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'red fox in snow' } },
                    '3': { class_type: 'KSampler', inputs: { seed: 777, steps: 6, cfg: 1.8 } },
                }),
            },
        });
        const extRead = readPngProvenance(extPng);
        assert(extRead.format === 'external-graph', `expected external-graph, got ${extRead.format}`);
        assert(extRead.provenance.seed === 777 && extRead.provenance.positive === 'red fox in snow', 'external metadata parsed');
        assert(extRead.graph.getNode('synth_1').params.seed === 777, 'translated into native FlowGraph');
    }
    console.log('[ok] PNG provenance round-trip + external workflow import');

    // 5. Worker Zero-Copy FabricHub + Content-Addressed Memoization
    const hub = new FabricHub({ useWorker: true, workerScript: 'worker.js' });
    try {
        const initInfo = await hub.init();
        assert(initInfo.nodes.length >= 1 && initInfo.blueprints.length >= 9, 'FabricHub initialized with blueprints');

        const g = createStarterFlow('multimodal-studio');
        const r1 = await hub.runFlow(g);
        assert(!r1.cancelled, 'run 1 completed');
        assert(r1.metrics.nodesExecuted === g.nodes.size, `expected all ${g.nodes.size} nodes executed, got ${r1.metrics.nodesExecuted}`);
        assert(r1.results.grade_1 && r1.results.grade_1.image, 'grade_1 image produced');
        assert(r1.results.clip_1 && r1.results.clip_1.clip.payload.frames.length === 12, 'clip_1 12 frames produced');
        assert(r1.results.audio_1 && r1.results.audio_1.audio.payload.peaks.length === 96, 'audio_1 waveform produced');
        assert(r1.results.scene_1 && r1.results.scene_1.depth, 'scene_1 3D depth produced');
        assert(r1.results.critic_1 && r1.results.critic_1.report.payload.score > 0.3, 'critic_1 score produced');

        const transferredTen = r1.results.grade_1.image.payload.tensor;
        if (bro.tensor && bro.tensor.available) {
            assert(transferredTen && !transferredTen.disposed && transferredTen.rows === 512 * 512 && transferredTen.cols === 4,
                'zero-copy GpuTensor transferred live from Worker to Main');
            transferredTen.dispose();
        }

        // Run 2: tweak ONLY downstream GPU Grade exposure -> upstream nodes MUST hit content-addressed cache!
        g.setNodeParam('grade_1', 'exposure', 0.35);
        const r2 = await hub.runFlow(g);
        assert(r2.metrics.nodesCached >= 4, `expected >=4 upstream nodes cached, got ${r2.metrics.nodesCached}`);
        assert(r2.metrics.nodesExecuted <= 4, `expected only downstream nodes re-executed, got ${r2.metrics.nodesExecuted}`);
        if (r2.results.grade_1.image.payload.tensor) r2.results.grade_1.image.payload.tensor.dispose();
        console.log(`[ok] Worker zero-copy + memoization (run1=${r1.metrics.totalElapsedMs}ms, run2=${r2.metrics.totalElapsedMs}ms, cached=${r2.metrics.nodesCached})`);

        // 6. Real Pure-JS SD 1.5 / LCM end-to-end generation (if local weights present on this machine)
        const localCat = hub.catalogs.get('local') || [];
        const hasLcm = localCat.some((m) => m.id === 'lcm-dreamshaper' && m.installed);
        if (hasLcm) {
            const sdGraph = createStarterFlow('sd15-lcm');
            sdGraph.setNodeParam('synth_1', 'width', 256);
            sdGraph.setNodeParam('synth_1', 'height', 256);
            sdGraph.setNodeParam('synth_1', 'steps', 2);
            sdGraph.setNodeParam('synth_1', 'seed', 42);
            let previewsSeen = 0;
            const unsub = hub.onEvent((evt) => {
                if (evt.type === 'node:preview') previewsSeen++;
            });
            const rSd = await hub.runFlow(sdGraph);
            unsub();
            assert(!rSd.cancelled && rSd.results.grade_1 && rSd.results.grade_1.image, 'SD 1.5 LCM flow produced image');
            assert(previewsSeen === 2, `expected 2 live step previews, got ${previewsSeen}`);
            const img = rSd.results.grade_1.image;
            assert(img.width === 256 && img.height === 256, 'SD 1.5 output dimensions 256x256');
            // Verify non-constant real image pixels
            let minV = 255, maxV = 0;
            for (let i = 0; i < img.payload.rgba.length; i += 4) {
                const v = img.payload.rgba[i];
                if (v < minV) minV = v;
                if (v > maxV) maxV = v;
            }
            assert(maxV - minV > 30, `SD 1.5 output should have real contrast (range=${maxV - minV})`);
            if (img.payload.tensor) img.payload.tensor.dispose();
            if (rSd.results.synth_1 && rSd.results.synth_1.latent && rSd.results.synth_1.latent.payload.tensor) {
                rSd.results.synth_1.latent.payload.tensor.dispose();
            }
            console.log(`[ok] Pure-JS SD 1.5 / LCM real checkpoint (${rSd.metrics.totalElapsedMs}ms, previews=${previewsSeen}, critic=${rSd.results.critic_1.report.payload.score})`);
        } else {
            console.log('[skip] lcm-dreamshaper weights not present locally');
        }
    } finally {
        hub.close();
    }
}

let _done = false;
let _err = null;
main().then(() => {
    console.log('ALL test_ir_and_fabric CHECKS PASSED');
    _done = true;
}).catch((err) => {
    console.error('test_ir_and_fabric FAILED:', err && err.stack ? err.stack : err);
    _err = err;
    _done = true;
});
assert(waitUntil(() => _done, 180000), 'test_ir_and_fabric timed out');
if (_err) assert(false, String(_err && _err.message ? _err.message : _err));
