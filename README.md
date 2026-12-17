# Overloom

**Overloom** is a hardware-routed multi-modal AI synthesis and creative studio built natively on [`bro`](https://github.com/wlejon/bro) — zero Python, zero Electron, zero browser serialization tax.

It separates **compute physics** (model execution, multi-GPU/remote placement, weight residency caching, and resumable model provisioning) from **creative intent** (a 120 fps GPU-native Stage paired with a synchronized hierarchical Flow patchbay).

---

## One App, Two Runtime Modes

- **Windowed Studio (`bro`)** — Runs the full local hardware stack inside a background `Worker` with zero-copy `GpuTensor` transfer (`postMessage` transfer list) directly into a `'kernel'` GPU canvas and live `.bk` compute shaders, while optionally connecting to remote GPU servers.
- **Headless Compute Server (`bro-server`)** — Boots the exact same `src/fabric/` and `src/models/` engine with zero UI overhead on any Linux, macOS, Windows, or cloud GPU machine, serving authenticated WebSocket RPC, live step previews, hardware telemetry, on-demand SHA-256 model auto-provisioning, and private asset push.

---

## Quick Start

Requires [`bro`](https://github.com/wlejon/bro) (`bro`, `bro-server`, `bro-headless`).

### 1. Local Windowed Studio

**Linux / macOS:**
```bash
../bro/build-release/bro --grant declared .
```

**Windows (PowerShell):**
```powershell
..\bro\build\Release\bro.exe --grant declared .
```

### 2. Remote GPU Compute (e.g. Windows UI → Linux GPU Server)

Start Overloom in headless server mode on the GPU machine:
```bash
# On the GPU host (binds all interfaces on port 7740 with token auth)
../bro/build-release/bro-server --grant declared . -- --host 0.0.0.0 --port 7740 --token your-secret
```

Then on your client machine (Windows, macOS, or Linux):
1. Launch Overloom in windowed mode (`bro --grant declared .`).
2. Click the **hardware status pill** in the top-right corner (`VULKAN · ...` / `CUDA · ...`) to open **Compute Fabric & Models**.
3. Enter `ws://<gpu-host-ip>:7740` (or `ws://127.0.0.1:7740` over an SSH tunnel `ssh -L 7740:127.0.0.1:7740 user@gpu-host`), enter your token, and click **Connect**.
4. Toggle **Offload heavy models to remote** (or pin individual Flow nodes to the remote server in the Inspector). Heavy synthesis runs on the remote GPU while local `.bk` grading, masking, and compositing stay at 120 fps on your client.
5. Missing models can be **auto-provisioned directly onto the remote server** from the Compute drawer with resumable HTTP Range downloads and SHA-256 verification.

---

## Key Capabilities

### Multi-Modal First-Class Dataflow (`src/ir/`)
- Day-1 typed modalities: `image`, `clip`, `audio`, `scene3d`, `text`, `latent`, `condition`, `mask`, `control`, and `data` with port and latent-space compatibility checks (`sd15` vs `pixart` vs `flux`).
- Deterministic content-addressed execution keys (upstream nodes stay cached when tweaking downstream color grading or post-processing).
- Non-destructive **Takes** branching history, `.overloom.json` project save/open, 16-bit WAV audio export, and PNG metadata provenance (`bro.image.encodePng` / `readPngInfo`) with edge-only external workflow PNG import.

### Compute Fabric & Hardware Router (`src/fabric/`)
- **Hardware Topology Probe**: Detects local and remote Vulkan, CUDA, Metal, and CPU devices, unified vs. discrete memory budgets, and live `memoryStats`.
- **Placement Router & Weight Residency Cache**: Routes nodes by warm-weight affinity, upstream data locality, GPU headroom, or explicit user placement pins, with VRAM-budgeted LRU eviction.
- **Model Store & Auto-Provisioner**: Discovers local `.safetensors` and `.gguf` checkpoints across `OVERLOOM_MODELS_DIR`, `bro.models.dirs`, `~/models`, `~/projects/brodiffusion/weights`, and `~/projects/brolm/weights`, inspecting headers without loading weights into RAM/VRAM.
- **Automated Branch & Cull Sweep Engine**: Generates multi-variation sweeps (seeds, presets, exposure, etc.), auto-scores candidates via Visual Critic, and ranks winners in a side-by-side comparison grid.

### Pure-JS + `.bk` Model Blueprints (`src/models/`)
- **SD 1.5 / LCM (`image.sd15_lcm`)**: Pure-JS CLIP-L + UNet2D + AutoencoderKL (Encoder + Decoder) on `bro.tensor` supporting txt2img, img2img, painted-mask inpainting, CFG, on-GPU `.safetensors` LoRA hot-patching, `randnTorch` seeds, cancellation, live step previews, and 5 schedulers (`lcm`, `dpmpp_2m`, `euler`, `euler_a`, `ddim`).
- **PixArt-Sigma DiT (`image.dit_pixart`)**: Pure-JS 28-layer Diffusion Transformer + T5-XXL cross-attention using non-affine `fusedLayernormModulate`, 2D sinusoidal patch embeddings, adaLN-single, FlashAttention, and AutoencoderKL VAE.
- **LLM Prompt Director (`text.llm_director`)**: Local LLM creative direction via `bro.lm` (Qwen3 / Gemma / HF / GGUF) with deterministic studio fallback.
- **Native Studio Instruments**: Procedural Field, Load Image, LoRA Adapter Stack, GPU Grade (live-editable `.bk` GPU shader), Upscale & Sharpen (`lanczos3` + unsharp), Mask Field (parametric + painted Stage mask), Composite, 3D Camera Stage (beauty/depth/normals), Motion Clip, Audio Synth, Audio FX & Delay, and Visual Critic.

### 120 fps Creative Surface (`src/studio/`)
- **Stage**: Live zero-copy `'kernel'` GPU canvas (`GPU-BK-GRADED`), interactive **Mask Brush**, draggable **Before / After Compare Wipe**, click-drag **3D Camera Orbit**, animated **Motion Clip**, real Web Audio playback + WAV export, **Visual Critic**, **Sweep Compare Grid**, and **Takes** strip.
- **Flow**: Synchronized interactive patchbay with infinite pan/zoom, Fit View, modality-colored clickable wires, live `RUN`/`CACHE`/`ms` execution halos, per-node hardware placement pins, and **Glass Box** live `.bk` GPU shader editing with inline compiler diagnostics.
- **Keyboard Shortcuts**: `1` Stage · `2` Split · `3` Flow · `Space` Run · `F` Fork Take · `M` Mask Brush · `C` Compare Wipe · `Ctrl+K` Command Palette · `Ctrl+S` Save Project · `Ctrl+Z` / `Ctrl+Shift+Z` Undo / Redo · `Esc` Close Overlay.

---

## Verification Suite

```bash
# IR, HardwareRouter, PNG provenance, Worker zero-copy + memoization, pure-JS SD 1.5/LCM
../bro/build-release/bro-headless --grant declared . tests/test_ir_and_fabric.js

# PixArt-Sigma 28L DiT + T5-XXL, Qwen3 LLM Director, SD 1.5 img2img/inpaint/LoRA, Sweep, Project IO, WAV
../bro/build-release/bro-headless --grant declared . tests/test_dit_and_llm.js

# Authenticated remote bro-server, SHA-256 auto-provisioning, asset push, hybrid local+remote split
../bro/build-release/bro-headless --grant declared . tests/test_remote_server.js

# Full interactive UI & screenshot capture (set OVERLOOM_SCREENSHOT_DIR to customize output folder)
../bro/build-release/bro-headless --grant declared . tests/test_ui_visual.js
```

---

## License

MIT — see [LICENSE](LICENSE).
