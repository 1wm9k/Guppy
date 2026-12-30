import fs from "node:fs";
import path from "node:path";
import { catalog } from "./download.mjs";

const bundled = [...catalog];
const source = (c) =>
  c.url.split("/resolve/")[0].slice("https://huggingface.co/".length);
const repos = [...new Set(bundled.map(source))];
const repo = "https://raw.githubusercontent.com/1wm9k/Guppy/main/";
const languages = {
  fish_drama3: [
    "zh",
    "en",
    "ja",
    "ko",
    "es",
    "pt",
    "ar",
    "ru",
    "fr",
    "de",
    "sv",
    "it",
    "tr",
    "no",
    "nl",
    "cy",
    "eu",
    "ca",
    "da",
    "gl",
    "ta",
    "hu",
    "fi",
    "pl",
    "et",
    "hi",
    "la",
    "ur",
    "th",
    "vi",
    "jw",
    "bn",
    "yo",
    "sl",
    "cs",
    "sw",
    "nn",
    "he",
    "ms",
    "uk",
    "id",
    "kk",
    "bg",
    "lv",
    "my",
    "tl",
    "sk",
    "ne",
    "fa",
    "af",
    "el",
    "bo",
    "hr",
    "ro",
    "sn",
    "mi",
    "yi",
    "am",
    "be",
    "km",
    "is",
    "az",
    "sd",
    "br",
    "sq",
    "ps",
    "mn",
    "ht",
    "ml",
    "sr",
    "sa",
    "te",
    "ka",
    "bs",
    "pa",
    "lt",
    "kn",
    "si",
    "hy",
    "mr",
    "as",
    "gu",
    "fo",
  ],
  fish_audio: [
    "zh",
    "en",
    "ja",
    "ko",
    "es",
    "pt",
    "ar",
    "ru",
    "fr",
    "de",
    "sv",
    "it",
    "tr",
    "no",
    "nl",
    "cy",
    "eu",
    "ca",
    "da",
    "gl",
    "ta",
    "hu",
    "fi",
    "pl",
    "et",
    "hi",
    "la",
    "ur",
    "th",
    "vi",
    "jw",
    "bn",
    "yo",
    "sl",
    "cs",
    "sw",
    "nn",
    "he",
    "ms",
    "uk",
    "id",
    "kk",
    "bg",
    "lv",
    "my",
    "tl",
    "sk",
    "ne",
    "fa",
    "af",
    "el",
    "bo",
    "hr",
    "ro",
    "sn",
    "mi",
    "yi",
    "am",
    "be",
    "km",
    "is",
    "az",
    "sd",
    "br",
    "sq",
    "ps",
    "mn",
    "ht",
    "ml",
    "sr",
    "sa",
    "te",
    "ka",
    "bs",
    "pa",
    "lt",
    "kn",
    "si",
    "hy",
    "mr",
    "as",
    "gu",
    "fo",
  ],
  qwen3_tts: ["zh", "en", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"],
  gigaedge_tts: ["ru"],
};

async function readJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!response.ok) throw Error("HTTP " + response.status);
  const bytes = await response.text();
  if (bytes.length > 2000000) throw Error("Catalog too large");
  return JSON.parse(bytes);
}

// Only extend existing adapters and trusted HF repositories. Never replace
// pinned filenames or hashes, including files with a pending download.
function additions(rows) {
  if (!Array.isArray(rows) || rows.length > 512) throw Error("Invalid catalog");
  const extra = [];
  for (const { id, family, variant, name, quant, size, sha, url } of rows) {
    if (catalog.some((c) => c.id === id || c.name === name)) continue;
    if (
      ![id, family, name, quant, sha, url].every(
        (x) => typeof x === "string",
      ) ||
      !/^[a-zA-Z0-9_.-]{1,120}$/.test(id) ||
      !/^[a-zA-Z0-9_-]{1,24}$/.test(quant) ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.gguf$/.test(name) ||
      !/^[a-f0-9]{64}$/.test(sha) ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      !bundled.some(
        (c) =>
          c.family === family &&
          c.variant === variant &&
          source(c) === source({ url }),
      ) ||
      !url.startsWith(
        "https://huggingface.co/" + source({ url }) + "/resolve/",
      ) ||
      !/^[a-f0-9]{40}\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_.-]+$/.test(
        url.split("/resolve/").at(-1),
      ) ||
      url.split("/resolve/").length !== 2 ||
      !url.endsWith("/" + name) ||
      extra.some((c) => c.id === id || c.name === name)
    )
      continue;
    extra.push({ id, family, variant, name, quant, size, sha, url });
  }
  return extra;
}

export function catalogService(root) {
  const file = path.join(root, "catalog-cache.json");
  let stats = {},
    checked = 0,
    pending;
  try {
    const cache = JSON.parse(fs.readFileSync(file, "utf8"));
    catalog.push(...additions(cache.extra));
    stats = cache.stats || {};
    checked = cache.checked || 0;
  } catch {}
  const snapshot = () => ({ languages, stats, checked, catalog });
  async function refresh() {
    const responses = await Promise.allSettled([
      readJson(repo + "app/catalog.json").catch((error) => {
        if (error.message !== "HTTP 404") throw error;
        return readJson(repo + "catalog.json");
      }),
      ...repos.map((repo) =>
        readJson(
          "https://huggingface.co/api/models/" +
            repo +
            "?expand=likes&expand=downloads&expand=lastModified",
        ),
      ),
    ]);
    const updated = responses[0].status === "fulfilled";
    if (updated) catalog.push(...additions(responses[0].value));
    let live = 0;
    for (const [i, repo] of repos.entries()) {
      const d = responses[i + 1].value;
      if (!Number.isFinite(d?.downloads) || !Number.isFinite(d.likes)) continue;
      stats[repo] = {
        downloads: d.downloads,
        likes: d.likes,
        modified: d.lastModified,
        time: Date.now(),
      };
      live++;
    }
    if (updated) checked = Date.now();
    const cache = { stats, checked, extra: catalog.slice(bundled.length) };
    fs.writeFileSync(file + ".tmp", JSON.stringify(cache));
    fs.renameSync(file + ".tmp", file);
    return { ...snapshot(), updated, live };
  }
  return {
    snapshot,
    refresh: () => (pending ??= refresh().finally(() => (pending = null))),
  };
}
