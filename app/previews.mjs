import { profileFor } from "./model-profiles.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import hashes from "./previews.json" with { type: "json" };

const upstream = "https://raw.githubusercontent.com/1wm9k/Guppy/main/previews/";
const keys = Object.keys(hashes);
const valid = (bytes, key) =>
  createHash("sha256").update(bytes).digest("hex") === hashes[key];

export function previewCache(root) {
  const pending = new Map();
  async function resolve(key) {
    const target = path.join(root, "previews", key);
    const cached = await fs.readFile(target).catch(() => null);
    if (cached && valid(cached, key)) return target;
    let bytes = await fs.readFile(path.join("previews", key)).catch(() => null);
    if (!bytes || !valid(bytes, key)) {
      const r = await fetch(upstream + key, {
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok) throw Error("Preview unavailable");
      const chunks = [];
      let size = 0;
      for await (const part of r.body) {
        size += part.length;
        if (size > 512 * 1024) throw Error("Invalid preview size");
        chunks.push(part);
      }
      bytes = Buffer.concat(chunks);
      if (!valid(bytes, key)) throw Error("Invalid preview checksum");
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    const tmp = target + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(tmp, bytes, { flag: "wx" });
      await fs.rename(tmp, target);
    } finally {
      await fs.rm(tmp, { force: true });
    }
    return target;
  }
  function get(key) {
    if (!Object.hasOwn(hashes, key)) return Promise.resolve(null);
    if (!pending.has(key))
      pending.set(
        key,
        resolve(key).finally(() => pending.delete(key)),
      );
    return pending.get(key);
  }
  async function warm(item) {
    if (!profileFor(item).speakers)
      return;
    const files = keys.filter((k) => k.startsWith(item.family + "/"));
    for (let i = 0; i < files.length; i += 3)
      await Promise.allSettled(files.slice(i, i + 3).map(get));
  }
  return { get, warm };
}
