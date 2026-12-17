# Overloom

Overloom is a multi-modal AI synthesis and creative studio built on [`bro`](https://github.com/wlejon/bro). Create and edit images, synthesize natural speech, reconstruct 3D Gaussian Splats, and direct prompts with local or remote GPUs from one unified Stage and Flow workspace.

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

Overloom opens onto a clean Stage using your local GPU (Vulkan, CUDA, or Metal) or CPU.

### Connect to a Remote GPU

Run the same app in headless server mode on any machine with a GPU:

```bash
bro-server --grant declared ./overloom -- --host 0.0.0.0 --port 7740 --token your-secret
```

Then in the windowed app on your desktop or laptop:
1. Click the hardware badge in the top-right corner to open **Compute Fabric & Models**.
2. Enter `ws://<gpu-host>:7740` (or `ws://127.0.0.1:7740` over an SSH tunnel), enter your token, and click **Connect**.
3. Pick any installed model from the **Model** dropdown (models on connected servers are automatically discovered and routed to the machine that holds them).
4. Click **Run** to execute heavy models on the remote GPU while live grading and presentation stay instant on your local machine.

## Using Overloom

### Workspaces & Modality-Native Stage
Switch workspaces from the top-left menu:
- **Create Image**: Generate images with **Qwen-Image 2.1**, **Sana 1.6B / 600M**, **FLUX.1**, or **PixArt-Sigma**, with real-time GPU color grading, **Mask Brush**, **Compare Wipe**, and **Takes**.
- **Edit Image (Qwen-Image 2.1)**: Drop any PNG onto the window and describe the edit in natural language.
- **Voice & Speech (Qwen3-TTS)**: Synthesize studio speech with natural-language voice design, waveform preview, playback, and 16-bit WAV export.
- **LLM-Directed Image**: Expand brief concepts into detailed art direction with **Qwen3** before generating and upscaling.
- **Image to 3D (TripoSplat)**: Reconstruct 3D Gaussian Splats (`.ply`) from a single image.

![Overloom Voice & Speech](docs/screenshots/voice.png)

### Branch & Cull Sweeps
Open **Sweep (4x)** to generate variations across seeds, guidance, or exposure, compare candidates side by side, and promote your favorite straight to the Stage.

![Overloom Sweep Explorer](docs/screenshots/sweep.png)

### Flow Patchbay & Glass Box
Switch to **Flow** (or **Split** to see Stage and Flow side by side) to add instruments, drag wires between compatible ports, pin any step to a specific GPU, or double-click an instrument to open its **Glass Box** and live-edit `.bk` GPU shaders directly.

![Overloom Flow and Glass Box](docs/screenshots/flow.png)

### Projects & Provenance
- **Takes**: Click **Fork** to branch into a new Take without overwriting your work. Click any Take in the bottom strip to restore its exact state.
- **PNG & Project Files**: Export PNGs with full embedded project provenance, or drop an exported PNG or `.overloom.json` project back onto the window to reopen and continue from it.
- **Model Discovery**: Point Overloom at existing local checkpoints via `OVERLOOM_MODELS_DIR` or `bro`'s model directories, or connect to a remote GPU server.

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
