// Overloom — the blueprint registry: the parts every flow shares (sources, control
// surfaces, flow, effects, outputs). Models are not here: each model on a machine adds
// its own steps (models/arch, addModelBlueprints) when the machine's models are scanned.

'use strict';

const { EDGES_BLUEPRINT, RESIZE_BLUEPRINT, MASK_FROM_PICTURE_BLUEPRINT } = require('./blueprints/image_ops.js');
const { LOAD_IMAGE_BLUEPRINT, UPSCALE_SHARP_BLUEPRINT, AUDIO_FX_BLUEPRINT } = require('./blueprints/media.js');
const {
    TEXT_PROMPT_BLUEPRINT, PROCEDURAL_FIELD_BLUEPRINT, GPU_GRADE_BLUEPRINT, MASK_SHAPE_BLUEPRINT,
    IMAGE_COMPOSITE_BLUEPRINT, AUDIO_SYNTH_BLUEPRINT, SCENE3D_CAMERA_BLUEPRINT, CLIP_SEQUENCE_BLUEPRINT, VISUAL_CRITIC_BLUEPRINT,
} = require('./blueprints/synth_instruments.js');
const { LOAD_AUDIO_BLUEPRINT, MIX_BLUEPRINT, SUM_BLUEPRINT, PAD_BLUEPRINT } = require('./blueprints/vectors.js');
const { VECTOR_COSINE_BLUEPRINT, IMAGE_METER_BLUEPRINT } = require('./blueprints/meters.js');
const { BUTTON_BLUEPRINT, EVERY_BLUEPRINT } = require('./blueprints/events.js');
const { MINT_BLUEPRINT, SAVED_BLUEPRINT } = require('./blueprints/mint.js');
const { QUEUE_BLUEPRINT } = require('./blueprints/queue.js');
const { SCRIPT_BLUEPRINT, COLLECT_BLUEPRINT, PICK_BLUEPRINT, JOIN_AUDIO_BLUEPRINT } = require('./blueprints/lists.js');
const { RECORDING_BLUEPRINT, MIC_BLUEPRINT, COMPUTER_AUDIO_BLUEPRINT, AUDIO_FX_LIVE_BLUEPRINT, SPEAKERS_BLUEPRINT } = require('./blueprints/live_audio.js');
const { CAMERA_BLUEPRINT, SCREEN_BLUEPRINT, WINDOW_BLUEPRINT, LIVE_LOOK_BLUEPRINT } = require('./blueprints/live_video.js');
const { CAPTIONS_BLUEPRINT, TEXT_ON_PICTURE_BLUEPRINT, LAYER_BLUEPRINT, MIX_SOUND_BLUEPRINT } = require('./blueprints/live_mix.js');
const { VIDEO_FILE_BLUEPRINT, TIMELINE_BLUEPRINT } = require('./blueprints/video_edit.js');
const { PLAY_TIMELINE_BLUEPRINT, RENDER_VIDEO_BLUEPRINT } = require('./blueprints/timeline_player.js');

// Where each part is found when adding one: what it is to the person wiring it.
const PLACES = [
    ['Sources', [TEXT_PROMPT_BLUEPRINT, LOAD_IMAGE_BLUEPRINT, LOAD_AUDIO_BLUEPRINT, VIDEO_FILE_BLUEPRINT, MIC_BLUEPRINT,
        COMPUTER_AUDIO_BLUEPRINT, CAMERA_BLUEPRINT, SCREEN_BLUEPRINT, WINDOW_BLUEPRINT, PROCEDURAL_FIELD_BLUEPRINT, AUDIO_SYNTH_BLUEPRINT, SCENE3D_CAMERA_BLUEPRINT]],
    ['Surfaces', [PAD_BLUEPRINT, BUTTON_BLUEPRINT, EVERY_BLUEPRINT, TIMELINE_BLUEPRINT]],
    ['Flow', [QUEUE_BLUEPRINT, SCRIPT_BLUEPRINT, COLLECT_BLUEPRINT, PICK_BLUEPRINT, MIX_BLUEPRINT, SUM_BLUEPRINT, MINT_BLUEPRINT, SAVED_BLUEPRINT]],
    ['Pictures', [GPU_GRADE_BLUEPRINT, EDGES_BLUEPRINT, RESIZE_BLUEPRINT, UPSCALE_SHARP_BLUEPRINT, MASK_SHAPE_BLUEPRINT,
        MASK_FROM_PICTURE_BLUEPRINT, IMAGE_COMPOSITE_BLUEPRINT, LIVE_LOOK_BLUEPRINT, LAYER_BLUEPRINT, TEXT_ON_PICTURE_BLUEPRINT, CAPTIONS_BLUEPRINT, CLIP_SEQUENCE_BLUEPRINT]],
    ['Sound', [AUDIO_FX_BLUEPRINT, AUDIO_FX_LIVE_BLUEPRINT, MIX_SOUND_BLUEPRINT, JOIN_AUDIO_BLUEPRINT]],
    ['Out', [SPEAKERS_BLUEPRINT, RECORDING_BLUEPRINT, PLAY_TIMELINE_BLUEPRINT, RENDER_VIDEO_BLUEPRINT]],
    ['Measure', [IMAGE_METER_BLUEPRINT, VECTOR_COSINE_BLUEPRINT, VISUAL_CRITIC_BLUEPRINT]],
];

class BlueprintRegistry {
    constructor() { this.map = new Map(); }

    register(bp) {
        if (!bp || !bp.id) throw new Error('Blueprint requires an id');
        this.map.set(bp.id, bp);
        return this;
    }

    get(id) { return this.map.get(id) || null; }

    list() { return Array.from(this.map.values()); }

    describeAll() {
        return this.list().map((bp) => ({
            id: bp.id,
            version: bp.version || '1.0.0',
            title: bp.title || bp.id,
            category: bp.category || 'Parts',
            kind: bp.kind || 'deterministic',
            preferLocal: Boolean(bp.preferLocal),
            modality: bp.modality || 'data',
            estimatedVramBytes: bp.estimatedVramBytes || 0,
            description: bp.description || '',
            inputs: bp.inputs || [],
            outputs: bp.outputs || [],
            // A param's live options are a function of the machine (the apps playing sound):
            // the page asks its own registry for them; the descriptor only says so.
            params: (bp.params || []).map((p) => (typeof p.liveOptions === 'function' ? Object.assign({}, p, { liveOptions: true }) : p)),
            streams: bp.streams || [],
            model: bp.model || null,
            defaultInlineLang: bp.defaultInlineLang || null,
            defaultInlineSource: bp.defaultInlineSource || null,
        }));
    }
}

function createDefaultRegistry() {
    const reg = new BlueprintRegistry();
    for (const [place, bps] of PLACES) for (const bp of bps) reg.register(Object.assign({}, bp, { category: place }));
    return reg;
}

module.exports = { BlueprintRegistry, createDefaultRegistry };
