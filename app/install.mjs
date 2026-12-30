import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import manifest from "./dependencies.json" with { type: "json" };
const run = promisify(execFile),
  join = path.join,
  win = process.platform === "win32";
const cfg = manifest[process.platform],
  exe = win ? ".exe" : "";
const size = (p) => (fs.existsSync(p) ? fs.statSync(p).size : 0);
export async function receive(item, p, signal, progress) {
  let offset = size(p);
  if (offset > item.size) {
    fs.unlinkSync(p);
    offset = 0;
  }
  progress(offset);
  if (offset < item.size) {
    const response = await fetch(item.url, {
      signal,
      headers: offset ? { Range: "bytes=" + offset + "-" } : {},
    });
    if (response.status === 200) offset = 0;
    else if (
      response.status !== 206 ||
      response.headers.get("content-range") !==
        "bytes " + offset + "-" + (item.size - 1) + "/" + item.size
    )
      throw Error("HTTP " + response.status + " / Range");
    const f = await fs.promises.open(p, offset ? "a" : "w");
    try {
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        if (offset + chunk.length > item.size) throw Error("Unexpected size");
        await f.writeFile(chunk);
        offset += chunk.length;
        progress(offset);
      }
    } finally {
      await f.close();
    }
  }
  if (size(p) !== item.size) throw Error("Incomplete download");
  const hash = createHash("sha256");
  for await (const b of fs.createReadStream(p, { signal })) hash.update(b);
  if (hash.digest("hex") !== item.sha256) {
    fs.unlinkSync(p);
    throw Error("SHA-256 mismatch. Retry.");
  }
}
export function checkSpace(available, required) {
  if (available < required)
    throw Error("Not enough disk space / Недостаточно места");
}
export async function unpack(file, dir, signal) {
  const opts = { signal, windowsHide: true, maxBuffer: 16000000 };
  const { stdout } = await run("tar", ["-tf", file], opts);
  for (const name of stdout.split(/\r?\n/)) {
    if (/^[\\/]|:|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(name))
      throw Error("Unsafe archive path");
  }
  await run("tar", ["-xf", file, "-C", dir], opts);
}
export function installer(root, models) {
  const config = join(root, "runtime.json");
  const state = {
    dir: path.resolve("runtime"),
    backend: cfg.backend,
    ready: false,
    busy: false,
    items: [],
    error: "",
  };
  try {
    state.dir = JSON.parse(fs.readFileSync(config)).dir || state.dir;
  } catch {}
  const groups = [
    ["ffmpeg"],
    Object.keys(cfg.components).filter((k) => k !== "ffmpeg"),
  ];
  const legacy = path.resolve("runtime");
  function group(dir, keys) {
    const stamp = keys
      .map((k) => cfg.components[k].sha256.slice(0, 12))
      .join("-");
    const target = join(dir, keys[0] + "-" + stamp);
    const valid = keys.every((k) =>
      cfg.components[k].files.every(
        (file) =>
          size(join(target, file)) ||
          (fs.existsSync(join(target, file)) &&
            fs.statSync(join(target, file)).isDirectory()),
      ),
    );
    const old = keys.every((k) =>
      cfg.components[k].files.every((file) =>
        fs.existsSync(
          join(legacy, k === "ffmpeg" ? path.basename(file) : "audio/" + file),
        ),
      ),
    );
    return { keys, target, valid, old };
  }
  function activate() {
    const [ff, a] = groups.map((keys) => group(state.dir, keys));
    if (!(ff.valid || ff.old) || !(a.valid || a.old)) return;
    process.env.DRAMA_BIN ||= join(
      a.valid ? a.target : join(legacy, "audio"),
      "audiocpp_server" + exe,
    );
    state.ffmpeg = join(
      ff.valid ? join(ff.target, "package") : legacy,
      "ffmpeg" + exe,
    );
    state.ready = true;
  }
  if (process.env.DRAMA_URL || process.env.DRAMA_BIN) {
    state.ready = true;
    const local = join(legacy, "ffmpeg" + exe);
    if (fs.existsSync(local)) state.ffmpeg = local;
  } else activate();
  let controller;
  function plan(dir) {
    const missing = groups
      .map((keys) => group(dir, keys))
      .filter((g) => !g.valid && !g.old);
    state.items = missing.flatMap((g) =>
      g.keys.map((key) => ({
        key,
        size: cfg.components[key].size,
        done: Math.min(
          size(join(dir, cfg.components[key].sha256 + ".part")),
          cfg.components[key].size,
        ),
      })),
    );
    state.required = state.items.reduce(
      (s, i) => s + i.size * 5 - i.done,
      64000000,
    );
    return missing;
  }
  plan(state.dir);
  async function install(dir, missing, signal) {
    fs.mkdirSync(dir, { recursive: true });
    const stat = fs.statfsSync(dir);
    checkSpace(stat.bavail * stat.bsize, state.required);
    const part = (k) => join(dir, cfg.components[k].sha256 + ".part");
    const jobs = state.items.map(async (item) => {
      try {
        await receive(
          cfg.components[item.key],
          part(item.key),
          signal,
          (n) => (item.done = n),
        );
        item.verified = true;
      } catch (e) {
        if (!signal.aborted) controller.abort(e);
        throw e;
      }
    });
    await Promise.allSettled(jobs);
    signal.throwIfAborted();
    for (const g of missing) {
      const tmp = fs.mkdtempSync(join(dir, ".guppy-"));
      try {
        for (const key of g.keys) {
          await unpack(part(key), tmp, signal);
          for (const name of cfg.components[key].files)
            fs.statSync(join(tmp, name));
        }
        const audio = g.keys[0] === "audio";
        const bin = join(
          tmp,
          (audio ? "audiocpp_server" : "package/ffmpeg") + exe,
        );
        if (!win) fs.chmodSync(bin, 0o755);
        await run(bin, [audio ? "--help" : "-version"], {
          cwd: tmp,
          windowsHide: true,
          timeout: 90000,
          signal,
          env: { ...process.env, LD_LIBRARY_PATH: tmp },
        });
        if (fs.existsSync(g.target))
          fs.renameSync(g.target, g.target + ".old-" + Date.now());
        fs.renameSync(tmp, g.target);
        for (const key of g.keys) fs.unlinkSync(part(key));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    fs.writeFileSync(config + ".tmp", JSON.stringify({ dir }));
    fs.renameSync(config + ".tmp", config);
    activate();
    if (!state.ready) throw Error("Incomplete installation");
    await models.init();
  }
  return {
    state,
    action(b) {
      if (state.ready) return state;
      if (b.action === "cancel")
        controller?.abort(Error("Cancelled / Отменено"));
      else if (!state.busy) {
        if (
          typeof b.dir !== "string" ||
          !path.isAbsolute(b.dir) ||
          b.backend !== cfg.backend
        )
          throw Error("Check path and backend");
        state.dir = path.resolve(b.dir);
        const missing = plan(state.dir);
        if (b.action === "install") {
          controller = new AbortController();
          state.busy = true;
          state.error = "";
          install(state.dir, missing, controller.signal)
            .catch((e) => (state.error = e.message))
            .finally(() => (state.busy = false));
        }
      }
      return state;
    },
  };
}
