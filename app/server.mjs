import { families } from "./tts/registry.mjs";
import { profiles } from "./model-profiles.mjs";
import { asrStudio } from "./asr.mjs";
import { subtitleFormats } from "./subtitles.mjs";
import { quickTranscriptService } from "./quick-transcript.mjs";
import { toolStudio } from "./tools.mjs";
import { isolationStudio } from "./isolation.mjs";
import { similarityStudio } from "./similarity.mjs";
import { conversionStudio } from "./conversion.mjs";
import { separationStudio } from "./separation.mjs";
import { restorationStudio } from "./restoration.mjs";
import { alignmentStudio } from "./alignment.mjs";
import { required, referenceInputText } from "./tts/validation.mjs";
import { prepare } from "./tts/synthesis.mjs";
import { readQwenTaskStream,QWEN_TASK_TAKE_AUDIO_LIMIT,QWEN_TASK_TAKE_LIMIT_ERROR } from "./tts/task-stream.mjs";
import {taskSseFrame,writeTaskSse,detachTaskSse} from "./tts/live-stream.mjs";
import { database } from "./database.mjs";
import {jobsSummary} from "./jobs-overview.mjs";
import {loopbackBase,diagnosticCommands} from "./diagnostics.mjs";
import { generationQueue } from "./queue.mjs";
import {GenerationStopped,throwIfGenerationStopped,managedOfflineSpeech,GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {generationRecovery} from "./tts/generation-recovery.mjs";
import { crc32 } from "node:zlib";
import { pcmWave, waveFormat, turnAudio } from "./performance.mjs";
import {buildDialogueMix} from "./dialogue-mix.mjs";
import { installer } from "./install.mjs";
import { catalogService } from "./catalog.mjs";
import { previewCache } from "./previews.mjs";
import { manager } from "./models.mjs";
import { sendFile, byteRange, sendCheckedWav } from "./media-http.mjs";
import { frontendAssets,missingFrontendAssets,frontendAssetsError } from "./frontend-assets.mjs";
import { registerUpdateServer } from "./update-core.mjs";
import { updaterService } from "./updater.mjs";
import { deletionIdentity,deletionManager } from "./deletion.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID, randomInt } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const projectRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(projectRoot);
// A source GitHub ZIP may lack npm's browser assets. Fail before opening
// a socket or touching the Studio/runtime data, not after serving a broken UI.
const missingFrontend=missingFrontendAssets(projectRoot);
if(missingFrontend.length){console.error(frontendAssetsError(missingFrontend));process.exit(1);}
// Portable startup participates in an install-level lease before opening DB
// or runtime state. A prepared update must be applied by the stopped launcher.
let updateLease;try{updateLease=registerUpdateServer(projectRoot);}catch(e){console.error(e.message);process.exit(1);}
// The installer later sets DRAMA_BIN to its own verified installation.
// Capture a caller override before activation, not from mutable process env.
const setupOverride=!!(process.env.DRAMA_BIN||process.env.DRAMA_URL);
const base =
    process.env.DRAMA_URL ||
    "http://127.0.0.1:" + (process.env.GUPPY_ENGINE_PORT || 8893),
  model = process.env.DRAMA_MODEL || "drama3";
const port = Number(process.env.PORT || 8894),
  root = path.resolve(process.env.STUDIO_DATA || "data");
const directory = catalogService(root);
const run = promisify(execFile),
  idOK = (id) => /^[a-f0-9-]{36}$/.test(id);
function file(k, id, ext = "json") {
  if (!idOK(id) || !["voices", "takes"].includes(k))
    throw Error("Неверная запись");
  return path.join(root, k, id + "." + ext);
}
for (const k of ["voices", "takes"])
  fs.mkdirSync(path.join(root, k), { recursive: true });
const store = database(root),deletions=deletionManager(root,store);
// Recover before any model initialization, queue restore or media requests.
deletions.recover();
const { read, list, save } = store;
const origins = [...Object.keys(families), "import", "unknown"];
function provenance(t) {
  return {
    variant: t.variant,
    source: t.family,
    take: t.id,
    modelKey: t.modelKey,
    quant: t.quant,
    seed: t.seed,
    sampling: t.sampling,
  };
}
// A deletion plan validates authorization without changing any file. The
// journal then stages the exact selected model/voice inodes under a DB lock.
function planVoiceRows(ids,validateRow) {
  const voices=ids.map(id=>({id,record:read("voices",id),source:file("voices",id,"wav")}));
  function validate() {
    for(const v of voices) {
      const current=read("voices",v.id);
      if(current.id!==v.id||JSON.stringify(current)!==JSON.stringify(v.record))throw Error("Voice changed");
      validateRow(current);
    }
  }
  validate();
  return {ids,targets:voices.map(v=>({kind:"voice",id:v.id,source:v.source,expected:deletionIdentity(v.source)})),validate,
    commit(){for(const id of ids)store.removeVoice(id);if(ids.some(store.hasVoice))throw Error("Voice changed");}};
}
function planVoices(item,ids) {
  if(ids===undefined)ids=[];
  if(!Array.isArray(ids)||ids.length>4095||new Set(ids).size!==ids.length)throw Error("Invalid voices");
  return planVoiceRows(ids,v=>{
    if(store.used(v.id)||!v.take||v.modelKey!==item.id||read("takes",v.take).modelKey!==item.id)throw Error("Voice changed");
  });
}
async function voice(body, temporary = false) {
  const id = randomUUID(),
    name = required(body.name, 80),
    text = referenceInputText(models.profile(), body.text, body.sampling),
    dest = temporary ? path.join(root, id + ".wav") : file("voices", id, "wav");
  let description = "",
    origin = { source: "import" };
  if (body.take) {
    if(body.referenceSha!==undefined)throw Error("Reference WAV changed; transcribe again");
    const t = read("takes", body.take);
    if (t.lines.length !== 1) throw Error("Выберите запись одного голоса");
    description = t.description;
    origin = provenance(t);
    fs.copyFileSync(file("takes", t.id, "wav"), dest);
  } else {
    const tmp = dest + ".input",bytes=Buffer.from(required(body.audio,36000000),"base64");
    // Optional quick-transcript receipt binds the EXACT uploaded reference,
    // before ffmpeg conversion; legacy/manual WAV import remains unchanged.
    if(body.referenceSha!==undefined&&(! /^[a-f0-9]{64}$/.test(String(body.referenceSha))||typeof body.referenceSha!=="string"||createHash("sha256").update(bytes).digest("hex")!==body.referenceSha))throw Error("Reference WAV changed; transcribe again");
    try {
      fs.writeFileSync(tmp,bytes);
      await run(
        setup.state.ffmpeg || "ffmpeg",
        [
          "-v",
          "error",
          "-protocol_whitelist",
          "file",
          "-f",
          "wav",
          "-i",
          tmp,
          "-t",
          "30",
          "-ac",
          "1",
          "-ar",
          "44100",
          dest,
        ],
        { windowsHide: true, timeout: 30000 },
      );
    } catch {
      fs.rmSync(dest, { force: true });
      throw Error(
        "Не удалось прочитать WAV. Проверьте файл и установку FFmpeg.",
      );
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  if (temporary) return { id, text, dest };
  return save("voices", {
    id,
    name,
    text,
    description,
    ...origin,
    time: Date.now(),
  });
}
let busy = false;
async function render(
  body,
  emit,
  trial = false,
  ref = null,
  commit = (item) => save("takes", item),
  signal,
  cancellation,
) {
  if((models.profile().task||"tts")!=="tts")throw Error("Select a speech synthesis model");
  // All render callers (queue, direct, preview and benchmark) use the same
  // live receipt/dependency check, not only the initial job admission check.
  const requireModel=id=>{if(cancellation?.designPreviewReceipt!==undefined)models.requireDesignPreviewReady(id,cancellation.designPreviewReceipt);else models.requireRenderable(id);};
  signal?.throwIfAborted();throwIfGenerationStopped(cancellation?.signal);requireModel(body.modelKey);
  const selectedKey=models.active(),nativeGuard=()=>{signal?.throwIfAborted();requireModel(selectedKey);},guard=()=>{throwIfGenerationStopped(cancellation?.signal);nativeGuard();};
  const started = performance.now(),
    stream = models.streaming(), taskSse = models.streamingTransport() === "task_sse";
  const family = models.family(),
    variant = models.variant();
  const { description, lines, singlePass, sampling, requests } = prepare(
    { family, variant },
    body,
    (id) => ({
      path: ref?.dest ?? file("voices", id, "wav"),
      text: ref?.text ?? read("voices", id).text,
    }),
  );
  const seed = models.profile().seedControl===false?null:(body.seed == null ? randomInt(2147483647) : Number(body.seed));
  if (seed!==null&&(!Number.isInteger(seed) || seed < 0 || seed > 2147483647))
    throw Error("Seed от 0 до 2147483647");
  const parts = [];
  let sampleRate, channelCount, takeRemainingBytes=QWEN_TASK_TAKE_AUDIO_LIMIT;
  for (const request of requests) {
    if(taskSse&&takeRemainingBytes<2)throw Error(QWEN_TASK_TAKE_LIMIT_ERROR);
    guard();const part = await synthesize(request, seed, stream, emit,nativeGuard,taskSse,takeRemainingBytes,signal,cancellation);
    guard();const { rate, channels, pcm } = turnAudio(part);
    if(taskSse){
      if(pcm.length>takeRemainingBytes)throw Error(QWEN_TASK_TAKE_LIMIT_ERROR);
      takeRemainingBytes-=pcm.length;
    }
    if (requests.length === 1) {
      parts.push(part);
      break;
    }
    sampleRate ??= rate;
    channelCount ??= channels;
    if (rate !== sampleRate || channels !== channelCount)
      throw Error("Inconsistent dialogue format");
    parts.push(pcm);
  }
  const wav =
    parts.length === 1 ? parts[0] : pcmWave(Buffer.concat(parts), sampleRate, channelCount);
  const elapsed = (performance.now() - started) / 1000;
  const finalAudio = turnAudio(wav);
  guard();models.noteSynthesis(finalAudio);
  const duration = finalAudio.pcm.length / (finalAudio.rate * finalAudio.channels * 2);
  const metrics = { elapsed, duration, rtf: elapsed / duration };
  guard();if (ref) return wav;
  if (trial) return metrics;
  const id = randomUUID(),dest=file("takes",id,"wav");
  guard();const fd=fs.openSync(dest,"wx",0o600);let created;
  try {
    fs.writeFileSync(fd,wav);
    // Bind the receipt to the exclusive open descriptor, never to a path
    // another process could already have replaced after the write.
    created=fs.fstatSync(fd,{bigint:true});
  }finally{fs.closeSync(fd);}
  const ownsPath=()=>{
    const current=fs.lstatSync(dest,{bigint:true,throwIfNoEntry:false});
    return current?.isFile()&&created.isFile()&&created.size===BigInt(wav.length)&&
      ["dev","ino","size","mtimeNs","ctimeNs","nlink"].every(k=>current[k]===created[k]);
  };
  try {guard();}catch(e){
    // No DB publication has been attempted. Discard only the exact WAV just
    // created for this invalid take; preserve an observed replacement.
    try{if(ownsPath())fs.unlinkSync(dest);}catch{}
    throw e;
  }
  if(!ownsPath())throw Error("Generated WAV was replaced");
  const item={
    metrics,
    variant,
    family,
    modelKey: models.active(),
    quant: models.quant(),
    singlePass,
    id,
    time: Date.now(),
    description,
    lines,
    seed,
    sampling,
  };
  try{return commit(item);}
  catch(e){
    // The registration transaction may itself fail. Only discard this
    // exact exclusively-created WAV if there is definitely no registered
    // owner. Read/check under the SQLite writer lock; preserve ambiguous
    // paths, replacements, and any already-committed take on failure.
    try{store.transaction(()=>{if(!store.hasMedia("takes",id)&&ownsPath())fs.unlinkSync(dest);});}catch{}
    throw e;
  }
}

async function synthesize(request, seed, stream, emit, guard, taskSse, takeRemainingBytes, signal, cancellation) {
  // The new route is scoped to the verified Qwen Base package. Its simple
  // reference request maps directly to native generic task SSE; existing
  // speech and Drama raw-stream requests are unchanged.
  const body = taskSse ? {
    model: models.engineId(), stream_format: "sse", request: {
      text: request.input, voice_ref: request.voice_ref,
      ...(Object.hasOwn(request,"reference_text") ? {reference_text:request.reference_text} : {}),
      ...(seed===null?{}:{seed}), options: request.options,
    },
  } : {
    model: models.engineId(),
    ...request,
    ...(seed===null?{}:{seed}),
    ...(stream
      ? { response_format: "pcm", stream_format: "audio" }
      : { response_format: "wav" }),
  };
  const stop=cancellation?.signal,timeout=signal?AbortSignal.any([signal,AbortSignal.timeout(600000)]):AbortSignal.timeout(600000),endpoint=base+(taskSse?"/v1/tasks/stream":"/v1/audio/speech");
  throwIfGenerationStopped(stop);guard();let r,settled=false;
  try {
    // Leave legacy API calls and unverified/external/streaming transports on
    // their established fetch route. New Studio jobs opt into real offline
    // cancellation only for the owned, exact pinned managed native server.
    const interruptible=cancellation?.interruptible&&!stream&&!taskSse&&models.nativeOfflineStop();
    r=interruptible?await managedOfflineSpeech(endpoint,body,{stop,signal:timeout}):await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:timeout});
    if(stop?.aborted){
      // A stop while waiting for headers still has to consume this exact
      // request, including an error or non-stream response, to completion.
      if(r.body)for await(const _ of r.body){};
      settled=true;throw new GenerationStopped();
    }
    guard();
    if (!r.ok) {
      const message=(await r.text()).slice(0,350);settled=true;throwIfGenerationStopped(stop);guard();
      models.noteSynthesisError(message);throw Error(models.family()+" • "+message);
    }
    let wav;
    if (taskSse) {
      wav = await readQwenTaskStream(r,{guard,emit,takeRemainingBytes,stop});settled=true;
    } else if (stream) {
      const rate = Number(r.headers.get("x-audio-sample-rate") || 44100),chunks = [];
      for await (const data of r.body) {
        if(stop?.aborted){chunks.length=0;continue;}
        guard();const chunk = Buffer.from(data);chunks.push(chunk);emit?.({pcm:chunk.toString("base64"),rate});
      }
      settled=true;throwIfGenerationStopped(stop);wav=pcmWave(Buffer.concat(chunks),rate);
    } else {wav=Buffer.from(await r.arrayBuffer());settled=true;}
    throwIfGenerationStopped(stop);guard();
    if (wav.length < 100 || wav.toString("ascii", 0, 4) !== "RIFF")throw Error("Сервер не вернул WAV");
    return wav;
  }catch(e){
    // On an accepted user stop, do not claim native settlement if transport
    // failed before a terminal response. Keep the engine intact but gate
    // subsequent generation until explicit recovery; no extra inference.
    if(stop?.aborted&&!(e instanceof GenerationStopped)){
      if(settled)throw new GenerationStopped();
      // Queue owns the durable request lease and persists uncertainty before
      // releasing its lock. No process-local flag can substitute for it.
      throw Error(GENERATION_STOP_UNCONFIRMED);
    }
    // Existing non-stop integrity/stream failures still cancel their invalid
    // response and never publish partial audio.
    try{await r?.body?.cancel();}catch{}
    throw e;
  }
}

// A split archive describes the selected saved recording, not the voice
// currently assigned in the editor. Resolve exact registered IDs, and only
// the built-in speaker map belonging to that take's recorded model variant.
function safeDialogueVoiceName(name) {
  if(typeof name!=="string")return "Unnamed-voice";
  const clean=name.normalize("NFC").replace(/\s+/gu," ").replace(/[<>:"/\\|?*\p{C}]+/gu,"-").replace(/^[ ._-]+|[ ._-]+$/gu,"");
  // Bound the *UTF-8* bytes, not JS code units; keep a complete code point.
  let label="",bytes=0;
  for(const char of clean){const size=Buffer.byteLength(char);if(bytes+size>96)break;label+=char;bytes+=size;}
  label=label.replace(/[ ._-]+$/gu,"");
  return /[\p{L}\p{N}\p{S}]/u.test(label)?label:"Unnamed-voice";
}
function dialogueVoiceName(id,locale,voiceNames){
  let take;
  try{take=read("takes",id);}catch{return "Unknown-voice";}
  if(take?.id!==id||!Array.isArray(take.lines)||!take.lines.length)return "Unknown-voice";
  if(take.lines.length!==1)return "Dialogue";
  const voice=take.lines[0]?.voice;
  if(voice==="")return "Unnamed-voice";
  if(typeof voice!=="string")return "Unknown-voice";
  const family=typeof take.family==="string"&&take.family?take.family:"fish_drama3",variant=typeof take.variant==="string"?take.variant:"";
  const key=[family,variant].filter(Boolean).join(":"),candidate=Object.hasOwn(profiles,key)?profiles[key]:null;
  const profile=candidate?.family===family&&candidate.variant===variant?candidate:null;
  if(profile?.speakers&&Object.hasOwn(profile.speakers,voice)){
    const name=profile.speakers[voice].name;
    return safeDialogueVoiceName(Array.isArray(name)?name[locale==="ru"?0:1]:name);
  }
  // Old takes may predate model metadata; their exact saved reference ID
  // is still usable. Never guess a stock voice from an unrelated profile.
  if((profile&&!profile.reference)||!idOK(voice))return "Unknown-voice";
  if(!voiceNames.has(voice)){
    let label="Unknown-voice";
    try{const item=read("voices",voice);if(item?.id===voice)label=safeDialogueVoiceName(item.name);}catch{}
    voiceNames.set(voice,label);
  }
  return voiceNames.get(voice);
}
// ZIP32, stored entries. Numbering remains the original archive order,
// guaranteeing uniqueness even when speakers have identical display names.
// Names are UTF-8 in both headers (ZIP general-purpose flag bit 11).
function dialogueZip(files, format) {
  const local = [],
    central = [];
  let offset = 0;
  files.forEach(({bytes,label}, i) => {
    const name = Buffer.from(
      "Line-" + String(i + 1).padStart(2, "0") + "-" + label + "." + format,
      "utf8",
    );
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x800, 6);
    h.writeUInt16LE(33, 12);
    h.writeUInt32LE(crc32(bytes), 14);
    h.writeUInt32LE(bytes.length, 18);
    h.writeUInt32LE(bytes.length, 22);
    h.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50);
    dir.writeUInt16LE(20, 4);
    h.copy(dir, 6, 4);
    dir.writeUInt32LE(offset, 42);
    local.push(h, name, bytes);
    central.push(dir, name);
    offset += h.length + name.length + bytes.length;
  });
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

async function exportAudio(
  { id, parts, split, format, speed, normalize, locale },
  res,
) {
  const mime = { wav: "audio/wav", mp3: "audio/mpeg", flac: "audio/flac" };
  if (
    typeof format !== "string" ||
    !Object.hasOwn(mime, format) ||
    !Number.isFinite(speed) ||
    speed < 0.5 ||
    speed > 2
  )
    throw Error("Invalid export parameters");

  const entries = parts ?? [{ id, gap: 0 }];
  if (!Array.isArray(entries) || !entries.length || entries.length > 80)
    throw Error("Invalid dialogue");
  let size = 0;
  const voiceNames=new Map();
  const inputs = entries.map(({ id, gap }) => {
    if (
      typeof id !== "string" ||
      !Number.isInteger(gap) ||
      gap < 0 ||
      gap > 10000
    )
      throw Error("Invalid segment");
    const input = file("takes", id, "wav");
    size += fs.statSync(input).size;
    if (size > 256 * 1024 * 1024) throw Error("Dialogue too large");
    return { input, gap, ...(split?{label:dialogueVoiceName(id,locale,voiceNames)}:{}) };
  });
  let data;
  if (split) {
    const files = [];
    for (const { input,label } of inputs)
      files.push({bytes:await encode(input, format, speed, normalize),label});
    data = dialogueZip(files, format);
  } else if (inputs.length === 1) {
    data = await encode(inputs[0].input, format, speed, normalize);
  } else {
    const info = await Promise.all(
      inputs.map(async ({ input }) => {
        const f = await fs.promises.open(input);
        try {
          const b = Buffer.alloc(65536);
          const { bytesRead } = await f.read(b);
          return waveFormat(b.subarray(0, bytesRead));
        } finally {
          await f.close();
        }
      }),
    );
    const rate = Math.max(...info.map(x => x.rate));
    const channels = Math.max(...info.map(x => x.channels));
    const blocks = [];
    let total = 0;
    for (const [i, { input, gap }] of inputs.entries()) {
      const part = turnAudio(await fs.promises.readFile(input));
      let pcm = part.pcm;
      if (rate !== part.rate || channels !== part.channels) {
        const { stdout } = await run(
          setup.state.ffmpeg || "ffmpeg",
          [
            "-nostdin",
            "-v",
            "error",
            "-i",
            input,
            "-ar",
            String(rate),
            "-ac",
            String(channels),
            "-f",
            "s16le",
            "pipe:1",
          ],
          {
            windowsHide: true,
            encoding: "buffer",
            maxBuffer: 256 * 1024 * 1024,
            timeout: 90000,
          },
        );
        pcm = stdout;
      }
      const silence = i < inputs.length - 1 ? 2 * channels * Math.round(rate * gap / 1000) : 0;
      total += pcm.length + silence;
      if (total > 256 * 1024 * 1024) throw Error("Dialogue too large");
      blocks.push(pcm);
      if (silence) blocks.push(Buffer.alloc(silence));
    }
    const joined = path.join(root, randomUUID() + ".wav");
    try {
      await fs.promises.writeFile(joined, pcmWave(Buffer.concat(blocks), rate, channels));
      data = await encode(joined, format, speed, normalize);
    } finally {
      await fs.promises.rm(joined, { force: true });
    }
  }
  res.writeHead(200, {
    "content-type": split ? "application/zip" : mime[format],
    "content-length": data.length,
    "cache-control": "no-store",
  });
  res.end(data);
}

async function encode(input, format, speed, normalize) {
  const filters = [];
  if (speed !== 1) filters.push("atempo=" + speed);
  if (normalize) filters.push("loudnorm=I=-16:LRA=11:TP=-1.5");
  const tmp = path.join(root, randomUUID() + "." + format);
  try {
    let target = input;
    if (filters.length || format !== "wav") {
      target = tmp;
      await run(
        setup.state.ffmpeg || "ffmpeg",
        [
          "-nostdin",
          "-v",
          "error",
          "-i",
          input,
          ...(filters.length ? ["-af", filters.join(",")] : []),
          "-ar",
          "44100",
          ...(format === "mp3"
            ? ["-c:a", "libmp3lame", "-b:a", "192k"]
            : ["-sample_fmt", "s16"]),
          tmp,
        ],
        { windowsHide: true, timeout: 90000 },
      );
    }
    return await fs.promises.readFile(target);
  } finally {
    await fs.promises.rm(tmp, { force: true });
  }
}
let bench = null,dialogueMixBusy=false;
async function benchmark(s) {
  const original = s.tuning;
  const alternative = {
    ...original,
    threads: original.threads > 5 ? Math.ceil(original.threads * 0.75) : 8,
  };
  async function measure() {
    const state = await models.status();
    const body = {
      lines: [{ text: "The next train arrives in five minutes." }],
      seed: 42783,
    };
    await render(body, null, true);
    const times = [];
    for (let i = 0; i < 2; i++)
      times.push((await render(body, null, true)).rtf);
    bench.results.push({
      tuning: state.tuning,
      rtf: (times[0] + times[1]) / 2,
    });
  }
  async function use(tuning) {
    await models.action({ action: "tune", tuning }, false);
    for (let i = 0; i < 240; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const state = await models.status();
      if (state.ready) return;
      if (state.phase === "error") throw Error(state.error);
    }
    throw Error("Load timeout");
  }
  let changed = false;
  try {
    await measure();
    bench.stage = 2;
    changed = true;
    await use(alternative);
    await measure();
    if (bench.results[1].rtf < bench.results[0].rtf) {
      changed = false;
      bench.winner = 1;
    } else bench.winner = 0;
  } catch (e) {
    bench.error = e.message;
  } finally {
    if (changed)
      try {
        bench.stage = 3;
        await use(original);
      } catch (e) {
        bench.error = e.message;
      }
    bench.stage = 0;
    busy = false;
  }
}
const previews = previewCache(root);
const stopRecovery=generationRecovery(store,{external:!!process.env.DRAMA_URL});stopRecovery.startup();
const models = manager(root, base, model, previews.warm, store,deletions,stopRecovery);
let backingUp = false,updater,mutationsInFlight=0;
const updating=()=>!!updater?.frozen();
const queue = generationQueue(store, models, render, {
  get busy() {
    return busy || backingUp || updating();
  },
  set busy(v) {
    busy = v;
  },
},{recovery:stopRecovery});
const fileTaskLock={get busy(){return busy||backingUp||updating();},set busy(v){busy=v;},queued:()=>!!queue.active().length};
const asr=asrStudio({root,store,models,base,lock:fileTaskLock,recovery:stopRecovery});
const tools=toolStudio({root,store,models,base,lock:fileTaskLock,recovery:stopRecovery,ffmpeg:()=>setup.state.ffmpeg||"ffmpeg"});
const isolation=isolationStudio({root,store,models,base,lock:fileTaskLock,recovery:stopRecovery});
const diarization=toolStudio({root,store,models,base,lock:fileTaskLock,recovery:stopRecovery,ffmpeg:()=>setup.state.ffmpeg||"ffmpeg",kind:"diar"});
const similarity=similarityStudio({root,store,models,base,lock:fileTaskLock,ffmpeg:()=>setup.state.ffmpeg||"ffmpeg"});
const conversion=conversionStudio({root,store,models,base,lock:fileTaskLock,recovery:stopRecovery});
const separation=separationStudio({root,store,models,base,lock:fileTaskLock,recovery:stopRecovery});
const restoration=restorationStudio({root,store,models,base,lock:fileTaskLock,recovery:stopRecovery});
const alignment=alignmentStudio({root,store,models,base,lock:fileTaskLock,recovery:stopRecovery});
const fileJobs=()=>[{task:"asr",...asr.jobSnapshot()},{task:"vad",...tools.jobSnapshot()},{task:"s2s",...isolation.jobSnapshot()},{task:"diar",...diarization.jobSnapshot()},{task:"spk",...similarity.jobSnapshot()},{task:"vc",...conversion.jobSnapshot()},{task:"sep",...separation.jobSnapshot()},{task:"restore",...restoration.jobSnapshot()},{task:"align",...alignment.jobSnapshot()}];
setInterval(() => models.tick(busy||backingUp||updating()), 5000).unref();
const setup = await installer(root, models, store, () => queue.restore());
const quickTranscript=quickTranscriptService({models,setup,lock:fileTaskLock,recovery:()=>!!deletions.pending(),generationBlocked:()=>stopRecovery.blocked()});
updater=updaterService({projectRoot,dataRoot:root,store,lease:updateLease,auto:process.argv.includes("--portable-launch"),
  idle:()=>!busy&&!backingUp&&!mutationsInFlight&&store.updateBackupReady()&&!queue.active().length&&!bench?.stage&&!setup.state.busy&&!setup.state.checking&&models.updateIdle()&&!deletions.pending()&&!stopRecovery.blocked()&&!fileJobs().some(j=>j.activeId||j.otherOwnerDraftToken),
  backup:async()=>{backingUp=true;try{return await store.fullBackup();}finally{backingUp=false;}}});
const assets = {
  "/profiles.js": "public/profiles.js",
  "/asr.js": "public/asr.js",
  "/asr-mic-worklet.js": "public/asr-mic-worklet.js",
  "/tool-layout.js": "public/tool-layout.js",
  "/tools.js": "public/tools.js",
  "/isolation.js": "public/isolation.js",
  "/diarization.js": "public/diarization.js",
  "/similarity.js": "public/similarity.js",
  "/conversion.js": "public/conversion.js",
  "/separation.js": "public/separation.js",
  "/restoration.js": "public/restoration.js",
  "/alignment.js": "public/alignment.js",
  "/media-library.js": "public/media-library.js",
  "/jobs-overview.js": "public/jobs-overview.js",
  "/diagnostics.js": "public/diagnostics.js",
  "/update.js": "public/update.js",
  "/update-pending.js": "public/update-pending.js",
  "/storage.js": "public/storage.js",
  "/performance.js": "public/performance.js",
  "/guppy-icon.svg": "public/guppy-icon.svg",
  "/favicon.ico": "public/favicon.png",
  "/favicon.png": "public/favicon.png",
  "/favicon.svg": "public/favicon.svg",
  "/catalog.js": "public/catalog.js",
  "/models.js": "public/models.js",
  "/dialogue.js": "public/dialogue.js",
  "/mix-visual.js": "public/mix-visual.js",
  "/voices.js": "public/voices.js",
  "/studio.js": "public/studio.js",
  "/": "public/index.html",
  "/navigation.js": "public/navigation.js",
  "/ui.js": "public/ui.js",
  "/quick-transcript.js": "public/quick-transcript.js",
  "/dialogue-paste-parser.js": "public/dialogue-paste-parser.js",
  "/dialogue-paste.js": "public/dialogue-paste.js",
  "/dialogue-import-preview.js": "public/dialogue-import-preview.js",
  "/style.css": "public/style.css",
  "/tags.js": "public/tags.js",
  ...frontendAssets,
};
http
  .createServer(async (req, res) => {
    const url = req.url.split("?")[0];let mutation=false;
    function json(x, status = 200) {
      res.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(JSON.stringify(x));
    }
    try {
      if (
        !["127.0.0.1:" + port, "localhost:" + port].includes(
          req.headers.host,
        ) ||
        (req.headers.origin &&
          req.headers.origin !== "http://" + req.headers.host)
      )
        return json({}, 403);
      if(url==="/api/diagnostics"){
        if(req.method!=="GET")return json({},405);
        if(req.url!==url)return json({},400);
        try{
          const observed=await models.diagnostics(),base=loopbackBase("http://127.0.0.1:"+port),summary=jobsSummary(queue.active(),fileJobs(),busy||backingUp);
          const guppy={base,setup:setup.state.checking?"checking":setup.state.busy?"busy":setup.state.ready?"ready":"required",setupOverride,busy:!!busy,backingUp:!!backingUp,
            tasks:summary.total,queued:summary.queued,recoveryPending:!!deletions.pending()};
          return json({schema:1,checkedAt:Date.now(),guppy,engine:observed.engine,selected:observed.selected,commands:diagnosticCommands(base,observed.engine)});
        }catch{return json({error:"Diagnostics unavailable"},503);}
      }
      if(url==="/api/asr/subtitles"){
        if(req.method!=="GET")return json({},405);
        const params=new URLSearchParams(req.url.includes("?")?req.url.slice(req.url.indexOf("?")+1):"");
        const id=params.get("id"),format=params.get("format");
        if([...params].length!==2||params.getAll("id").length!==1||params.getAll("format").length!==1||!Object.hasOwn(subtitleFormats,format))return json({error:"Invalid subtitle request"},400);
        let bytes;
        try{bytes=asr.subtitles(id,format);}catch(e){
          // This read-only endpoint never returns internal file paths or DB
          // errors; only a small, localized set of user-actionable faults.
          const known=["Unknown transcript recording","Recording changed; choose the original file again","Original recognition has no usable segment timestamps","Original recognition timing does not match the recording","Subtitle export is too large"];
          return known.includes(e.message)?json({error:e.message},[400,404,409,422].includes(e.status)?e.status:409):json({error:"Could not export original recognition subtitles"},503);
        }
        res.writeHead(200,{"Content-Type":subtitleFormats[format],"Cache-Control":"no-store","Content-Length":bytes.length});return res.end(bytes);
      }
      if (req.method === "GET") {
        if(url==="/api/update/status"&&req.url===url)return json(updater.status());
        if(url==="/"&&updating())return await sendFile(req,res,"public/update-pending.html");
        if (url === "/api/benchmark") return json({ bench });
        if (url === "/api/resources") return json(await models.resources());
        if (url === "/api/install") return json(setup.state);
        if (url === "/" && !setup.state.ready) {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          return res.end(fs.readFileSync("public/install.html"));
        }
        if (url === "/api/catalog") return json(directory.snapshot());
        if (url === "/api/voice-transcript" && req.url===url) return json(quickTranscript.status());
        if (url === "/api/asr") return json(asr.status());
        if (url === "/api/asr/selection") return json(asr.selection());
        if (url === "/api/tools") return json(tools.status());
        if (url === "/api/tools/isolation") return json(isolation.status());
        if (url === "/api/tools/diarization") return json(diarization.status());
        if (url === "/api/tools/similarity") return json(similarity.status());
        if (url === "/api/tools/conversion") return json(conversion.status());
        if (url === "/api/tools/separation") return json(separation.status());
        if (url === "/api/tools/restoration") return json(restoration.status());
        if (url === "/api/tools/alignment") return json(alignment.status());
        const speechInput=url.match(/^\/(asr-inputs|tool-inputs|tool-outputs)\/([a-f0-9-]{36})\.wav$/);
        if(speechInput){
          let bytes;
          try{
            let expected;
            // A cleaned ASR player binds the physical output route to the
            // selected receipt. Existing players still use the same path.
            if(speechInput[1]==="tool-outputs"){
              const q=new URLSearchParams(req.url.includes("?")?req.url.slice(req.url.indexOf("?")+1):"");
              if(q.has("expected_sha")||q.has("expected_original")){
                const sha=q.get("expected_sha"),originalId=q.get("expected_original");
                if(q.getAll("expected_sha").length!==1||q.getAll("expected_original").length!==1||! /^[a-f0-9]{64}$/.test(sha)||! /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(originalId))return json({},404);
                expected={sha,originalId};
              }
            }
            if(speechInput[1]==="tool-outputs"){
              const owner=store.read("tool-outputs",speechInput[2]);
              if(owner.operation==="voice-conversion"){
                if(expected)return json({},404); // an isolation receipt can never bind a converted owner
                return await sendCheckedWav(req,res,await conversion.outputFile(speechInput[2]));
              }else if(owner.operation==="speech-separation"){
                if(expected)return json({},404);
                return await sendCheckedWav(req,res,await separation.outputFile(speechInput[2]));
              }else if(owner.operation==="audio-restoration"){
                if(expected)return json({},404);
                return await sendCheckedWav(req,res,await restoration.outputFile(speechInput[2]));
              }else if(owner.operation==="voice-isolation")return await sendCheckedWav(req,res,await isolation.outputFile(speechInput[2],expected));
              else return json({},404);
            }else if(speechInput[1]==="tool-inputs"&&store.read("tool-inputs",speechInput[2]).operation==="voice-isolation")return await sendCheckedWav(req,res,await isolation.sourceFile(speechInput[2]));
            else if(speechInput[1]==="tool-inputs"&&store.read("tool-inputs",speechInput[2]).operation==="speech-separation")return await sendCheckedWav(req,res,await separation.sourceFile(speechInput[2]));
            else if(speechInput[1]==="tool-inputs"&&store.read("tool-inputs",speechInput[2]).operation==="audio-restoration")return await sendCheckedWav(req,res,await restoration.sourceFile(speechInput[2]));
            else if(speechInput[1]==="tool-inputs"&&store.read("tool-inputs",speechInput[2]).operation==="voice-conversion")return await sendCheckedWav(req,res,await conversion.sourceFile(speechInput[2]));
            else if(speechInput[1]==="tool-inputs"&&store.read("tool-inputs",speechInput[2]).operation==="forced-alignment")return await sendCheckedWav(req,res,await alignment.sourceFile(speechInput[2]));
            else if(speechInput[1]==="tool-inputs"&&["speech-detection","speaker-diarization"].includes(store.read("tool-inputs",speechInput[2]).operation)&&store.read("tool-inputs",speechInput[2]).size>25*1024*1024){
              const owner=store.read("tool-inputs",speechInput[2]),studio=owner.operation==="speaker-diarization"?diarization:tools;return await sendCheckedWav(req,res,await studio.sourceFile(speechInput[2]));
            }
            else if(speechInput[1]==="asr-inputs"&&store.read("asr-inputs",speechInput[2]).size>25*1024*1024)return await sendCheckedWav(req,res,await asr.sourceFile(speechInput[2]));
            else bytes=(speechInput[1]==="asr-inputs"?asr:tools).sourceBytes(speechInput[2]);
          }catch{return json({},404);}
          const range=byteRange(req.headers.range,bytes.length);
          if(!range){res.writeHead(416,{"Accept-Ranges":"bytes","Content-Range":`bytes */${bytes.length}`,"Content-Length":0});return res.end();}
          const {start,end,partial}=range;
          res.writeHead(partial?206:200,{"Content-Type":"audio/wav","Cache-Control":"no-store","Accept-Ranges":"bytes","Content-Length":end-start+1,...(partial?{"Content-Range":`bytes ${start}-${end}/${bytes.length}`}:{})});
          return res.end(bytes.subarray(start,end+1));
        }
        if (url === "/api/media-library") return json(store.mediaLibrary(new URLSearchParams(req.url.includes("?")?req.url.slice(req.url.indexOf("?")+1):"")));
        if(url==="/api/media-library/voice"){
          const voice=store.mediaLibrary.voiceCard(new URLSearchParams(req.url.includes("?")?req.url.slice(req.url.indexOf("?")+1):""));
          return voice?json({voice}):json({error:"Source voice unavailable"},404);
        }
        if(url==="/api/jobs-overview"){
          try{return json(store.jobsOverview({speech:queue.jobSnapshot(),files:fileJobs(),busy:busy||backingUp},new URLSearchParams(req.url.includes("?")?req.url.slice(req.url.indexOf("?")+1):"")));}
          catch(e){return json({error:e.status===400?"Invalid jobs overview query":"Could not load jobs overview"},e.status===400?400:500);}
        }
        if (url === "/api/storage-id") return json({ id: store.id });
        // Named dialogue imports need the current library, not the tab's
        // bootstrap cache or every historical take. This is metadata only.
        if (url === "/api/voice-library" && req.url === url) {
          try { return json(store.dialogueVoiceSnapshot()); }
          catch { return json({error:"Voice library unavailable"},503); }
        }
        if (url === "/api/data")
          return json({ voices: list("voices"), takes: list("takes") });
        if (url === "/api/status")
          return json({
            ...(await models.status()),
            recovery:deletions.warnings(),recoveryPending:deletions.pending(),
            busy,
            benchmarking: !!bench?.stage,
            jobSummary:jobsSummary(queue.active(),fileJobs(),busy||backingUp),
          });
        const m = url.match(/^\/(voices|takes)\/([a-f0-9-]{36})\.wav$/);
        if(m) {
          // Orphan files are not HTTP recordings. Do not delete them here:
          // recovery/repair is separate from serving registered media.
          try {if(read(m[1],m[2]).id!==m[2])return json({},404);}catch{return json({},404);}
          return await sendFile(req,res,file(m[1],m[2],"wav"),{mediaRoot:root});
        }
        const p = url.startsWith("/previews/")
          ? await previews.get(url.slice(10)).catch(() => null)
          : Object.hasOwn(assets, url) && assets[url];
        if(!p)return json({},404);
        return await sendFile(req,res,p);
      }
      if(["/api/tools/isolation/upload-wav","/api/tools/separation/upload-wav","/api/tools/restoration/upload-wav","/api/tools/vad/upload-wav","/api/tools/diarization/upload-wav","/api/asr/upload-wav","/api/tools/alignment/upload-wav","/api/tools/conversion/upload-wav"].includes(url)){
        if(req.method!=="POST"||req.headers["content-type"]!=="audio/wav")return json({},403);
        const q=new URLSearchParams(req.url.includes("?")?req.url.slice(req.url.indexOf("?")+1):"");
        const selector=url==="/api/asr/upload-wav"?"selectionToken":"draftToken",isConversion=url==="/api/tools/conversion/upload-wav";if([...q.keys()].some(k=>!(isConversion?["name",selector,"slot"]:["name",selector]).includes(k))||q.getAll("name").length!==1||q.getAll(selector).length!==1||isConversion&&(q.getAll("slot").length!==1||!["a","b"].includes(q.get("slot"))))return json({error:"Choose a valid PCM16 WAV recording"},400);
        if(updating())return json({error:"Prepared update in progress; cancel or restart Guppy",code:"update-pending"},409);
        mutation=true;++mutationsInFlight;
        const canCommit=()=>{if(updating())throw Object.assign(Error("Prepared update in progress; cancel or restart Guppy"),{status:409});if(backingUp)throw Object.assign(Error("Backup in progress"),{status:409});if(!setup.state.ready)throw Object.assign(Error("Setup required"),{status:409});};
        const rawLength=req.headers["content-length"],contentLength=rawLength===undefined?undefined:Number(rawLength);
        const studio={"/api/tools/isolation/upload-wav":isolation,"/api/tools/separation/upload-wav":separation,"/api/tools/restoration/upload-wav":restoration,"/api/tools/vad/upload-wav":tools,"/api/tools/diarization/upload-wav":diarization,"/api/asr/upload-wav":asr,"/api/tools/alignment/upload-wav":alignment,"/api/tools/conversion/upload-wav":conversion}[url];
        return json(await studio.uploadWav({name:q.get("name"),[selector]:q.get(selector),...(isConversion?{slot:q.get("slot")}:{})},req,{contentLength,canCommit}));
      }
      if (
        req.method !== "POST" ||
        req.headers["content-type"] !== "application/json"
      )
        return json({}, 403);
      const chunks = [];
      let n = 0;
      for await (const chunk of req) {
        if ((n += chunk.length) > 37000000) throw Error("Слишком большой файл");
        chunks.push(chunk);
      }
      let b;try{b=JSON.parse(Buffer.concat(chunks));}catch(e){if(url==="/api/voice-transcript")return json({error:"Invalid quick transcript request"},400);throw e;}
      if(url.startsWith("/api/update/")){
        try{
          if(req.url!==url)throw Object.assign(Error("Invalid update request"),{status:400,code:"invalid"});
          if(url==="/api/update/check"&&b&&Object.keys(b).length===1&&typeof b.manual==="boolean")return json(await updater.check(b.manual));
          if(url==="/api/update/preferences")return json(updater.preference(b));
          if(url==="/api/update/prepare")return json(await updater.prepare(b));
          if(url==="/api/update/cancel")return json(updater.cancel(b));
          if(url==="/api/update/leave"&&b&&Object.keys(b).length===1){updater.leave(b.tab);return json({ok:true});}
          if(url==="/api/update/touch")return json(updater.touch(b));
          if(url==="/api/update/tabs")return json(updater.recoverTabs(b));
          return json({error:"Invalid update request",code:"invalid"},400);
        }catch(e){return json({error:"Guppy update action unavailable",code:e.code||"manual"},e.status||409);}
      }
      // A prepared update owns the backup receipt until Cancel or stopped
      // launcher apply. No other API mutation can make that snapshot stale.
      if(updating())return json({error:"Prepared update in progress; cancel or restart Guppy",code:"update-pending"},409);
      mutation=true;++mutationsInFlight;
      if (url === "/api/bootstrap") {
        updater.register(req.headers["x-guppy-update-tab"],req.headers.origin!==undefined);
        return json({ ...store.bootstrap(b), profiles, jobs: queue.active(),updateTracking:updater.tracking() });
      }
      if (url === "/api/state") return json(store.change(b));
      if (url === "/api/backup-info") return json({...store.backupInfo(),recovery:deletions.warnings(),recoveryPending:deletions.pending()});
      if (url === "/api/backup") {
        if (busy || backingUp || queue.active().length) throw Error("Busy");
        if(deletions.pending())throw Error("Deletion recovery pending; backup unavailable");
        backingUp = true;
        try {
          return json({ path: await store.fullBackup() });
        } finally {
          backingUp = false;
        }
      }
      if (backingUp && !["/api/job-take", "/api/stop"].includes(url))
        throw Error("Backup in progress");
      if (url === "/api/catalog") return json(await directory.refresh());
      if (url === "/api/install") return json(setup.action(b));
      if (
        !setup.state.ready &&
        !(url === "/api/model" && b.action === "browse")
      )
        return json({ error: "Setup required" }, 409);
      if (url === "/api/voice-transcript" && req.url===url) {
        const ctl=new AbortController(),closed=()=>{if(!res.writableEnded)ctl.abort();};
        res.on("close",closed);if(res.destroyed)ctl.abort();
        try{const result=await quickTranscript.transcribe(b,ctl.signal);if(!res.destroyed)json(result);}
        catch(e){if(!res.destroyed)json({error:e.message},e.status||400);}
        finally{res.removeListener("close",closed);}return;
      }
      if (url === "/api/asr/upload") return json(asr.upload(b));
      if (url === "/api/asr/use-isolated") return json(await asr.useIsolated(b));
      if (url === "/api/asr/select") return json(asr.select(b));
      if (url === "/api/asr/language") return json(asr.language(b));
      if (url === "/api/asr/edit") {
        try{return json(asr.edit(b));}
        catch(e){
          if(e.status===409&&e.transcriptConflict)return json({error:e.message,current:e.transcriptConflict},409);
          if(e.message==="Could not save transcription state")return json({error:e.message},500);
          throw e;
        }
      }
      if (url === "/api/asr/start") return json(asr.start(b));
      if (url === "/api/asr/cancel") return json(asr.cancel(b));
      if (url === "/api/tools/upload") return json(tools.upload(b));
      if (url === "/api/tools/select") return json(tools.select(b));
      if (url === "/api/tools/start") return json(tools.start(b));
      if (url === "/api/tools/cancel") return json(tools.cancel(b));
      if (url === "/api/tools/isolation/upload") return json(isolation.upload(b));
      if (url === "/api/tools/isolation/select") return json(isolation.select(b));
      if (url === "/api/tools/isolation/start") return json(isolation.start(b));
      if (url === "/api/tools/isolation/cancel") return json(isolation.cancel(b));
      if (url === "/api/tools/diarization/upload") return json(diarization.upload(b));
      if (url === "/api/tools/diarization/select") return json(diarization.select(b));
      if (url === "/api/tools/diarization/start") return json(diarization.start(b));
      if (url === "/api/tools/diarization/cancel") return json(diarization.cancel(b));
      if (url === "/api/tools/similarity/upload") return json(similarity.upload(b));
      if (url === "/api/tools/similarity/select") return json(similarity.select(b));
      if (url === "/api/tools/similarity/start") return json(similarity.start(b));
      if (url === "/api/tools/similarity/cancel") return json(similarity.cancel(b));
      if (url === "/api/tools/conversion/upload") return json(conversion.upload(b));
      if (url === "/api/tools/conversion/select") return json(conversion.select(b));
      if (url === "/api/tools/conversion/start") return json(conversion.start(b));
      if (url === "/api/tools/conversion/cancel") return json(conversion.cancel(b));
      if (url === "/api/tools/separation/upload") return json(separation.upload(b));
      if (url === "/api/tools/separation/select") return json(separation.select(b));
      if (url === "/api/tools/separation/start") return json(separation.start(b));
      if (url === "/api/tools/separation/cancel") return json(separation.cancel(b));
      if (url === "/api/tools/restoration/upload") return json(restoration.upload(b));
      if (url === "/api/tools/restoration/select") return json(restoration.select(b));
      if (url === "/api/tools/restoration/start") return json(restoration.start(b));
      if (url === "/api/tools/restoration/cancel") return json(restoration.cancel(b));
      if (url === "/api/tools/alignment/upload") return json(alignment.upload(b));
      if (url === "/api/tools/alignment/select") return json(alignment.select(b));
      if (url === "/api/tools/alignment/start") return json(alignment.start(b));
      if (url === "/api/tools/alignment/cancel") return json(alignment.cancel(b));
      if (url === "/api/enqueue") {
        if((models.profile().task||"tts")!=="tts")throw Error("Select a speech synthesis model");
        return json(queue.submit(b));
      }
      if (url === "/api/job-take") return queue.subscribe(b, res, json);
      if (url === "/api/stop") return json(queue.stop(b.id,b.mode));
      if(url==="/api/stop-recovery"){if(busy||backingUp)throw Error("Busy");const result=stopRecovery.acknowledge(b);queue.resume();return json(result);}
      if (url === "/api/benchmark") {
        const s = await models.status();
        if (
          busy ||
          !s.ready ||
          !models.profile().tuning ||
          s.external ||
          !models.canRender()
        )
          throw Error("Model unavailable");
        busy = true;
        bench = { stage: 1, results: [] };
        void benchmark(s);
        return json({ bench });
      }
      if (url === "/api/model")
        return json(
          await models.action(b, busy || !!queue.active().length, planVoices),
        );
      if(url==="/api/dialogue-mix"){
        if(dialogueMixBusy)return json({error:"Dialogue playback is preparing"},409);
        if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).length!==1||!Object.hasOwn(b,"parts"))return json({error:"Invalid dialogue mix"},400);
        dialogueMixBusy=true;const controller=new AbortController(),closed=()=>controller.abort();res.once("close",closed);
        try{
          const {wav,timeline}=await buildDialogueMix({root,store,parts:b.parts,ffmpeg:setup.state.ffmpeg||"ffmpeg",signal:controller.signal});
          if(controller.signal.aborted||res.destroyed)return;
          res.writeHead(200,{"Content-Type":"audio/wav","Content-Length":wav.length,"Cache-Control":"no-store","X-Guppy-Dialogue-Timeline":JSON.stringify(timeline)});
          await new Promise(resolve=>{res.once("finish",resolve);res.once("close",resolve);res.end(wav);});
        }catch(e){if(!controller.signal.aborted&&!res.destroyed){if(res.headersSent){res.destroy();return;}return json({error:e?.status===413?"Dialogue too large":e?.status===404?"No playable dialogue lines":"Could not prepare dialogue playback"},e?.status||400);}}
        finally{dialogueMixBusy=false;res.removeListener("close",closed);}
        return;
      }
      if (url === "/api/export") {
        await exportAudio(b, res);
        return;
      }
      if (url === "/api/manage") {
        const v = read("voices", b.id);
        if (!v) throw Error("Missing voice");
        if (b.remove === true) {
          if (store.used(b.id) && !b.confirmUsed)
            throw Error("Voice in use / Голос используется в проекте");
          if (busy || queue.active().length)
            throw Error("Generation in progress");
          if(deletions.pending())throw Error("Deletion recovery pending");
          const plan=planVoiceRows([b.id],v=>{
            if(store.used(v.id)&&!b.confirmUsed)throw Error("Voice in use / Голос используется в проекте");
          });
          const result=deletions.run(plan.targets,{validate:plan.validate,commit:plan.commit});
          return json(result.warnings.length?{recovery:result.warnings}:{});
        }
        if (b.text !== undefined) {
          if (v.text) throw Error("Transcript already set");
          v.text = required(b.text);
        }
        if (b.name !== undefined) v.name = required(b.name, 80);
        if (typeof b.favorite === "boolean") v.favorite = b.favorite;
        if (Number.isInteger(b.hue) && b.hue >= 0 && b.hue < 360) v.hue = b.hue;
        if (b.source && origins.includes(b.source) && !v.take)
          v.source = b.source;
        return json(save("voices", v));
      }
      if (url === "/api/clone-preview") {
        if (busy || !models.canRender() || !models.profile().reference)
          return json({ error: "Model not ready" }, 409);
        busy = true;
        let reference;
        try {
          const modeKey = models.profile().cloneModeKey;
          const previewSampling = modeKey ? { [modeKey]: b.sampling?.[modeKey] } : undefined;
          reference = await voice(
            { name: "Preview", text: b.text, audio: b.audio, referenceSha:b.referenceSha, sampling:previewSampling },
            true,
          );
          const wav = await render(
            {
              modelKey: b.modelKey,
              lines: [{ voice: reference.id, text: required(b.sample, 500) }],
              sampling: previewSampling,
            },
            null,
            false,
            reference,
          );
          res.writeHead(200, {
            "content-type": "audio/wav",
            "cache-control": "no-store",
          });
          return res.end(wav);
        } finally {
          busy = false;
          if (reference) fs.rmSync(reference.dest, { force: true });
        }
      }
      if (url === "/api/voice") return json(await voice(b));
      if (url === "/api/render") {
        if (busy) return json({ error: "Дождитесь предыдущей генерации" }, 409);
        if (!models.canRender()) return json({ error: "Model not ready" }, 409);
        busy = true;
        try {
          if (b.live && models.streaming()) {
            if(models.streamingTransport()==="task_sse") {
              // Direct live calls have no queued job id to recover. Cancel the
              // in-flight native request before publication if its listener
              // disconnects or exceeds the pending-response memory budget.
              const ctl=new AbortController();
              const abort=()=>{if(!ctl.signal.aborted)ctl.abort(Error("Live response disconnected"));detachTaskSse(res);};
              const close=()=>{if(!res.writableFinished)abort();};
              res.on("close",close);res.on("error",abort);
              const emit=part=>{if(!writeTaskSse(res,taskSseFrame(part))){abort();ctl.signal.throwIfAborted();}};
              try {
                res.writeHead(200,{"content-type":"application/x-ndjson","cache-control":"no-store"});res.flushHeaders();
                emit({take:await render(b,emit,false,null,undefined,ctl.signal)});
              }catch(e){
                if(!ctl.signal.aborted&&!res.destroyed)try{emit({error:e.message});}catch{}
              }finally{
                // Keep close/error handling until the response really drains;
                // an asynchronous socket error must not escape after end().
                if(!res.destroyed)try{res.end();}catch{abort();}
              }
              return;
            }
            res.writeHead(200, {
              "content-type": "application/x-ndjson",
              "cache-control": "no-store",
            });
            const emit = (x) => {
              if (!res.destroyed) res.write(JSON.stringify(x) + "\n");
            };
            try {
              emit({ take: await render(b, emit) });
            } catch (e) {
              emit({ error: e.message });
            }
            return res.end();
          }
          return json(await render(b));
        } finally {
          busy = false;
        }
      }
      json({}, 404);
    } catch (e) {
      json(
        {
          error:
            e.message === "fetch failed"
              ? "Нет связи с Drama 3. Проверьте сервер."
              : e.message,
        },
        e.status || 400,
      );
    }finally{if(mutation)--mutationsInFlight;}
  })
  .on("error", async (e) => {
    if (
      e.code === "EADDRINUSE" &&
      (await fetch(address + "/api/status")
        .then((r) => r.json())
        .then((d) => Array.isArray(d.catalog))
        .catch(() => false))
    )
      return openBrowser();
    throw e;
  })
  .listen(port, "127.0.0.1", async () => {
    console.log(address);
    if (setup.state.ready) {
      await models.init();
      queue.restore();
    }
    openBrowser();
  });
const address = "http://127.0.0.1:" + port;
function openBrowser() {
  if (process.argv.includes("--open"))
    execFile(
      process.platform === "win32" ? "explorer.exe" : "xdg-open",
      [address],
      () => {},
    );
}
