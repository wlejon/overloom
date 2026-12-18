// Overloom — Qwen3-TTS (bro.tts.loadQwen). Its step "speak" takes what this checkpoint
// takes, read from its config.json: words, a language (its codec_language_id), and the
// voice — a description (VoiceDesign), one of its speakers (CustomVoice, spk_id), or a
// voice vector (Base, CustomVoice). Base also hears a voice: "voice of" turns a clip into
// one. The qwen-tts control pack's sliders (emotion, masculine/feminine...) are inputs.

'use strict';

const fs = require('fs');
const path = require('path');
const { createMediaValue, createVector, vectorValues } = require('../../ir/types.js');
const { openPack, installPack } = require('../packs.js');
const { qwenTtsOptions, XVECTOR_SPACE } = require('../families/qwen_tts.js');
const { packInputs, packValues } = require('./pack_inputs.js');
const { loadCached, soundValue } = require('./util.js');

function configOf(dir) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch (_) { return null; }
}

function variantOf(cfg) { return cfg && cfg.tts_model_type ? String(cfg.tts_model_type).replace(/_/g, '') : ''; }

function load(ctx, entry) {
    if (typeof bro === 'undefined' || !bro.tts || typeof bro.tts.loadQwen !== 'function') throw new Error('bro.tts is not available on this machine');
    return loadCached(ctx, `qwentts:${entry.path}`, 4.2 * 1024 ** 3, entry.name || entry.id, () => bro.tts.loadQwen(entry.path));
}

function steps(entry, store) {
    const cfg = configOf(entry.path);
    const variant = variantOf(cfg);
    if (!variant) return [];
    const talker = (cfg && cfg.talker_config) || {};
    const languages = Object.keys(talker.codec_language_id || {}).filter((l) => !/dialect/i.test(l));
    const speakers = Object.keys(talker.spk_id || {});
    const inputs = [{ name: 'text', label: 'Words', type: 'text', long: true, default: 'Hello there.' }];
    if (variant === 'voicedesign') inputs.push({ name: 'instruct', label: 'Voice', type: 'text', long: true, default: 'A warm, calm narrator.', doc: 'Who is speaking and how.' });
    if (variant === 'customvoice' && speakers.length) inputs.push({ name: 'speaker', label: 'Speaker', type: 'choice', options: speakers, default: speakers[0] });
    if (variant === 'customvoice') inputs.push({ name: 'instruct', label: 'How', type: 'text', default: '', doc: 'How to say it.' });
    if (variant !== 'voicedesign') inputs.push({ name: 'voice', label: 'Voice', type: 'voice', space: XVECTOR_SPACE });
    if (languages.length) inputs.push({ name: 'language', label: 'Language', type: 'choice', options: languages, default: languages.includes('english') ? 'english' : languages[0] });
    inputs.push({ name: 'temperature', label: 'Liveliness', type: 'number', min: 0.1, max: 1.2, step: 0.05, default: 0.55, more: true });
    inputs.push({ name: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42, more: true });
    const controls = variant === 'voicedesign' ? [] : packInputs(store, 'qwen-tts', { variant });
    for (const p of controls) inputs.push(p);

    const out = [{
        key: 'speak', title: 'speak', doc: 'The words, spoken.',
        inputs, outputs: [{ name: 'sound', label: 'Speech', type: 'audio' }],
        bytes: 4.2 * 1024 ** 3,
        run: async (ctx, v) => {
            const qwen = load(ctx, entry);
            ctx.checkCancelled();
            ctx.emitProgress(1, 2, 'Speaking...');
            const opts = { language: String(v.language || 'english'), temperature: Number(v.temperature ?? 0.55), seed: Math.floor(v.seed || 0) >>> 0 };
            if (v.instruct) opts.instruct = String(v.instruct);
            if (v.speaker) opts.speaker = String(v.speaker);
            const values = packValues(v, controls);
            const voice = v.voice ? vectorValues(v.voice, XVECTOR_SPACE) : null;
            if (voice || Object.keys(values).length || variant === 'base') {
                let pack = openPack(ctx.store, 'qwen-tts');
                if (!pack) { await installPack(ctx.store, 'qwen-tts'); pack = openPack(ctx.store, 'qwen-tts'); }
                const extra = qwenTtsOptions(qwen, pack, values, { voice });
                if (extra.speakerVector) delete opts.speaker;
                Object.assign(opts, extra);
            }
            const take = qwen.synthesize(String(v.text || ''), opts);
            const samples = take.samples instanceof Float32Array ? take.samples : new Float32Array(take.samples || []);
            ctx.emitProgress(2, 2, 'Done');
            return { sound: soundValue([samples], take.sampleRate || 24000, { script: String(v.text || '') }) };
        },
    }];
    if (variant === 'base') {
        out.push({
            key: 'voiceOf', title: 'voice of', doc: 'The voice in a clip, to speak with.',
            inputs: [{ name: 'clip', label: 'Clip', type: 'audio' }],
            outputs: [{ name: 'voice', label: 'Voice', type: 'voice', space: XVECTOR_SPACE }],
            bytes: 4.2 * 1024 ** 3,
            run: (ctx, v) => {
                const s = v.clip && v.clip.payload;
                if (!s || !s.samples) throw new Error('Wire a clip of someone speaking in.');
                const qwen = load(ctx, entry);
                return { voice: createVector(XVECTOR_SPACE, Array.from(qwen.embedSpeaker(s.samples, s.sampleRate || 24000))) };
            },
        });
    }
    return out;
}

module.exports = {
    id: 'qwen-tts',
    version: '1',
    matches: (e) => e.family === 'tts' && Boolean(variantOf(configOf(e.path))),
    steps,
};
