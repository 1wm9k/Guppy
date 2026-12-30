import {
  upgradeV2,
  upgradeLine,
  importHistory,
  upgradeStudio,
  upgradeWorkspace,
} from "./migrations.mjs";
import { isDeepStrictEqual } from "node:util";
import { DatabaseSync, backup } from "node:sqlite";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const stringify = JSON.stringify;
const keys = [
  "studio",
  "voiceFolders",
  "guppyBuiltinStars",
  "theme",
  "language",
  "current",
];
const validId = (id) => typeof id === "string" && /^[\w-]{1,100}$/.test(id);
function union(a = [], b = []) {
  return [...new Set([...a, ...b].map((x) => stringify(x)))].map((x) =>
    JSON.parse(x),
  );
}
function merge(key, a, b) {
  if (a === undefined) return b;
  if (key === "guppyBuiltinStars") return union(a, b);
  if (key === "voiceFolders")
    return { names: union(a.names, b.names), map: { ...b.map, ...a.map } };
  if (key === "studio") {
    const prefs = {
      ...b,
      ...a,
      keys: { ...b.keys, ...a.keys },
      modelPresets: { ...a.modelPresets },
    };
    for (const k of ["stars", "custom"]) prefs[k] = union(a[k], b[k]);
    for (const [k, v] of Object.entries(b.modelPresets || {}))
      if (/^[a-z0-9_]+$/.test(k))
        prefs.modelPresets[k] = union(a.modelPresets?.[k], v);
    return prefs;
  }
  return a;
}
export function database(root) {
  fs.mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(path.join(root, "guppy.db"));
  db.exec(
    "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL",
  );
  const sql = (q) => db.prepare(q);
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function config(k, value) {
    if (value !== undefined)
      sql("INSERT OR REPLACE INTO config VALUES (?,?)").run(
        k,
        stringify(value),
      );
    else
      return JSON.parse(
        sql("SELECT value FROM config WHERE key=?").get(k)?.value ?? "null",
      );
  }
  function save(kind, item) {
    sql("INSERT OR REPLACE INTO media VALUES (?,?,?,?)").run(
      kind,
      item.id,
      item.time || 0,
      stringify(item),
    );
    return item;
  }
  function read(kind, id) {
    const row = sql("SELECT value FROM media WHERE kind=? AND id=?").get(
      kind,
      id,
    );
    if (!row) throw Error("Missing " + kind + " record");
    return JSON.parse(row.value);
  }
  const list = (kind) =>
    sql("SELECT value FROM media WHERE kind=? ORDER BY created DESC")
      .all(kind)
      .map((r) => JSON.parse(r.value));
  const removeVoice = (id) =>
    sql("DELETE FROM media WHERE kind='voices' AND id=?").run(id);
  const used = (id) =>
    !!sql("SELECT 1 FROM lines WHERE voice=? LIMIT 1").get(id);
  const backups = path.join(root, "backups");
  function snapshot(prefix) {
    fs.mkdirSync(backups, { recursive: true });
    const file = path.join(
      backups,
      prefix + "-" + Date.now() + "-" + randomUUID().slice(0, 8) + ".db",
    );
    sql("VACUUM INTO ?").run(file);
    return file;
  }
  const version = sql("PRAGMA user_version").get().user_version;
  if (version > 2) throw Error("Guppy database requires a newer release");
  if (!version) {
    transaction(() => {
      db.exec(`
 CREATE TABLE config(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE media(kind TEXT,id TEXT,created INTEGER,value TEXT NOT NULL,PRIMARY KEY(kind,id));
 CREATE INDEX history ON media(kind,created DESC);
 CREATE TABLE imports(hash TEXT PRIMARY KEY,source TEXT NOT NULL);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,rev INTEGER);
 CREATE TABLE workspaces(id TEXT PRIMARY KEY,value TEXT,rev INTEGER);
 CREATE TABLE lines(workspace TEXT REFERENCES workspaces(id) ON DELETE CASCADE,id TEXT,pos INTEGER,value TEXT,voice TEXT GENERATED ALWAYS AS (json_extract(value,'$.voice')) VIRTUAL,PRIMARY KEY(workspace,id));
 CREATE INDEX refs ON lines(voice);
 CREATE TABLE jobs(id TEXT PRIMARY KEY,workspace TEXT,state TEXT,value TEXT);
 CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,workspace TEXT,value TEXT);
 CREATE INDEX updates ON events(workspace,seq);
 PRAGMA user_version=1;
 `);
      config("id", randomUUID());
      const load = (p) =>
        JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
      for (const key of ["model", "runtime"]) {
        const p = path.join(root, key + ".json");
        if (fs.existsSync(p)) config(key, load(p));
      }
      for (const kind of ["voices", "takes"]) {
        const dir = path.join(root, kind);
        if (!fs.existsSync(dir)) continue;
        for (const name of fs
          .readdirSync(dir)
          .filter((x) => x.endsWith(".json"))) {
          const item = load(path.join(dir, name));
          if (item.id + ".json" !== name || !/^[a-f0-9-]{36}$/.test(item.id))
            throw Error("Invalid metadata: " + name);
          save(kind, item);
        }
      }
    });
  }
  if (!config("initialBackup")) {
    snapshot("migration");
    config("initialBackup", true);
  }
  if (version < 2) {
    if (version === 1) snapshot("before-1.4.3");
    transaction(() => {
      upgradeV2({ sql, root, getProject, list });
      db.exec("PRAGMA user_version=2");
    });
  }
  function setting(key, value) {
    sql(
      "INSERT INTO settings VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value,rev=rev+1 WHERE value<>excluded.value",
    ).run(key, stringify(value));
  }
  function getProject(id) {
    const row = sql("SELECT value FROM workspaces WHERE id=?").get(id);
    if (!row) return;
    return {
      ...JSON.parse(row.value),
      lines: sql("SELECT value FROM lines WHERE workspace=? ORDER BY pos")
        .all(id)
        .map((l) => JSON.parse(l.value)),
    };
  }
  function putProject(p, bump = true) {
    const { lines, ...meta } = upgradeWorkspace(p);
    if (
      !validId(p.id) ||
      typeof p.name !== "string" ||
      !Array.isArray(lines) ||
      !lines.length
    )
      throw Error("Invalid workspace");
    sql(
      "INSERT INTO workspaces VALUES (?,?,1) ON CONFLICT(id) DO UPDATE SET value=excluded.value,rev=rev+?",
    ).run(p.id, stringify(meta), +bump);
    const write = sql(
      "INSERT INTO lines(workspace,id,pos,value) VALUES(?,?,?,?) ON CONFLICT(workspace,id) DO UPDATE SET pos=excluded.pos,value=excluded.value WHERE pos<>excluded.pos OR value<>excluded.value",
    );
    const seen = new Set();
    for (const [i, l] of lines.entries()) {
      if (!validId(l.uid) || seen.has(l.uid) || typeof l.text !== "string")
        throw Error("Invalid line");
      seen.add(l.uid);
      write.run(p.id, l.uid, i, stringify(upgradeLine(l)));
    }
    for (const { id } of sql("SELECT id FROM lines WHERE workspace=?").all(
      p.id,
    ))
      if (!seen.has(id))
        sql("DELETE FROM lines WHERE workspace=? AND id=?").run(p.id, id);
  }
  function importBrowser(raw) {
    const hash = createHash("sha256").update(stringify(raw)).digest("hex");
    if (sql("SELECT 1 FROM imports WHERE hash=?").get(hash)) return false;
    const get = (k) => (raw[k] === undefined ? undefined : JSON.parse(raw[k]));
    let projects = get("guppyProjects");
    if (!projects && (raw.draft || raw.sampling))
      projects = {
        items: [
          {
            ...get("draft"),
            id: randomUUID(),
            name: "Guppy",
            sampling: get("sampling") || {},
          },
        ],
      };
    if (projects) {
      if (!Array.isArray(projects.items))
        throw Error("Invalid browser projects");
      for (const p of projects.items) {
        if (!p.lines?.length) p.lines = [{ voice: "", text: "" }];
        for (const l of p.lines) upgradeLine(l).uid ??= randomUUID();
        upgradeWorkspace(p);
        const previous = getProject(p.id);
        if (previous) {
          const comparable = (x) =>
            JSON.parse(
              JSON.stringify(x, (k, v) => (k === "uid" ? undefined : v)),
            );
          if (isDeepStrictEqual(comparable(previous), comparable(p))) continue;
          p.id = randomUUID();
          p.name += " (import)";
        }
        putProject(p);
        importHistory(p, sql);
      }
    }
    for (const k of keys) {
      const v =
        k === "current"
          ? projects?.current
          : ["language", "theme"].includes(k)
            ? raw[k]
            : get(k);
      if (v == null) continue;
      const prev = sql("SELECT value FROM settings WHERE key=?").get(k);
      setting(
        k,
        merge(
          k,
          prev && JSON.parse(prev.value),
          k === "studio" ? upgradeStudio(v) : v,
        ),
      );
    }
    sql("INSERT INTO imports VALUES(?,?)").run(hash, stringify(raw));
    return true;
  }
  const id = config("id");
  function bootstrap({ legacy, marker, ru }) {
    const migrate = legacy && Object.keys(legacy).length && marker !== id;
    let imported = false;
    const result = transaction(() => {
      if (migrate) imported = importBrowser(legacy);
      if (!sql("SELECT 1 FROM workspaces").get()) {
        const key = randomUUID();
        putProject({
          id: key,
          name: ru ? "Первое пространство" : "First workspace",
          lines: [{ uid: randomUUID(), voice: "", text: "" }],
        });
        setting("current", key);
      }
      const settings = {},
        revs = {},
        items = [];
      for (const r of sql("SELECT * FROM settings").all()) {
        settings[r.key] = JSON.parse(r.value);
        revs[r.key] = r.rev;
      }
      for (const r of sql(
        "SELECT id,rev FROM workspaces ORDER BY rowid",
      ).all()) {
        items.push(getProject(r.id));
        revs["p:" + r.id] = r.rev;
      }
      return { id, settings, revs, items };
    });
    if (imported) snapshot("browser");
    return result;
  }
  function change({ changes, databaseId }) {
    if (databaseId !== id)
      throw Object.assign(Error("Storage changed"), { status: 409 });
    return transaction(() => {
      const revs = {};
      for (const { key, value, rev, order } of changes) {
        const project = key.startsWith("p:"),
          id = key.slice(2);
        if (project ? !validId(id) : !keys.includes(key))
          throw Error("Invalid key");
        const query = sql(
          project
            ? "SELECT rev FROM workspaces WHERE id=?"
            : "SELECT rev FROM settings WHERE key=?",
        );
        const current = () => query.get(project ? id : key)?.rev || 0;
        if (key !== "current" && current() !== rev) {
          if (project && stringify(getProject(id)) === stringify(value)) {
            revs[key] = current();
            continue;
          }
          throw Object.assign(Error("Conflict: " + key), { status: 409 });
        }
        if (!project)
          setting(key, key === "studio" ? upgradeStudio(value) : value);
        else if (value === null) {
          if (
            sql("SELECT count(*) n FROM workspaces").get().n <= 1 ||
            sql(
              "SELECT 1 FROM jobs WHERE workspace=? AND state IN ('waiting','running')",
            ).get(id)
          )
            throw Error("Workspace in use");
          sql("DELETE FROM workspaces WHERE id=?").run(id);
          sql("DELETE FROM events WHERE workspace=?").run(id);
        } else {
          if (value.id !== id) throw Error("Invalid id");
          if (order) {
            const byId = new Map(getProject(id)?.lines.map((l) => [l.uid, l]));
            for (const l of value.lines) byId.set(l.uid, l);
            value.lines = order.map((uid) => byId.get(uid));
            if (value.lines.some((l) => !l)) throw Error("Unknown line");
          }
          for (const row of sql(
            "SELECT seq,value FROM events WHERE workspace=? AND seq>? ORDER BY seq",
          ).all(id, value.cursor || 0))
            applyResult(value, JSON.parse(row.value), row.seq);
          putProject(value);
        }
        revs[key] = current();
      }
      return revs;
    });
  }
  // Generation events can race an autosave. Reapply only results newer than the editor snapshot.
  function applyResult(p, e, seq) {
    p.cursor = seq;
    if (e.track) {
      const line = p.lines.find((l) => l.uid === e.track);
      if (!line) return;
      const recordings = (line.recordings ??= []);
      if (!recordings.includes(e.take)) recordings.push(e.take);
      if (!line.pinned) line.chosen = e.take;
    } else {
      p[e.dest + "List"] = e.ids;
      p[e.dest] = e.take;
    }
  }
  function record(workspace, event) {
    const p = getProject(workspace);
    if (!p) throw Error("Missing workspace");
    const seq = sql("INSERT INTO events(workspace,value) VALUES (?,?)").run(
      workspace,
      stringify(event),
    ).lastInsertRowid;
    applyResult(p, event, seq);
    putProject(p, false);
    return seq;
  }
  function saveJob(j) {
    sql(
      "INSERT INTO jobs VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,value=excluded.value",
    ).run(j.id, j.workspace, j.state, stringify(j));
    if (["done", "stopped", "error"].includes(j.state))
      sql(
        "DELETE FROM jobs WHERE rowid IN (SELECT rowid FROM jobs WHERE state NOT IN ('running','waiting') ORDER BY rowid DESC LIMIT -1 OFFSET 100)",
      ).run();
  }
  const unfinished = () =>
    sql(
      "SELECT value FROM jobs WHERE state IN ('waiting','running') ORDER BY rowid",
    )
      .all()
      .map((r) => JSON.parse(r.value));
  function backupInfo() {
    const directory = path.resolve(backups);
    const folders = fs.existsSync(directory)
      ? fs
          .readdirSync(directory)
          .filter((n) => /^Guppy-\d+$/.test(n))
          .sort()
          .reverse()
      : [];
    for (const folder of folders) {
      const location = path.join(directory, folder);
      const marker = path.join(location, "complete.txt");
      if (
        fs.existsSync(marker) &&
        fs.existsSync(path.join(location, "guppy.db"))
      )
        return { directory, location, time: fs.statSync(marker).mtimeMs };
    }
    return { directory };
  }
  async function fullBackup() {
    const target = path.join(backups, "Guppy-" + Date.now());
    fs.mkdirSync(target, { recursive: true });
    await backup(db, path.join(target, "guppy.db"));
    for (const kind of ["voices", "takes"]) {
      const dir = path.join(target, kind);
      fs.mkdirSync(dir);
      for (const item of list(kind)) {
        const name = item.id + ".wav";
        await fs.promises.copyFile(
          path.join(root, kind, name),
          path.join(dir, name),
        );
      }
    }
    await fs.promises.writeFile(
      path.join(target, "complete.txt"),
      new Date().toISOString(),
    );
    return target;
  }
  return {
    id,
    config,
    list,
    read,
    save,
    removeVoice,
    used,
    bootstrap,
    change,
    transaction,
    record,
    getProject,
    saveJob,
    unfinished,
    backupInfo,
    fullBackup,
  };
}
