# Overloom: Agent Instructions

Overloom is a standalone cross-platform (`Linux`, `macOS`, `Windows`) multi-modal AI synthesis and creative studio running on the [`bro`](https://github.com/wlejon/bro) native runtime.

## Architectural Seams
- **Single app, dual runtime entry**:
  - `index.html` -> `src/studio/app.js` + `worker.js` (windowed `bro`, local GPU stack + optional remote peers)
  - `server.js` -> `src/fabric/remote_server.js` (headless `bro-server`, no DOM dependency)
- **Strict layer rules**:
  - `src/ir/` depends only on JS + `bro.image` edge adapters.
  - `src/fabric/` and `src/models/` must remain DOM-free so they run identically in a `Worker`, `bro-server`, and `bro-headless`.
  - `src/studio/` communicates with compute exclusively through `FabricHub` (`src/fabric/transport.js`).
- **Models describe themselves** (`src/models/arch/`): a model enters a flow as its own steps, read from its files by the adapter for its architecture (`diffusion.js`, `yue2.js`, `qwen_tts.js`, `lm.js`, `triposplat.js`, `parakeet.js`), never per use. A step lists its inputs (with types, defaults and ranges), outputs and `run`; `addModelBlueprints` registers each as the blueprint `model:<model id>:<step>` on the machine that scans the model, and the hub merges them from every machine (`model_rpc.js` attaches them to each catalog). A control pack's dials and directions become inputs of the step (`pack_inputs.js`). A step with `kind: 'stream'` and `open` is a live step (Parakeet's listen); the page's registry adds the local models' steps (`pageBlueprints`) so it opens where live parts run. Nothing elsewhere names a model: a new model of a known architecture needs no code; a new architecture is one adapter.
- **Parts** (`src/models/registry.js`): everything that is not a model is a general part, listed under where it is found when adding one (Sources, Surfaces, Flow, Pictures, Sound, Out, Measure).
- **Studio layout**: `app.js` owns the flow, its undo, runs (`run_controller.js`) and the top bar; the canvas is the whole studio (`canvas/`): `canvas_view.js` pans, zooms and wires; `node_view.js` draws a node with its settings as editors on it and each output's value under it (`value_view.js`); `surfaces.js` draws a pad, timeline, table, button or status on its node; `add_menu.js` adds a part or a model's step. Keep works on any output (`app_keep.js`, the shelf). Stream flows run page-side (`app_streams.js`). `connections.js` keeps saved GPU servers and `compute/` is Servers & Models. Styles live in `src/studio/styles/`.
- **Control packs**: what a model can be steered by beyond its prompt is data, not code: `packs/<id>/pack.json` and its banks (`packs/README.md`), published to the Hugging Face dataset `wlejon/bro-controls` and installed on the machine that has the model (`src/models/packs.js`). A family's runner (`src/models/families/`) applies a pack's values to its pipeline. A pack edited here reaches machines only once its files are uploaded to the dataset.
- **Stream steps** (`kind: 'stream'`, `src/fabric/streams.js`): a step that ticks every frame in the page while a flow streams. Its `open(ctx)` gets the cached values wired into it and `again(port, n)`, which makes what feeds `port` again on a copy of the flow with the seeds of every step making it moved on by `n` (the studio's `valueAgain`); its handle hears `upstreamChanged(ports)` the moment a step upstream is edited. Queue (`blueprints/queue.js`) is built on these: it repeats anything, so a radio or a slideshow is a flow, not a part. Runs of one model take turns on its machine (`inTurn` in `arch/index.js`).
- **Live steps (sessions)**: a blueprint with `kind: 'session'` keeps running once started (`start(ctx)` returns a handle with `update`, `setPlayhead`, `act`, `stop`; contract in `src/fabric/sessions.js`). The executor skips it in an ordinary run; `SessionHost` starts it with its upstream computed, hands it the newest params and inputs (latest value wins) and forwards its `session:stream` / `session:state` / `session:event` / `session:ended` events through the Worker or a GPU server's websocket (stream chunks travel as base64 there). The studio plays its stream and reports the playhead (`src/studio/live/`).
- **Cross-platform discipline**: Never hardcode `/tmp` or user home paths; always use `os.tmpdir()`, `os.homedir()`, `path.join()`, and `bro.app.*Dir`.
- **File size limits**: Keep every source file strictly under 1,000 lines.

## Verification
Run all 7 headless suites against the sibling `bro` build before committing:
```bash
../bro/build-release/bro-headless --grant declared . tests/test_control_packs.js
../bro/build-release/bro-headless --grant declared . tests/test_ir_and_fabric.js
../bro/build-release/bro-headless --grant declared . tests/test_model_sources.js
../bro/build-release/bro-headless --grant declared . tests/test_projects_and_sweeps.js
../bro/build-release/bro-headless --grant declared . tests/test_remote_server.js
../bro/build-release/bro-headless --grant declared . tests/test_workflow_import.js
../bro/build-release/bro-headless --grant declared . tests/test_ui_visual.js
```
`test_ui_visual.js` tours the canvas with parts that need no model weights and writes a screenshot of each state (`-- --out <screenshot dir>`).
