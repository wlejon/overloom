# Overloom

Hardware-routed multi-modal AI synthesis and creative studio built on `bro`.

One application, two runtime modes:

- **Windowed Studio (`bro /home/j/projects/overloom`)** — Boots the full local hardware stack in a background `Worker` (zero-copy `GpuTensor` transfer + live `.bk` GPU rendering at 120 fps), paired with synchronized **Stage** and **Flow** lenses, non-destructive **Takes**, and optional connections to remote `bro-server` compute peers.
- **Headless Compute Server (`bro-server /home/j/projects/overloom -- --port 7740 --token <secret>`)** — Boots the exact same `src/fabric/` + `src/models/` stack on any local or rented GPU machine, exposing authenticated WebSocket RPC, live step preview streaming, hardware telemetry, and on-demand model auto-provisioning.

## Architecture

- `src/ir/` — Multi-modal typed dataflow IR (`image`, `clip`, `audio`, `scene3d`, `text`, `latent`, `condition`, `mask`, `control`, `data`), content-addressed hashing, provenance, and edge PNG metadata adapters.
- `src/fabric/` — Hardware probe, placement router, VRAM/RAM residency cache, streaming/interruptible executor, model catalog & auto-provisioner, and unified local (`Worker` zero-copy) + remote (`WebSocket`) transport.
- `src/models/` — Pure-JS + `.bk` model blueprints (`bro.tensor`) and deterministic multi-modal GPU/audio/3D instruments.
- `src/studio/` — 120 fps GPU-native Creative Surface (`Stage`, `Flow`, `Compute & Models` drawer).
