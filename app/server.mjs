import { database } from "./database.mjs";
import { generationQueue } from "./queue.mjs";
import { crc32 } from "node:zlib";
import { pcmWave } from "./performance.mjs";
import { installer } from "./install.mjs";
import { catalogService } from "./catalog.mjs";
import { previewCache } from "./previews.mjs";
import { manager } from "./models.mjs";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, randomInt } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
process.chdir(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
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
const store = database(root);
const { read, list, save } = store;
function required(x, max = 4000) {
  if (typeof x !== "string" || !x.trim() || x.length > max)
    throw Error("Проверьте текст и длину полей");
  return x.trim();
}
const origins = [
  "fish_drama3",
  "fish_audio",
  "gigaedge_tts",
  "qwen3_tts",
  "import",
  "unknown",
];
function provenance(t) {
  return {
    variant: t.variant,
    source: t.family || "fish_drama3",
    take: t.id,
    modelKey: t.modelKey,
    quant: t.quant,
    seed: t.seed,
    sampling: t.sampling,
  };
}
// Pre-manager voices were copied byte-for-byte from a single take.
// Index by file size before reading audio, and keep uncertain matches unassigned.
function libraryData() {
  const voices = list("voices"),
    takes = list("takes");
  const legacy = voices.filter((v) => !v.source);
  if (legacy.length) {
    const bySize = new Map();
    for (const v of legacy) {
      v.source = v.description ? "fish_drama3" : "unknown";
      const path = file("voices", v.id, "wav"),
        n = fs.statSync(path, { throwIfNoEntry: false })?.size;
      if (!n) continue;
      if (!bySize.has(n)) bySize.set(n, []);
      bySize.get(n).push(v);
    }
    for (const t of takes) {
      if (t.lines.length !== 1) continue;
      const path = file("takes", t.id, "wav");
      const candidates = bySize.get(
        fs.statSync(path, { throwIfNoEntry: false })?.size,
      );
      if (!candidates) continue;
      for (const v of candidates) {
        if (
          !v.take &&
          v.time >= t.time &&
          fs
            .readFileSync(path)
            .equals(fs.readFileSync(file("voices", v.id, "wav")))
        )
          Object.assign(v, provenance(t));
      }
    }
  }
  return { voices, takes };
}
// Stage only exact, user-selected derivatives. Never infer ownership from a family label.
function stageVoices(item, ids) {
  if (ids === undefined || (Array.isArray(ids) && !ids.length)) return;
  if (!Array.isArray(ids) || new Set(ids).size !== ids.length)
    throw Error("Invalid voices");
  const moved = [];
  const rollback = () => {
    for (const [src, tmp] of moved.reverse()) fs.renameSync(tmp, src);
  };
  try {
    for (const id of ids) {
      const v = read("voices", id);
      if (
        store.used(id) ||
        !v.take ||
        v.modelKey !== item.id ||
        v.id !== id ||
        read("takes", v.take).modelKey !== item.id
      )
        throw Error("Voice changed");
      const src = file("voices", id, "wav"),
        tmp = src + "." + randomUUID() + ".tmp";
      if (!fs.lstatSync(src).isFile()) throw Error("Invalid voice");
      fs.renameSync(src, tmp);
      moved.push([src, tmp]);
    }
  } catch (e) {
    rollback();
    throw e;
  }
  return {
    rollback,
    commit() {
      store.transaction(() => ids.forEach(store.removeVoice));
      for (const [, tmp] of moved) {
        try {
          fs.unlinkSync(tmp);
        } catch (e) {
          console.warn("Voice cleanup", e.message);
        }
      }
      return ids;
    },
  };
}
async function voice(body, temporary = false) {
  const id = randomUUID(),
    name = required(body.name, 80),
    text = required(body.text),
    dest = temporary ? path.join(root, id + ".wav") : file("voices", id, "wav");
  let description = "",
    origin = { source: "import" };
  if (body.take) {
    const t = read("takes", body.take);
    if (t.lines.length !== 1) throw Error("Выберите запись одного голоса");
    description = t.description;
    origin = provenance(t);
    fs.copyFileSync(file("takes", t.id, "wav"), dest);
  } else {
    const tmp = dest + ".input";
    try {
      fs.writeFileSync(
        tmp,
        Buffer.from(required(body.audio, 36000000), "base64"),
      );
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
) {
  const started = performance.now(),
    stream = models.streaming();
  const family = models.family(),
    variant = models.variant(),
    qwen = family === "qwen3_tts",
    custom = variant === "1.7B-CustomVoice",
    design = variant === "1.7B-VoiceDesign",
    giga = family === "gigaedge_tts",
    s2 = family === "fish_audio";
  if (body.modelKey && body.modelKey !== models.active())
    throw Error("Model changed");
  if (body.description && family !== "fish_drama3" && !design)
    throw Error("Choose Drama 3 or Qwen3-TTS VoiceDesign");
  const description = body.description ? required(body.description, 500) : "";
  if (
    !Array.isArray(body.lines) ||
    !body.lines.length ||
    body.lines.length > 80
  )
    throw Error("Проверьте реплики");
  const lines = body.lines.map((l) => ({
    ...(qwen && (custom || design)
      ? {
          instruct: String(l.instruct || "")
            .trim()
            .slice(0, 500),
        }
      : {}),
    voice: design
      ? ""
      : giga
        ? l.voice === "voice_2"
          ? "voice_2"
          : "voice_1"
        : l.voice || "",
    text: required(
      qwen
        ? required(l.text)
            .replace(/\[[^\[\]\n]*\]/g, " ")
            .replace(/[ \t]+/g, " ")
            .replace(/ +([.,!?…;:])/g, "$1")
        : l.text,
    ),
  }));
  const keys = [...new Set(lines.map((l) => l.voice))];
  if (keys.length > 16) throw Error("Максимум 16 голосов");
  if (keys.length > 1 && keys.includes(""))
    throw Error("Для диалога с референсами выберите голос в каждой реплике");
  const singlePass = !qwen && !giga && body.singlePass === true;
  const turns = [];
  for (const line of lines) {
    if (
      !turns.length ||
      qwen ||
      (!singlePass && turns.at(-1)[0].voice !== line.voice)
    )
      turns.push([]);
    turns.at(-1).push(line);
  }
  const requests = turns.map((turn) => {
    if (qwen) {
      const { text: input, voice, instruct } = turn[0];
      if (design)
        return { input, options: { instruct: description || instruct } };
      if (custom) {
        if (
          ![
            "aiden",
            "dylan",
            "eric",
            "ono_anna",
            "ryan",
            "serena",
            "sohee",
            "uncle_fu",
            "vivian",
          ].includes(voice)
        )
          throw Error("Select a Qwen3-TTS speaker");
        return { input, options: { voice_id: voice, instruct } };
      }
      if (!voice) throw Error("Qwen3-TTS Base requires a reference");
      return {
        input,
        reference: {
          voice_ref: ref?.dest ?? file("voices", voice, "wav"),
          reference_text: ref?.text ?? read("voices", voice).text,
        },
        options: {},
      };
    }
    if (giga)
      return {
        input: turn
          .map(({ text }) =>
            required(
              text
                .replace(/\[[^\[\]\n]*\]/g, " ")
                .replace(/[ \t]+/g, " ")
                .replace(/ +([.,!?…;:])/g, "$1"),
            ),
          )
          .join("\n"),
        options: { voice_id: turn[0].voice },
      };
    const ids = [...new Set(turn.map((l) => l.voice))].filter(Boolean);
    const tag = (id) => (id ? "<|speaker:" + ids.indexOf(id) + "|> " : "");
    const input =
      (description ? "[" + description + "] " : "") +
      turn.map((l) => tag(l.voice) + l.text).join("\n");
    const refs = ids.map((id) => ({
      text: tag(id) + (ref?.text ?? read("voices", id).text),
      [s2 ? "audio" : "audio_path"]: ref?.dest ?? file("voices", id, "wav"),
    }));
    return {
      input,
      options: refs.length
        ? { multi_reference_cond: JSON.stringify(refs) }
        : {},
    };
  });
  const seed = body.seed == null ? randomInt(2147483647) : Number(body.seed);
  if (!Number.isInteger(seed) || seed < 0 || seed > 2147483647)
    throw Error("Seed от 0 до 2147483647");
  const sampling = {};
  for (const [key, min, max, initial] of giga
    ? [
        ["speed", 0.25, 4, 1],
        ["gain_db", -60, 40, 0],
        ["noise_scale", 0, 2, 0.2],
        ["sentence_pause_ms", 0, 5000, 500],
      ]
    : qwen
      ? [
          ["temperature", 0.01, 2, 0.9],
          ["top_p", 0.01, 1, 1],
          ["top_k", 1, 4097, 50],
          ["max_tokens", 1, 2048, 1024],
        ]
      : [
          ["temperature", 0, 2, s2 ? 0.8 : 1],
          ["top_p", 0, 1, s2 ? 0.8 : 0.9],
          ["top_k", 1, 4097, s2 ? 30 : 4097],
          ["max_tokens", 1, 2048, 1024],
        ]) {
    const value =
      (giga && key === "speed" ? body.sampling?.synthesisSpeed : undefined) ??
      body.sampling?.[key] ??
      initial;
    if (
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      ((min === 1 || key === "sentence_pause_ms") && !Number.isInteger(value))
    )
      throw Error(key + " ∈ [" + min + ", " + max + "]");
    sampling[key] = value;
  }
  if (qwen) {
    const lang = body.sampling?.language || "auto";
    if (
      ![
        "auto",
        "ru",
        "en",
        "zh",
        "ja",
        "ko",
        "de",
        "fr",
        "pt",
        "es",
        "it",
      ].includes(lang)
    )
      throw Error("Unsupported language");
    sampling.language = lang;
  }
  const parts = [];
  let sampleRate;
  for (const request of requests) {
    const part = await synthesize(request, seed, sampling, stream, emit);
    if (requests.length === 1) {
      parts.push(part);
      break;
    }
    const { rate, pcm } = turnAudio(part);
    sampleRate ??= rate;
    if (rate !== sampleRate) throw Error("Inconsistent dialogue sample rate");
    parts.push(pcm);
  }
  const wav =
    parts.length === 1 ? parts[0] : pcmWave(Buffer.concat(parts), sampleRate);
  const elapsed = (performance.now() - started) / 1000;
  const offset = wav.indexOf("data", 36);
  if (offset < 0 || offset + 8 > wav.length || !wav.readUInt32LE(28))
    throw Error("Invalid WAV");
  const duration =
    Math.min(wav.length - offset - 8, wav.readUInt32LE(offset + 4)) /
    wav.readUInt32LE(28);
  if (!duration) throw Error("Empty WAV");
  const metrics = { elapsed, duration, rtf: elapsed / duration };
  if (ref) return wav;
  if (trial) return metrics;
  const id = randomUUID();
  fs.writeFileSync(file("takes", id, "wav"), wav);
  return commit({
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
  });
}

function turnAudio(wav) {
  if (wav.toString("ascii", 8, 12) !== "WAVE") throw Error("Invalid WAV");
  let rate;
  for (let i = 12; i + 8 <= wav.length;) {
    const name = wav.toString("ascii", i, i + 4),
      size = wav.readUInt32LE(i + 4);
    i += 8;
    if (i + size > wav.length) break;
    if (
      name === "fmt " &&
      size >= 16 &&
      wav.readUInt16LE(i) === 1 &&
      wav.readUInt16LE(i + 2) === 1 &&
      wav.readUInt16LE(i + 14) === 16
    )
      rate = wav.readUInt32LE(i + 4);
    if (name === "data" && rate && size && size % 2 === 0)
      return { rate, pcm: wav.subarray(i, i + size) };
    i += size + (size % 2);
  }
  throw Error("Expected mono PCM16 dialogue audio");
}

async function synthesize(
  { input, options, reference },
  seed,
  sampling,
  stream,
  emit,
) {
  const r = await fetch(base + "/v1/audio/speech", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: models.engineId(),
      ...reference,
      input,
      options: ["gigaedge_tts", "qwen3_tts"].includes(models.family())
        ? { ...options, ...sampling }
        : options,
      seed,
      ...(stream
        ? { response_format: "pcm", stream_format: "audio" }
        : { response_format: "wav" }),
      ...(["gigaedge_tts", "qwen3_tts"].includes(models.family())
        ? {}
        : sampling),
    }),
    signal: AbortSignal.timeout(600000),
  });
  if (!r.ok)
    throw Error(models.family() + " • " + (await r.text()).slice(0, 350));
  let wav;
  if (stream) {
    const rate = Number(r.headers.get("x-audio-sample-rate") || 44100),
      chunks = [];
    for await (const data of r.body) {
      const chunk = Buffer.from(data);
      chunks.push(chunk);
      emit?.({ pcm: chunk.toString("base64"), rate });
    }
    wav = pcmWave(Buffer.concat(chunks), rate);
  } else wav = Buffer.from(await r.arrayBuffer());
  if (wav.length < 100 || wav.toString("ascii", 0, 4) !== "RIFF")
    throw Error("Сервер не вернул WAV");
  return wav;
}

