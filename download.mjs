import fs from "node:fs";
import { open, statfs, link, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

export const catalog = [
  [
    "Q2_K",
    17053647360,
    "5cb86588eff6404f4482830cfd3d69713f27115c02530a29f772535262fb7826",
  ],
  [
    "Q3_K_S",
    20325204480,
    "c3f86b7e831e05769f21561950d6604d48edda684aa123b7ca763314fc5a6223",
  ],
  [
    "Q4_K_S",
    24603394560,
    "4ffc1028e0133497a551c5661a6b709639c4ac0da38b8d421ee51f52ab4b0574",
  ],
].map(([id, size, sha]) => {
  const name = "drama-3-backbone-8bit-experts-" + id + ".gguf";
  return {
    id,
    size,
    sha,
    name,
    url:
      "https://huggingface.co/Jmica/Drama-3-GGUF/resolve/060acc8e5d9e5d16baf647c775dfe1a1438f5f35/" +
      name,
  };
});
export async function download(item, dir, state, signal) {
  const dest = dir + "/" + item.name,
    part = dest + ".partial";
  const exists = fs.existsSync(dest);
  const file = exists ? dest : part;
  if (fs.existsSync(file) && !fs.lstatSync(file).isFile())
    throw Error("Expected regular file");
  let pos = fs.existsSync(file) ? fs.statSync(file).size : 0;
  if (pos > item.size || (exists && pos !== item.size))
    throw Error("Unexpected size: " + file);
  const disk = await statfs(dir);
  if (disk.bavail * disk.bsize < item.size - pos)
    throw Error("Insufficient disk space");
  const start = Date.now(),
    offset = pos;
  state.bytes = pos;
  if (!exists) {
    const handle = await open(part, "a");
    try {
      let failures = 0;
      while (pos < item.size) {
        signal.throwIfAborted();
        const end = Math.min(pos + 32 * 1024 * 1024, item.size) - 1;
        const ctrl = new AbortController();
        try {
          const r = await fetch(item.url, {
            headers: { Range: "bytes=" + pos + "-" + end },
            signal: AbortSignal.any([
              signal,
              ctrl.signal,
              AbortSignal.timeout(180000),
            ]),
          });
          if (
            r.status !== 206 ||
            r.headers.get("content-range") !==
              "bytes " + pos + "-" + end + "/" + item.size
          )
            throw Error("HTTP " + r.status + " (range)");
          for await (const buf of r.body) {
            if (pos + buf.length > end + 1) throw Error("Invalid response");
            let n = 0;
            while (n < buf.length) {
              const { bytesWritten } = await handle.write(
                buf,
                n,
                buf.length - n,
              );
              if (!bytesWritten) throw Error("Write failed");
              n += bytesWritten;
              pos += bytesWritten;
            }
            state.bytes = pos;
            state.rate = ((pos - offset) * 1000) / (Date.now() - start + 1);
          }
          if (pos !== end + 1) throw Error("Incomplete response");
          failures = 0;
        } catch (e) {
          ctrl.abort();
          if (++failures > 4 || e.code === "ENOSPC") throw e;
          await delay(1000 * failures, null, { signal });
        }
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  state.phase = "verify";
  const hash = createHash("sha256");
  for await (const buf of fs.createReadStream(file, { signal }))
    hash.update(buf);
  if (hash.digest("hex") !== item.sha) {
    if (!exists) await unlink(part);
    throw Error("SHA-256 mismatch: " + file);
  }
  if (!exists) {
    // Publish without replacing a pre-existing model.
    try {
      await link(part, dest);
      await unlink(part);
    } catch (e) {
      if (
        !["EPERM", "ENOTSUP", "EOPNOTSUPP"].includes(e.code) ||
        fs.existsSync(dest)
      )
        throw e;
      await fs.promises.rename(part, dest);
    }
  }
  return dest;
}
