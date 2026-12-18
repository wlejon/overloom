# Overloom

Overloom is a canvas for building flows of AI models on [`bro`](https://github.com/wlejon/bro): models on your own GPU or on GPU servers you connect, wired to sources, control surfaces and outputs. Each model enters a flow as itself, with the inputs, outputs and settings it has, read from the model's own files.

![Words into Sana 600M, the picture on its node](docs/screenshots/canvas.png)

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

In the windowed app, click the status pill at the top right to open **Servers & Models**, click **+ Add a GPU server**, enter `host:7740` and the token, and click **Connect** (the command to start the server is there to copy). Servers you add are remembered and reconnect on their own at launch and after a dropped connection. A server's models add their steps to the canvas, and a step runs on the machine that has its model.

## The canvas

- **Add** (the button, `Space`, or double-click the canvas) lists every model's steps and every part, with a search box.
- Drag from an output to an input to wire them. An input wired from somewhere says where; an input left unwired shows its setting on the node.
- **Run** (`Ctrl+Enter`) makes what changed since the last run. Each node shows its progress while it runs and the value of each output under it when done: a picture, a sound with a play button, words, a list, numbers.
- Every output can be kept. A kept thing goes to the shelf under the canvas, to look at, play, or **Save** (a picture as PNG with the flow that made it inside, a sound as WAV).
- **Save** (`Ctrl+S`) writes an `.overloom.json` project; **Open** reads one. Undo and redo cover every edit.

## Models

A model's steps come from the model. Overloom reads its folder (its config files and pipeline description) through the adapter for its architecture, and each step it finds becomes something to add: its inputs are the things the model takes, with the model's own defaults, and only those.

| Architecture | Steps |
| --- | --- |
| Diffusers pipelines (SD 1.5, FLUX, Sana, PixArt-Sigma, Krea 2, Qwen-Image) | **picture**: words, a start picture and mask where the pipeline takes them, a LoRA chain, a guide; LoRA folders give **lora**, ControlNet folders give **guide** |
| YuE2 | **style** (style words as YuE2 reads them, to blend), **score** (the ABC score it would sing), **song** (a whole song, from style words or a blend, about as long as asked); the YuE2 VAE gives **encode** |
| Qwen3-TTS | **speak** (its speakers and languages, read from its config); Base checkpoints give **voice of** a clip |
| Language models (GGUF or safetensors) | **reply** |
| Parakeet | **hear** (a sound to words), **listen** (live sound to words as they come) |
| TripoSplat | **to 3D** from a picture |

A model of one of these architectures needs no Overloom code: put its folder where Overloom looks and its steps appear. A model's control pack (directions, dials and voices found in the model, from the Hugging Face dataset `wlejon/bro-controls`; format in `packs/README.md`) adds its controls to its steps as inputs.

### Adding a model

**Add a model…** in **Servers & Models** takes a Hugging Face repo (`owner/name`, `owner/name@revision`, or its link) or a model folder, `.gguf` or `.safetensors` on disk. **Check** says what the model is and how much it downloads; **Add** downloads a repo into that machine's model folder (only what bro loads, checked against the Hub's sha256, resumed if cut off) or links a folder where it is. Its steps are in **+ Add** at once, under the model's folder name (searching the name finds them); **Forget** takes them away again. **Servers & Models** lists each machine's models with the steps each gives a flow (click one to put it on the canvas), the models on disk that no step reads yet with what they are, and the ones that can be downloaded. Gated repos need `HF_TOKEN` or a saved `hf auth login` on the machine that downloads.

![Qwen3 0.6B, a language model added from a folder, answering on the canvas through its own reply step](docs/screenshots/added_model.png)

Overloom finds models in `OVERLOOM_MODELS_DIR`, `bro`'s model directories and its own `models` folder.

## Parts