// ZIP32, stored entries. Numbered ASCII names keep ordering across platforms.
function dialogueZip(files, format) {
  const local = [],
    central = [];
  let offset = 0;
  files.forEach((bytes, i) => {
    const name = Buffer.from(
      "Line-" + String(i + 1).padStart(2, "0") + "." + format,
    );
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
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
  { id, parts, split, format, speed, normalize },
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
  const inputs = entries.map(({ id, gap }) => {
    if (
      typeof id !== "string" ||
      !Number.isInteger(gap) ||
      gap < 0 ||
      gap > 10000
    )
      throw Error("Invalid segment");
    const input = file("takes", id, "wav");
    size += fs.statSync(input).size + gap * 384;
    if (size > 256 * 1024 * 1024) throw Error("Dialogue too large");
    return { input, gap };
  });
  let data;
  if (split) {
    const files = [];
    for (const { input } of inputs)
      files.push(await encode(input, format, speed, normalize));
    data = dialogueZip(files, format);
  } else if (inputs.length === 1) {
    data = await encode(inputs[0].input, format, speed, normalize);
  } else {
    const info = await Promise.all(
      inputs.map(async ({ input }) => {
        const f = await fs.promises.open(input);
        try {
          const b = Buffer.alloc(28);
          await f.read(b);
          return b.readUInt32LE(24);
        } finally {
          await f.close();
        }
      }),
    );
    const rate = Math.max(...info);
    if (rate < 8000 || rate > 192000) throw Error("Invalid sample rate");
    const blocks = [];
    let total = 0;
    for (const [i, { input, gap }] of inputs.entries()) {
      const part = turnAudio(await fs.promises.readFile(input));
      let pcm = part.pcm;
      if (rate !== part.rate) {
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
            "1",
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
      total += pcm.length + gap * 384;
      if (total > 256 * 1024 * 1024) throw Error("Dialogue too large");
      blocks.push(pcm);
      if (i < inputs.length - 1 && gap)
        blocks.push(Buffer.alloc(2 * Math.round((rate * gap) / 1000)));
    }
    const joined = path.join(root, randomUUID() + ".wav");
    try {
      await fs.promises.writeFile(joined, pcmWave(Buffer.concat(blocks), rate));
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
let bench = null;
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
const models = manager(root, base, model, previews.warm, store);
let backingUp = false;
const queue = generationQueue(store, models, render, {
  get busy() {
    return busy || backingUp;
  },
  set busy(v) {
    busy = v;
  },
});
setInterval(() => models.tick(busy), 5000).unref();
const setup = installer(root, models, store, () => queue.restore());
const assets = {
  "/storage.js": "public/storage.js",
  "/performance.js": "public/performance.js",
  "/guppy-icon.svg": "public/guppy-icon.svg",
  "/favicon.ico": "public/favicon.png",
  "/favicon.png": "public/favicon.png",
  "/favicon.svg": "public/favicon.svg",
  "/catalog.js": "public/catalog.js",
  "/models.js": "public/models.js",
  "/dialogue.js": "public/dialogue.js",
  "/voices.js": "public/voices.js",
  "/studio.js": "public/studio.js",
  "/": "public/index.html",
  "/ui.js": "public/ui.js",
  "/style.css": "public/style.css",
  "/tags.js": "public/tags.js",
  "/icons.js": "app/node_modules/lucide/dist/umd/lucide.min.js",
};
for (const lang of ["latin", "cyrillic"])
  assets["/" + lang + ".woff2"] =
    "app/node_modules/@fontsource-variable/manrope/files/manrope-" +
    lang +
    "-wght-normal.woff2";
http
  .createServer(async (req, res) => {
    const url = req.url.split("?")[0];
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
      if (req.method === "GET") {
        if (url === "/api/benchmark") return json({ bench });
        if (url === "/api/resources") return json(await models.resources());
        if (url === "/api/install") return json(setup.state);
        if (url === "/" && !setup.state.ready) {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          return res.end(fs.readFileSync("public/install.html"));
        }
        if (url === "/api/catalog") return json(directory.snapshot());
        if (url === "/api/storage-id") return json({ id: store.id });
        if (url === "/api/data") return json(libraryData());
        if (url === "/api/status")
          return json({
            ...(await models.status()),
            busy,
            benchmarking: !!bench?.stage,
          });
        const m = url.match(/^\/(voices|takes)\/([a-f0-9-]{36})\.wav$/);
        const p = m
          ? file(m[1], m[2], "wav")
          : url.startsWith("/previews/")
            ? await previews.get(url.slice(10)).catch(() => null)
            : Object.hasOwn(assets, url) && assets[url];
        if (!p || !fs.existsSync(p)) return json({}, 404);
        const size = fs.statSync(p).size,
          range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
        const start = Number(range?.[1] || 0),
          end = Math.min(size - 1, Number(range?.[2] || size - 1));
        if (start > end) return json({}, 416);
        res.writeHead(range ? 206 : 200, {
          "Content-Type": {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript",
            ".css": "text/css",
            ".mp3": "audio/mpeg",
            ".wav": "audio/wav",
            ".woff2": "font/woff2",
            ".png": "image/png",
            ".svg": "image/svg+xml",
          }[path.extname(p)],
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          ...(range
            ? { "Content-Range": "bytes " + start + "-" + end + "/" + size }
            : {}),
        });
        return fs.createReadStream(p, { start, end }).pipe(res);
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
      const b = JSON.parse(Buffer.concat(chunks));
      if (url === "/api/bootstrap")
        return json({ ...store.bootstrap(b), jobs: queue.active() });
      if (url === "/api/state") return json(store.change(b));
      if (url === "/api/backup-info") return json(store.backupInfo());
      if (url === "/api/backup") {
        if (busy || backingUp || queue.active().length) throw Error("Busy");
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
      if (url === "/api/enqueue") return json(queue.submit(b));
      if (url === "/api/job-take") return queue.subscribe(b, res, json);
      if (url === "/api/stop") return json(queue.stop(b.id));
      if (url === "/api/benchmark") {
        const s = await models.status();
        if (
          busy ||
          !s.ready ||
          s.family !== "fish_drama3" ||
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
          await models.action(b, busy || !!queue.active().length, stageVoices),
        );
      if (url === "/api/export") {
        await exportAudio(b, res);
        return;
      }
      if (url === "/api/manage") {
        const v = libraryData().voices.find((v) => v.id === b.id);
        if (!v) throw Error("Missing voice");
        if (b.remove === true) {
          if (store.used(b.id) && !b.confirmUsed)
            throw Error("Voice in use / Голос используется в проекте");
          if (busy || queue.active().length)
            throw Error("Generation in progress");
          fs.unlinkSync(file("voices", b.id, "wav"));
          store.removeVoice(b.id);
          return json({});
        }
        if (b.name !== undefined) v.name = required(b.name, 80);
        if (typeof b.favorite === "boolean") v.favorite = b.favorite;
        if (Number.isInteger(b.hue) && b.hue >= 0 && b.hue < 360) v.hue = b.hue;
        if (b.source && origins.includes(b.source) && !v.take)
          v.source = b.source;
        return json(save("voices", v));
      }
      if (url === "/api/clone-preview") {
        if (busy || !models.canRender() || models.family() === "gigaedge_tts")
          return json({ error: "Model not ready" }, 409);
        busy = true;
        let reference;
        try {
          reference = await voice(
            { name: "Preview", text: b.text, audio: b.audio },
            true,
          );
          const wav = await render(
            {
              modelKey: b.modelKey,
              lines: [{ voice: reference.id, text: required(b.sample, 500) }],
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
    }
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
