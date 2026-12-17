// Overloom Blueprints — the music atlas: named styles placed by YuE2's own
// geometry, for the map widget (vector.map) to blend between.
//   music.atlas   each name through yue.embedTags (its [Tags] block), laid out
//                 on the plane of the two directions the names differ most along
//                 (PCA of each block's mean row), as a landmarks value
//
// A landmarks value (modality data) is { space, names[], xy[[x, y]] in 0..1 with
// y down, vectors[] (each a plain array in `space`), rowNorms[] }: any step that
// makes one can feed the map.

'use strict';

const { createMediaValue } = require('../../ir/types.js');
const { loadYue, TAGS_SPACE } = require('./live_music.js');

const SLOTS = 12;
const WIDTH = 2048;

const DEFAULT_STYLES = [
    'lo-fi hip hop', 'trip hop', 'boom bap', 'trap', 'drill',
    'house', 'deep house', 'techno', 'trance', 'drum and bass', 'dubstep', 'synthwave', 'chiptune',
    'ambient', 'drone', 'new age', 'cinematic orchestral', 'classical piano', 'string quartet',
    'jazz', 'bebop', 'bossa nova', 'blues', 'soul', 'funk', 'disco', 'gospel',
    'rock', 'indie rock', 'shoegaze', 'punk', 'heavy metal',
    'folk', 'bluegrass', 'country', 'reggae', 'afrobeat', 'flamenco', 'celtic',
];

/** The top `k` principal directions of rows `X` (n × d), as each row's coordinates. */
function pcaCoords(X, k = 2) {
    const n = X.length, d = X[0].length;
    const mean = new Float64Array(d);
    for (const r of X) for (let j = 0; j < d; j++) mean[j] += r[j] / n;
    const C = X.map((r) => { const c = new Float64Array(d); for (let j = 0; j < d; j++) c[j] = r[j] - mean[j]; return c; });
    // The Gram matrix (n × n) has the same leading eigenvectors' scores, and n is small.
    const G = C.map((a) => C.map((b) => { let s = 0; for (let j = 0; j < d; j++) s += a[j] * b[j]; return s; }));
    const coords = X.map(() => new Array(k).fill(0));
    for (let c = 0; c < k; c++) {
        let v = new Float64Array(n).map((_, i) => Math.sin(i * 1.7 + c * 2.3 + 0.5));
        let lambda = 0;
        for (let it = 0; it < 200; it++) {
            const w = new Float64Array(n);
            for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) w[i] += G[i][j] * v[j];
            const norm = Math.hypot(...w) || 1;
            lambda = norm;
            v = w.map((x) => x / norm);
        }
        for (let i = 0; i < n; i++) coords[i][c] = v[i] * Math.sqrt(lambda);
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) G[i][j] -= lambda * v[i] * v[j];
    }
    return coords;
}

/**
 * Coordinates fitted into the plane (0.06..0.94, y down). Each axis is half its
 * linear position and half its rank, so a crowd in the middle spreads out and a
 * few far styles do not squeeze it, while the order along each axis is kept.
 */
function fitPlane(coords) {
    const axis = (vals) => {
        const lo = Math.min(...vals), hi = Math.max(...vals);
        const order = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
        const rank = new Array(vals.length);
        order.forEach((i, r) => { rank[i] = vals.length > 1 ? r / (vals.length - 1) : 0.5; });
        return vals.map((v, i) => 0.5 * ((v - lo) / ((hi - lo) || 1)) + 0.5 * rank[i]);
    };
    const xs = axis(coords.map((c) => c[0])), ys = axis(coords.map((c) => c[1]));
    return coords.map((_, i) => [0.06 + 0.88 * xs[i], 0.06 + 0.88 * (1 - ys[i])]);
}

const MUSIC_ATLAS_BLUEPRINT = {
    id: 'music.atlas',
    version: '1.0.0',
    title: 'Style Atlas (YuE2)',
    category: 'Music',
    kind: 'deterministic',
    modality: 'data',
    modelFilter: 'music',
    description: 'Styles placed on a map by how YuE2 itself hears them: neighbours sound alike. Feed it to a Map.',
    inputs: [],
    outputs: [{ name: 'landmarks', label: 'Landmarks', modality: 'data', space: `landmarks:${TAGS_SPACE}` }],
    params: [
        { key: 'model', label: 'Music Model', type: 'model', modalityFilter: 'music', default: 'YuE2-3B' },
        { key: 'styles', label: 'Styles', type: 'textarea', default: DEFAULT_STYLES.join('\n'), hint: 'One per line.' },
    ],
    async run(ctx) {
        const names = String(ctx.params.styles ?? DEFAULT_STYLES.join('\n')).split('\n').map((s) => s.trim()).filter(Boolean);
        if (names.length < 3) throw new Error('A map needs at least three styles.');
        const { yue } = loadYue(ctx, String(ctx.params.model || 'YuE2-3B'));
        const vectors = [], rowNorms = [], means = [];
        for (let i = 0; i < names.length; i++) {
            if (ctx.emitProgress) ctx.emitProgress(i, names.length, names[i]);
            const e = yue.embedTags(names[i], SLOTS);
            const norms = [];
            const mean = new Float64Array(WIDTH);
            for (let r = 0; r < SLOTS; r++) {
                let ss = 0;
                for (let j = 0; j < WIDTH; j++) { const v = e[r * WIDTH + j]; ss += v * v; mean[j] += v / SLOTS; }
                norms.push(Math.sqrt(ss));
            }
            vectors.push(Array.from(e));
            rowNorms.push(norms);
            means.push(mean);
        }
        const xy = fitPlane(pcaCoords(means, 2)).map(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))]);
        return {
            landmarks: createMediaValue('data', { kind: 'landmarks', space: TAGS_SPACE, names, xy, vectors, rowNorms },
                { space: `landmarks:${TAGS_SPACE}` }),
        };
    },
};

module.exports = { MUSIC_ATLAS_BLUEPRINT, DEFAULT_STYLES, pcaCoords, fitPlane };
