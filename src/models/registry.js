// Overloom Model & Instrument Blueprint Registry.
// Leads with modern SOTA models (Qwen-Image 2.1, Sana 1.6B/600M, FLUX.1, Qwen3-TTS, TripoSplat, Qwen3)
// and clean, purpose-built workspaces (no toy placeholder sidebar widgets).

'use strict';

const { FlowGraph } = require('../ir/graph.js');
const { QWEN_TTS_BLUEPRINT, TRIPOSPLAT_BLUEPRINT } = require('./blueprints/modern_models.js');
const { IMAGE_GENERATE_BLUEPRINT } = require('./blueprints/image_generate.js');
const { EDGES_BLUEPRINT, RESIZE_BLUEPRINT, MASK_FROM_PICTURE_BLUEPRINT } = require('./blueprints/image_ops.js');
const { SD15_LCM_BLUEPRINT } = require('./blueprints/sd15_lcm.js');
const { DIT_PIXART_BLUEPRINT } = require('./blueprints/dit_pixart.js');
const {
    LLM_DIRECTOR_BLUEPRINT,
    LORA_STACK_BLUEPRINT,
    LOAD_IMAGE_BLUEPRINT,
    UPSCALE_SHARP_BLUEPRINT,
    AUDIO_FX_BLUEPRINT,
} = require('./blueprints/media_and_llm.js');
const {
    TEXT_PROMPT_BLUEPRINT,
    PROCEDURAL_FIELD_BLUEPRINT,
    GPU_GRADE_BLUEPRINT,
    MASK_SHAPE_BLUEPRINT,
    IMAGE_COMPOSITE_BLUEPRINT,
    SCENE3D_CAMERA_BLUEPRINT,
    CLIP_SEQUENCE_BLUEPRINT,
    AUDIO_SYNTH_BLUEPRINT,
    VISUAL_CRITIC_BLUEPRINT,
} = require('./blueprints/synth_instruments.js');
const {
    LOAD_AUDIO_BLUEPRINT,
    VOICE_OF_CLIP_BLUEPRINT,
    VOICE_BLUEPRINT,
    MIX_BLUEPRINT,
    SUM_BLUEPRINT,
    PAD_BLUEPRINT,
    MAP_BLUEPRINT,
} = require('./blueprints/vectors.js');
const { MUSIC_ATLAS_BLUEPRINT } = require('./blueprints/music_atlas.js');
const {
    VOICE_MATCH_BLUEPRINT,
    CLAP_BLUEPRINT,
    VECTOR_COSINE_BLUEPRINT,
    IMAGE_METER_BLUEPRINT,
    CLIP_BLUEPRINT,
} = require('./blueprints/meters.js');
const { MINT_BLUEPRINT, SAVED_BLUEPRINT } = require('./blueprints/mint.js');
const { YUE2_ENDLESS_BLUEPRINT, MUSIC_TAGS_BLUEPRINT } = require('./blueprints/live_music.js');
const { YUE2_SONGS_BLUEPRINT } = require('./blueprints/song_radio.js');
const { BUTTON_BLUEPRINT, EVERY_BLUEPRINT, KEEP_BLUEPRINT } = require('./blueprints/events.js');
const { SCRIPT_BLUEPRINT, COLLECT_BLUEPRINT, PICK_BLUEPRINT, JOIN_AUDIO_BLUEPRINT } = require('./blueprints/lists.js');
const { RECORDING_BLUEPRINT, MIC_BLUEPRINT, COMPUTER_AUDIO_BLUEPRINT, AUDIO_FX_LIVE_BLUEPRINT, SPEAKERS_BLUEPRINT } = require('./blueprints/live_audio.js');
const { CAMERA_BLUEPRINT, SCREEN_BLUEPRINT, WINDOW_BLUEPRINT, LIVE_LOOK_BLUEPRINT } = require('./blueprints/live_video.js');
const { CAPTIONS_BLUEPRINT, TEXT_ON_PICTURE_BLUEPRINT, LAYER_BLUEPRINT, MIX_SOUND_BLUEPRINT } = require('./blueprints/live_mix.js');
const { VIDEO_FILE_BLUEPRINT, TIMELINE_BLUEPRINT } = require('./blueprints/video_edit.js');
const { PLAY_TIMELINE_BLUEPRINT, RENDER_VIDEO_BLUEPRINT } = require('./blueprints/timeline_player.js');

class BlueprintRegistry {
    constructor() {
        this.map = new Map();
    }

    register(bp) {
        if (!bp || !bp.id) throw new Error('Blueprint requires an id');
        this.map.set(bp.id, bp);
        return this;
    }

    get(id) {
        return this.map.get(id) || null;
    }

    list() {
        return Array.from(this.map.values());
    }

    describeAll() {
        return this.list().map((bp) => ({
            id: bp.id,
            version: bp.version || '1.0.0',
            title: bp.title || bp.id,
            category: bp.category || 'General',
            kind: bp.kind || 'deterministic',
            preferLocal: Boolean(bp.preferLocal),
            modality: bp.modality || 'data',
            modelFilter: bp.modelFilter || null,
            estimatedVramBytes: bp.estimatedVramBytes || 0,
            description: bp.description || '',
            inputs: bp.inputs || [],
            outputs: bp.outputs || [],
            // A param's live options are a function of the machine (the apps playing sound):
            // the page asks its own registry for them; the descriptor only says so.
            params: (bp.params || []).map((p) => {
                if (typeof p.liveOptions !== 'function') return p;
                const copy = Object.assign({}, p, { liveOptions: true });
                return copy;
            }),
            streams: bp.streams || [],
            defaultInlineLang: bp.defaultInlineLang || null,
            defaultInlineSource: bp.defaultInlineSource || null,
        }));
    }
}

