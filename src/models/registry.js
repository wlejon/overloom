// Overloom Model & Instrument Blueprint Registry.
// Self-describing capabilities, typed ports, and starter multi-modal project templates.

'use strict';

const { FlowGraph } = require('../ir/graph.js');
const { SD15_LCM_BLUEPRINT } = require('./blueprints/sd15_lcm.js');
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
            estimatedVramBytes: bp.estimatedVramBytes || 0,
            description: bp.description || '',
            inputs: bp.inputs || [],
            outputs: bp.outputs || [],
            params: bp.params || [],
            defaultInlineLang: bp.defaultInlineLang || null,
            defaultInlineSource: bp.defaultInlineSource || null,
        }));
    }
}

function createDefaultRegistry() {
    const reg = new BlueprintRegistry();
    reg.register(TEXT_PROMPT_BLUEPRINT)
       .register(PROCEDURAL_FIELD_BLUEPRINT)
       .register(SD15_LCM_BLUEPRINT)
       .register(GPU_GRADE_BLUEPRINT)
       .register(MASK_SHAPE_BLUEPRINT)
       .register(IMAGE_COMPOSITE_BLUEPRINT)
       .register(SCENE3D_CAMERA_BLUEPRINT)
       .register(CLIP_SEQUENCE_BLUEPRINT)
       .register(AUDIO_SYNTH_BLUEPRINT)
       .register(VISUAL_CRITIC_BLUEPRINT);
    return reg;
}

/**
 * Builds the default multi-modal starter FlowGraph for Overloom Studio.
 * Uses Procedural Field -> GPU Grade -> Visual Critic + 3D Camera + Motion Clip + Audio Synth
 * so the app boots instantly at 120 fps on every machine, and offers SD 1.5 LCM template one click away.
 */
