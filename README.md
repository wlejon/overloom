# Overloom

Overloom is a multi-modal AI synthesis and creative studio built on [`bro`](https://github.com/wlejon/bro). Compose images, video clips, 3D camera guides, audio, and text prompts on a live GPU Stage, inspect or rewire any step in the synchronized Flow patchbay, and route heavy models across local or remote GPUs.

![Overloom Stage](docs/screenshots/stage.png)

## Quick Start

Overloom runs on Linux, macOS, and Windows using [`bro`](https://github.com/wlejon/bro).

### Run Locally

**Linux / macOS:**
```bash
git clone https://github.com/wlejon/overloom.git
./bro/build-release/bro --grant declared ./overloom
```

**Windows (PowerShell):**
```powershell
git clone https://github.com/wlejon/overloom.git
.\bro\build\Release\bro.exe --grant declared .\overloom
```

Overloom opens straight onto the Stage using your local GPU (Vulkan, CUDA, or Metal) or CPU.

### Connect to a Remote GPU

Run the same app in headless server mode on any machine with a GPU:

```bash
bro-server --grant declared ./overloom -- --host 0.0.0.0 --port 7740 --token your-secret
```

Then in the windowed app on your desktop or laptop:
1. Click the hardware badge in the top-right corner to open **Compute Fabric & Models**.
2. Enter `ws://<gpu-host>:7740` (or `ws://127.0.0.1:7740` over an SSH tunnel), enter your token, and click **Connect**.
3. Enable **Offload heavy models to remote** or pin individual instruments in Flow to that server.
4. Click **Auto-Provision** on any missing model to download and verify weights directly on the remote machine.

## Using Overloom

### Stage, Takes, and Direct Controls
- **Live Stage**: Preview generated images, paint directly with **Mask Brush**, drag the **Compare Wipe** divider to inspect before/after edits, orbit the **3D Camera Stage** by dragging, play synthesized **Audio**, and scrub **Motion Clips**.
- **Takes**: Click **Fork** to branch into a new Take without overwriting your work. Click any Take in the bottom strip to restore its exact state.
- **PNG & Project Files**: Export PNGs with full embedded project provenance, or drop an exported PNG or `.overloom.json` project back onto the window to reopen and continue from it.

### Branch & Cull Sweeps
Open **Sweep (4x)** to generate multiple variations (seeds, styles, exposure, and other parameters), score them automatically with Visual Critic, and promote the winner straight to the Stage.

![Overloom Sweep Explorer](docs/screenshots/sweep.png)

### Flow Patchbay & Glass Box
Switch to **Flow** (or **Split** to see Stage and Flow side by side) to add instruments, drag wires between compatible ports, pin any step to a specific GPU, or double-click an instrument to open its **Glass Box** and live-edit `.bk` GPU shaders directly.

![Overloom Flow and Glass Box](docs/screenshots/flow.png)

### Models Included
Switch templates in the top-left menu or add instruments in Flow:
- **Image Synthesis**: SD 1.5 / LCM (txt2img, img2img, mask inpainting, CFG, LoRA adapters, 5 schedulers) and PixArt-Sigma DiT with T5-XXL.
- **Language & Direction**: Local LLM Prompt Director (Qwen3, Gemma, and Hugging Face / GGUF models).
- **Media & Post**: Procedural Field, Load Image, Live `.bk` GPU Grade, 2x Upscale & Sharpen, Mask Field, Composite, 3D Camera Stage, Motion Clip, Audio Synth, Audio FX & Delay, and Visual Critic.

Point Overloom at existing local checkpoints via `OVERLOOM_MODELS_DIR` or `bro`'s model directories, or download directly from the Compute drawer.

## Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Run |
| `1` / `2` / `3` | Stage / Split / Flow |
| `F` | Fork new Take |
| `M` | Toggle Mask Brush |
| `C` | Toggle Compare Wipe |
| `Ctrl+K` | Command Palette |
| `Ctrl+S` | Save project |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo |
| `Esc` | Close modal or drawer |

## License

MIT. See [LICENSE](LICENSE).
