// A flow with no model in it, for tests: words, a field, a 3D guide over it, graded, and
// what the grade feeds (a clip, a sound, a critic).

'use strict';

const { FlowGraph } = require('../src/ir/graph.js');
const { GPU_GRADE_BLUEPRINT } = require('../src/models/blueprints/synth_instruments.js');

function proceduralFlow() {
    const g = new FlowGraph({ name: 'Procedural' });
    g.addNode({ id: 'prompt_1', blueprint: 'text.prompt', params: { text: 'warm architectural sunlight' } });
    g.addNode({ id: 'field_1', blueprint: 'image.procedural_field', params: { width: 512, height: 512, preset: 'prism-silk', seed: 42, frequency: 4.5, warmth: 0.28 } });
    g.addNode({ id: 'scene_1', blueprint: 'scene3d.camera_guide', params: { width: 256, height: 256, azimuth: 32, elevation: 24, distance: 3.6, lightAzimuth: -40 } });
    g.addNode({ id: 'comp_1', blueprint: 'image.composite', params: { mode: 'screen', opacity: 0.38 } });
    g.addNode({ id: 'grade_1', blueprint: 'image.gpu_grade', params: { exposure: 0.08, contrast: 1.12, saturation: 1.08, gamma: 1.0, vignette: 0.28 }, inlineLang: 'bk', inlineSource: GPU_GRADE_BLUEPRINT.defaultInlineSource });
    g.addNode({ id: 'clip_1', blueprint: 'clip.motion_sequence', params: { frames: 12, fps: 12, zoom: 0.14, panX: 0.06 } });
    g.addNode({ id: 'audio_1', blueprint: 'audio.synth_pad', params: { rootHz: 110, durationSec: 2.5, harmonics: 0.55, pulseHz: 1.5 } });
    g.addNode({ id: 'critic_1', blueprint: 'critic.visual', params: { minScore: 0.65 } });
    g.addEdge({ fromNode: 'prompt_1', fromPort: 'text', toNode: 'field_1', toPort: 'prompt' });
    g.addEdge({ fromNode: 'field_1', fromPort: 'image', toNode: 'comp_1', toPort: 'base' });
    g.addEdge({ fromNode: 'scene_1', fromPort: 'depth', toNode: 'comp_1', toPort: 'over' });
    g.addEdge({ fromNode: 'comp_1', fromPort: 'image', toNode: 'grade_1', toPort: 'image' });
    for (const to of ['clip_1', 'audio_1', 'critic_1']) g.addEdge({ fromNode: 'grade_1', fromPort: 'image', toNode: to, toPort: 'image' });
    g.stage.primaryNodeId = 'grade_1';
    return g;
}

module.exports = { proceduralFlow };
