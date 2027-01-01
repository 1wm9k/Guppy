// Extract config.json from a bounded prefix of an audio.cpp GGUF. The embedded
// data array may be many MB, but we need only the declared config byte range.
// Never match variant names in arbitrary README, tokenizer, or tensor bytes.
export function embeddedConfig(b) {
  let pos = 24;
  const widths = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
  function take(n) {
    if (!Number.isSafeInteger(n) || n < 0 || pos + n > b.length)
      throw Error("Truncated GGUF metadata");
    const start = pos;
    pos += n;
    return b.subarray(start, pos);
  }
  const u32 = () => take(4).readUInt32LE(0);
  const u64 = () => {
    const n = take(8).readBigUInt64LE(0);
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw Error("Oversized GGUF metadata");
    return Number(n);
  };
  const string = () => take(u64()).toString("utf8");
  try {
    if (b.toString("ascii", 0, 4) !== "GGUF" || ![2, 3].includes(b.readUInt32LE(4))) return;
    let names, offsets;
    const seen = new Set();
    const embeddedKeys = new Set([
      "audiocpp.embedded_files.names",
      "audiocpp.embedded_files.offsets",
      "audiocpp.embedded_files.data",
    ]);
    const count = b.readBigUInt64LE(16);
    for (let i = 0; i < 512 && BigInt(i) < count; i++) {
      const field = string(), kind = u32();
      if (embeddedKeys.has(field)) {
        if (seen.has(field)) return;
        seen.add(field);
      }
      if (kind === 8) { string(); continue; }
      if (kind !== 9) {
        if (!widths[kind]) return;
        take(widths[kind]);
        continue;
      }
      const type = u32(), n = u64();
      if (field === "audiocpp.embedded_files.data" && type === 0) {
        if (!names || !offsets || offsets.length !== names.length + 1 ||
            new Set(names).size !== names.length ||
            offsets[0] !== 0 || offsets.at(-1) !== n ||
            offsets.some((x, j) => j > 0 && x < offsets[j - 1]))
          return;
        const j = names.indexOf("config.json");
        if (j < 0 || offsets[j + 1] + pos > b.length) return;
        return JSON.parse(b.toString("utf8", pos + offsets[j], pos + offsets[j + 1]));
      }
      if (type === 8) {
        if (n > 4096) return;
        const values = Array.from({length:n}, string);
        if (field === "audiocpp.embedded_files.names") names = values;
      } else if (field === "audiocpp.embedded_files.offsets" && type === 10) {
        if (n > 4097) return;
        offsets = Array.from({length:n}, u64);
      } else {
        if (!widths[type]) return;
        take(widths[type] * n);
      }
    }
  } catch {
    // Invalid metadata, or config outside the configured read limit.
    return;
  }
}
