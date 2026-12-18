// Overloom — language models bro.lm runs (a Hugging Face causal-LM folder, or a GGUF).
// Its step "reply": words in, the model's words out, under an instruction (the system
// turn), at a length and liveliness.

'use strict';

const fs = require('fs');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const { loadCached } = require('./util.js');

function weightsPath(entry) {
    const p = entry.path;
    if (/\.gguf$/i.test(p)) return p;
    let names = [];
    try { names = fs.readdirSync(p); } catch (_) {}
    const gguf = names.filter((n) => /\.gguf$/i.test(n) && !/mmproj|imatrix/i.test(n));
    if (gguf.length && !names.some((n) => /\.safetensors$/i.test(n))) return path.join(p, gguf[0]);
    return p;
}

function isCausal(entry) {
    if (/\.gguf$/i.test(entry.path)) return !/mmproj/i.test(entry.path);
    try {
        const cfg = JSON.parse(fs.readFileSync(path.join(entry.path, 'config.json'), 'utf8'));
        return (cfg.architectures || []).some((a) => /CausalLM|ForConditionalGeneration/.test(a)) && !/t5/i.test(cfg.model_type || '');
    } catch (_) {
        return fs.existsSync(weightsPath(entry)) && /\.gguf$/i.test(weightsPath(entry));
    }
}

function steps(entry) {
    return [{
        key: 'reply', title: 'reply', doc: 'The model answers the words, as the instruction asks.',
        inputs: [
            { name: 'text', label: 'Words', type: 'text', long: true, default: '' },
            { name: 'instruction', label: 'Instruction', type: 'text', long: true, default: 'Answer briefly.' },
            { name: 'length', label: 'Up to (tokens)', type: 'number', min: 8, max: 2048, step: 8, default: 160 },
            { name: 'temperature', label: 'Liveliness', type: 'number', min: 0, max: 1.5, step: 0.05, default: 0.7, more: true },
            { name: 'seed', label: 'Seed', type: 'number', min: 0, max: 2147483647, step: 1, default: 42, more: true },
        ],
        outputs: [{ name: 'text', label: 'Reply', type: 'text' }],
        bytes: 2 * 1024 ** 3,
        run: (ctx, v) => {
            if (typeof bro === 'undefined' || !bro.lm) throw new Error('bro.lm is not available on this machine');
            const file = weightsPath(entry);
            const lm = loadCached(ctx, `llm:${file}`, 2 * 1024 ** 3, entry.name || entry.id,
                () => (/\.gguf$/i.test(file) && typeof bro.lm.loadQwen === 'function' ? bro.lm.loadQwen(file) : bro.lm.loadHf(file)));
            ctx.emitProgress(1, 2, 'Thinking...');
            const tok = lm.tokenizer;
            const text = String(v.text || '');
            const prompt = typeof tok.applyChatTemplate === 'function'
                ? tok.applyChatTemplate([{ role: 'system', content: String(v.instruction || '') }, { role: 'user', content: `${text} /no_think` }], true)
                : `${v.instruction}\n${text}\n`;
            const ids = tok.encode(prompt);
            const n = Math.round(v.length || 160);
            if (typeof lm.model.allocateCache === 'function') lm.model.allocateCache(ids.length + n + 16);
            const out = lm.model.generate(ids, {
                maxNewTokens: n, eosId: tok.imEndId || tok.eosId,
                sampling: { temperature: Number(v.temperature ?? 0.7), topK: 40, topP: 0.92, seed: Math.floor(v.seed || 0) >>> 0 },
            });
            const reply = tok.decode(out).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/gi, '').trim();
            ctx.emitProgress(2, 2, 'Done');
            return { text: createMediaValue('text', { text: reply }) };
        },
    }];
}

module.exports = {
    id: 'lm',
    version: '1',
    matches: (e) => e.family === 'llm' && isCausal(e),
    steps,
};
