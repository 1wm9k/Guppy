import fs from "node:fs";
import path from "node:path";

// Used both for the SQLite upgrade and for browser profiles first opened later.
const fields = [
  ["builtin", "gigaedge_tts", "speaker"],
  ["qSpeaker", "qwen3_tts:1.7B-CustomVoice", "speaker"],
  ["qStyle", "qwen3_tts:1.7B-CustomVoice", "instruction"],
  ["qDesign", "qwen3_tts:1.7B-VoiceDesign", "instruction"],
];

export function upgradeLine(line) {
  for (const [old, profile, key] of fields) {
    if (!Object.hasOwn(line, old)) continue;
    const assignments = (line.assignments ??= {});
    const target = (assignments[profile] ??= {});
    // Empty strings can represent a deliberate edit.
    target[key] ??= line[old];
    delete line[old];
  }
  return line;
}

export function upgradeWorkspace(p) {
  if (p.sampling != null) {
    (p.modelSampling ??= {}).fish_drama3 ??= p.sampling;
    delete p.sampling;
  }
  return p;
}

export function upgradeStudio(prefs) {
  if (Array.isArray(prefs?.presets)) {
    const models = (prefs.modelPresets ??= {});
    const existing = models.fish_drama3 ?? [];
    const seen = new Set(existing.map((p) => JSON.stringify(p)));
    models.fish_drama3 = [
      ...existing,
      ...prefs.presets.filter((p) => !seen.has(JSON.stringify(p))),
    ];
    delete prefs.presets;
  }
  return prefs;
}

export function importHistory(project, sql) {
  const update = sql(
    "UPDATE media SET value=json_set(value,'$.context',json(?)) WHERE kind='takes' AND id=? AND json_extract(value,'$.context') IS NULL",
  );
  function connect(ids, position) {
    if (!Array.isArray(ids)) return;
    ids.forEach((id, index) => {
      if (typeof id === "string")
        update.run(
          JSON.stringify({ name: project.name, position, number: index + 1 }),
          id,
        );
    });
  }
  project.lines.forEach((line, i) => connect(line.recordings, i + 1));
  connect(project.resultList);
  connect(project.previewList);
}

export function upgradeV2({ sql, root, getProject, list }) {
  const settings = sql("SELECT value FROM settings WHERE key='studio'").get();
  if (settings) {
    const prefs = JSON.parse(settings.value);
    if (prefs?.presets)
      sql("UPDATE settings SET value=?,rev=rev+1 WHERE key='studio'").run(
        JSON.stringify(upgradeStudio(prefs)),
      );
  }
  const write = sql("UPDATE lines SET value=? WHERE workspace=? AND id=?");
  for (const { id } of sql("SELECT id FROM workspaces ORDER BY rowid").all()) {
    const p = getProject(id);
    const { lines, ...meta } = p;
    if (meta.sampling != null)
      sql("UPDATE workspaces SET value=? WHERE id=?").run(
        JSON.stringify(upgradeWorkspace(meta)),
        id,
      );
    for (const line of lines) {
      if (fields.some(([key]) => Object.hasOwn(line, key)))
        write.run(JSON.stringify(upgradeLine(line)), id, line.uid);
    }
    importHistory(p, sql);
  }
  sql(
    "UPDATE media SET value=json_set(value,'$.family','fish_drama3') WHERE kind='takes' AND json_extract(value,'$.family') IS NULL",
  ).run();

  // Old saved voices were exact copies of a single take. Do not grant
  // deletion rights by guessing ownership from matching audio.
  const voices = list("voices").filter((v) => !v.source);
  if (!voices.length) return;
  const audio = (kind, id) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) return;
    const file = path.join(root, kind, id + ".wav");
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size) return { size: stat.size, file };
  };
  const index = new Map();
  for (const t of list("takes")) {
    if (t.lines?.length !== 1) continue;
    const a = audio("takes", t.id);
    if (!a) continue;
    if (!index.has(a.size)) index.set(a.size, []);
    index.get(a.size).push({ file: a.file, t });
  }
  for (const v of voices) {
    v.source = v.description ? "fish_drama3" : "unknown";
    const a = audio("voices", v.id);
    const candidates = a && index.get(a.size);
    if (candidates && !v.take) {
      const bytes = fs.readFileSync(a.file);
      const match = candidates.find(
        ({ t, file }) =>
          v.time >= t.time && bytes.equals(fs.readFileSync(file)),
      );
      if (match) {
        v.source = match.t.family;
        for (const key of ["variant", "quant", "seed", "sampling"])
          v[key] ??= match.t[key];
      }
    }
    sql("UPDATE media SET value=? WHERE kind='voices' AND id=?").run(
      JSON.stringify(v),
      v.id,
    );
  }
}
