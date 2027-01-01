// Only read the 1.4.0 keys. Never wipe a browser profile after migration.
const storage = (() => {
  const dirty = new Map(),
    snapshots = new Map(),
    // Full serialized values are separate from the line-diff snapshots. They
    // represent only values read at bootstrap or acknowledged by the server.
    savedValues = new Map(),
    unconfirmed = new Set(),
    inFlight = new Set();
  function capture(p) {
    return new Map(p.lines.map((l) => [l.uid, JSON.stringify(l)]));
  }
  let state,
    timer,
    writing,
    guardedWriting,
    conflict = false,
    largeSave = false;
  const ru = navigator.language.startsWith("ru"),updateTab=crypto.randomUUID(),updateLockPrefix="guppy-editor:";
  let updateClosing=false,updateHeartbeat,updateHeartbeating;
  async function holdUpdateEditor(){
    if(!navigator.locks)return; // Durable server tracking still works.
    // Wait until the unique document lock is held before bootstrapping. It
    // stays held while the document exists, even if the server is restarted.
    await new Promise((resolve,reject)=>{navigator.locks.request(updateLockPrefix+updateTab,()=>{resolve();return new Promise(()=>{});}).catch(reject);});
  }
  async function refreshUpdateEditor(){
    if(!state?.updateTracking||updateClosing)return;
    if(updateHeartbeating)return updateHeartbeating;
    updateHeartbeating=(async()=>{let s=await post("update/touch",{tab:updateTab});if(s.missing&&!updateClosing)s=await post("update/touch",{tab:updateTab,rejoin:true});if(!updateClosing&&typeof updateEditorPhase==="function")updateEditorPhase(s.phase);return s;})().finally(()=>{updateHeartbeating=null;});
    return updateHeartbeating;
  }
  function touchUpdateEditor(){void refreshUpdateEditor().catch(()=>{/* No expiry: an unreachable server does not prove a tab is closed. */});}
  async function post(url, body, signal) {
    const data = JSON.stringify(body);
    if (url === "state") largeSave = new Blob([data]).size >= 60000;
    const res = await fetch("/api/" + url, {
      method: "POST",
      headers: { "Content-Type": "application/json",...(url==="bootstrap"?{"X-Guppy-Update-Tab":updateTab}:{}) },
      body: data,
      keepalive: url === "state" && !largeSave,
      signal,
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
  function discardUnchanged() {
    // A redraw/reset/workspace selection can schedule an identical object.
    // Do not turn that into a stale-revision write or a false data-loss
    // warning. Never prune an unconfirmed key or a change behind a writer.
    if(conflict)return;
    for(const [key,value] of dirty)
      if(!unconfirmed.has(key)&&!inFlight.has(key)&&savedValues.has(key)&&savedValues.get(key)===JSON.stringify(value))
        dirty.delete(key);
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
    discardUnchanged();
    if (guardedWriting) await guardedWriting;
    if (writing) await writing;
    if (conflict) throw Error("Reload Guppy");
    // A writer may have acknowledged the exact queued version while we
    // waited. Compare once more, before constructing the revisioned POST.
    discardUnchanged();
    // Another waiter may already have taken dirty entries into its next
    // write. An empty map alone does not mean that writer is acknowledged.
    if (writing || guardedWriting) return flush();
    if (!dirty.size) return;
    const entries = [...dirty];
    dirty.clear();
    const sent = new Map(), values=new Map(entries.map(([key,value])=>[key,JSON.stringify(value)]));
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
    for(const [key] of entries)inFlight.add(key);
    writing = post("state", { changes, databaseId: state.id })
      .then((revs) => {
        Object.assign(state.revs, revs);
        for(const [key,value] of values){savedValues.set(key,value);unconfirmed.delete(key);}
        for (const [key, lines] of sent) snapshots.set(key, lines);
        for (const [key, value] of entries)
          if (value === null) snapshots.delete(key);
        document.getElementById("saveWarning")?.remove();
      })
      .catch((e) => {
        // The server might have committed before a response was lost. Even
        // a revert to the old acknowledged text must not be discarded here.
        for (const [k, v] of entries) {unconfirmed.add(k);if (!dirty.has(k)) dirty.set(k, v);}
        conflict = e.status === 409;
        if (!conflict) timer = setTimeout(autosave, 3000);
        warn(e);
        throw e;
      })
      .finally(() => {
        for(const [key] of entries)inFlight.delete(key);
        writing = null;
      });
    await writing;
    if (dirty.size || writing || guardedWriting) return flush();
  }
  // A confirmed structured import must not change the editor before its
  // exact guarded workspace write succeeds. Reuse the revision/diff protocol and
  // serialize ordinary autosave behind this one narrowly scoped write.
  async function commitDialoguePaste(p, revision, guard, prepare, committed) {
    try { await flush(); } catch { return "unavailable"; }
    if (!guard() || guardedWriting || writing || conflict || dirty.size) return "stale";
    const key="p:"+p.id, before=snapshots.get(key);
    if(!before)return "unavailable";
    const next=prepare(); // detached rows and short UI lock, no live mutation
    const value=JSON.stringify(next),captured=capture(next),change={key,rev:state.revs[key]||0,order:[...captured.keys()],value:{...next,lines:next.lines.filter(l=>before.get(l.uid)!==captured.get(l.uid))}};
    inFlight.add(key);
    guardedWriting=post("state",{changes:[change],databaseId:state.id,dialogueImport:true,voiceLibraryRevision:revision},AbortSignal.timeout(10000))
      .then(revs=>{
        Object.assign(state.revs,revs);snapshots.set(key,captured);savedValues.set(key,value);unconfirmed.delete(key);
        // Apply the already committed rows before another autosave is
        // allowed to serialize the live workspace (including queue events).
        committed();
        document.getElementById("saveWarning")?.remove();return "ready";
      }).catch(e=>{
        if(e.status===409&&e.message==="Voice library changed")return "voice-changed";
        // A lost response could follow a successful server write. Never
        // retry/overwrite from the old draft; keep recovery/reload available.
        conflict=true;warn(e);return "unknown";
      }).finally(()=>{inFlight.delete(key);guardedWriting=null;if(dirty.size&&!conflict){clearTimeout(timer);timer=setTimeout(autosave,160);}});
    return guardedWriting;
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
    if(state.updateTracking){
      await holdUpdateEditor().catch(()=>{});
      updateHeartbeat=setInterval(touchUpdateEditor,15000);
      window.addEventListener("focus",touchUpdateEditor);
      window.addEventListener("pageshow",touchUpdateEditor);
    }
    for(const [key,value] of Object.entries(state.settings))savedValues.set(key,JSON.stringify(value));
    for (const p of state.items) {
      snapshots.set("p:" + p.id, capture(p));
      savedValues.set("p:" + p.id,JSON.stringify(p));
    }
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
      "mix-visual",
      "dialogue",
      "voices",
      "asr",
      "tool-layout",
      "tools",
      "isolation",
      "diarization",
      "similarity",
      "conversion",
      "separation",
      "restoration",
      "alignment",
      "media-library",
      "jobs-overview",
      "diagnostics",
      "update",
      "dialogue-paste-parser",
      "dialogue-paste",
      "dialogue-import-preview",
      "quick-transcript",
      "navigation",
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
  window.addEventListener("pagehide",e=>{autosave();discardUnchanged();if(!e.persisted){updateClosing=true;clearInterval(updateHeartbeat);}if(state?.updateTracking&&!e.persisted&&!dirty.size&&!writing&&!guardedWriting&&!conflict&&!unconfirmed.size)void fetch("/api/update/leave",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({tab:updateTab}),keepalive:true}).catch(()=>{});});
  window.addEventListener("beforeunload", (e) => {
    if (dirty.size) autosave();
    if (
      conflict ||
      guardedWriting ||
      dirty.size ||
      // keepalive can send a small write during unload, but does not prove
      // SQLite accepted it. Only an acknowledged write is safe to leave.
      writing ||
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
    updateTab,
    refreshUpdateEditor,
    async updateKnownOpenTabs(){try{if(!navigator.locks?.query)return null;const state=await navigator.locks.query();return state.held.filter(l=>l.name.startsWith(updateLockPrefix)).map(l=>l.name.slice(updateLockPrefix.length));}catch{return null;}},
    updateClean(){discardUnchanged();return !dirty.size&&!writing&&!guardedWriting&&!conflict&&!unconfirmed.size&&!document.getElementById("saveWarning");},
    commitDialoguePaste,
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
