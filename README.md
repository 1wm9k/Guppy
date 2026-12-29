<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/guppy-dark.svg">
    <img src="public/guppy.svg" alt="Guppy — Local TTS Web UI" width="360">
  </picture>
</p>

# Guppy — Fish Audio Drama 3 GGUF WebUI

Guppy is a local, browser-based speech editor for [Fish Audio Drama 3](https://huggingface.co/fishaudio/drama-3) powered by [audio.cpp](https://github.com/0xShug0/audio.cpp). Design a voice from a description, save it to your library, and use it across scenes with multiple speakers.

Speech generation runs on your computer. Once the runtime and weights are in place, you can work offline. This is an independent project.

![Writing a two-speaker dialogue with voice cues in Guppy](demo.gif)

## Quick start · v1.2.1

**[Download Guppy-x64.zip](https://github.com/1wm9k/Guppy/releases/download/v1.2.1/Guppy-x64.zip)** · about 199 KB · [Release notes](https://github.com/1wm9k/Guppy/releases/tag/v1.2.1)

One ZIP works on both platforms. It includes the editor, local server and launchers. Choose **Guppy-x64.zip** under Assets. GitHub’s automatic source archives require a separate build step.

| Platform | Start | First-run downloads¹ | Requirements |
| --- | --- | ---: | --- |
| Windows x64 | Double-click `START.bat` | 1.15 GB | NVIDIA GPU and CUDA 12.4-compatible driver, PowerShell, curl.exe, tar.exe |
| Linux x64 (experimental) | Run `sh start.sh` | 152 MB | Vulkan driver, libgomp, curl, tar, xz, sha256sum |

¹ Includes Node.js, FFmpeg and audio.cpp. **Model weights are separate** and take another 17–25 GB if you download them. Linux has not been tested end to end.

1. Extract the ZIP to a writable folder and run the launcher. Keep the terminal open. It installs Node.js 24.9.0 in `runtime/` and opens [Guppy](http://127.0.0.1:8894) in your browser.
2. Choose a folder for FFmpeg and audio.cpp. The installer shows the required free space, including room for extraction. Windows downloads prebuilt CUDA libraries. You only need the driver, with no CUDA Toolkit or compilation step.
3. Select an existing Drama 3 GGUF or choose a model and download folder below. On Linux, use Zenity or KDialog for native file dialogs, or paste an absolute path.
4. Type a line and press **Ctrl+Enter**. Guppy waits for the model to load. While it generates, the same button adds your next script to the queue.

Keep the tab open until the queue finishes. Closing the tab leaves the model loaded but discards pending jobs. Press **Ctrl+C** in the launcher terminal to stop Guppy and its managed server.

### Updating from v1.0.0

Stop Guppy and back up `data/`. Copy the **contents** of the new `Guppy/` folder into your existing installation, replacing matching files. Keep `runtime/`, `data/`, any custom component folder and your GGUF. Guppy reuses compatible components and the saved model path.

Open the same address in the same browser profile to migrate your draft into the first workspace. Switching between `localhost` and `127.0.0.1` changes which browser storage is visible.

## Choosing a model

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

- Existing weights stay in place. If you move them, select the file again under **Settings → Model**.
- Downloads resume from a `.partial` file and are verified with SHA-256. Avoid running two downloads into the same folder at once.
- If the model fails to load, check `data/audio.log` and make sure port 8893 is available.

## Recording a scene

1. **Create a voice.** Describe the voice and generate a sample, or import a reference WAV with its transcript. Before saving, check that the transcript matches what you hear. You can also save a generated take as a voice.
2. **Assign speakers.** Choose a library voice for each dialogue block. **Alt+Enter** adds a speaker. Use up to 16 distinct voices. By default, each change of speaker starts a separate synthesis request with only that speaker’s reference. Guppy joins the turns into one take. This limits voice blending but resets conversational context at each speaker change. Switch **Parameters → Single pass** on for shared context across the entire dialogue, with a higher risk of voice blending.
3. **Direct the performance.** Type `/` at the beginning of a word, search by mood or synonym, and press Enter. Star frequently used tags or create a named cue such as `[trying not to laugh]`. Custom cues insert editable instructions into the script. The model may interpret them differently on each take.
4. **Organize scripts.** Click the workspace name to create, rename or switch projects. Each keeps its own text, voice assignments, sampling parameters, seed and selected takes. Your old draft becomes the first workspace. Drag a grip or focus it and press **Alt+↑/↓** to move a line. Collapse the panels from the header.
5. **Generate and compare.** Press **Ctrl+Enter** to generate 1–8 takes. Stop after the current take or let the batch finish. Reloading the page interrupts the queue. Completed takes remain in History. Each queued task uses a snapshot of the workspace at submission. You can edit other lines and queue more tasks in this tab. The queue badge shows progress and failures.
6. **Listen.** Click a waveform to seek. Switch takes during playback to compare from the same time. **Another take** keeps the original script and sampling settings and requests a fresh seed. Export and voice saving use the selected take.
7. **Edit dialogue.** Toggle **Edit dialogue** above the script for independent line recordings. Check lines and press **Ctrl+Enter** to render just those lines, or leave all unchecked to render every nonempty line. The waveform button beside a speaker renders that line. Click the take number to audition and choose a version. Pin the selection to keep it through regeneration. Changing text or voice marks older audio as outdated. The choice, pin and pause follow the line when reordered.
8. **Mix and export.** Set pauses after lines in milliseconds (0–10,000). **Play all** joins the chosen recordings without another model call. **Export** produces one file with pauses or a ZIP of numbered clips without pauses, in WAV, MP3 or FLAC. Outdated selections are included with a warning. Turn off **Edit dialogue** to resume Stitch or Single pass. Edit mode belongs to the workspace.
9. **Organize voices.** Use the star, folder selector and card menu to organize references. Deleting a folder keeps its voices. Removing a voice deletes its WAV and requires a replacement in any affected dialogue.
10. **Export a copy.** Choose WAV PCM, MP3 at 192 kbps, or FLAC. FFmpeg can change tempo from 0.5× to 2× while preserving pitch and normalize loudness toward −16 LUFS. Short clips may miss the target. The original WAV stays in History.

### Generation settings

The speech editor and voice designer share the same controls. Defaults are temperature 1, top P 0.9, top K 4097 and a limit of 1024 frames per segment.

Leave the seed blank for random takes. With a fixed seed, each subsequent take increments it by one. Save a named preset to reuse settings, or save under the same name to update it. Presets include the take count and dialogue mode. Older presets keep your current choices for both until you save them again. Reset restores sampling defaults and clears the seed. History stores the settings for each take. Older takes without saved settings use the defaults.

### Preferences and backups

Settings include theme, interface language, autoplay, export defaults and keyboard shortcuts. Some shortcuts are reserved by the browser or operating system. The default theme follows the system. The interface uses Russian for Russian browser locales and English otherwise. Changing the interface language leaves your script unchanged.

| Location | Contents |
| --- | --- |
| `data/voices/` | Reference WAV files and voice metadata |
| `data/takes/` | Generated WAV files and take metadata |
| `data/model.json` | Model path, download preferences and engine settings |
| `data/runtime.json` | Custom component location after installation |
| Browser local storage | Workspaces, voice folders, presets, favorite and custom tags, shortcuts and preferences |

History is retained until you remove it. Back up the entire `data/` folder to preserve your library and takes. Browser preferences and drafts are separate and tied to the browser profile and site address.

## Running and packaging from source

Install Node.js 24.9.0 with npm. From the repository root, run:

```sh
npm ci
npm start
```

Open [Guppy](http://127.0.0.1:8894). The browser installer handles missing components. To build the lightweight release ZIP yourself, run `python pack.py` with Python 3 after `npm ci`. The output is `dist/Guppy-x64.zip`.

### Runtime options

The installer verifies SHA-256 checksums before extraction. If a component download stops, retry with the same folder to reuse its `.part` file. See [dependencies.json](dependencies.json) for exact versions, URLs and checksums.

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
