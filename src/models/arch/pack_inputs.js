// Overloom — a control pack's controls as a model step's inputs. Each slider a pack
// offers (a direction, a dial, a fader) becomes a number input named by its key, in the
// group of its control; the values a step reads back are the ones moved off their rest.

'use strict';

const { openPack, describePack } = require('../packs.js');

/** Number inputs for the installed pack `packId`, or [] when it is not on this machine. */
function packInputs(store, packId, opts = {}) {
    if (!store || !packId) return [];
    let pack = null;
    try { pack = openPack(store, packId); } catch (_) { pack = null; }
    if (!pack) return [];
    const out = [];
    for (const c of describePack(pack, opts).controls) {
        const range = (x) => ({ min: Number(x.min ?? -1), max: Number(x.max ?? 1), step: Number(x.step ?? 0.01) });
        if (c.kind === 'directions' && !c.browse) {
            for (const it of c.items) {
                out.push(Object.assign({ name: `c:${it.key}`, label: it.label, type: 'number', default: 0, group: it.group || c.label || 'Controls',
                    doc: c.doc }, range(c)));
            }
        } else if (c.kind === 'dial' || c.kind === 'faders') {
            out.push(Object.assign({ name: `c:${c.key}`, label: c.label, type: 'number', default: Number(c.neutral ?? 0),
                group: c.group || 'Controls', doc: c.doc }, range(c)));
        }
    }
    return out;
}

/** The pack values a step was given: { key: value } for each control moved off its rest. */
function packValues(v, inputs) {
    const out = {};
    for (const p of inputs) {
        if (!p.name.startsWith('c:')) continue;
        const x = Number(v[p.name]);
        if (Number.isFinite(x) && x !== p.default) out[p.name.slice(2)] = x;
    }
    return out;
}

module.exports = { packInputs, packValues };
