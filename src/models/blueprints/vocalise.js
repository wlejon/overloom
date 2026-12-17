// Overloom Blueprints — wordless vocalise for YuE2's endless stream: the voice
// as an instrument, singing syllables instead of words. A palette's hook goes
// into a short sheet (target.vocalise) that YuE2 sings over the music.
//   ethereal  pads of ooh / ah        humming  mm / hmm, intimate
//   rhythmic  scat: da / ba / la      choir    layered ah / oh
//   hybrid    instrumental, a wordless hook on the chorus
'use strict';

const VOCALISE_STYLES = ['ethereal', 'humming', 'rhythmic', 'choir', 'hybrid'];

function rngFrom(seed) {
    let a = (seed >>> 0) || 1;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const pick = (rng, list) => list[Math.floor(rng() * list.length) % list.length];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Each palette's hook: the lines its chorus sings.
const HOOKS = {
    ethereal: (r) => {
        const a = pick(r, ['oooh', 'ooh', 'ah']);
        const b = pick(r, ['aah', 'oh', 'mm']);
        return [`${cap(a)}, ${b}`, `${cap(a)} ${b}, ${a}`, `${cap(b)}, ${a} ${a}`];
    },
    humming: (r) => {
        const a = pick(r, ['mmm', 'hmm', 'mm']);
        const b = pick(r, ['oo', 'oh', 'mm']);
        return [`${cap(a)} ${a}, ${b}`, `${cap(b)}, ${a} ${b}`, `${cap(a)}, ${a} ${a}`];
    },
    rhythmic: (r) => {
        const a = pick(r, ['la', 'da', 'na', 'ba']);
        const b = pick(r, ['da', 'ba', 'oh', 'la']);
        return [`${cap(a)} ${a} ${b}, ${a} ${b}`, `${cap(b)} ${a} ${a}, ${a} ${a}`,
            `${cap(a)} ${b} ${a}, ${pick(r, ['oh', 'hey', 'ooh'])} ${a}`, `${cap(a)} ${a}, ${b} ${a}`];
    },
    choir: (r) => {
        const a = pick(r, ['aah', 'ooh', 'oh']);
        const b = pick(r, ['ah', 'oo', 'oh']);
        return [`${cap(a)}, ${b} ${a}`, `${cap(b)} ${a}, ${a} ${b}`, `${cap(a)} ${a}, ${b}`];
    },
    hybrid: (r) => {
        const a = pick(r, ['ooh', 'ah', 'la', 'oh']);
        const b = pick(r, ['ah', 'ooh', 'oh', 'mm']);
        return [`${cap(a)} ${a}, ${b}`, `${cap(b)} ${a}, ${a} ${b}`, `${cap(a)}, ${b} ${a}`];
    },
};

/** The palette that suits a style's words, for 'auto'. */
function vocaliseFor(style) {
    const s = String(style || '').toLowerCase();
    if (/orchestral|gospel|epic|cinematic/.test(s)) return 'choir';
    if (/ambient|post-rock|dream|calm|drone/.test(s)) return 'ethereal';
    if (/folk|lo-fi|lofi|blues|tender|intimate|acoustic/.test(s)) return 'humming';
    if (/funk|disco|city pop|bossa|house|edm|jazz|soul/.test(s)) return 'rhythmic';
    return 'hybrid';
}

/**
 * A short wordless sheet for the endless stream: an instrumental opening, two
 * lines of the palette's hook, and instrumental again. null for 'none'.
 * `voice` is a palette, 'auto' (chosen from `style`) or 'none'.
 */
function vocaliseSheet(voice, style, seed) {
    if (!voice || voice === 'none') return null;
    const name = voice === 'auto' ? vocaliseFor(style) : (HOOKS[voice] ? voice : 'ethereal');
    const rng = rngFrom((Number(seed) ^ 0x517cc1b7) >>> 0);
    const hook = HOOKS[name](rng).slice(0, 2);
    return { name, sheet: `[Instrumental]\n\n[Chorus]\n${hook.join('\n')}\n\n[Interlude]\n\n[Instrumental]\n` };
}

// Whole songs' shapes: where the verses and choruses fall, and where it is instrumental.
const SONG_SHAPES = [
    ['Verse', 'Chorus', 'Instrumental', 'Verse', 'Chorus', 'Bridge', 'Chorus'],
    ['Verse', 'Pre-Chorus', 'Chorus', 'Interlude', 'Verse', 'Chorus', 'Chorus'],
    ['Verse', 'Chorus', 'Verse', 'Chorus', 'Instrumental', 'Chorus'],
];
const INSTRUMENTAL_SONGS = [
    '[Intro]\n\n[Instrumental]\n\n[Interlude]\n\n[Instrumental]\n\n[Outro]\n',
    '[Intro]\n\n[Instrumental]\n\n[Bridge]\n\n[Instrumental]\n\n[Outro]\n',
    '[Intro]\n\n[Instrumental]\n\n[Interlude]\n\n[Instrumental]\n\n[Interlude]\n\n[Outro]\n',
];

/**
 * A whole song's lyric sheet for YuE2's song stream: `lyrics` as given (words of
 * your own), else an instrumental shape ('none'), else a wordless one: the
 * palette's hook on every chorus, its syllables in the verses ('hybrid' leaves
 * the verses instrumental). Returns { name, sheet }.
 */
function songSheet(voice, style, seed, lyrics = '') {
    const words = String(lyrics || '').trim();
    if (words) return { name: 'lyrics', sheet: `${words}\n` };
    const rng = rngFrom((Number(seed) ^ 0x9e3779b9) >>> 0);
    if (!voice || voice === 'none') return { name: '', sheet: pick(rng, INSTRUMENTAL_SONGS) };
    const name = voice === 'auto' ? vocaliseFor(style) : (HOOKS[voice] ? voice : 'ethereal');
    const hook = HOOKS[name](rng);
    const blocks = ['[Intro]\n'];
    for (const sec of pick(rng, SONG_SHAPES)) {
        if (sec === 'Instrumental' || sec === 'Interlude') blocks.push(`[${sec}]\n`);
        else if (sec === 'Chorus') blocks.push(`[Chorus]\n${hook.join('\n')}\n`);
        else if (name === 'hybrid') blocks.push('[Instrumental]\n');
        else blocks.push(`[${sec}]\n${HOOKS[name](rng).slice(0, sec === 'Verse' ? 3 : 2).join('\n')}\n`);
    }
    blocks.push('[Outro]\n');
    return { name, sheet: blocks.join('\n') };
}

module.exports = { VOCALISE_STYLES, vocaliseFor, vocaliseSheet, songSheet };
