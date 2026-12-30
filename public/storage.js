// Only read the 1.4.0 keys. Never wipe a browser profile after migration.
const storage = (() => {
  const dirty = new Map(),
    snapshots = new Map();
  function capture(p) {
    return new Map(p.lines.map((l) => [l.uid, JSON.stringify(l)]));
  }
  let state,
    timer,
    writing,
    conflict = false,
    largeSave = false;
  const ru = navigator.language.startsWith("ru");
  async function post(url, body) {
    const data = JSON.stringify(body);
    if (url === "state") largeSave = new Blob([data]).size >= 60000;
    const res = await fetch("/api/" + url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: data,
      keepalive: url === "state" && !largeSave,
    });
    const result = await res.json();
    if (!res.ok)
      throw Object.assign(Error(result.error), { status: res.status });
    return result;
  }
  function schedule(key, value) {
    dirty.set(key, value);
    clearTimeout(timer);
    timer = setTimeout(autosave, 160);
  }
  function warn(error) {
    console.error(error);
    let banner = document.getElementById("saveWarning");
    if (!banner) {
      banner = document.createElement("button");
      banner.id = "saveWarning";
      banner.className = "primary";
      banner.style.cssText =
        "position:fixed;bottom:15px;left:15px;z-index:500;max-width:90vw;white-space:normal";
      document.body.append(banner);
    }
    banner.textContent = conflict
      ? tr(
          "Изменения в другой вкладке. Скачайте несохранённые правки и обновите страницу",
          "Changed in another tab. Download unsaved edits and reload",
        )
      : tr("Не удалось сохранить · Повторить", "Could not save · Retry");
    banner.onclick = () => {
      if (!conflict) return autosave();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify({
              settings: state.settings,
              projects: projects.items,
            }),
          ],
          { type: "application/json" },
        ),
      );
      a.download = "Guppy-recovery.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
  }
  function autosave() {
    flush().catch(() => {});
  }
  async function flush() {
    clearTimeout(timer);
    if (writing) await writing;
    if (conflict) throw Error("Reload Guppy");
    if (!dirty.size) return;
    if (writing) return flush();
    const entries = [...dirty];
    dirty.clear();
    const sent = new Map();
    const changes = entries.map(([key, value]) => {
      const rev = state.revs[key] || 0;
      if (!key.startsWith("p:") || !value) return { key, value, rev };
      const next = capture(value),
        prev = snapshots.get(key);
      sent.set(key, next);
      if (!prev) return { key, value, rev };
      const lines = value.lines.filter(
        (l) => prev.get(l.uid) !== next.get(l.uid),
      );
      return { key, value: { ...value, lines }, order: [...next.keys()], rev };
    });
    writing = post("state", { changes, databaseId: state.id })
      .then((revs) => {
        Object.assign(state.revs, revs);
        for (const [key, lines] of sent) snapshots.set(key, lines);
        for (const [key, value] of entries)
          if (value === null) snapshots.delete(key);
        document.getElementById("saveWarning")?.remove();
      })
      .catch((e) => {
        for (const [k, v] of entries) if (!dirty.has(k)) dirty.set(k, v);
        conflict = e.status === 409;
        if (!conflict) timer = setTimeout(autosave, 3000);
        warn(e);
        throw e;
      })
      .finally(() => {
        writing = null;
      });
    await writing;
    if (dirty.size) return flush();
  }
  async function start() {
    const legacy = {},
      marker = localStorage.guppyMigrated;
    if (
      !marker ||
      marker !== (await (await fetch("/api/storage-id")).json()).id
    )
      for (const k of [
        "guppyProjects",
        "draft",
        "sampling",
        "studio",
        "voiceFolders",
        "guppyBuiltinStars",
        "theme",
        "language",
      ]) {
        const value = localStorage.getItem(k);
        if (value !== null) legacy[k] = value;
      }
    state = await post("bootstrap", { legacy, marker, ru });
    for (const p of state.items) snapshots.set("p:" + p.id, capture(p));
    try {
      localStorage.guppyMigrated = state.id;
    } catch {}
    window.guppyTheme = state.settings.theme;
    applyTheme();
    for (const name of [
      "tags",
      "performance",
      "profiles",
      "studio",
      "dialogue",
      "voices",
      "ui",
      "catalog",
      "models",
    ]) {
      const script = document.createElement("script");
      script.async = false;
      script.src = "/" + name + ".js";
      if (name === "models") script.onload = () => startStudio();
      document.head.append(script);
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) autosave();
  });
  window.addEventListener("pagehide", autosave);
  window.addEventListener("beforeunload", (e) => {
    if (dirty.size) autosave();
    if (
      conflict ||
      dirty.size ||
      (writing && largeSave) ||
      document.getElementById("saveWarning")
    ) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  start().catch((e) => {
    const main = document.querySelector("main");
    main.style.padding = "32px";
    main.textContent =
      (ru
        ? "Не удалось открыть хранилище Guppy. Исходные данные сохранены. "
        : "Could not open Guppy storage. Original data retained. ") + e.message;
  });
  return {
    flush,
    get data() {
      return state;
    },
    set(k, v) {
      state.settings[k] = v;
      schedule(k, v);
    },
    workspace(p) {
      for (const line of p.lines || []) line.uid ??= crypto.randomUUID();
      schedule("p:" + p.id, p);
    },
    remove(id) {
      schedule("p:" + id, null);
    },
  };
})();
