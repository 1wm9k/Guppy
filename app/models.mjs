import { families, profileFor, detectVariant } from "./tts/registry.mjs";
import { database } from "./database.mjs";
import os from "node:os";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { defaults, validate, detect, launch } from "./performance.mjs";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { catalog, download } from "./download.mjs";
const win = process.platform === "win32";
const run = promisify(execFile);
const exe = win ? "audiocpp_server.exe" : "audiocpp_server";
async function browse(folder) {
  const opt = { windowsHide: true };
  if (win) {
    const cmd =
      "Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $d=New-Object Windows.Forms." +
      (folder
        ? "FolderBrowserDialog"
        : 'OpenFileDialog; $d.Filter="GGUF|*.gguf"') +
      '; if ($d.ShowDialog() -eq "OK") { $d.' +
      (folder ? "SelectedPath" : "FileName") +
      " }";
    return (
      await run("powershell.exe", ["-NoProfile", "-STA", "-Command", cmd], opt)
    ).stdout.trim();
  }
  try {
    return (
      await run("zenity", [
        "--file-selection",
        folder ? "--directory" : "--file-filter=*.gguf",
      ])
    ).stdout.trim();
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return (
    await run(
      "kdialog",
      folder
        ? ["--getexistingdirectory"]
        : ["--getopenfilename", ".", "*.gguf"],
    )
  ).stdout.trim();
}
export { families };

function requiredAdapterPath(value) {
  if (value === "") return "";
  if (
    typeof value !== "string" ||
    !path.isAbsolute(value) ||
    !fs.existsSync(value)
  )
    throw Error("LoRA: " + String(value));
  return fs.realpathSync(value);
}

// Read only bounded GGUF metadata. Never scan tensor data for family names.
export function identify(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile() || !file.toLowerCase().endsWith(".gguf"))
    throw Error("Expected .gguf");
  const fd = fs.openSync(file, "r");
  try {
    const b = Buffer.alloc(Math.min(stat.size, 1024 * 1024));
    fs.readSync(fd, b);
    if (
      b.toString("ascii", 0, 4) !== "GGUF" ||
      ![2, 3].includes(b.readUInt32LE(4)) ||
      !b.readBigUInt64LE(8)
    )
      throw Error("Invalid GGUF");
    let pos = 24,
      ggufName,
      arch,
      family;
    function string() {
      const n = Number(b.readBigUInt64LE(pos));
      pos += 8;
      if (n > b.length - pos) throw Error("Unsupported metadata");
      pos += n;
      return b.toString("utf8", pos - n, pos);
    }
    for (let i = 0; i < Math.min(512, Number(b.readBigUInt64LE(16))); i++) {
      const k = string(),
        type = b.readUInt32LE(pos);
      pos += 4;
      if (type === 8) {
        const value = string();
        if (k === "general.name") ggufName = value;
        if (k === "general.architecture") arch = value;
        if (k === "audiocpp.model_spec.family") family = value;
      } else {
        const width = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8][type];
        if (!width) break;
        pos += width;
      }
      if (arch && family) break;
    }
    const item = catalog.find((c) => c.name === path.basename(file));
    // Community packages may use a native GGUF header instead of audio.cpp metadata.
    if (item?.ggufName && item.ggufName === ggufName && !family)
      family = item.family;
    else if (arch !== "audiocpp" || !Object.hasOwn(families, family))
      throw Error("Expected supported audio.cpp GGUF");
    if (item?.assets) {
      for (const asset of item.assets) {
        const part = path.join(path.dirname(file), asset.name);
        const info = fs.lstatSync(part, { throwIfNoEntry: false });
        if (!info?.isFile() || info.size !== asset.size)
          throw Error("Missing or incomplete " + asset.name);
      }
    }
    if (item && (item.size !== stat.size || item.family !== family))
      throw Error("Incomplete GGUF");
    const variant = detectVariant(family, b);
    profileFor({ family, variant });
    if (item && item.variant !== variant)
      throw Error("Unexpected model variant");
    return {
      variant,
      file,
      family,
      size: stat.size,
      name: path.basename(file),
      quant: item?.quant || "",
      catalogId: item?.id,
      id: createHash("sha256")
        .update(win ? file.toLowerCase() : file)
        .digest("hex")
        .slice(0, 20),
    };
  } finally {
    fs.closeSync(fd);
  }
}

