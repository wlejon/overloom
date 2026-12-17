# Overloom

Hardware-routed multi-modal AI synthesis and creative studio built natively on `bro`.

One application, two runtime modes:

- **Windowed Studio (`bro --grant declared /home/j/projects/overloom`)** — Runs the full local hardware stack in a background `Worker` with zero-copy `GpuTensor` transfer + live `.bk` GPU rendering at 120 fps, synchronized **Stage / Split / Flow** lenses, direct Stage manipulation (Mask Brush, Before/After Compare Wipe, 3D Orbit Drag, Audio Playback, Branch & Cull Sweep Explorer), Undo/Redo, Command Palette (`Ctrl+K`), `.overloom.json` persistence, PNG provenance / external workflow import, and optional connections to remote `bro-server` compute peers.
- **Headless Compute Server (`bro-server --grant declared /home/j/projects/overloom -- --host 0.0.0.0 --port 7740 --token <secret>`)** — Boots the exact same `src/fabric/` + `src/models/` stack on any local, rented, or cloud GPU machine, exposing authenticated WebSocket RPC, live step preview streaming, hardware telemetry, on-demand resumable SHA-256 model auto-provisioning, and private asset push.

## Architecture

- **`src/ir/`** — Day-1 multi-modal typed dataflow contract (`image`, `clip`, `audio`, `scene3d`, `text`, `latent`, `condition`, `mask`, `control`, `data`), canonical content-addressed hashing, hierarchical `FlowGraph` + `Takes`, `.overloom.json` persistence, WAV export, and edge-only PNG provenance / external workflow adapters.
- **`src/fabric/`** — Hardware topology probe, `HardwareRouter` (warm-weight affinity, data locality, user pins, remote offload), `WeightResidencyCache` (VRAM budget + LRU eviction), content-addressed streaming/interruptible `FlowExecutor`, `ModelStore` auto-provisioner, `runBranchSweep` engine, `worker_entry.js` (zero-copy `GpuTensor`), `remote_server.js`, and unified `FabricHub` transport.
- **`src/models/`** — Pure-JS + `.bk` model blueprints (`bro.tensor` & `bro.lm`):
  - **SD 1.5 / LCM** (`image.sd15_lcm`) — CLIP-L + UNet2D + AutoencoderKL (Encoder + Decoder) supporting txt2img, img2img, painted-mask inpainting, CFG, on-GPU LoRA hot-patching, and 5 schedulers (`lcm`, `dpmpp_2m`, `euler`, `euler_a`, `ddim`).
  - **PixArt-Sigma DiT** (`image.dit_pixart`) — Pure-JS 28-layer Diffusion Transformer using non-affine `fusedLayernormModulate`, 2D sinusoidal patch embeddings, adaLN-single, FlashAttention, T5-XXL cross-attention, and VAE decode.
  - **LLM Prompt Director** (`text.llm_director`) — Local Qwen3 / Gemma / HF / GGUF creative prompt director via `bro.lm`.
  - **Multi-Modal Instruments** — Procedural Field, Load Image, LoRA Adapter Stack, GPU Grade (live editable `.bk` shader), Upscale & Sharpen, Mask Field (with Stage Paint Brush), Composite, 3D Camera Stage (beauty/depth/normals), Motion Clip, Audio Synth, Audio FX & Delay, and Visual Critic.
- **`src/studio/`** — 120 fps GPU-native Creative Surface (`StageView`, `SweepModal`, `FlowView`, `ComputeDrawer`, `CommandPalette`, `GpuViewport`, `StudioAudioPlayer`).

## Verification

```bash
bro-headless --grant declared /home/j/projects/overloom /home/j/projects/overloom/tests/test_ir_and_fabric.js
bro-headless --grant declared /home/j/projects/overloom /home/j/projects/overloom/tests/test_dit_and_llm.js
bro-headless --grant declared /home/j/projects/overloom /home/j/projects/overloom/tests/test_remote_server.js
bro-headless --grant declared /home/j/projects/overloom /home/j/projects/overloom/tests/test_ui_visual.js
```
