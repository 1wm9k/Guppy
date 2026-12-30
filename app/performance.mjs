import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
export const defaults = {
  layers: -1,
  threads: Math.min(8, os.availableParallelism()),
  cache: true,
  reference: false,
  fast: false,
  overlap: false,
  stream: false,
};
export function validate(p) {
  const result = {};
  for (const [k, v] of Object.entries(defaults)) {
    if (typeof p[k] !== typeof v) throw Error(k);
    result[k] = p[k];
  }
  if (
    !Number.isInteger(p.layers) ||
    p.layers < -1 ||
    p.layers > 40 ||
    !Number.isInteger(p.threads) ||
    p.threads < 1 ||
    p.threads > 128
  )
    throw Error("Invalid CPU settings");
  return result;
}
export async function detect() {
  const info = {
    backend:
      process.env.DRAMA_BACKEND ||
      (process.platform === "win32" ? "cuda" : "vulkan"),
    cpu: os.cpus()[0]?.model,
  };
  if (info.backend === "cuda")
    try {
      const { stdout } = await promisify(execFile)(
        "nvidia-smi",
        [
          "--query-gpu=name,memory.total,memory.free",
          "--format=csv,noheader,nounits",
        ],
        { windowsHide: true, timeout: 4000 },
      );
      const [name, total, free] = stdout.trim().split("\n")[0].split(", ");
      if (+free > 0) Object.assign(info, { name, total: +total, free: +free });
    } catch {}
  return info;
}
export function launch(p, g, file) {
  const size = fs.statSync(file).size / 1048576;
  const bank = (size - 6200) / 40;
  const auto =
    g.free && bank > 100
      ? Math.max(0, Math.min(40, 40 - Math.floor((g.free - 7300) / bank)))
      : 29;
  const layers = p.layers < 0 ? auto : p.layers;
  const flags = [
    "moe_cpu_expert_layers=" + layers,
    "fish_drama3.context_length=2048",
  ];
  if (!p.stream) {
    flags.push("fish_drama3.codec_window_frames=32");
    if (p.cache) flags.push("fish_drama3.reuse_prefill=true");
    if (p.reference) flags.push("fish_drama3.reuse_reference_prefill=true");
    if (p.overlap) flags.push("fish_drama3.codec_overlap=true");
  }
  if (p.fast && g.backend === "cuda")
    flags.push("fish_drama3.perf_mode=cuda_perf");
  return {
    layers,
    args: [
      "--backend",
      g.backend,
      "--mode",
      p.stream ? "streaming" : "offline",
      "--threads",
      String(p.threads),
      "--idle-unload-ms",
      "0",
      ...flags.flatMap((x) => ["--session-option", x]),
    ],
  };
}
export function pcmWave(pcm, rate) {
  if (
    !pcm.length ||
    pcm.length % 2 ||
    !Number.isInteger(rate) ||
    rate < 8000 ||
    rate > 192000
  )
    throw Error("Invalid PCM");
  const h = Buffer.alloc(44);
  h.write("RIFF");
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
