<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/guppy-dark.svg">
    <img src="public/guppy.svg" alt="Guppy — Local TTS Web UI" width="360">
  </picture>
</p>

Guppy is a local, browser-based speech editor for [Fish Audio Drama 3](https://huggingface.co/fishaudio/drama-3) powered by [audio.cpp](https://github.com/0xShug0/audio.cpp). Design a voice from a description, save it to your library, and use it across scenes with multiple speakers.

Speech generation runs on your computer. Once the runtime and weights are in place, you can work offline. This is an independent project.

![Writing a two-speaker dialogue with voice cues in Guppy](demo.gif)

## Quick start with a portable build

[Download the latest release](https://github.com/1wm9k/Guppy/releases/latest) for your platform. Extract the ZIP to a writable folder. Portable builds include Node.js, FFmpeg, audio.cpp and the web interface. Download the model separately on first launch or point the studio to an existing file.

| Platform | Start | Requirements |
| --- | --- | --- |
| Windows x64 | Double-click `START.bat` | NVIDIA GPU with a compatible CUDA driver |
| Linux x64 (experimental) | Run `./start.sh` | Vulkan driver and libgomp |

If your Linux archive manager removed executable permissions, run `chmod +x start.sh runtime/node runtime/ffmpeg runtime/audio/audiocpp_server` from the extracted folder.

1. Open [Guppy](http://127.0.0.1:8894) if your browser doesn't open automatically.
2. Select a compatible Drama 3 GGUF file or choose a download folder and a quantization from the table below. On Linux, install Zenity or KDialog for native file dialogs, or paste an absolute path.
3. Start writing while the model loads. A generation request made during loading waits for the model to become ready.

Closing the browser tab keeps the model in memory. Press **Ctrl+C** in the launcher terminal to stop the studio and its managed server.

## Choosing a model

The downloader uses single-file [Jmica Drama 3 GGUF conversions for audio.cpp](https://huggingface.co/Jmica/Drama-3-GGUF). All three options use an 8-bit backbone. File sizes describe disk usage, not VRAM requirements.

| Expert quantization | Download size |
| --- | ---: |
| Q2_K | 17.1 GB |
| Q3_K_S | 20.3 GB |
| Q4_K_S | 24.6 GB |

Q3_K_S was tested on Windows with an RTX 3060 (12 GB VRAM) and 32 GB of RAM. The bundled launch profile targets that setup. Other hardware may need different settings.

- Existing weights stay in place. If you move them, select the file again under **Settings → Model**.
- Downloads resume from a `.partial` file and are verified with SHA-256. Avoid running two downloads into the same folder at once.
- If the model fails to load, check `data/audio.log` and make sure port 8893 is available.

## Recording a scene

1. **Create a voice.** Describe the voice and generate a sample, or import a reference WAV with its transcript. Before saving, check that the transcript matches what you hear. You can also save a generated take as a voice.
2. **Assign speakers.** Choose a library voice for each dialogue block. **Alt+Enter** adds a speaker. A scene is sent as one request with ordered references. The protocol allows up to 16 distinct voices, but references share the context window with the script. Generate long scenes one line at a time if needed.
3. **Direct the performance.** Type `/` at the beginning of a word, search by mood or synonym, and press Enter. Star frequently used tags or create a named cue such as `[trying not to laugh]`. Custom cues insert editable instructions into the script. The model may interpret them differently on each take.
4. **Generate and compare.** Press **Ctrl+Enter** to generate 1–8 takes. Stop after the current take or let the batch finish. Reloading the page interrupts the queue. Completed takes remain in History.
5. **Export a copy.** Choose WAV PCM, MP3 at 192 kbps, or FLAC. FFmpeg can change tempo from 0.5× to 2× while preserving pitch and normalize loudness toward −16 LUFS. Short clips may miss the target. The original WAV stays in History.

### Generation settings

The speech editor and voice designer share the same controls. Defaults are temperature 1, top P 0.9, top K 4097 and a limit of 1024 frames per segment.

Leave the seed blank for random takes. With a fixed seed, each subsequent take increments it by one. Save a named preset to reuse settings, or save under the same name to update it. The take count is separate. Reset restores defaults and clears the seed. History stores the settings for each take. Older takes without saved settings use the defaults.

### Preferences and backups

Settings include theme, interface language, autoplay, export defaults and keyboard shortcuts. Some shortcuts are reserved by the browser or operating system. The default theme follows the system. The interface uses Russian for Russian browser locales and English otherwise. Changing the interface language leaves your script unchanged.

| Location | Contents |
| --- | --- |
| `data/voices/` | Reference WAV files and voice metadata |
| `data/takes/` | Generated WAV files and take metadata |
| `data/model.json` | Selected model path and download preferences |
| Browser local storage | Draft, presets, favorite and custom tags, shortcuts and preferences |

History is retained until you remove it. Back up the entire `data/` folder to preserve your library and takes. Browser preferences and drafts are separate and tied to the browser profile and site address.

## Running from source

The Git checkout contains source code only. Install Node.js 22 or newer with npm, put FFmpeg on your PATH, then run `npm ci` in the project directory.

For automatic model management, place [audio.cpp 0.9.10-preview](https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.10-preview) in `runtime/audio/`, including the server executable, libraries and `model_specs/`. Alternatively, set `DRAMA_URL` to an existing audio.cpp server before starting the studio.

Run `npm start` and open [localhost](http://127.0.0.1:8894), or use `START.bat` on Windows and `sh start.sh` on Linux to open the browser automatically. Run `node test-download.mjs` to test download resumption and checksum verification with a local fixture.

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

[Manrope](https://fontsource.org/fonts/manrope) and [Lucide](https://lucide.dev/) are served locally from npm packages. Review the [Drama 3 license](https://huggingface.co/fishaudio/drama-3/blob/main/LICENSE) and the terms of any components you redistribute. Use voices and recordings you have permission to use.
