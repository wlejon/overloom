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

### Adding a model

Click **Add a model…** (under any model list, in **Servers & Models**, on a workspace that is missing its model, or from the command palette) and give it one of:

- a Hugging Face repo, `owner/name` or `owner/name@revision`, or its `huggingface.co` link;
- a model folder, a `.gguf` or a `.safetensors` file on disk (**Browse…** picks a folder on this machine).

Choose the machine it goes on and click **Check**. Overloom says what the model makes, whether a workspace runs it (and why not, say for an SDXL pipeline or a repo with only PyTorch weights), and how much it downloads. **Add** then:

- downloads a Hugging Face repo into that machine's model folder as `<owner>/<name>`. It fetches only what bro loads: safetensors and GGUF with their configs and tokenizers, one precision of each component's weights (the smallest), and one quantization of a GGUF repo (Q8_0 first). Each file is downloaded on a native thread, three at a time, and checked against the Hub's sha256. A cancelled or failed download carries on from where it stopped the next time. The model appears once every file is in;
- uses a folder or file on disk where it is. Overloom remembers it, and it is listed as **Linked** in Servers & Models, where **Forget** stops listing it (its files stay).

The model then shows up in the model list that opened the dialog, already selected.

Gated and private repos need a Hugging Face token on the machine that downloads: `HF_TOKEN`, or the one `hf auth login` saved. Without access, **Check** says to accept the repo's terms and where. `HF_ENDPOINT` points at a mirror.

### Workspaces

Click the workspace name at the top left (or press `W`) to choose what to make. Each workspace card says what it needs and whether a connected machine has it. Switching keeps every workspace's takes and settings.

![Choosing a workspace](docs/screenshots/launcher.png)

- **Create Image**: describe a picture and generate it with Qwen-Image 2.1, Sana or PixArt-Sigma, then adjust its Look, paint a mask, compare before and after, and make variations.
- **Edit Image**: drop in a photo and describe the change (Qwen-Image 2.1).
- **Voice & Speech**: write a script, describe the voice, and play or export the speech (Qwen3-TTS).
- **Directed Image**: give a short idea; a language model writes the full art direction and the image follows.
- **Image to 3D**: describe an object; it is pictured, cut out of its backdrop and rebuilt as a 3D Gaussian splat you can orbit on the Stage and export as `.ply` (TripoSplat).
- **Endless Music**: music that never ends and goes where you steer it (YuE2, with its VAE beside it), made of the parts below: the **Endless Music** step, **Speakers**, and a **Keep** button on the Stage with what is playing and what is coming. **Run** starts it. Type another style and it is taken once you pause typing; the **Feel** sliders (energy, mood, acoustic to electronic, how full the band is, warmth, groove) change it as it plays. **Vary** starts a different piece. **Wordless voice** adds a voice sung as an instrument, syllables and no words: ethereal, humming, rhythmic (scat), choir or hybrid, or auto to suit the style. It is heard from the next part. Under **Advanced**, **Lock to a score (ABC)** holds it to a score: its `Q:` is the tempo, and style changes bridge on its beat. **Keep** (`K`) keeps the last 30 s heard as a stereo take, to play again or export as WAV. A kept take's card says what CLAP hears it as among the Music Map's styles ("like lo-fi hip hop"); hover for the next nearest and where the style you asked for ranks.
- **Song Radio**: whole songs one after another in a station's style (YuE2's song stream), crossfaded, with a wordless voice or words of your own, made of the **Songs** step, **Speakers**, and **Skip** (`S`), **More like this** (`M`) and **Keep** (`K`) buttons on the Stage beside the list of songs: on air, ready, being made. The next song is built while one plays, so Skip is instant once the list says it is ready. More like this puts a new take of the playing song next. Keep keeps the song on air whole (its own audio, without the crossfades) as a take, once it is made. A change of station, voice, words or a knob is taken by the next song (the waiting ones are made again); energy is heard on the playing one within a second.
- **Music Pad**: four styles on the corners of a pad on the Stage. Drag the puck between them while the music plays and it moves there within a few seconds (each style is YuE2's own embedding of its words, blended by where the puck is). Rename a corner in the inspector to change what it plays. **Draw journey** (or Shift-drag on the pad) draws a path for the puck. **Travel** carries the puck along it over 1 to 30 minutes, once or looping, so the music moves from one blend to the next on its own. The path is kept with the flow.
- **Image Dials**: a picture measured as you turn a model's dials. Make variations over any of its controls (Krea 2's literal ↔ stylized, crispness, gates, a named direction) and chart how stylized CLIP finds it, how sharp and how colourful.
- **Voice Blend**: two voices from the voice map, a blend between them, the blend spoken, and how alike the speech is to each voice. Make variations over **A ↔ B** to chart the voice moving from one to the other (Qwen3-TTS 0.6B Base, for its speaker encoder).
- **Voice Direction**: mint a change from two examples of one voice (as is, and made cheerful), carry it to another speaker, and speak it. Make variations over **How much of the change** to chart how cheerful CLAP hears it and whether it still sounds like that speaker.
- **Music Map**: about forty styles laid out by how YuE2 itself hears them, so neighbours sound alike. Put up to four spots down among them (click to add, drag to move, double-click to remove) and the music goes to the styles near the spots. The styles on the map are a list you can edit under Advanced.

