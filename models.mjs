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
function check(file) {
  if (!file.toLowerCase().endsWith(".gguf") || !fs.statSync(file).isFile())
    throw Error("Expected .gguf");
  const buf = Buffer.alloc(4096),
    fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buf);
  } finally {
    fs.closeSync(fd);
  }
  if (
    buf.toString("ascii", 0, 4) !== "GGUF" ||
    !buf.includes("audiocpp") ||
    !buf.includes("fish_drama3")
  )
    throw Error("Expected Drama 3 GGUF for audio.cpp");
  const known = catalog.find((i) => i.name === path.basename(file));
  if (known && known.size !== fs.statSync(file).size)
    throw Error("Incomplete GGUF");
}
export function manager(root, base, model) {
  const config = path.join(root, "model.json");
  const external = !!process.env.DRAMA_URL;
  const state = {
    phase: "select",
    dir: path.resolve("models"),
    file: "",
    external,
    catalog,
    tuning: { ...defaults },
  };
  let child,
    job,
    changing = false;
  function save() {
    fs.writeFileSync(
      config + ".tmp",
      JSON.stringify({
        file: state.file,
        dir: state.dir,
        pending: state.pending,
        tuning: state.tuning,
      }),
    );
    fs.renameSync(config + ".tmp", config);
  }
  function fail(e) {
    state.phase = "error";
    state.error = e.message;
  }
  async function probe() {
    const r = await fetch(base + "/v1/models", {
      signal: AbortSignal.timeout(2500),
    });
    return (await r.json()).data.some(
      (m) => m.id === model && m.loaded !== false,
    );
  }
  async function start(file) {
    file = path.resolve(file);
    check(file);
    const bin = path.resolve(process.env.DRAMA_BIN || "runtime/audio/" + exe);
    if (!fs.existsSync(bin)) throw Error("Missing audio.cpp: " + bin);
    state.phase = "loading";
    state.error = "";
    if (child) {
      const old = child;
      child = null;
      await new Promise((resolve) => {
        old.once("exit", resolve);
        old.kill();
      });
    }
    await new Promise((resolve, reject) => {
      const socket = net.createServer();
      socket.once("error", () => reject(Error("Port 8893 is in use")));
      socket.listen(8893, "127.0.0.1", () => socket.close(resolve));
    });
    state.gpu = await detect();
    const profile = launch(state.tuning, state.gpu, file);
    state.layers = profile.layers;
    state.file = file;
    state.pending = null;
    state.error = "";
    state.phase = "loading";
    save();
    const log = fs.openSync(path.join(root, "audio.log"), "w");
    const cwd = path.dirname(bin);
    try {
      const p = spawn(
        bin,
        [
          "--host",
          "127.0.0.1",
          "--port",
          "8893",
          "--model",
          file,
          "--model-id",
          model,
          "--task",
          "tts",
          "--family",
          "fish_drama3",
          ...profile.args,
        ],
        {
          cwd,
          windowsHide: true,
          stdio: ["ignore", log, log],
          env: {
            ...process.env,
            LD_LIBRARY_PATH: cwd + ":" + (process.env.LD_LIBRARY_PATH || ""),
          },
        },
      );
      child = p;
      function stopped(e) {
        if (child === p) {
          child = null;
          fail(e);
        }
      }
      p.once("error", stopped);
      p.once("exit", (code) =>
        stopped(
          Error("audio.cpp (" + code + ") — " + path.join(root, "audio.log")),
        ),
      );
    } finally {
      fs.closeSync(log);
    }
  }
  async function init() {
    if (external) {
      state.phase = "external";
      return;
    }
    try {
      if (fs.existsSync(config)) {
        const saved = JSON.parse(fs.readFileSync(config));
        if (saved.tuning)
          state.tuning = validate({ ...defaults, ...saved.tuning });
        state.file = saved.file;
        state.dir = saved.dir;
        state.pending = saved.pending;
      }
      if (state.pending) {
        state.phase = "paused";
        return;
      }
      if (state.file) await start(state.file);
    } catch (e) {
      fail(e);
    }
  }
  async function status() {
    const p = child;
    if (external || (p && !changing)) {
      const ok = await probe().catch(() => false);
      if (external || p === child)
        state.phase = ok ? "ready" : external ? "external" : "loading";
    }
    return { ...state, ready: state.phase === "ready" };
  }
  async function action(b, busy) {
    if (external) throw Error("DRAMA_URL");
    if (b.action === "browse") {
      try {
        return { path: await browse(b.folder) };
      } catch (e) {
        if (e.code === 1) return {};
        throw Error("Enter path manually / Укажите путь вручную");
      }
    }
    if (b.action === "pause") {
      job?.abort();
      return {};
    }
    if (changing || busy || job) throw Error("Busy");
    changing = true;
    try {
      if (b.action === "tune") {
        const next = validate(b.tuning);
        if (state.pending) throw Error("Download pending");
        state.tuning = next;
        if (state.file)
          try {
            await start(state.file);
          } catch (e) {
            fail(e);
            throw e;
          }
        else save();
        return {};
      }
      if (b.action === "use" && b.path) return (await start(b.path)) || {};
      if (b.action !== "download") throw Error("Choose a model");
      const item = catalog.find((i) => i.id === b.id);
      if (!item || !b.path || !path.isAbsolute(b.path))
        throw Error("Choose folder");
      const dir = path.resolve(b.path);
      fs.mkdirSync(dir, { recursive: true });
      Object.assign(state, {
        dir,
        pending: item.id,
        bytes: 0,
        rate: 0,
        phase: "download",
        error: "",
      });
      save();
      job = new AbortController();
      download(item, dir, state, job.signal)
        .then((file) => start(file))
        .catch((e) => {
          if (job.signal.aborted) state.phase = "paused";
          else fail(e);
        })
        .finally(() => {
          job = null;
        });
      return {};
    } finally {
      changing = false;
    }
  }
  process.on("exit", () => child?.kill());
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(sig, () => process.exit());
  return {
    init,
    status,
    action,
    streaming: () => !external && state.tuning.stream,
    canRender: () => !changing && !job && (external || state.phase === "ready"),
  };
}
