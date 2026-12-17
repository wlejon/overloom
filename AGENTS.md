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
- **Cross-platform discipline**: Never hardcode `/tmp` or user home paths; always use `os.tmpdir()`, `os.homedir()`, `path.join()`, and `bro.app.*Dir`.
- **File size limits**: Keep every source file strictly under 1,000 lines.

## Verification
Run all 5 headless suites against the sibling `bro` build before committing:
```bash
../bro/build-release/bro-headless --grant declared . tests/test_ir_and_fabric.js
../bro/build-release/bro-headless --grant declared . tests/test_model_sources.js
../bro/build-release/bro-headless --grant declared . tests/test_dit_and_llm.js
../bro/build-release/bro-headless --grant declared . tests/test_remote_server.js
../bro/build-release/bro-headless --grant declared . tests/test_ui_visual.js
```
`test_ui_visual.js` also runs the server workspaces (image, speech, 3D, cancel) against a GPU server when given one: `-- --server ws://host:7740 --token T --out <screenshot dir>`.