![Create Image](docs/screenshots/create-image.png)

![A radio built from steps: Songs steered by a pad between two styles, the song list, and Skip, More like this and Keep buttons on the Stage](docs/screenshots/songs.png)

### Model controls

Some models can be steered by more than their prompt. Under **Model controls** (or **Voice controls**) the inspector shows what the selected model offers, read from its control pack the first time the model is picked:

- **Krea 2**: dials for detail density, crispness and how stylized the picture is; sliders for composition, color, light, rendering and mood; directions found in the model that nobody has named yet, added one at a time (ones marked *hijack* redraw the scene rather than restyle it); facial affect and mouth shape; an expression word and its strength; and how much of a connected reference picture rides along.
- **Qwen-Image 2.1**: its attribute sliders, how strongly its text and image streams are gated, and output-norm and prefix scales.
- **Qwen3-TTS**: a map of real speakers to take a voice from or blend between (Base and CustomVoice), emotion sliders, a feminine–masculine slider, another language's accent and how much of it, and a clip to clone a voice from (Base: connect it to the step's voice clip input).

A control set away from its neutral value is kept with the take; **Reset** puts them all back. The packs live in the Hugging Face dataset `wlejon/bro-controls` (format in `packs/README.md`); each machine downloads the ones it needs into its model folder under `.controls` and picks up republished files the next time it starts.

### The Stage

- Results fill the Stage. Images fit the window: scroll to zoom about the cursor, drag to pan, double-click or `F` for fit and 1:1. 3D models turn slowly until you drag to orbit (right-drag pans, scroll zooms, double-click reframes).
- The prompt (or script) sits under the Stage; `Ctrl+Enter` runs.
- While a run goes, a panel shows each step, where it runs, its progress and the elapsed time, with **Cancel** (or `Esc`). A run that fails shows what failed and why, with **Try again** and **Show in Flow**.
- **Look** settings (exposure, contrast, saturation, vignette) change the shown image at once on the GPU, also for images made on a server, without running again.
- Every run is kept as a take in the strip under the Stage. Picking one shows its result and puts its settings back without running anything; **Vary** (`V`) runs again with a new seed.
- **Variations** (in the command palette) runs the flow 4 to 12 times, over seeds or over any number in the flow from one value to another. That includes each of a model's controls: its dials and named directions, read from its control pack. It shows each result side by side, as a picture or as audio to play. Every measure in the flow is charted against the value, and the best by the first meter is marked. **Use this one** puts that version on the Stage as a take.

