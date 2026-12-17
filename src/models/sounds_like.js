// Overloom Models — what a piece of music sounds like: CLAP's nearest styles among
// the Music Map's (music_atlas.js), and where the style it was asked for ranks.
// Measured where the models live (the model call soundsLike, fabric/model_rpc.js),
// so a kept take's "like lo-fi hip hop" costs the page nothing. CLAP loads and
// embeds the style names on a native thread, once; a take costs one pass of its
// audio tower, so the worker (which also forwards a live stream) is barely held.
'use strict';

const { DEFAULT_STYLES } = require('./blueprints/music_atlas.js');
const { clapDir } = require('./blueprints/meters.js');

let clapP = null;                 // Promise<ClapModel>
const textEmbeds = new Map();     // style name -> Float32Array (unit length)

function clap(store) {
    if (!clapP) {
        clapP = new Promise((resolve, reject) => {
            if (typeof bro === 'undefined' || !bro.ear || typeof bro.ear.loadClap !== 'function') {
                reject(new Error('CLAP is not available on this machine'));
                return;
            }
            bro.ear.loadClap(clapDir(store), { onReady: resolve, onError: (m) => reject(new Error(String(m))) });
        });
        clapP.catch(() => { clapP = null; });
    }
    return clapP;
}

function embedNames(model, names) {
    const missing = names.filter((n) => !textEmbeds.has(n));
    if (!missing.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
        try {
            model.embedText(missing, {
                onDone: (res, err) => {
                    if (err && err.error) { reject(new Error(err.error)); return; }
                    const list = Array.isArray(res) ? res : [res];
                    missing.forEach((n, i) => textEmbeds.set(n, list[i]));
                    resolve();
                },
            });
        } catch (e) { reject(e); }
    });
}

function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

/**
 * Mono `samples` at `sampleRate` against the styles and `asked` (the style it was
 * made under, '' for none). Resolves { top: [{ name, sim }] (best three),
 * asked: { name, rank (1-based), sim } | null }.
 */
async function soundsLike(store, { samples, sampleRate, asked = '' }) {
    if (!samples || !samples.length) throw new Error('soundsLike: no audio');
    const model = await clap(store);
    const askedName = String(asked || '').trim();
    const styles = DEFAULT_STYLES.slice();
    if (askedName && !styles.includes(askedName)) styles.push(askedName);
    await embedNames(model, styles);
    const audio = model.embedAudio({ samples, sampleRate, channels: 1 });
    const ranked = styles.map((name) => ({ name, sim: dot(audio, textEmbeds.get(name)) })).sort((a, b) => b.sim - a.sim);
    const at = askedName ? ranked.findIndex((s) => s.name === askedName) : -1;
    return {
        top: ranked.slice(0, 3),
        asked: at >= 0 ? { name: askedName, rank: at + 1, sim: ranked[at].sim } : null,
    };
}

/** A take card's few words: "like lo-fi hip hop" (its tooltip has the rest). */
function soundsLikeLine(s) {
    if (!s || !s.top || !s.top.length) return '';
    return `like ${s.top[0].name}`;
}

/**
 * The style a live tag was made under: before a voice ("lo-fi hip hop · humming"),
 * a pad blend's share ("jazz trio 62% · ambient 38%") or a song's number ("jazz trio #3").
 */
function askedStyleOf(tag) {
    return String(tag || '').split(' · ')[0].replace(/\s*(\d+%|#\d+)$/, '').trim();
}

module.exports = { soundsLike, soundsLikeLine, askedStyleOf };
