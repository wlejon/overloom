// The family runners, by control-pack id: each applies its pack's controls to
// a loaded model and lists the controls it applies (SUPPORTED).

'use strict';

const RUNNERS = {
    krea2: () => require('./krea2.js'),
    'qwen-image-2.1': () => require('./qwen_image.js'),
    'qwen-tts': () => require('./qwen_tts.js'),
};

function runnerFor(packId) {
    const r = RUNNERS[packId];
    return r ? r() : null;
}

module.exports = { runnerFor };