export function manager(
  root,
  base,
  model,
  warm = () => {},
  store = database(root),
) {
  const external = !!process.env.DRAMA_URL;
  const state = {
    phase: "select",
    dir: path.resolve("models"),
    file: "",
    external,
    catalog,
    families,
    items: [],
    family: "fish_drama3",
    tuning: { ...defaults },
    auto: false,
    idle: 0,
    backend: "auto",
  };
  let child,
    job,
    changing = false,
    managed = false,
    signature = "",
    lastUsed = Date.now(),
    memory,
    probeTime = 0;
  const current = () => state.items.find((i) => i.file === state.file);
  function save() {
    const { file, dir, pending, tuning, items, auto, idle, backend } = state;
    store.config("model", {
      version: 4,
      knownFamilies: Object.keys(families),
      file,
      dir,
      pending,
      tuning,
      items,
      auto,
      idle,
      backend,
    });
  }
  function add(file, owned = false) {
    const meta = identify(fs.realpathSync(file));
    let item = state.items.find((i) => i.id === meta.id);
    if (!item) {
      item = { ...meta, owned, tuning: { ...defaults } };
      state.items.push(item);
    } else Object.assign(item, meta);
    warm(item);
    return item;
  }
  function select(item) {
    state.file = item?.file || "";
    state.family = item?.family || "fish_drama3";
    state.tuning = item?.tuning || { ...defaults };
    state.layers = null;
  }
  function fail(e) {
    state.phase = "error";
    state.error = e.message;
  }
  async function call(url, body, timeout = 4000) {
    const r = await fetch(base + url, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    const data = await r.json();
    if (!r.ok) throw Error(data.error?.message || "audio.cpp " + r.status);
    return data;
  }
  async function stop() {
    const p = child;
    child = null;
    signature = "";
    managed = false;
    if (p && p.exitCode == null)
      await new Promise((resolve) => {
        p.once("exit", resolve);
        p.kill();
      });
  }
  async function spawnEngine(args) {
    const bin = path.resolve(process.env.DRAMA_BIN || "runtime/audio/" + exe),
      cwd = path.dirname(bin);
    if (!fs.existsSync(bin)) throw Error("Missing audio.cpp: " + bin);
    const port = Number(new URL(base).port);
    await new Promise((resolve, reject) => {
      const s = net.createServer();
      s.once("error", () => reject(Error("Port " + port + " is in use")));
      s.listen(port, "127.0.0.1", () => s.close(resolve));
    });
    const log = fs.openSync(path.join(root, "audio.log"), "a");
    try {
      const p = (child = spawn(
        bin,
        ["--host", "127.0.0.1", "--port", String(port), ...args],
        {
          cwd,
          windowsHide: true,
          stdio: ["ignore", log, log],
          env: {
            ...process.env,
            LD_LIBRARY_PATH: cwd + ":" + (process.env.LD_LIBRARY_PATH || ""),
          },
        },
      ));
      const gone = () => {
        if (child === p) {
          child = null;
          fail(Error("audio.cpp stopped · " + path.join(root, "audio.log")));
        }
      };
      p.once("exit", gone);
      p.once("error", gone);
      for (let i = 0; i < 1200 && child === p; i++) {
        const h = await call("/health", null, 1200).catch(() => null);
        if (h) return h;
        await delay(250);
      }
      throw Error("audio.cpp startup failed · audio.log");
    } finally {
      fs.closeSync(log);
    }
  }
  const engineId = () => (external ? model : "guppy-" + current()?.id);
  async function unload() {
    if (child && current()) {
      if (managed)
        await call("/v1/models/unload", { id: engineId() }, 120000).catch(
          async () => stop(),
        );
      else await stop();
    }
    state.phase = current() ? "idle" : "select";
    state.error = "";
  }
  async function start(item) {
    if (!item) throw Error("Choose a model");
    const detected = identify(item.file);
    if (detected.family !== item.family || detected.variant !== item.variant)
      throw Error("Model changed");
    state.phase = "loading";
    state.error = "";
    const old = current();
    if (child && old) await unload();
    state.phase = "loading";
    select(item);
    save();
    const t = item.tuning,
      g = await detect();
    if (state.backend !== "auto") g.backend = state.backend;
    state.gpu = g;
    const tts = profileFor(item);
    const profile = tts.tuning ? launch(t, g, item.file) : null;
    state.layers = profile?.layers;
    const opts = {};
    if (tts.loraOption && item.lora) {
      opts[tts.loraOption] = item.lora;
      opts[tts.loraOption + "_scale"] = String(item.loraScale ?? 1);
    }
    profile?.args.forEach((v, i, a) => {
      if (a[i - 1] === "--session-option") {
        const [k, val] = v.split("=");
        opts[k] = val;
      }
    });
    const mode = tts.streaming && t.stream ? "streaming" : "offline";
    const common = ["--backend", g.backend, "--threads", String(t.threads)];
    const sig = JSON.stringify(common);
    if (!child || signature !== sig || !managed) {
      await stop();
      const h = await spawnEngine([
        ...common,
        "--ui",
        "--ui-management",
        "--models-root",
        state.dir,
        "--max-loaded-models",
        "1",
      ]).catch(() => null);
      managed = !!h?.ui_management;
      if (!managed) {
        await stop();
        await spawnEngine([
          ...common,
          "--model",
          item.file,
          "--model-id",
          engineId(),
          "--family",
          item.family,
          "--task",
          "tts",
          "--mode",
          mode,
          ...Object.entries(opts).flatMap(([k, v]) => [
            "--session-option",
            k + "=" + v,
          ]),
        ]);
      }
      signature = sig;
    }
    if (managed)
      await call(
        "/v1/models/load",
        {
          id: engineId(),
          family: item.family,
          task: "tts",
          path: item.file,
          mode,
          session_options: opts,
        },
        600000,
      );
    const entry = (await call("/v1/models?include_params=true")).data.find(
      (m) => m.id === engineId() && m.loaded,
    );
    if (!entry) throw Error("Model not ready");
    state.params = entry.params?.map((x) => x.name);
    item.lastUsed = Date.now();
    lastUsed = Date.now();
    state.phase = "ready";
    state.error = "";
    save();
  }
  function transition(fn, markFailure = true) {
    changing = true;
    return Promise.resolve()
      .then(fn)
      .catch((e) => {
        if (markFailure) fail(e);
        throw e;
      })
      .finally(() => (changing = false));
  }
  function load(item) {
    state.phase = "loading";
    state.error = "";
    state.target = item.id;
    transition(() => start(item))
      .catch(() => {})
      .finally(() => {
        delete state.target;
      });
  }
  async function init() {
    if (external) {
      state.phase = "external";
      return;
    }
    try {
      const saved = store.config("model") || {};
      if (Object.keys(saved).length) {
        state.dir = saved.dir || state.dir;
        state.items = saved.items || [];
        state.items.forEach(warm);
        state.pending = saved.pending;
        // Older versions persisted true even when the user never opted in.
        state.auto = saved.version >= 4 && saved.auto === true;
        state.idle = saved.idle || 0;
        state.backend = saved.backend || "auto";
      }
      if (saved.file) {
        const item =
          state.items.find((i) => i.file === saved.file) || add(saved.file);
        item.tuning = validate({ ...defaults, ...saved.tuning });
        select(item);
      }
      // Scan new families once without re-adding forgotten files.
      const known = new Set(
        saved.knownFamilies ??
          (saved.version
            ? [
                "fish_drama3",
                "fish_audio",
                "gigaedge_tts",
                ...(saved.version >= 3 ? ["qwen3_tts"] : []),
              ]
            : []),
      );
      for (const c of catalog) {
        if (known.has(c.family)) continue;
        const file = path.join(state.dir, c.name);
        if (fs.existsSync(file))
          try {
            add(file);
          } catch {}
      }
      save();
      if (state.pending) state.phase = "paused";
      else if (current() && state.auto) load(current());
      else if (current()) state.phase = "idle";
    } catch (e) {
      fail(e);
    }
  }
  async function status() {
    if (external)
      state.phase = await call("/v1/models")
        .then((r) =>
          r.data.some((m) => m.id === model && m.loaded !== false)
            ? "ready"
            : "external",
        )
        .catch(() => "external");
    return {
      ...state,
      active: current()?.id,
      managed,
      ready: state.phase === "ready",
      changing,
    };
  }
  async function resources() {
    if (!memory || Date.now() - probeTime > 2500) {
      probeTime = Date.now();
      memory = detect().then((g) => ({
        gpu: g,
        total: os.totalmem(),
        free: os.freemem(),
      }));
    }
    return memory;
  }
  async function action(b, busy, stageVoices) {
    if (external) throw Error("DRAMA_URL");
    if (b.action === "startup") {
      if (typeof b.auto !== "boolean") throw Error("Invalid settings");
      state.auto = b.auto;
      save();
      return {};
    }
    if (b.action === "browse") {
      try {
        return { path: await browse(b.folder) };
      } catch (e) {
        if (e.code === 1) return {};
        throw Error("Enter path manually");
      }
    }
    if (b.action === "pause") {
      job?.abort();
      return {};
    }
    if (changing || busy || job) throw Error("Busy");
    const item = state.items.find((i) => i.id === b.id);
    if (
      state.pending &&
      ["load", "use", "tune", "download"].includes(b.action) &&
      !(
        b.action === "download" &&
        state.pending === b.id &&
        state.dir === path.resolve(b.path)
      )
    )
      throw Error("Resume or cancel the pending download");
    if (b.action === "cancel") {
      state.pending = null;
      state.error = "";
      await transition(unload);
      save();
      return {};
    }
    if (b.action === "settings") {
      if (state.pending && state.dir !== b.dir) throw Error("Download pending");
      if (
        ![0, 5, 15, 30, 60].includes(b.idle) ||
        !["auto", "cpu", "cuda", "vulkan"].includes(b.backend) ||
        !path.isAbsolute(b.dir)
      )
        throw Error("Invalid settings");
      const restart = state.backend !== b.backend && state.phase === "ready";
      Object.assign(state, {
        auto: !!b.auto,
        idle: b.idle,
        backend: b.backend,
        dir: path.resolve(b.dir),
      });
      save();
      if (restart) load(current());
      return {};
    }
    if (b.action === "unload") {
      await transition(unload);
      return {};
    }
    if (b.action === "load" && item) {
      if (item === current() && state.phase === "ready") return {};
      load(item);
      return {};
    }
    if (b.action === "use" && b.path) {
      const added = add(path.resolve(b.path));
      save();
      load(added);
      return {};
    }
    if (b.action === "tune") {
      if (b.id && b.id !== current()?.id) throw Error("Model changed");
      const next = validate(b.tuning);
      if (!current()) throw Error("Choose a model");
      if (profile().loraOption && b.lora !== undefined) {
        const adapter = requiredAdapterPath(b.lora);
        if (!Number.isFinite(b.loraScale)) throw Error("Invalid LoRA scale");
        current().lora = adapter;
        current().loraScale = b.loraScale;
      }
      state.tuning = current().tuning = next;
      save();
      load(current());
      return {};
    }
    if (b.action === "folder" && item) {
      const folder = path.dirname(item.file);
      if (!fs.existsSync(folder)) throw Error("Missing folder");
      const cmd = win
        ? "explorer.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";
      await run(cmd, [folder], { windowsHide: true, timeout: 6000 }).catch(
        (e) => {
          if (!win || e.code !== 1) throw e;
        },
      );
      return {};
    }
    if ((b.action === "forget" || b.action === "delete") && item) {
      if (state.pending) throw Error("Resume or cancel the pending download");
      const erase = b.action === "delete";
      const checkFile = () => {
        if (
          b.confirm !== item.name ||
          (!item.owned && b.confirmPath !== item.file) ||
          path.basename(item.file) !== item.name ||
          !fs.lstatSync(item.file).isFile() ||
          fs.realpathSync(item.file) !== item.file
        )
          throw Error("Protected file");
        const meta = identify(item.file);
        if (
          meta.size !== item.size ||
          meta.family !== item.family ||
          meta.variant !== item.variant ||
          meta.id !== item.id
        )
          throw Error("Model changed");
      };
      if (erase) checkFile();
      return transition(async () => {
        const active = current() === item;
        if (active) await unload();
        if (erase) checkFile();
        const staged = stageVoices?.(item, b.voiceIds);
        const previous = state.items;
        try {
          state.items = previous.filter((i) => i !== item);
          if (active) {
            select(null);
            state.phase = "select";
            state.params = [];
          }
          save();
          if (erase) fs.unlinkSync(item.file);
        } catch (e) {
          state.items = previous;
          if (active) {
            select(item);
            state.phase = "idle";
          }
          staged?.rollback();
          save();
          throw e;
        }
        return { removedVoices: staged?.commit() || [], removedModel: item.id };
      }, false);
    }
    if (b.action === "verify" && item && item.catalogId) {
      const c = catalog.find((c) => c.id === item.catalogId);
      if (!c || !fs.existsSync(item.file)) throw Error("Missing file");
      changing = true;
      try {
        for (const part of [c, ...(c.assets || [])]) {
          const hash = createHash("sha256");
          const file =
            part === c
              ? item.file
              : path.join(path.dirname(item.file), part.name);
          for await (const chunk of fs.createReadStream(file))
            hash.update(chunk);
          if (hash.digest("hex") !== part.sha)
            throw Error("SHA-256 mismatch: " + file);
        }
        return { verified: true };
      } finally {
        changing = false;
      }
    }
    if (b.action !== "download") throw Error("Choose a model");
    const c = catalog.find((i) => i.id === b.id);
    if (!c || !path.isAbsolute(b.path)) throw Error("Choose folder");
    const dir = path.resolve(b.path);
    fs.mkdirSync(dir, { recursive: true });
    const owned = !fs.existsSync(path.join(dir, c.name));
    Object.assign(state, {
      dir,
      pending: c.id,
      bytes: 0,
      rate: 0,
      phase: "download",
      error: "",
    });
    save();
    job = new AbortController();
    download(c, dir, state, job.signal)
      .then((file) => {
        const added = add(file, owned);
        state.pending = null;
        save();
        load(added);
      })
      .catch((e) => {
        if (job.signal.aborted) state.phase = "paused";
        else fail(e);
      })
      .finally(() => (job = null));
    return {};
  }
  function tick(busy) {
    if (busy) lastUsed = Date.now();
    if (
      !external &&
      !busy &&
      !changing &&
      !job &&
      state.phase === "ready" &&
      state.idle &&
      Date.now() - lastUsed > state.idle * 60000
    )
      transition(unload).catch(() => {});
  }
  const profile = () => profileFor(current() || { family: state.family });
  process.on("exit", () => child?.kill());
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(sig, () => process.exit());
  return {
    init,
    status,
    resources,
    action,
    tick,
    engineId,
    profile,
    active: () => current()?.id,
    variant: () => current()?.variant,
    quant: () => current()?.quant,
    family: () => state.family,
    streaming: () => !external && !!profile().streaming && state.tuning.stream,
    canRender: () => !changing && !job && (external || state.phase === "ready"),
  };
}