- **Sources**: Words, Picture File, Load Sound, Video File, Microphone, Computer Audio (all of it, one app, or all but one), Camera, Screen, App Window, Recording (a sound file played as if live), Procedural Field, Audio Synth, 3D Camera Stage.
- **Surfaces**: Corner Pad (four vectors on the corners, blended where the puck is), Button (an event, from its node or a key), Every (an event every few seconds), Timeline.
- **Flow**:
  - **Queue** makes what is wired into it again and again with new seeds, keeps a few ready, and gives them out one at a time: when one ends, on **Next**, or every few seconds. A sound plays from its **Playing** output, crossfaded into the next. An edit upstream drops the ready ones and makes them from the new settings. Songs from YuE2 through a Queue to Speakers, with a pad between styles and a Button on Next, is a radio; pictures from any image model through a Queue are a slideshow of variations.
  - Script, Collect, Pick, Mix, Weighted Sum, Mint Direction, Saved Vector.

![A radio: two YuE2 styles on a pad, YuE2's song step, a Queue with a Skip button, and Speakers](docs/screenshots/radio.png)
- **Pictures**: GPU Grade, Edges, Resize, Upscale & Sharpen, Mask Field, Mask from Picture, Composite, Live Look, Picture in Picture, Words on Picture, Motion Clip.
- **Sound**: Echo & Warmth, Live Sound Effect, Mix Sound, Join Audio.
- **Out**: Speakers, Recording, Play Timeline, Render Video.
- **Measure**: Picture Meter, Vector Match, Visual Critic.

### Lists

A list wired into an input that takes one item runs the step once per item, and its output is a list with the same items. Each item is cached on its own, so editing or adding one item runs that item alone. **Script** is a table of lines and who says them; **Collect** gathers values under names; **Pick** takes the one under a name (a line's speaker's voice); **Join Audio** lays sounds end to end.

A step that ran once per item shows each item on its node as a row of its own: what it was made from (a line), the result, and **Retake**, which makes that item alone again with a new seed while the others stay as they are. Undo goes back to the take before.

![A cast: a Script's lines and speakers into Qwen3-TTS, each line with its own Retake](docs/screenshots/cast.png)

### Live

A flow with a live part streams when you press **Run**, until **Stop**. Each live node shows what passes through it as it passes. A live part's settings apply on its next tick; a part that is not live, wired into a live one, is made again when edited; rewiring restarts the stream. A picture stays on the GPU from capture to the screen. If a part fails (no camera, a locked screen) the stream stops and the node says why.

A model with a live step is a live part like any other: Parakeet's **listen** hears the last few seconds of a sound and gives words as they come, here written over the Screen and passed through Live Look, while the same sound plays through a Live Sound Effect.

![A Recording heard live by Parakeet, its words on the Screen through Live Look, the sound through a Live Sound Effect to Speakers](docs/screenshots/live.png)

### Video editing

**Video File** gives a clip, its pictures and its sound. **Timeline** lays clips, sounds and pictures (a **Collect** of them) on tracks: drag to move (snapping to other ends and the playhead) or trim, set an item's fade and volume, split at the playhead, delete, add tracks. **Play Timeline** plays the edit live, so live parts after it work on it. **Render Video**'s **Render** plays the flow once on its own clock, every frame, and writes a WebM with the sound.

![Two clips on a Timeline, played through Live Look into Render Video, each live frame on its node](docs/screenshots/video.png)

## ComfyUI workflows and pictures

Drop a ComfyUI workflow (saved or API form), or a PNG ComfyUI saved, onto the canvas. It becomes a flow of the models' own steps doing the same work: each sampling pass a model's **picture** step with its words, size, steps, guidance and seed, its LoRAs as **lora** steps, its ControlNet as a **guide** step (after **Edges** for a canny one), its start picture and mask where the step takes them. A notice says what was translated to fit (a model family that isn't here becomes one that is; an upscaling model becomes Resize; the sampler becomes the model's own schedule). Pictures are looked for beside the workflow file.

A PNG Overloom saved opens the flow that made it; any other picture comes in as a Picture File.

## Shortcuts

| Key | Action |
| --- | --- |
| `Ctrl+Enter` | Run (a live flow: start or stop it) |
| `Space` | Add a part |
| `Delete` | Delete the selected part |
| A Button's key | Press it while the flow streams |
| `Esc` | Close the add menu, or cancel the run |
| `Ctrl+S` | Save |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo |

## License

MIT. See [LICENSE](LICENSE).
