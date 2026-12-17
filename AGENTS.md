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
- **Studio layout**: `app.js` owns workspaces (one session each: graph, takes with their kept outputs, undo), runs (`run_controller.js`) and the top bar; `app_commands.js` holds graph editing, projects, keyboard and the palette; `connections.js` keeps saved GPU servers. The Stage (`stage/`), Inspector (`inspector/`), Flow (`flow/`) and Servers & Models (`compute/`) are views the app drives. Styles live in `src/studio/styles/`.
- **Control packs**: what a model can be steered by beyond its prompt is data, not code: `packs/<id>/pack.json` and its banks (`packs/README.md`), published to the Hugging Face dataset `wlejon/bro-controls` and installed on the machine that has the model (`src/models/packs.js`). A family's runner (`src/models/families/`) applies a pack's values to its pipeline; the inspector draws a pack from its description (`src/studio/inspector/model_controls.js`). A pack edited here reaches machines only once its files are uploaded to the dataset.
- **Live steps (sessions)**: a blueprint with `kind: 'session'` keeps running once started (`start(ctx)` returns a handle with `update`, `setPlayhead`, `act`, `stop`; contract in `src/fabric/sessions.js`). The executor skips it in an ordinary run; `SessionHost` starts it with its upstream computed, hands it the newest params and inputs (latest value wins) and forwards its `session:stream` / `session:state` / `session:event` / `session:ended` events through the Worker or a GPU server's websocket (stream chunks travel as base64 there). The studio plays its stream and reports the playhead (`src/studio/live/`), and a Stage whose primary step is live shows the live deck (`stage/live_deck.js`) with Play/Stop in place of Run.
- **Published views**: a flow puts widgets on the Stage with `graph.stage.panels` (`[{ nodeId, key, label }]`); each is that param's inspector control drawn large (`buildControl(..., { large: true })`, rendered by `app_live.js`). A widget type is a param type with a control (`pad` → `widgets/pad_widget.js`, `map` → `widgets/map_widget.js`), named by what is wired into its node (`ctx.upstreamLabel`); one that draws what is wired in (the map's landmarks) gets it with `ctx.nodeOutput`, which runs only the steps making it (`app.upstreamValue`). A widget draws with the same weight function its step computes with, so what it shows is what is heard.
- **Cross-platform discipline**: Never hardcode `/tmp` or user home paths; always use `os.tmpdir()`, `os.homedir()`, `path.join()`, and `bro.app.*Dir`.
- **File size limits**: Keep every source file strictly under 1,000 lines.

## Verification
Run all 6 headless suites against the sibling `bro` build before committing:
```bash
../bro/build-release/bro-headless --grant declared . tests/test_control_packs.js
../bro/build-release/bro-headless --grant declared . tests/test_ir_and_fabric.js
../bro/build-release/bro-headless --grant declared . tests/test_model_sources.js
../bro/build-release/bro-headless --grant declared . tests/test_dit_and_llm.js
../bro/build-release/bro-headless --grant declared . tests/test_remote_server.js
../bro/build-release/bro-headless --grant declared . tests/test_ui_visual.js
```
`test_ui_visual.js` also runs the server workspaces (image, speech, 3D, cancel) against a GPU server when given one: `-- --server ws://host:7740 --token T --out <screenshot dir>`.
