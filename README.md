<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/guppy-dark.svg">
    <img src="public/guppy.svg" alt="Guppy — Local TTS Web UI" width="360">
  </picture>
</p>

# Guppy — Local TTS WebUI for nine model families

Guppy is a local speech editor for **Drama 3, S2 Pro, Qwen3-TTS, GigaEdge, OmniVoice, VoxCPM2, XTTS v2, Supertonic 3 and CosyVoice 3**. It runs GGUF models through [audio.cpp](https://github.com/0xShug0/audio.cpp) and opens in your browser.

Design a voice from a description, clone one from a recording or audition built-in speakers. Write a dialogue, compare takes line by line and export the whole scene or individual clips. Once the runtime and weights are installed, you can synthesize and edit offline.

![Writing a two-speaker dialogue with audio tags in Guppy](public/demo.gif)

**Upgrading to v1.4.3?** [Read the migration steps](#updating-an-existing-installation) before clearing browser data. Guppy now stores your work in a local SQLite database. The last model loads on demand by default.

## Quick start

**[Download Guppy-x64.zip](https://github.com/1wm9k/Guppy/releases/latest/download/Guppy-x64.zip)** · [Release notes](https://github.com/1wm9k/Guppy/releases/latest)

One ZIP works on both platforms. It includes the editor, local server and launchers. Choose **Guppy-x64.zip** under Assets. GitHub’s automatic source archives require a separate build step.

| Platform | Start | First-run downloads¹ | Requirements |
| --- | --- | ---: | --- |
| Windows x64 | Double-click `START.bat` | 1.15 GB | NVIDIA GPU and CUDA 12.4-compatible driver, PowerShell, curl.exe, tar.exe |
| Linux x64 (experimental) | Run `sh start.sh` | 152 MB | Vulkan driver, libgomp, curl, tar, xz, sha256sum |

¹ Includes Node.js, FFmpeg and audio.cpp. **Model weights are separate** and take another 0.19–25 GB per model. Linux has not been tested end to end.

1. Extract the ZIP to a writable folder and run the launcher. Keep the terminal open. It installs Node.js 24.9.0 in `runtime/` and opens [Guppy](http://127.0.0.1:8894) in your browser.
2. Choose a folder for FFmpeg and audio.cpp. The installer shows the required free space, including room for extraction. Windows downloads prebuilt CUDA libraries. You only need the driver, with no CUDA Toolkit or compilation step.
3. Open **Models** to import an audio.cpp GGUF or pick a model and download folder from **Catalog**. On Linux, use Zenity or KDialog for native file dialogs, or paste an absolute path.
4. Type a line and press **Ctrl+Enter**. Guppy waits for the model to load. While it generates, the same button adds your next script to the queue.

Once the server accepts a job, you can close the tab. Guppy keeps rendering while the launcher is running. Reopen the editor to see progress and completed takes. After a server restart, Guppy tries to resume unfinished jobs from the first uncommitted take using the same model. Press **Ctrl+C** in the launcher terminal to stop Guppy and its managed server.

### Updating an existing installation

Stop Guppy and back up `data/`. Copy the **contents** of the new `Guppy/` folder into your existing installation, replacing matching files. Keep `runtime/`, `data/`, any custom component folder and all model files. Guppy reuses compatible components and the saved model path.

**Upgrading from 1.4.1.** Close all editor tabs before replacing the files. On first startup Guppy saves a database snapshot under `data/backups/before-1.4.3-*.db` and upgrades voice assignments, presets and history in one transaction. WAV files stay in place. To return to an earlier version, stop the server and restore your full pre-upgrade backup. Earlier versions cannot open the upgraded database.

**Upgrading from browser storage (1.4.0 or earlier).** Start Guppy and visit the exact address you used before, including the port, in the same browser profile. For example, `localhost` and `127.0.0.1` have separate browser storage. Repeat this once for each profile or address that holds workspaces.

Guppy imports the old JSON metadata on startup and reads legacy workspaces and preferences when you open the editor. It leaves the original files and browser keys untouched. The first import establishes the preferences. Subsequent profiles add missing workspaces, presets, tags and favorites. A conflicting workspace is kept as a separate copy. After migration, all browsers connected to this installation use the same library and workspaces. Avoid editing the same workspace in two tabs at once. If a save conflicts, download your edits from the warning before refreshing.

## Choosing a model

For a quick test in Russian, try **GigaEdge F16** (208 MB). For multilingual built-in speakers, choose **Qwen3-TTS CustomVoice**. For expressive dialogue with inline audio tags, use **[Drama 3](https://huggingface.co/fishaudio/drama-3)** or **S2 Pro**.

Use the model selector in the editor sidebar or the Models page to switch or unload models. Guppy keeps one active model. By default, the last model stays unloaded until you generate speech or load it manually. To preload it, enable **Settings → Model & performance → Load last model on startup**. Upgrading from 1.4.0 resets this preference to off once. Resuming an unfinished generation also loads its model. **Models → Settings** controls the same preference, idle timeout, backend and download directory. Memory bars show system totals, including other applications. VRAM is available with NVIDIA telemetry. You can listen to saved takes without loading a model.

| Model | Packages | Editor |
| --- | --- | --- |
| Drama 3 | Q2_K, Q3_K_S, Q4_K_S | Voice references, prompt-based design, audio tags, dialogue, optional streaming |
| [S2 Pro](https://huggingface.co/audio-cpp/audio.cpp-gguf) | Q8_0 (6.32 GB), BF16 (10.23 GB) | Voice references, audio tags and dialogue, offline |
| [GigaEdge TTS](https://huggingface.co/amx-community/GigaEdge-TTS-GGUF) | F16 (208 MB), F32 (306 MB) | Russian with two built-in voices, speed, gain, variation and sentence pauses, offline |
| [Qwen3-TTS Base](https://huggingface.co/audio-cpp/audio.cpp-gguf) | 0.6B and 1.7B Q8_0 (1.99 and 2.70 GB) | Choose a recording and transcript for each speaker |
| Qwen3-TTS CustomVoice | 1.7B Q8_0 (2.82 GB) | Nine speakers and a style instruction per line |
| Qwen3-TTS VoiceDesign | 1.7B Q8_0 (2.82 GB) | Design a voice by description or enter a prompt per line |
| OmniVoice | Q8_0, F16, BF16 | Automatic voice, cloning, voice design and 13 nonverbal tags |
| VoxCPM2 | Q8_0, BF16, original | Voice design, cloning and per-line style |
| [XTTS v2](https://huggingface.co/onicubag/xTTSv2-GGUF) | Q8_0 with F16 vocoder and mel normalization | Reference recording and explicit language |
| Supertonic 3 | Q8_0, F16, original | Ten built-in speakers, speed and language controls |
| CosyVoice 3 | Q8_0, F32 | Cloning and per-line instructions. Local LoRA path and scale in model performance settings |

Use the catalog for XTTS v2 so all three files are downloaded together. Keep the companion files beside the GPT file. Removing the primary model leaves the companion files in place. Select the speech language explicitly for XTTS v2 and Supertonic 3. Both default to Russian.

**Models → Catalog** searches a curated index. Filter by language and features, then sort by name, file size, repository updates, downloads or likes. The links point to the actual weight repositories. Hugging Face reports monthly downloads and likes per repository, so models hosted together share those counts. The catalog checks GitHub for additional compatible builds and Hugging Face for statistics when opened. Local copies remain available offline. The editor picker lists installed models only.

Qwen3-TTS supports automatic language selection and ten explicit languages. Guppy renders its lines separately and skips inline Fish audio tags without changing your script. To reuse a designed voice, save its preview and select the recording in Base or Fish.

Choose an audio.cpp conversion with embedded family metadata. Other GGUF layouts may be incompatible. Downloads are resumable and checked against pinned SHA-256 values.

### Removing a model

The trash button lets you remove a model from the list or permanently delete its GGUF. For imported models, disk deletion is off by default. You can also delete saved voices created from this exact model. Guppy protects voices used in saved workspaces during model removal. Import all old browser profiles before deleting shared voices. History, dialogue takes and imported recordings remain on disk.

Presets are separate per family. Dialogue editing can mix takes from different models. A model change flags old selections as outdated without removing them.

### Voices and navigation

- **Create voice → Voice design** supports Drama 3, Qwen3-TTS VoiceDesign, OmniVoice and VoxCPM2. **Cloning** accepts WAV and a transcript. Try a short synthesis before saving the reference. The temporary preview stays out of History.
- **Custom voices** holds recordings shared by compatible models. The release includes MP3 previews for GigaEdge, Qwen3-TTS CustomVoice and Supertonic 3. Guppy verifies their SHA-256 before caching them locally.
- New recordings saved from takes retain the originating model, quantization when known, seed and synthesis settings. Guppy tries to match older references to local takes. You can label unmatched recordings in the voice editor.
- **Text to speech** keeps audio tags and parameters on the right. **Edit dialogue** stays above the script. Use the sidebar button on narrow screens.
- **History** shows 12 recordings at a time and loads more as you scroll. Search across all recordings by workspace, text or voice. New dialogue recordings show the workspace, line number and take number. Expand the details to see the seed.
- Refreshing a tab restores its current section, including the selected Settings, Models or Create voice tab.

### Drama 3

The downloader uses single-file [Jmica Drama 3 GGUF conversions for audio.cpp](https://huggingface.co/Jmica/Drama-3-GGUF). All three options use an 8-bit backbone. File sizes describe disk usage, not VRAM requirements.

| Expert quantization | Download size |
| --- | ---: |
| Q2_K | 17.1 GB |
| Q3_K_S | 20.3 GB |
| Q4_K_S | 24.6 GB |

Q3_K_S was tested on Windows with an RTX 3060 (12 GB VRAM) and 32 GB of RAM. On CUDA, Guppy estimates CPU expert placement from free VRAM before loading and GGUF size. Without NVIDIA memory information it falls back to 29 CPU expert layers. Increase that number if the model runs out of VRAM.

### Performance

Open **Settings → Model & performance** to change CPU threads, expert placement and engine options. Apply reloads the model. The speed test warms up two CPU thread counts, measures two takes each and keeps the lower average real-time factor (RTF). Allow several minutes for model reloads. Test clips stay out of history.

- Each new take shows synthesis time and RTF. An RTF of 1.5 means six seconds of processing for four seconds of audio.
- Offline mode reuses the most recent prompt for repeat takes by default. Reference prefix reuse and CUDA performance mode may change output even with a fixed seed. Codec overlap is optional.
- Streaming mode disables offline prefill reuse. Enable live listening to hear incoming audio before the WAV is saved. Slow generation can cause gaps. Mute stops monitoring without cancelling synthesis.
- External servers manage their own launch options.
- Existing weights stay in place. If you move them, select the file again under **Models**.
- Downloads resume from a `.partial` file and are verified with SHA-256. Avoid running two downloads into the same folder at once.
- If the model fails to load, check `data/audio.log` and make sure port 8893 is available.

## Recording a scene

1. **Create a voice.** Voice design remembers its own take count and starts with one preview. Describe the voice and generate a sample, or import a reference WAV with its transcript. Before saving, check that the transcript matches what you hear. You can also save a generated take as a voice.
2. **Assign speakers.** Choose a library voice for each dialogue block. **Alt+Enter** adds a line. Fish models support up to 16 distinct voices. By default on Fish, each change of speaker starts a separate synthesis request with only that speaker’s reference. Guppy joins the turns into one take. This limits voice blending but resets conversational context at each speaker change. Switch **Parameters → Single pass** on for shared context across the entire dialogue, with a higher risk of voice blending.
3. **Direct the performance.** With Drama 3 or S2 Pro, type `/` at the beginning of a word, search by mood or synonym, and press Enter. Star frequently used tags or create a named tag such as `[trying not to laugh]`. Custom tags insert editable instructions into the script. The model may interpret them differently on each take. When you switch to Qwen3-TTS or GigaEdge, Guppy highlights unsupported tags in red and omits them from synthesis while preserving the original text.
4. **Organize scripts.** Click the workspace name to create, rename or switch workspaces. Each keeps its own text, voice assignments, sampling parameters, seed and selected takes. Your old draft becomes the first workspace. Drag a grip or focus it and press **Alt+↑/↓** to move a line. On desktop, the workspace selector sits below the Guppy logo. Each panel has its own collapse button.
5. **Generate and compare.** Press **Ctrl+Enter** to generate 1–8 takes. Stop after the current take or let the batch finish. Reloading the page reconnects to the server queue. Completed takes remain in History. Each queued task uses a snapshot of the workspace at submission. You can edit other lines and queue more tasks in this tab. The queue badge shows progress and failures.
6. **Listen.** Click a waveform to seek. **Alt+Space** toggles playback, including in History and the dialogue editor. Switch takes during playback to compare from the same time. **Another take** keeps the original script and sampling settings and requests a fresh seed. Export and voice saving use the selected take.
7. **Edit dialogue.** Toggle **Edit dialogue** above the script for independent line recordings. Check lines and press **Ctrl+Enter** to render just those lines, or leave all unchecked to render every nonempty line. The waveform button beside a speaker renders that line. Click the take number to audition and choose a version. Pin the selection to keep it through regeneration. Changing text or voice marks older audio as outdated. The choice, pin and pause follow the line when reordered.
8. **Mix and export.** Set pauses after lines in milliseconds (0–10,000). **Play all** joins the chosen recordings without another model call. **Export** produces one file with pauses or a ZIP of numbered clips without pauses, in WAV, MP3 or FLAC. Outdated selections are included with a warning. Turn off **Edit dialogue** to resume Stitch or Single pass. Edit mode belongs to the workspace.
9. **Organize voices.** Use the star, folder selector and card menu to organize references. Deleting a folder keeps its voices. Removing a voice deletes its WAV and requires a replacement in any affected dialogue.
10. **Export a copy.** Choose WAV PCM, MP3 at 192 kbps, or FLAC. FFmpeg can change tempo from 0.5× to 2× while preserving pitch and normalize loudness toward −16 LUFS. Short clips may miss the target. The original WAV stays in History.

### Generation settings

Open **Parameters** in the editor to see controls for the selected model. Fish models offer sampling and dialogue controls. Qwen3-TTS adds language selection, while GigaEdge exposes speed, gain, variation and sentence pauses. Presets are stored per model family.

Leave the seed blank for random takes. With a fixed seed, each subsequent take increments it by one. Save a named preset to reuse settings, or save under the same name to update it. Presets include the take count and dialogue mode. Older presets keep your current choices for both until you save them again. Reset restores sampling defaults and clears the seed. History stores the settings for each take. Older takes without saved settings use the defaults.

### Preferences and backups

Use **Back** or **Esc** to leave Settings. **Ctrl+K** opens tag search on supported models. Settings include theme, interface language, autoplay, export defaults and keyboard shortcuts. Some shortcuts are reserved by the browser or operating system. The default theme follows the system. The interface uses Russian for Russian browser locales and English otherwise. Changing the interface language leaves your script unchanged.

| Location | Contents |
| --- | --- |
| `data/guppy.db` | SQLite database with workspaces, dialogue edits, take and voice metadata, settings, presets, tags, favorites, model and runtime paths, and jobs |
| `data/voices/` | Reference WAV files |
| `data/takes/` | Generated WAV files |
| `data/previews/` | Cached built-in speaker samples |
| `data/backups/` | Automatic database snapshots during migration and manual backups |
| Browser local storage | Playback volume, collapsed panels, migration marker and untouched legacy data |

**Backup.** When the queue is idle, choose **Settings → Data → Create backup**. A completed folder includes `guppy.db`, `voices/`, `takes/` and `complete.txt`. Copy it to another drive for safekeeping. Automatic migration snapshots contain only the database. Model weights and runtime files remain separate. Paths to those files may need updating if you move the installation.

**Restore.** Stop Guppy. Keep a copy of the existing data directory, then place the backed-up database and both WAV folders in a fresh `data/` directory and start Guppy. Never mix a restored database with old `-wal` or `-shm` files.

## Running and packaging from source

Install Node.js 24.9.0 with npm. From the repository root, run:

```sh
cd app
npm ci
npm start
```

Open [Guppy](http://127.0.0.1:8894). The browser installer handles missing components. To build the lightweight release ZIP yourself, run `python pack.py` from `app/` with Python 3 after `npm ci`. The output is `dist/Guppy-x64.zip`.

### Runtime options

The installer verifies SHA-256 checksums before extraction. If a component download stops, retry with the same folder to reuse its `.part` file. See [dependencies.json](app/dependencies.json) for exact versions, URLs and checksums.

Setting `DRAMA_BIN` or `DRAMA_URL` skips the component installer. In either case provide FFmpeg in `runtime/` or on PATH.

| Environment variable | Purpose |
| --- | --- |
| `DRAMA_BIN` | Path to the audio.cpp server executable |
| `DRAMA_BACKEND` | Backend for the managed server, defaulting to CUDA on Windows and Vulkan on Linux |
| `DRAMA_URL` | External server URL such as `http://127.0.0.1:8893` without a trailing slash. Disables local model management |
| `DRAMA_MODEL` | Model ID, default `drama3` |
| `PORT` | Studio port, default `8894` |
| `STUDIO_DATA` | Local data directory, default `data/` |

Keep both services on loopback. Voice references use absolute file paths, so the studio and server must have access to the same files. If you set a custom data directory, keep it outside the repository or add it to your local Git exclusions.

## Credits and usage

The launchers download [Node.js](https://nodejs.org/dist/v24.9.0/). The installer uses [audio.cpp 0.9.10-preview](https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.10-preview), NVIDIA runtime libraries on Windows and [FFmpeg installer packages](https://www.npmjs.com/package/@ffmpeg-installer/ffmpeg).

[Manrope](https://fontsource.org/fonts/manrope) and [Lucide](https://lucide.dev/) are served locally from npm packages. Review the [Drama 3 license](https://huggingface.co/fishaudio/drama-3/blob/main/LICENSE) and the terms of any components you redistribute. Use voices and recordings you have permission to use.