function createDefaultRegistry() {
    const reg = new BlueprintRegistry();
    reg.register(IMAGE_GENERATE_BLUEPRINT)
       .register(QWEN_TTS_BLUEPRINT)
       .register(TRIPOSPLAT_BLUEPRINT)
       .register(LLM_DIRECTOR_BLUEPRINT)
       .register(TEXT_PROMPT_BLUEPRINT)
       .register(LOAD_IMAGE_BLUEPRINT)
       .register(GPU_GRADE_BLUEPRINT)
       .register(UPSCALE_SHARP_BLUEPRINT)
       .register(MASK_SHAPE_BLUEPRINT)
       .register(IMAGE_COMPOSITE_BLUEPRINT)
       .register(LORA_STACK_BLUEPRINT)
       .register(AUDIO_FX_BLUEPRINT)
       .register(CLIP_SEQUENCE_BLUEPRINT)
       .register(DIT_PIXART_BLUEPRINT)
       .register(SD15_LCM_BLUEPRINT)
       .register(PROCEDURAL_FIELD_BLUEPRINT)
       .register(SCENE3D_CAMERA_BLUEPRINT)
       .register(AUDIO_SYNTH_BLUEPRINT)
       .register(VISUAL_CRITIC_BLUEPRINT)
       .register(LOAD_AUDIO_BLUEPRINT)
       .register(VOICE_OF_CLIP_BLUEPRINT)
       .register(VOICE_BLUEPRINT)
       .register(MIX_BLUEPRINT)
       .register(SUM_BLUEPRINT)
       .register(PAD_BLUEPRINT)
       .register(MAP_BLUEPRINT)
       .register(MUSIC_TAGS_BLUEPRINT)
       .register(MUSIC_ATLAS_BLUEPRINT)
       .register(YUE2_ENDLESS_BLUEPRINT)
       .register(YUE2_SONGS_BLUEPRINT)
       .register(BUTTON_BLUEPRINT)
       .register(EVERY_BLUEPRINT)
       .register(KEEP_BLUEPRINT)
       .register(VOICE_MATCH_BLUEPRINT)
       .register(CLAP_BLUEPRINT)
       .register(VECTOR_COSINE_BLUEPRINT)
       .register(IMAGE_METER_BLUEPRINT)
       .register(CLIP_BLUEPRINT)
       .register(MINT_BLUEPRINT)
       .register(SAVED_BLUEPRINT)
       .register(SCRIPT_BLUEPRINT)
       .register(COLLECT_BLUEPRINT)
       .register(PICK_BLUEPRINT)
       .register(JOIN_AUDIO_BLUEPRINT)
       .register(MIC_BLUEPRINT)
       .register(COMPUTER_AUDIO_BLUEPRINT)
       .register(AUDIO_FX_LIVE_BLUEPRINT)
       .register(SPEAKERS_BLUEPRINT)
       .register(CAMERA_BLUEPRINT)
       .register(SCREEN_BLUEPRINT)
       .register(WINDOW_BLUEPRINT)
       .register(LIVE_LOOK_BLUEPRINT)
       .register(RECORDING_BLUEPRINT)
       .register(CAPTIONS_BLUEPRINT)
       .register(TEXT_ON_PICTURE_BLUEPRINT)
       .register(LAYER_BLUEPRINT)
       .register(MIX_SOUND_BLUEPRINT)
       .register(VIDEO_FILE_BLUEPRINT)
       .register(TIMELINE_BLUEPRINT)
       .register(PLAY_TIMELINE_BLUEPRINT)
       .register(RENDER_VIDEO_BLUEPRINT)
       .register(EDGES_BLUEPRINT)
       .register(RESIZE_BLUEPRINT)
       .register(MASK_FROM_PICTURE_BLUEPRINT);
    return reg;
}

/**
 * Clean, purpose-built workspaces (default: Create Image with Sana / Qwen-Image 2.1 / FLUX).
 */