function createStarterFlow(template = 'multimodal-studio') {
    if (template === 'sd15-lcm') {
        const g = new FlowGraph({ name: 'SD 1.5 / LCM Synthesis' });
        const nPrompt = g.addNode({
            id: 'prompt_1',
            blueprint: 'text.prompt',
            title: 'Prompt & Direction',
            x: 60, y: 120,
            params: {
                text: 'minimalist architectural courtyard bathed in warm afternoon sunlight, concrete and cedar, dramatic shadows, 35mm film',
                negative: 'blurry, watermark',
                style: 'none',
            },
        });
        const nSynth = g.addNode({
            id: 'synth_1',
            blueprint: 'image.sd15_lcm',
            title: 'SD 1.5 / LCM Synthesis',
            x: 360, y: 110,
            params: { model: 'lcm-dreamshaper', width: 512, height: 512, steps: 4, seed: 42 },
        });
        const nGrade = g.addNode({
            id: 'grade_1',
            blueprint: 'image.gpu_grade',
            title: 'GPU Grade',
            x: 700, y: 110,
            params: { exposure: 0.05, contrast: 1.06, saturation: 1.05, gamma: 1.0, vignette: 0.2 },
            inlineLang: 'bk',
            inlineSource: GPU_GRADE_BLUEPRINT.defaultInlineSource,
        });
        const nCritic = g.addNode({
            id: 'critic_1',
            blueprint: 'critic.visual',
            title: 'Visual Critic',
            x: 1020, y: 110,
            params: { minScore: 0.65 },
        });
        g.addEdge({ fromNode: nPrompt.id, fromPort: 'text', toNode: nSynth.id, toPort: 'prompt' });
        g.addEdge({ fromNode: nSynth.id, fromPort: 'image', toNode: nGrade.id, toPort: 'image' });
        g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nCritic.id, toPort: 'image' });
        g.stage.primaryNodeId = nGrade.id;
        g.promoted = [
            { nodeId: nPrompt.id, key: 'text', label: 'Prompt' },
            { nodeId: nSynth.id, key: 'seed', label: 'Seed' },
            { nodeId: nSynth.id, key: 'steps', label: 'Steps' },
            { nodeId: nGrade.id, key: 'exposure', label: 'Exposure' },
            { nodeId: nGrade.id, key: 'contrast', label: 'Contrast' },
            { nodeId: nGrade.id, key: 'saturation', label: 'Saturation' },
        ];
        return g;
    }

    const g = new FlowGraph({ name: 'Multi-Modal Studio' });
    const nPrompt = g.addNode({
        id: 'prompt_1',
        blueprint: 'text.prompt',
        title: 'Prompt & Direction',
        x: 50, y: 90,
        params: {
            text: 'warm architectural sunlight weaving through cedar louvers',
            negative: '',
            style: 'cinematic 35mm',
        },
    });
    const nField = g.addNode({
        id: 'field_1',
        blueprint: 'image.procedural_field',
        title: 'Procedural Field',
        x: 330, y: 80,
        params: { width: 512, height: 512, preset: 'prism-silk', seed: 42, frequency: 4.5, warmth: 0.28 },
    });
    const nScene = g.addNode({
        id: 'scene_1',
        blueprint: 'scene3d.camera_guide',
        title: '3D Camera Stage',
        x: 330, y: 310,
        params: { width: 256, height: 256, azimuth: 32, elevation: 24, distance: 3.6, lightAzimuth: -40 },
    });
    const nComp = g.addNode({
        id: 'comp_1',
        blueprint: 'image.composite',
        title: 'Composite',
        x: 630, y: 120,
        params: { mode: 'screen', opacity: 0.38 },
    });
    const nGrade = g.addNode({
        id: 'grade_1',
        blueprint: 'image.gpu_grade',
        title: 'GPU Grade',
        x: 910, y: 120,
        params: { exposure: 0.08, contrast: 1.12, saturation: 1.08, gamma: 1.0, vignette: 0.28 },
        inlineLang: 'bk',
        inlineSource: GPU_GRADE_BLUEPRINT.defaultInlineSource,
    });
    const nClip = g.addNode({
        id: 'clip_1',
        blueprint: 'clip.motion_sequence',
        title: 'Motion Clip',
        x: 1190, y: 40,
        params: { frames: 12, fps: 12, zoom: 0.14, panX: 0.06 },
    });
    const nAudio = g.addNode({
        id: 'audio_1',
        blueprint: 'audio.synth_pad',
        title: 'Audio Synth',
        x: 1190, y: 210,
        params: { rootHz: 110, durationSec: 2.5, harmonics: 0.55, pulseHz: 1.5 },
    });
    const nCritic = g.addNode({
        id: 'critic_1',
        blueprint: 'critic.visual',
        title: 'Visual Critic',
        x: 1190, y: 370,
        params: { minScore: 0.65 },
    });

    g.addEdge({ fromNode: nPrompt.id, fromPort: 'text', toNode: nField.id, toPort: 'prompt' });
    g.addEdge({ fromNode: nField.id, fromPort: 'image', toNode: nComp.id, toPort: 'base' });
    g.addEdge({ fromNode: nScene.id, fromPort: 'depth', toNode: nComp.id, toPort: 'over' });
    g.addEdge({ fromNode: nComp.id, fromPort: 'image', toNode: nGrade.id, toPort: 'image' });
    g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nClip.id, toPort: 'image' });
    g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nAudio.id, toPort: 'image' });
    g.addEdge({ fromNode: nGrade.id, fromPort: 'image', toNode: nCritic.id, toPort: 'image' });

    g.stage.primaryNodeId = nGrade.id;
    g.promoted = [
        { nodeId: nPrompt.id, key: 'text', label: 'Direction' },
        { nodeId: nField.id, key: 'preset', label: 'Field Pattern' },
        { nodeId: nField.id, key: 'frequency', label: 'Weave Freq' },
        { nodeId: nField.id, key: 'warmth', label: 'Warmth' },
        { nodeId: nScene.id, key: 'azimuth', label: '3D Camera Orbit' },
        { nodeId: nComp.id, key: 'opacity', label: '3D Depth Blend' },
        { nodeId: nGrade.id, key: 'exposure', label: 'Exposure (EV)' },
        { nodeId: nGrade.id, key: 'contrast', label: 'Contrast' },
        { nodeId: nGrade.id, key: 'saturation', label: 'Saturation' },
        { nodeId: nGrade.id, key: 'vignette', label: 'Vignette' },
    ];
    return g;
}

module.exports = {
    BlueprintRegistry,
    createDefaultRegistry,
    createStarterFlow,
};