![Variations over Voice Blend's A ↔ B, charting how alike the speech is to each voice](docs/screenshots/variations.png)

![Voice & Speech](docs/screenshots/voice.png)

### Flow

Switch to **Flow** (or **Split** for the Stage and Flow side by side) to see every step and where it ran, add steps, wire ports, pin a step to a machine, choose which step the Stage shows, and edit the GPU grade's `.bk` shader live.

![Stage and Flow side by side](docs/screenshots/flow.png)

**Pictures** are made by the **Image Generator** with any image model here (SD 1.5, FLUX.1, Sana, PixArt-Sigma, Krea 2, Qwen-Image 2.1). Besides words, it takes:
- a **Start / Edit Image**: SD 1.5 and FLUX start from it, as far from it as **Change** says; Qwen-Image edits it;
- a **Repaint Mask**: SD 1.5 repaints the white and keeps the rest;
- **LoRAs**: a chain of **LoRA Adapter** steps (SD 1.5 and Krea 2);
- a **ControlNet Guide**: a picture the chosen ControlNet holds the result to, with a strength and how much of the run it lasts (SD 1.5).

A model that can't take something says so rather than ignoring it. **Edges** turns a picture into white edges on black, a guide for an edge ControlNet. **Resize** scales by a factor or to a size. **Mask from Picture** makes a mask from a picture's alpha, brightness or one colour.

Some steps pass a **vector** rather than media: a point in a model's own space, such as a Qwen3-TTS voice. A vector port only accepts vectors from the same space.
- **Voice of a Clip** turns a recording of someone speaking into that voice, using a Qwen3-TTS Base checkpoint's speaker encoder. **Load Sound** reads WAV, FLAC, MP3, Ogg or Opus.
- **Designed Voice** picks a voice from the voice map, with emotion and masculine/feminine.
- **Mix** finds a point between two vectors, and past either end. **Weighted Sum** adds a direction, takes one away, or scales.
- The speech step's **Voice** input speaks with whatever voice is wired to it. For example, mixing two cloned voices halfway gives a speaker between them.
- **Corner Pad** blends four vectors of one space by where its puck is: a quarter of each in the middle, all of one in its corner. A flow can publish it to the Stage, drawn large, like Music Pad does; it works for voices as well as music.
- **Map** blends the landmarks near its spots; **Style Atlas** makes landmarks from a list of styles, placed on the two directions YuE2's embeddings of them differ most along. Published to the Stage, the map is drawn large with each landmark's share.
- **Music Tags** turns words into YuE2's tag embedding; wired into a music step's **Tags** input (Endless Music, Songs), it steers the music in place of the style text. Unwire it and the music goes back to the text.
- **Mint Direction** turns two examples into the direction from one to the other (B − A). It keeps the raw length, makes it length 1, or makes it as long as the examples. Add it to another vector with **Weighted Sum** to move that one the same way. Given a name, it is kept on the machine that ran it, in `<models>/.vectors/<name>.json`, and **Saved Vector** brings it back in any flow.

**Lists** let one step make many things, each kept on its own:
- A list wired into an input that takes one item runs that step once per item. Its output is a list too, with the same items.
- Each item is cached on its own, so editing, adding or retaking one item runs that item alone.
- **Script** is a table of lines and who says them. A row keeps its identity while others are edited, added or removed.
- **Collect** gathers values wired into it under names (a cast: each speaker's voice under the speaker's name). **Pick** takes the item under a name. Given a script's speakers, it picks each line's voice.
- **Join Audio** lays sounds end to end with a pause between them.
- When the step feeding the Stage ran once per item, the Stage lists its items under the result: what each was made from (a speaker and a line), ▶ to hear it alone, **Retake** to make it again with a new seed, and ‹ › to go back to an earlier take of it.
- For example, a cast reading a script: the Script's lines go to the speech step's text, its speakers go to Pick (from a Collect of Designed Voices) and on to the speech step's Voice, and the speech goes to Join Audio.

**Live steps** work on sound and pictures as they arrive. A flow with one streams when you press **Run**, until **Stop**, and the Stage shows the step chosen for it, live, with its frame rate and how long a tick takes:
- **Microphone**; **Computer Audio**: what the computer plays, all of it, one app (the apps playing sound now are listed), or everything but one app; **Camera**; **Screen**: a display, sized for the flow; **App Window**: one app's window, even with others over it (chosen from the windows open now; it keeps its window by the app when the title changes).
- **Recording**: a sound file played in real time, as if it were arriving live.
- **Live Sound Effect** (gain, tone, echo), **Mix Sound** (two sounds as one, each brought to 48 kHz and kept in time) and **Speakers** for sound; **Live Look** (exposure, contrast, saturation, and edges, posterize, invert or heat), **Words on Picture** (words drawn over a picture, wrapped to two lines) and **Picture in Picture** (one picture over another, placed and sized) for pictures.
- **Endless Music** and **Songs** (YuE2): music made on the machine with the model, a little ahead, and played live as stereo sound to Speakers or any step after it. Their settings and what is wired into them (a style, a pad's or map's blend) steer them as they play. Songs has **Skip** and **More like this** inputs for events, and gives out the song on air whole once it is made, and its name. Each has a status to put on the Stage: the songs on air, ready and being made, or what plays and what is coming.
- **Events**: a **Button** to put on the Stage (or press with its key) and **Every** (a set number of seconds) make events. **Keep** keeps what is wired into it as a take on each event: a whole song as it is, or the last seconds of a live sound.
- **Live Captions**: what is being said in live sound, as words, by a speech recognition model (Parakeet) on the GPU. It hears the last few seconds again every fraction of a second, clears in silence, and keeps its model loaded across restarts. Its words can go to the Stage or to Words on Picture.
- A picture stays on the GPU from capture to the Stage.
- A live step's settings apply on its next tick. Steps that are not live, wired into live ones, are made again when edited. Rewiring restarts the stream.
- A Button, a status, a pad or a map can be put on the Stage (**Put on the Stage** beside it in the step's settings), where it shows large under what the Stage shows while the flow streams.
- If a step fails (no camera, a locked screen), the stream stops and says why.

**Video editing** is made of steps too:
- **Video File**: a video on this machine as a clip (WebM here), its pictures and its sound.
- **Timeline**: clips, sounds and pictures wired in (a **Collect** of them, under names) laid on tracks. They start end to end; its **Edit** widget changes the rest. Drag an item to move it (it snaps to other items' ends and the playhead, and up or down to another track of its kind), and drag its ends to trim it. Choose an item to set its fade and volume, split it at the playhead, or delete it. Add picture and sound tracks with the buttons. A later picture track lies over the ones under it, and a fade at an item's start over another is a crossfade. **Put on the Stage** shows the widget under the preview, its playhead following playback; click the ruler to jump there.
- **Play Timeline**: the edit played live, its pictures laid together on the GPU and its sound mixed, so any live step after it works on the edit (Live Look, Words on Picture, Picture in Picture, Mix Sound).
- **Render Video**: while live it shows what reaches it. Its **Render** button plays the flow once on its own clock, every frame and as fast as the steps go, and writes a WebM with the sound (to Overloom's exports folder unless a file is given). **Run** stops a render.

A widget setting (a timeline, a pad, a map, a table) has **Put on the Stage** beside it, which draws it large under what the Stage shows.

A setting named like an input is that input's value while nothing is wired there. Once something is wired, the inspector says where the value comes from, and the prompt dock leaves it out.

**Meters** measure what another step made, so Variations can chart it:
- **Voice Match**: how alike two voices are, as the cosine of their speaker x-vectors (1 is the same voice). It compares the speech with a clip of the voice or with a voice vector, and needs a Qwen3-TTS Base checkpoint.
- **Sounds Like (CLAP)**: how close audio is to a description. It reports either the raw similarity, or its share against the descriptions it should not be.
- **Looks Like (CLIP)**: how close a picture is to a description, by CLIP ViT-L/14 on its centred square. It reports the similarity, or its share against the alternatives. It needs a `clip-vit-l-14` folder, and borrows SD 1.5's tokenizer when that folder has none of its own.
- **Vector Match**: the cosine of two vectors of one space.
- **Picture Meter**: brightness, contrast, saturation, colourfulness or sharpness. All five are kept in its detail.

### Projects and export

- **Export** (`Ctrl+E`) asks where to save: PNG with the project embedded, WAV for speech, PLY for 3D models.
- **Save** (`Ctrl+S`) writes an `.overloom.json` project. Drop a project or an exported PNG onto the window to reopen it; drop a plain photo to edit it.
- **ComfyUI workflows**: drop one (either the saved workflow or its API form) onto the window, or use **Import a ComfyUI workflow…** in the command palette. It becomes a flow of Overloom's own steps doing the same work, with the models on the connected machines. Each sampling pass becomes an **Image Generator** with its words, size, steps, guidance and seed, wired with its LoRAs, its ControlNet guide (after **Edges** for a canny one), and its starting picture and mask. A second pass on an upscaled first (hires fix), or a refiner finishing a base's last steps, starts from the first's picture at the matching strength, after **Resize**. Pictures are looked for beside the workflow file. Some things are translated to fit, and a notice says which: a model family that isn't here is replaced by one that is (SD 1.5 for SDXL), an upscaling model becomes a smooth resize, and the sampler becomes the model's own schedule. Results are close to the original, not the same. Video workflows don't import yet.
- Overloom finds models in `OVERLOOM_MODELS_DIR`, `bro`'s model directories and its own `models` folder, as model folders, `<owner>/<name>` folders, or lone `.gguf`/`.safetensors` files.

## Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Run (a live flow: start or stop it) |
| A Button's key | Press it, while the flow streams (the music workspaces: `S` Skip, `M` More like this, `K` Keep) |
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
