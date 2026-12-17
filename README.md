# Overloom

Overloom is a multi-modal AI studio built on [`bro`](https://github.com/wlejon/bro). Make and edit images, speech and 3D models with models on your own GPU or on GPU servers you connect, from one window.

![Image to 3D on the Stage](docs/screenshots/stage.png)

## Quick Start

Overloom runs on Linux, macOS and Windows on [`bro`](https://github.com/wlejon/bro).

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

### GPU servers

Run the same app as a headless server on any machine with a GPU:

```bash
bro-server --grant declared ./overloom -- --host 0.0.0.0 --port 7740 --token your-secret
```

In the windowed app, click the status pill at the top right to open **Servers & Models**, enter `host:7740` and the token, and click **Connect**. Servers you add are remembered and reconnect on their own at launch and after a dropped connection. Models on a connected server appear in each workspace's model list with the machine they're on; with **Run heavy models on a server when one is connected** on (the default), heavy steps run there while the Look and the Stage stay on your machine.

![Servers & Models](docs/screenshots/servers.png)

## Using Overloom

### Workspaces

Click the workspace name at the top left (or press `W`) to choose what to make. Each workspace card says what it needs and whether a connected machine has it. Switching keeps every workspace's takes and settings.

![Choosing a workspace](docs/screenshots/launcher.png)

- **Create Image**: describe a picture and generate it with Qwen-Image 2.1, Sana or PixArt-Sigma, then adjust its Look, paint a mask, compare before and after, and make variations.
- **Edit Image**: drop in a photo and describe the change (Qwen-Image 2.1).
- **Voice & Speech**: write a script, describe the voice, and play or export the speech (Qwen3-TTS).
- **Directed Image**: give a short idea; a language model writes the full art direction and the image follows.
- **Image to 3D**: describe an object; it is pictured, cut out of its backdrop and rebuilt as a 3D Gaussian splat you can orbit on the Stage and export as `.ply` (TripoSplat).

![Create Image](docs/screenshots/create-image.png)

### The Stage

- Results fill the Stage. Images fit the window: scroll to zoom about the cursor, drag to pan, double-click or `F` for fit and 1:1. 3D models turn slowly until you drag to orbit (right-drag pans, scroll zooms, double-click reframes).
- The prompt (or script) sits under the Stage; `Ctrl+Enter` runs.
- While a run goes, a panel shows each step, where it runs, its progress and the elapsed time, with **Cancel** (or `Esc`). A run that fails shows what failed and why, with **Try again** and **Show in Flow**.
- **Look** settings (exposure, contrast, saturation, vignette) change the shown image at once on the GPU, also for images made on a server, without running again.
- Every run is kept as a take in the strip under the Stage. Picking one shows its result and puts its settings back without running anything; **Vary** (`V`) runs again with a new seed.

![Voice & Speech](docs/screenshots/voice.png)

### Flow

Switch to **Flow** (or **Split** for the Stage and Flow side by side) to see every step and where it ran, add steps, wire ports, pin a step to a machine, choose which step the Stage shows, and edit the GPU grade's `.bk` shader live.

![Stage and Flow side by side](docs/screenshots/flow.png)

### Projects and export

- **Export** (`Ctrl+E`) asks where to save: PNG with the project embedded, WAV for speech, PLY for 3D models.
- **Save** (`Ctrl+S`) writes an `.overloom.json` project. Drop a project or an exported PNG onto the window to reopen it; drop a plain photo to edit it.
- Overloom finds local checkpoints through `OVERLOOM_MODELS_DIR` and `bro`'s model directories.

## Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Run |
| `Esc` | Close the open panel, or cancel the run |
| `V` | Run again with a new seed |
| `W` | Choose a workspace |
| `1` / `2` / `3` | Stage / Split / Flow |
| `F` | Fit the image, or reframe the 3D model |
| `M` / `C` | Mask brush / compare before and after |
| `P` | Play or pause speech |
| `/` | Edit the prompt |
| `Ctrl+K` | Command palette |
| `Ctrl+S` / `Ctrl+Shift+S` | Save project / save as |
| `Ctrl+E` | Export |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo |

## License

MIT. See [LICENSE](LICENSE).
