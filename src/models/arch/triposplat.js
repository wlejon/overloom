// Overloom — TripoSplat (bro.triposplat): a picture of a thing in, the thing in 3D out
// (a Gaussian splat cloud). It cuts the thing from its backdrop when a BiRefNet folder
// is on the machine.

'use strict';

const fs = require('fs');
const path = require('path');
const { createMediaValue } = require('../../ir/types.js');
const { plainSplatCloud } = require('../../ir/splat_cloud.js');
const { loadCached } = require('./util.js');

function steps(entry) {
    return [{
        key: 'to3d', title: '3D from picture', doc: 'The thing in the picture, in 3D.',
        inputs: [
            { name: 'picture', label: 'Picture', type: 'image' },
            { name: 'cutout', label: 'Cut it out', type: 'toggle', default: true },
            { name: 'steps', label: 'Detail', type: 'number', min: 4, max: 30, step: 2, default: 12 },
            { name: 'points', label: 'Points', type: 'choice', options: ['32768', '65536', '131072', '262144'], default: '131072', more: true },
        ],
        outputs: [{ name: 'scene', label: '3D', type: 'scene3d' }],
        bytes: 6 * 1024 ** 3,
        run: (ctx, v) => {
            const img = v.picture;
            if (!img || !img.payload || !img.payload.rgba) throw new Error('Wire a picture in.');
            if (typeof bro === 'undefined' || !bro.triposplat) throw new Error('bro.triposplat is not available on this machine');
            const dir = entry.path;
            const biref = ctx.store ? ctx.store.find('birefnet') : null;
            const birefFile = biref ? (fs.existsSync(path.join(biref, 'model.safetensors')) ? path.join(biref, 'model.safetensors') : biref) : null;
            const ts = loadCached(ctx, `triposplat:${dir}:${birefFile || ''}`, 6 * 1024 ** 3, entry.name || entry.id, () => bro.triposplat.load(Object.assign({
                dinov3: path.join(dir, 'clip_vision', 'dino_v3_vit_h.safetensors'),
                vae: path.join(dir, 'vae', 'flux2-vae.safetensors'),
                flow: path.join(dir, 'diffusion_models', 'triposplat_fp16.safetensors'),
                decoder: path.join(dir, 'vae', 'triposplat_vae_decoder_fp16.safetensors'),
            }, birefFile ? { birefnet: birefFile } : {})));
            const w = img.width || img.payload.width, h = img.height || img.payload.height;
            const cut = Boolean(v.cutout) && Boolean(ts.backgroundRemoval);
            ctx.emitProgress(1, 2, cut ? 'Cutting it out, building it in 3D' : 'Building it in 3D');
            const cloud = ts.generate({ data: img.payload.rgba, width: w, height: h }, { steps: Math.round(v.steps || 12), numGaussians: parseInt(v.points, 10) || 131072, removeBackground: cut });
            if (!cloud || cloud.cancelled) throw Object.assign(new Error('Cancelled'), { cancelled: true });
            return { scene: createMediaValue('scene3d', { width: w, height: h, rgba: img.payload.rgba, splatCount: cloud.count || 0, cloud: plainSplatCloud(cloud) }, { width: w, height: h }) };
        },
    }];
}

module.exports = { id: 'triposplat', version: '1', matches: (e) => e.family === 'triposplat', steps };
