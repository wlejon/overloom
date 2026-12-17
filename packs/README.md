# Control packs

A control pack is everything a model can be steered by beyond its prompt,
found by research and shipped as data: the directions, dials, maps and readouts
for one model family. Each family is a folder with a `pack.json` and the data
files it names. The published copy is the Hugging Face dataset
[`wlejon/bro-controls`](https://huggingface.co/datasets/wlejon/bro-controls),
one folder per family; this folder holds the manifests.

| family | models | what it carries |
|---|---|---|
| `krea2` | Krea 2, Krea 2 Turbo | 18 named axes, the judged SAE deck and all 391 atoms, affect and mouth banks, AdaLN and band dials, gates, expression field, reference picture, spatial paint, minting |
| `qwen-image-2.1` | Qwen-Image 2.1 | 88 axes, the fitted desk (round 3, and round 2 for comparison), gate multipliers, norm_out, prefix K/V, gate paint, spatial paint, condition images, minting |
| `qwen-tts` | Qwen3-TTS Base, CustomVoice, VoiceDesign | the voice map, emotion and masculine/feminine directions, the accent map (derived from the model), cloning |

## pack.json

```json
{
  "format": "overloom-control-pack/1",
  "family": "krea2",
  "models": ["krea/Krea-2-Turbo"],
  "spaces":   { "fused": { "dim": 6144, "doc": "..." } },
  "banks":    { "axes": { "file": "axes_turbo.bcd1", "format": "bcd1", "space": "fused", "meta": "axes_meta.json" } },
  "controls": [ { "id": "axes", "kind": "directions", "bank": "axes", "min": -6, "max": 6, "neutral": 0,
                  "acts": "prime", "cost": "render" } ],
  "budgets":  { }
}
```

- **spaces**: the model's vector spaces a direction can live in, with their
  width. A direction from one space never applies in another.
- **banks**: data files. `format` is one of
  - `bcd1`: binary directions (brodiffusion's `cond_control.h`), `BCD1`, u32
    count, u32 dim, then per direction u32 name length, the UTF-8 name, a
    float32 scale (the natural injection norm) and `dim` float32s of unit
    direction;
  - `taps-dirs`: JSON `{ span, gain, axes: { key: [span floats] } }`;
  - `keyed-dirs`: JSON with `full: { key: [floats] }` and optional `label`,
    `defaultAlpha`, `alphaMax`;
  - `pca-basis`: JSON `{ dim, k, mean, comps, std, points }`, a low-dimensional
    map of a space (`derived` instead of `file` when the model itself supplies it);
  - a family's own format (`qwen-image.desk`).

  A bank with `repo` (`datasets/<owner>/<name>` or `<owner>/<name>`) reads
  its file from that Hugging Face repo instead of the pack's folder, so data
  already published beside a model is not copied.
  `meta` names a JSON of `{ axis: { label, category, order } }`; `verdicts`
  names a person's judgement of unnamed directions (`keep`, `hijack`, `dupe`,
  `inert`).
- **controls**: what a person can turn. `kind` is one of `dial` (a family
  mechanism and a range), `directions` (one slider per direction of a bank),
  `faders`, `map` (a point in a `pca-basis`), `phrase`, `reference`, `mask`,
  `spatial`, `mint`, `readout`, `adapter`, `choice` or `text`. `variants`
  limits a control to some checkpoints of the family.
- **acts** says where in the run a control takes effect: `prime` (the
  conditioning, before the first step), `step` (re-issued every step),
  `forward` (model state for every forward), `prefill` (a speech model's
  prompt). **cost** says what a change costs: `render` (a new render), `render2x`
  (two states stepped together), `scrub` (a cheap preview), `stream` (heard
  in the next streamed chunk).
- **budgets**: limits shared by several controls, such as the total direction
  injection a scene absorbs before the injection is what gets drawn.

overloom reads a pack with `src/models/packs.js` and applies it with the
family's runner in `src/models/families/`.