function createStarterFlow(template = 'create-image', preferredModel = null) {
    if (template === 'edit-image') {
        const g = new FlowGraph({ name: 'Edit Image (Qwen-Image 2.1)' });
        const nLoad = g.addNode({
            id: 'load_1',
            blueprint: 'image.load_file',
            title: 'Source Image',
            x: 60, y: 120,
            params: { path: '' },
        });
        const nGen = g.addNode({
            id: 'gen_1',
            blueprint: 'image.generate',
            title: 'Qwen-Image 2.1 Edit',
            x: 360, y: 110,
            params: {
                model: preferredModel || 'qwen-image-2.1',
                prompt: 'relight the scene at sunset with warm golden reflections and dramatic sky',
                negative: '',
                resolution: '768x768',
                steps: 12,
                guidance: 4.0,
                seed: 42,
            },
        });
        const nGrade = g.addNode({
            id: 'grade_1',
            blueprint: 'image.gpu_grade',
            title: 'GPU Grade',
            x: 680, y: 110,
            params: { exposure: 0.0, contrast: 1.04, saturation: 1.04, gamma: 1.0, vignette: 0.1 },
            inlineLang: 'bk',
            inlineSource: GPU_GRADE_BLUEPRINT.defaultInlineSource,
        });
        g.addEdge({ fromNode: nLoad.id, fromPort: 'image', toNode: nGen.id, toPort: 'referenceImage' });
        g.addEdge({ fromNode: nGen.id, fromPort: 'image', toNode: nGrade.id, toPort: 'image' });
        g.stage.primaryNodeId = nGrade.id;
        g.promoted = [
            { nodeId: nGen.id, key: 'prompt', label: 'What to change', role: 'prompt' },
            { nodeId: nLoad.id, key: 'path', label: 'Photo', role: 'source' },
            { nodeId: nGen.id, key: 'model', label: 'Model' },
            { nodeId: nGen.id, key: 'resolution', label: 'Size' },
            { nodeId: nGen.id, key: 'seed', label: 'Seed' },
            { nodeId: nGen.id, key: 'controls', label: 'Model controls' },
            { nodeId: nGen.id, key: 'steps', label: 'Steps', advanced: true, hint: 'More steps refine detail; each one adds time.' },
            { nodeId: nGen.id, key: 'guidance', label: 'Prompt strength', advanced: true, hint: 'How closely the edit follows your words.' },
            { nodeId: nGrade.id, key: 'exposure', label: 'Exposure', group: 'look' },
            { nodeId: nGrade.id, key: 'contrast', label: 'Contrast', group: 'look' },
            { nodeId: nGrade.id, key: 'saturation', label: 'Saturation', group: 'look' },
        ];
        return g;
    }

    // A music stream's listening parts: Speakers, and Buttons on the Stage (Keep the last
    // 30 s, or the song on air; Skip and More for songs) with its status.
    const listen = (g, music, { songs = false } = {}) => {
        const at = (dx, dy) => ({ x: music.x + dx, y: music.y + dy });
        const speakers = g.addNode(Object.assign({ id: 'speakers_1', blueprint: 'live.speakers', title: 'Speakers', params: { volume: 0.8 } }, at(300, 0)));
        g.addEdge({ fromNode: music.id, fromPort: 'music', toNode: speakers.id, toPort: 'audio' });
        const button = (id, label, key, dy) => g.addNode(Object.assign({ id, blueprint: 'event.button', title: label, params: { label, key } }, at(-280, dy)));
        const keepBtn = button('keep_btn', 'Keep', 'k', 300);
        const keep = g.addNode(Object.assign({ id: 'keep_1', blueprint: 'event.keep', title: 'Keep', params: { seconds: 30 } }, at(300, 220)));
        g.addEdge({ fromNode: music.id, fromPort: songs ? 'song' : 'music', toNode: keep.id, toPort: 'what' });
        g.addEdge({ fromNode: keepBtn.id, fromPort: 'event', toNode: keep.id, toPort: 'when' });
        const panels = [{ nodeId: music.id, key: songs ? 'songs' : 'playing', label: songs ? 'Songs' : 'Playing' }];
        if (songs) {
            const skip = button('skip_btn', 'Skip', 's', 120);
            const more = button('more_btn', 'More like this', 'm', 210);
            g.addEdge({ fromNode: skip.id, fromPort: 'event', toNode: music.id, toPort: 'skip' });
            g.addEdge({ fromNode: more.id, fromPort: 'event', toNode: music.id, toPort: 'more' });
            panels.push({ nodeId: skip.id, key: 'press' }, { nodeId: more.id, key: 'press' });
        }
        panels.push({ nodeId: keepBtn.id, key: 'press' });
        return panels;
    };

    if (template === 'endless-music') {
        const g = new FlowGraph({ name: 'Endless Music (YuE2)' });
        const nMusic = g.addNode({
            id: 'music_1',
            blueprint: 'music.yue2_endless',
            title: 'Endless Music',
            x: 140, y: 120,
            params: {
                model: preferredModel || 'YuE2-3B',
                style: 'lo-fi hip hop, mellow electric piano, soft drums, warm tape saturation',
                energy: 0, density: 0, timbre: 0, groove: 0, valence: 0, electronic: 0,
                arrangement: 0, texture: 0, percussion: 0, seed: 1,
            },
        });
        g.stage.primaryNodeId = nMusic.id;
        g.stage.panels = listen(g, nMusic);
        g.promoted = [
            { nodeId: nMusic.id, key: 'style', label: 'Style', role: 'prompt' },
            { nodeId: nMusic.id, key: 'model', label: 'Music model' },
            { nodeId: nMusic.id, key: 'voice', label: 'Wordless voice' },
            { nodeId: nMusic.id, key: 'energy', label: 'Energy', group: 'feel' },
            { nodeId: nMusic.id, key: 'valence', label: 'Melancholic ↔ uplifting', group: 'feel' },
            { nodeId: nMusic.id, key: 'electronic', label: 'Acoustic ↔ electronic', group: 'feel' },
            { nodeId: nMusic.id, key: 'density', label: 'Sparse ↔ full band', group: 'feel' },
            { nodeId: nMusic.id, key: 'timbre', label: 'Warm ↔ bright', group: 'feel' },
            { nodeId: nMusic.id, key: 'groove', label: 'Drifting ↔ tight groove', group: 'feel' },
            { nodeId: nMusic.id, key: 'arrangement', label: 'Arrangement change', advanced: true },
            { nodeId: nMusic.id, key: 'texture', label: 'Texture', advanced: true },
            { nodeId: nMusic.id, key: 'percussion', label: 'Percussion', advanced: true },
            { nodeId: nMusic.id, key: 'seed', label: 'Seed', advanced: true, hint: 'Taken when it starts.' },
            { nodeId: nMusic.id, key: 'score', label: 'Lock to a score (ABC)', advanced: true },
        ];
        return g;
    }

    if (template === 'song-radio') {
        const g = new FlowGraph({ name: 'Song Radio (YuE2)' });
        const nSongs = g.addNode({
            id: 'songs_1',
            blueprint: 'music.yue2_songs',
            title: 'Songs',
            x: 340, y: 120,
            params: { model: preferredModel || 'YuE2-3B', voice: 'none', seed: 1 },
        });
        g.stage.primaryNodeId = nSongs.id;
        g.stage.panels = listen(g, nSongs, { songs: true });
        g.promoted = [
            { nodeId: nSongs.id, key: 'style', label: 'Station', role: 'prompt' },
            { nodeId: nSongs.id, key: 'model', label: 'Music model' },
            { nodeId: nSongs.id, key: 'voice', label: 'Wordless voice' },
            { nodeId: nSongs.id, key: 'lyrics', label: 'Words of your own' },
            { nodeId: nSongs.id, key: 'energy', label: 'Energy', group: 'feel' },
            { nodeId: nSongs.id, key: 'valence', label: 'Melancholic ↔ uplifting', group: 'feel' },
            { nodeId: nSongs.id, key: 'electronic', label: 'Acoustic ↔ electronic', group: 'feel' },
            { nodeId: nSongs.id, key: 'density', label: 'Sparse ↔ full band', group: 'feel' },
            { nodeId: nSongs.id, key: 'seed', label: 'Seed', advanced: true },
        ];
        return g;
    }

    if (template === 'music-map') {
        const model = preferredModel || 'YuE2-3B';
        const g = new FlowGraph({ name: 'Music Map (YuE2)' });
        const atlas = g.addNode({ id: 'atlas_1', blueprint: 'music.atlas', title: 'Style Atlas', x: 60, y: 200, params: { model } });
        const map = g.addNode({ id: 'map_1', blueprint: 'vector.map', title: 'Map', x: 320, y: 200, params: { spots: [{ x: 0.5, y: 0.5 }] } });
        const music = g.addNode({
            id: 'music_1', blueprint: 'music.yue2_endless', title: 'Endless Music', x: 580, y: 200,
            params: {
                model, style: '', pace: 'quick', seed: 1,
                energy: 0, density: 0, timbre: 0, groove: 0, valence: 0, electronic: 0, arrangement: 0, texture: 0, percussion: 0,
            },
        });
        g.addEdge({ fromNode: atlas.id, fromPort: 'landmarks', toNode: map.id, toPort: 'landmarks' });
        g.addEdge({ fromNode: map.id, fromPort: 'vector', toNode: music.id, toPort: 'tags' });
        g.stage.primaryNodeId = music.id;
        g.stage.panels = [{ nodeId: map.id, key: 'spots', label: 'Drag a spot across the styles · click to add one · double-click to remove' }, ...listen(g, music)];
        g.promoted = [
            { nodeId: music.id, key: 'model', label: 'Music model' },
            { nodeId: music.id, key: 'energy', label: 'Energy', group: 'feel' },
            { nodeId: music.id, key: 'valence', label: 'Melancholic ↔ uplifting', group: 'feel' },
            { nodeId: music.id, key: 'density', label: 'Sparse ↔ full band', group: 'feel' },
            { nodeId: music.id, key: 'groove', label: 'Drifting ↔ tight groove', group: 'feel' },
            { nodeId: atlas.id, key: 'styles', label: 'Styles on the map', advanced: true, hint: 'One per line; they are placed by how the model hears them.' },
            { nodeId: music.id, key: 'pace', label: 'Pace', advanced: true },
            { nodeId: music.id, key: 'seed', label: 'Seed', advanced: true, hint: 'Taken when it starts.' },
        ];
        return g;
    }

    if (template === 'music-pad') {
        const model = preferredModel || 'YuE2-3B';
        const g = new FlowGraph({ name: 'Music Pad (YuE2)' });
        const corners = [
            ['a', 'lo-fi hip hop, dusty drums, mellow keys', 60, 40],
            ['b', 'synthwave, analog synthesizer, driving bass', 60, 170],
            ['c', 'ambient, warm pads, slow evolving texture', 60, 300],
            ['d', 'jazz trio, upright bass, brushed drums, piano', 60, 430],
        ];
        for (const [port, text, x, y] of corners) {
            g.addNode({ id: `tags_${port}`, blueprint: 'music.tags', title: 'Corner style', x, y, params: { model, text } });
        }
        const pad = g.addNode({ id: 'pad_1', blueprint: 'vector.pad', title: 'Corner Pad', x: 340, y: 220, params: { puck: { x: 0.5, y: 0.5 } } });
        const music = g.addNode({
            id: 'music_1',
            blueprint: 'music.yue2_endless',
            title: 'Endless Music',
            x: 600, y: 200,
            params: {
                model, style: '', pace: 'quick', seed: 1,
                energy: 0, density: 0, timbre: 0, groove: 0, valence: 0, electronic: 0, arrangement: 0, texture: 0, percussion: 0,
            },
        });
        for (const [port] of corners) g.addEdge({ fromNode: `tags_${port}`, fromPort: 'tags', toNode: pad.id, toPort: port });
        g.addEdge({ fromNode: pad.id, fromPort: 'vector', toNode: music.id, toPort: 'tags' });
        g.stage.primaryNodeId = music.id;
        g.stage.panels = [{ nodeId: pad.id, key: 'puck', label: 'Drag between the four styles' }, ...listen(g, music)];
        g.promoted = [
            { nodeId: music.id, key: 'model', label: 'Music model' },
            ...corners.map(([port], i) => ({ nodeId: `tags_${port}`, key: 'text', label: ['Top left', 'Top right', 'Bottom left', 'Bottom right'][i] })),
            { nodeId: music.id, key: 'energy', label: 'Energy', group: 'feel' },
            { nodeId: music.id, key: 'valence', label: 'Melancholic ↔ uplifting', group: 'feel' },
            { nodeId: music.id, key: 'density', label: 'Sparse ↔ full band', group: 'feel' },
            { nodeId: music.id, key: 'groove', label: 'Drifting ↔ tight groove', group: 'feel' },
            { nodeId: music.id, key: 'pace', label: 'Pace', advanced: true },
            { nodeId: music.id, key: 'seed', label: 'Seed', advanced: true, hint: 'Taken when it starts.' },
        ];
        return g;
    }

    if (template === 'voice-blend') {
        // A research flow: blend two voices, speak the blend, and measure it. Variations
        // over the blend's amount chart how the voice moves from A to B.
        const model = preferredModel || '0.6B-Base';
        const g = new FlowGraph({ name: 'Voice Blend (Qwen3-TTS)' });
        const va = g.addNode({ id: 'voice_a', blueprint: 'vector.voice', title: 'Voice A', x: 40, y: 60, params: { model, controls: { voice: [-1.5, 0.8] } } });
        const vb = g.addNode({ id: 'voice_b', blueprint: 'vector.voice', title: 'Voice B', x: 40, y: 260, params: { model, controls: { voice: [1.5, -0.8] } } });
        const mix = g.addNode({ id: 'blend_1', blueprint: 'vector.mix', title: 'Blend', x: 300, y: 160, params: { amount: 0.5 } });
        const tts = g.addNode({
            id: 'tts_1', blueprint: 'audio.qwen_tts', title: 'Speak the blend', x: 540, y: 140,
            params: { model, script: 'The quick brown fox jumps over the lazy dog, then naps in the afternoon sun.', language: 'english', temperature: 0.3, seed: 7 },
        });
        const match = g.addNode({ id: 'match_a', blueprint: 'meter.voice_match', title: 'Like voice A', x: 820, y: 60, params: { model } });
        const matchB = g.addNode({ id: 'match_b', blueprint: 'meter.voice_match', title: 'Like voice B', x: 820, y: 260, params: { model } });
        g.addEdge({ fromNode: va.id, fromPort: 'voice', toNode: mix.id, toPort: 'a' });
        g.addEdge({ fromNode: vb.id, fromPort: 'voice', toNode: mix.id, toPort: 'b' });
        g.addEdge({ fromNode: mix.id, fromPort: 'vector', toNode: tts.id, toPort: 'voice' });
        for (const [m, v] of [[match, va], [matchB, vb]]) {
            g.addEdge({ fromNode: tts.id, fromPort: 'audio', toNode: m.id, toPort: 'audio' });
            g.addEdge({ fromNode: v.id, fromPort: 'voice', toNode: m.id, toPort: 'voice' });
        }
        g.stage.primaryNodeId = tts.id;
        g.promoted = [
            { nodeId: tts.id, key: 'script', label: 'Script', role: 'prompt' },
            { nodeId: mix.id, key: 'amount', label: 'A ↔ B', hint: 'Make variations over this to chart the blend.' },
            { nodeId: va.id, key: 'controls', label: 'Voice A' },
            { nodeId: vb.id, key: 'controls', label: 'Voice B' },
            { nodeId: tts.id, key: 'model', label: 'Voice model', advanced: true },
            { nodeId: tts.id, key: 'seed', label: 'Seed', advanced: true },
        ];
        return g;
    }

    if (template === 'voice-direction') {
        // Mint, sweep, meter: a direction from two examples, carried to another speaker,
        // swept by how much, measured by how it sounds and whether the speaker stays.
        const model = preferredModel || '0.6B-Base';
        const g = new FlowGraph({ name: 'Voice Direction (Qwen3-TTS)' });
        const from = g.addNode({ id: 'from_1', blueprint: 'vector.voice', title: 'Example: as is', x: 40, y: 40, params: { model, controls: { voice: [-1.5, 0.8] } } });
        const to = g.addNode({ id: 'to_1', blueprint: 'vector.voice', title: 'Example: changed', x: 40, y: 200, params: { model, controls: { voice: [-1.5, 0.8], 'emotion:HAP': 3 } } });
        const mint = g.addNode({ id: 'mint_1', blueprint: 'vector.mint', title: 'Mint the change', x: 290, y: 120, params: { mode: 'raw', name: '' } });
        const target = g.addNode({ id: 'target_1', blueprint: 'vector.voice', title: 'Another speaker', x: 290, y: 320, params: { model, controls: { voice: [1.2, -0.6] } } });
        const apply = g.addNode({ id: 'apply_1', blueprint: 'vector.sum', title: 'Apply it', x: 540, y: 200, params: { weightA: 1, weightB: 1 } });
        const tts = g.addNode({
            id: 'tts_1', blueprint: 'audio.qwen_tts', title: 'Speak', x: 780, y: 180,
            params: { model, script: 'I just heard the news about the garden, and honestly, I did not expect it at all.', language: 'english', temperature: 0.3, seed: 7 },
        });
        const sounds = g.addNode({
            id: 'clap_1', blueprint: 'meter.clap', title: 'Sounds changed', x: 1040, y: 80,
            params: { prompt: 'a happy cheerful voice', against: 'a sad voice\na calm neutral voice\nan angry voice', report: 'share' },
        });
        const same = g.addNode({ id: 'same_1', blueprint: 'meter.voice_match', title: 'Still the speaker', x: 1040, y: 300, params: { model } });
        g.addEdge({ fromNode: from.id, fromPort: 'voice', toNode: mint.id, toPort: 'a' });
        g.addEdge({ fromNode: to.id, fromPort: 'voice', toNode: mint.id, toPort: 'b' });
        g.addEdge({ fromNode: target.id, fromPort: 'voice', toNode: apply.id, toPort: 'a' });
        g.addEdge({ fromNode: mint.id, fromPort: 'direction', toNode: apply.id, toPort: 'b' });
        g.addEdge({ fromNode: apply.id, fromPort: 'vector', toNode: tts.id, toPort: 'voice' });
        g.addEdge({ fromNode: tts.id, fromPort: 'audio', toNode: sounds.id, toPort: 'audio' });
        g.addEdge({ fromNode: tts.id, fromPort: 'audio', toNode: same.id, toPort: 'audio' });
        g.addEdge({ fromNode: target.id, fromPort: 'voice', toNode: same.id, toPort: 'voice' });
        g.stage.primaryNodeId = tts.id;
        g.promoted = [
            { nodeId: tts.id, key: 'script', label: 'Script', role: 'prompt' },
            { nodeId: apply.id, key: 'weightB', label: 'How much of the change', hint: 'Make variations over this to chart it.' },
            { nodeId: to.id, key: 'controls', label: 'The change (example)' },
            { nodeId: target.id, key: 'controls', label: 'Carried to' },
            { nodeId: sounds.id, key: 'prompt', label: 'Measure: sounds like' },
            { nodeId: mint.id, key: 'name', label: 'Keep the direction as', advanced: true },
            { nodeId: from.id, key: 'controls', label: 'The example as is', advanced: true },
            { nodeId: tts.id, key: 'seed', label: 'Seed', advanced: true },
        ];
        return g;
    }

    if (template === 'image-dials') {
        // A research flow for a model's dials: one picture, measured as CLIP sees its
        // style and by its own statistics; Variations over a dial charts what it does.
        const g = new FlowGraph({ name: 'Image Dials (Krea 2)' });
        const gen = g.addNode({
            id: 'gen_1', blueprint: 'image.generate', title: 'Picture', x: 60, y: 160,
            params: {
                model: preferredModel || 'krea-2-turbo',
                prompt: 'a photograph of a red fox resting in a snowy birch forest at dawn, 85mm lens',
                negative: '', resolution: '512x512', steps: 8, guidance: 1, seed: 42, controls: {},
            },
        });
        const style = g.addNode({
            id: 'style_1', blueprint: 'meter.clip', title: 'Stylized', x: 400, y: 40,
            params: { prompt: 'a stylized painterly illustration', against: 'a realistic photograph', report: 'similarity' },
        });
        const sharp = g.addNode({ id: 'sharp_1', blueprint: 'meter.image', title: 'Sharpness', x: 400, y: 200, params: { stat: 'sharpness' } });
        const colour = g.addNode({ id: 'colour_1', blueprint: 'meter.image', title: 'Colourfulness', x: 400, y: 340, params: { stat: 'colourfulness' } });
        for (const m of [style, sharp, colour]) g.addEdge({ fromNode: gen.id, fromPort: 'image', toNode: m.id, toPort: 'image' });
        g.stage.primaryNodeId = gen.id;
        g.promoted = [
            { nodeId: gen.id, key: 'prompt', label: 'Prompt', role: 'prompt' },
            { nodeId: gen.id, key: 'model', label: 'Model' },
            { nodeId: gen.id, key: 'controls', label: 'Model controls', hint: 'Make variations over any of these to chart what it does.' },
            { nodeId: style.id, key: 'prompt', label: 'Measure: looks like' },
            { nodeId: style.id, key: 'against', label: 'Rather than' },
            { nodeId: gen.id, key: 'seed', label: 'Seed', advanced: true },
            { nodeId: gen.id, key: 'steps', label: 'Steps', advanced: true },
            { nodeId: gen.id, key: 'resolution', label: 'Size', advanced: true },
        ];
        return g;
    }

    if (template === 'voice-speech') {
        const g = new FlowGraph({ name: 'Voice & Speech (Qwen3-TTS)' });
        const nTts = g.addNode({
            id: 'tts_1',
            blueprint: 'audio.qwen_tts',
            title: 'Qwen3-TTS VoiceDesign',
            x: 120, y: 120,
            params: {
                model: preferredModel || 'qwen3-tts-1.7b-voicedesign',
                script: 'Welcome to Overloom. Every model runs on the best available hardware, locally or across your network.',
                instruct: 'A warm, articulate studio narrator speaking calmly with clear diction.',
                language: 'english',
                temperature: 0.55,
                seed: 42,
            },
        });
        g.stage.primaryNodeId = nTts.id;
        g.promoted = [
            { nodeId: nTts.id, key: 'script', label: 'Script', role: 'prompt' },
            { nodeId: nTts.id, key: 'instruct', label: 'Voice', hint: 'Describe who is speaking and how: age, tone, pace, mood.' },
            { nodeId: nTts.id, key: 'model', label: 'Voice model' },
            { nodeId: nTts.id, key: 'language', label: 'Language' },
            { nodeId: nTts.id, key: 'temperature', label: 'Expressiveness', hint: 'Low is steady and even; high is livelier and less predictable.' },
            { nodeId: nTts.id, key: 'controls', label: 'Voice controls' },
            { nodeId: nTts.id, key: 'seed', label: 'Seed', advanced: true },
        ];
        return g;
    }

    if (template === 'llm-directed') {
        const g = new FlowGraph({ name: 'LLM-Directed Image' });
        const nDir = g.addNode({
            id: 'director_1',
            blueprint: 'text.llm_director',
            title: 'LLM Prompt Director',
            x: 50, y: 120,
            params: {
                model: 'Qwen3-0.6B',
                brief: 'quiet cedar pavilion overlooking a misty mountain lake at golden hour',
                tone: 'architectural',
                maxTokens: 64,
                seed: 42,
            },
        });
        const nGen = g.addNode({
            id: 'gen_1',
            blueprint: 'image.generate',
            title: 'Image Generator',
            x: 350, y: 110,
            params: {
                model: preferredModel || 'sana-600m',
                prompt: '',
                negative: '',
                resolution: '512x512',
                steps: 12,
                guidance: 4.5,
                seed: 42,
            },
        });
        const nUp = g.addNode({
            id: 'upscale_1',
            blueprint: 'image.upscale_sharp',
            title: 'Upscale & Sharpen',
            x: 660, y: 110,
            params: { scale: '2', sharpen: 0.35 },
        });
        g.addEdge({ fromNode: nDir.id, fromPort: 'text', toNode: nGen.id, toPort: 'prompt' });
        g.addEdge({ fromNode: nGen.id, fromPort: 'image', toNode: nUp.id, toPort: 'image' });
        g.stage.primaryNodeId = nUp.id;
        g.promoted = [
            { nodeId: nDir.id, key: 'brief', label: 'Your idea', role: 'prompt' },
            { nodeId: nDir.id, key: 'tone', label: 'Style' },
            { nodeId: nGen.id, key: 'model', label: 'Image model' },
            { nodeId: nGen.id, key: 'resolution', label: 'Size' },
            { nodeId: nGen.id, key: 'seed', label: 'Seed' },
            { nodeId: nGen.id, key: 'controls', label: 'Model controls' },
            { nodeId: nDir.id, key: 'model', label: 'Writer model', advanced: true, hint: 'The language model that expands your idea into art direction.' },
            { nodeId: nGen.id, key: 'steps', label: 'Steps', advanced: true, hint: 'More steps refine detail; each one adds time.' },
        ];
        return g;
    }

    if (template === 'image-to-3d') {
        const g = new FlowGraph({ name: 'Image to 3D (TripoSplat)' });
        const nGen = g.addNode({
            id: 'gen_1',
            blueprint: 'image.generate',
            title: 'Concept Image',
            x: 80, y: 120,
            params: {
                model: preferredModel || 'sana-600m',
                prompt: 'minimalist ceramic espresso machine centered on a clean studio background, isometric product photography',
                negative: '',
                resolution: '512x512',
                steps: 12,
                guidance: 4.5,
                seed: 42,
            },
        });
        const n3d = g.addNode({
            id: 'splat_1',
            blueprint: 'scene3d.triposplat',
            title: 'TripoSplat 3D',
            x: 420, y: 120,
            params: { model: 'triposplat', steps: 12, numGaussians: '131072', removeBackground: true },
        });
        g.addEdge({ fromNode: nGen.id, fromPort: 'image', toNode: n3d.id, toPort: 'image' });
        g.stage.primaryNodeId = n3d.id;
        g.promoted = [
            { nodeId: nGen.id, key: 'prompt', label: 'Describe the object', role: 'prompt' },
            { nodeId: nGen.id, key: 'model', label: 'Picture model', hint: 'Pictures the object first; the 3D model is built from that picture.' },
            { nodeId: nGen.id, key: 'seed', label: 'Seed' },
            { nodeId: nGen.id, key: 'controls', label: 'Picture controls', advanced: true },
            { nodeId: n3d.id, key: 'numGaussians', label: 'Point count' },
            { nodeId: n3d.id, key: 'removeBackground', label: 'Remove background' },
            { nodeId: n3d.id, key: 'steps', label: 'Detail steps', advanced: true },
            { nodeId: nGen.id, key: 'steps', label: 'Picture steps', advanced: true },
        ];
        return g;
    }

    // Legacy alias support for existing tests
    if (template === 'sd15-lcm') {
        const g = new FlowGraph({ name: 'SD 1.5 / LCM (Pure JS)' });
        const nPrompt = g.addNode({
            id: 'prompt_1',
            blueprint: 'text.prompt',
            title: 'Prompt',
            x: 50, y: 120,
            params: { text: 'minimalist architectural courtyard in warm sunlight', negative: '', style: 'none' },
        });
        const nSynth = g.addNode({
            id: 'synth_1',
            blueprint: 'image.sd15_lcm',
            title: 'SD 1.5 / LCM',
            x: 340, y: 110,
            params: { model: 'lcm-dreamshaper', scheduler: 'lcm', width: 512, height: 512, steps: 4, cfg: 1.0, seed: 42 },
        });
        const nGrade = g.addNode({
            id: 'grade_1',
            blueprint: 'image.gpu_grade',
            title: 'GPU Grade',
            x: 660, y: 110,
            params: { exposure: 0.05, contrast: 1.06, saturation: 1.05, gamma: 1.0, vignette: 0.2 },
            inlineLang: 'bk',
            inlineSource: GPU_GRADE_BLUEPRINT.defaultInlineSource,
        });
        const nCritic = g.addNode({ id: 'critic_1', blueprint: 'critic.visual', title: 'Visual Critic', x: 960, y: 110, params: { minScore: 0.65 } });
        g.addEdge({ fromNode: nPrompt.id, fromPort: 'text', toNode: nSynth.id, toPort: 'prompt' });
        g.addEdge({ fromNode: nSynth.id, fromPort: 'image', toNode: nGrade.id, toPort: 'image' });
        g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nCritic.id, toPort: 'image' });
        g.stage.primaryNodeId = nGrade.id;
        return g;
    }

    if (template === 'pixart-dit') {
        const g = new FlowGraph({ name: 'PixArt-Sigma DiT (Pure JS)' });
        const nPrompt = g.addNode({ id: 'prompt_1', blueprint: 'text.prompt', title: 'Prompt', x: 50, y: 120, params: { text: 'alpine observatory under an indigo sky', negative: '', style: 'none' } });
        const nDit = g.addNode({ id: 'dit_1', blueprint: 'image.dit_pixart', title: 'PixArt-Sigma DiT', x: 340, y: 110, params: { model: 'pixart-sigma', t5Model: 't5-xxl', scheduler: 'dpmpp_2m', width: 512, height: 512, steps: 8, cfg: 4.5, seed: 42 } });
        const nGrade = g.addNode({ id: 'grade_1', blueprint: 'image.gpu_grade', title: 'GPU Grade', x: 660, y: 110, params: { exposure: 0.0, contrast: 1.04, saturation: 1.04, gamma: 1.0, vignette: 0.15 }, inlineLang: 'bk', inlineSource: GPU_GRADE_BLUEPRINT.defaultInlineSource });
        const nCritic = g.addNode({ id: 'critic_1', blueprint: 'critic.visual', title: 'Visual Critic', x: 960, y: 110, params: { minScore: 0.65 } });
        g.addEdge({ fromNode: nPrompt.id, fromPort: 'text', toNode: nDit.id, toPort: 'prompt' });
        g.addEdge({ fromNode: nDit.id, fromPort: 'image', toNode: nGrade.id, toPort: 'image' });
        g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nCritic.id, toPort: 'image' });
        g.stage.primaryNodeId = nGrade.id;
        return g;
    }

    if (template === 'multimodal-studio') {
        const g = new FlowGraph({ name: 'Procedural Sandbox' });
        const nPrompt = g.addNode({ id: 'prompt_1', blueprint: 'text.prompt', title: 'Prompt', x: 50, y: 90, params: { text: 'warm architectural sunlight', negative: '', style: 'none' } });
        const nField = g.addNode({ id: 'field_1', blueprint: 'image.procedural_field', title: 'Procedural Field', x: 330, y: 80, params: { width: 512, height: 512, preset: 'prism-silk', seed: 42, frequency: 4.5, warmth: 0.28 } });
        const nScene = g.addNode({ id: 'scene_1', blueprint: 'scene3d.camera_guide', title: '3D Guide', x: 330, y: 310, params: { width: 256, height: 256, azimuth: 32, elevation: 24, distance: 3.6, lightAzimuth: -40 } });
        const nComp = g.addNode({ id: 'comp_1', blueprint: 'image.composite', title: 'Composite', x: 630, y: 120, params: { mode: 'screen', opacity: 0.38 } });
        const nGrade = g.addNode({ id: 'grade_1', blueprint: 'image.gpu_grade', title: 'GPU Grade', x: 910, y: 120, params: { exposure: 0.08, contrast: 1.12, saturation: 1.08, gamma: 1.0, vignette: 0.28 }, inlineLang: 'bk', inlineSource: GPU_GRADE_BLUEPRINT.defaultInlineSource });
        const nClip = g.addNode({ id: 'clip_1', blueprint: 'clip.motion_sequence', title: 'Motion Clip', x: 1190, y: 40, params: { frames: 12, fps: 12, zoom: 0.14, panX: 0.06 } });
        const nAudio = g.addNode({ id: 'audio_1', blueprint: 'audio.synth_pad', title: 'Audio Synth', x: 1190, y: 210, params: { rootHz: 110, durationSec: 2.5, harmonics: 0.55, pulseHz: 1.5 } });
        const nCritic = g.addNode({ id: 'critic_1', blueprint: 'critic.visual', title: 'Visual Critic', x: 1190, y: 370, params: { minScore: 0.65 } });
        g.addEdge({ fromNode: nPrompt.id, fromPort: 'text', toNode: nField.id, toPort: 'prompt' });
        g.addEdge({ fromNode: nField.id, fromPort: 'image', toNode: nComp.id, toPort: 'base' });
        g.addEdge({ fromNode: nScene.id, fromPort: 'depth', toNode: nComp.id, toPort: 'over' });
        g.addEdge({ fromNode: nComp.id, fromPort: 'image', toNode: nGrade.id, toPort: 'image' });
        g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nClip.id, toPort: 'image' });
        g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nAudio.id, toPort: 'image' });
        g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nCritic.id, toPort: 'image' });
        g.stage.primaryNodeId = nGrade.id;
        return g;
    }

    // Default Workspace: Create Image (Clean, Modern SOTA DiT: Sana 1.6B / Qwen-Image 2.1 / FLUX.1)
    const g = new FlowGraph({ name: 'Create Image' });
    const nGen = g.addNode({
        id: 'gen_1',
        blueprint: 'image.generate',
        title: 'Image Generator',
        x: 120, y: 120,
        params: {
            model: preferredModel || 'sana-600m',
            prompt: 'minimalist cedar and concrete courtyard in Kyoto at golden hour, dramatic sunlight, crisp architectural photography, 35mm film',
            negative: '',
            resolution: '512x512',
            steps: 12,
            guidance: 4.5,
            seed: 42,
        },
    });
    const nGrade = g.addNode({
        id: 'grade_1',
        blueprint: 'image.gpu_grade',
        title: 'GPU Grade',
        x: 470, y: 120,
        params: { exposure: 0.0, contrast: 1.04, saturation: 1.04, gamma: 1.0, vignette: 0.1 },
        inlineLang: 'bk',
        inlineSource: GPU_GRADE_BLUEPRINT.defaultInlineSource,
    });
    g.addEdge({ fromNode: nGen.id, fromPort: 'image', toNode: nGrade.id, toPort: 'image' });
    g.stage.primaryNodeId = nGrade.id;
    g.promoted = [
        { nodeId: nGen.id, key: 'prompt', label: 'Prompt', role: 'prompt' },
        { nodeId: nGen.id, key: 'model', label: 'Model' },
        { nodeId: nGen.id, key: 'resolution', label: 'Size' },
        { nodeId: nGen.id, key: 'seed', label: 'Seed' },
        { nodeId: nGen.id, key: 'controls', label: 'Model controls' },
        { nodeId: nGen.id, key: 'negative', label: 'Avoid', advanced: true, hint: 'Things to keep out of the picture.' },
        { nodeId: nGen.id, key: 'steps', label: 'Steps', advanced: true, hint: 'More steps refine detail; each one adds time.' },
        { nodeId: nGen.id, key: 'guidance', label: 'Prompt strength', advanced: true, hint: 'How closely the picture follows your words.' },
        { nodeId: nGrade.id, key: 'exposure', label: 'Exposure', group: 'look' },
        { nodeId: nGrade.id, key: 'contrast', label: 'Contrast', group: 'look' },
        { nodeId: nGrade.id, key: 'saturation', label: 'Saturation', group: 'look' },
        { nodeId: nGrade.id, key: 'vignette', label: 'Vignette', group: 'look' },
    ];
    return g;
}

module.exports = {
    BlueprintRegistry,
    createDefaultRegistry,
    createStarterFlow,
};
