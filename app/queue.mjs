import { setTimeout as delay } from "node:timers/promises";
export function generationQueue(store, models, render, lock) {
  const jobs = new Map(),
    listeners = new Set();
  let running = false;
  function publish(j, index, data) {
    for (const listener of listeners)
      if (listener.id === j.id && listener.index === index) listener.send(data);
  }
  function subscribe({ id, index, live }, res, json) {
    const j = jobs.get(id);
    if (!j || !Number.isInteger(index) || index < 0 || index >= j.total)
      throw Error("Unknown job");
    const result = j.results[index];
    if (result)
      return json({ ...store.read("takes", result.id), cursor: result.cursor });
    if (j.error || j.state === "stopped")
      return json({ error: j.error || "Stopped" }, 409);
    const stream = live && models.streaming();
    if (stream)
      res.writeHead(200, {
        "content-type": "application/x-ndjson",
        "cache-control": "no-store",
      });
    const listener = {
      id,
      index,
      send(part) {
        if (res.destroyed) return;
        if (stream) res.write(JSON.stringify(part) + "\n");
        if (part.error || part.take) {
          listeners.delete(listener);
          if (stream) res.end();
          else json(part.take || part, part.error ? 400 : 200);
        }
      },
    };
    listeners.add(listener);
    res.on("close", () => listeners.delete(listener));
  }
  const active = () =>
    [...jobs.values()].filter((j) => ["waiting", "running"].includes(j.state));
  function submit({ id, workspace, body, tracks, copies, first, retry, dest }) {
    if (
      typeof id !== "string" ||
      !/^[a-f0-9-]{36}$/.test(id) ||
      jobs.has(id) ||
      !["preview", "result"].includes(dest) ||
      !Number.isInteger(copies) ||
      copies < 1 ||
      copies > 8 ||
      !Array.isArray(body.lines) ||
      !body.lines.length ||
      body.lines.length > 80
    )
      throw Error("Invalid job");
    const p = store.getProject(workspace);
    if (
      !p ||
      (tracks &&
        (!Array.isArray(tracks) ||
          tracks.length !== body.lines.length ||
          tracks.some((t) => !p.lines.some((l) => l.uid === t))))
    )
      throw Error("Save workspace before generating");
    const previous = p[dest + "List"];
    const ids = retry
      ? previous?.includes(retry)
        ? [...previous]
        : [retry]
      : [];
    const j = {
      id,
      workspace,
      workspaceName: p.name,
      positions: tracks?.map(
        (id) => p.lines.findIndex((l) => l.uid === id) + 1,
      ),
      body,
      tracks,
      copies,
      first,
      dest,
      ids,
      total: retry ? 1 : copies * (tracks?.length || 1),
      results: [],
      state: "waiting",
    };
    store.saveJob(j);
    jobs.set(id, j);
    setImmediate(start);
    return { id };
  }
  function start() {
    drain().catch((e) => console.error("Generation queue", e));
  }
  async function drain() {
    if (running) return;
    running = true;
    try {
      for (const j of jobs.values()) {
        if (!["waiting", "running"].includes(j.state)) continue;
        while (lock.busy) await delay(200);
        lock.busy = true;
        try {
          j.state = "running";
          store.saveJob(j);
          const state = await models.status();
          if (j.body.modelKey && state.active !== j.body.modelKey)
            throw Error("Model changed");
          if (state.phase === "idle" && state.active)
            await models.action({ action: "load", id: state.active }, false);
          while (!models.canRender()) {
            const s = await models.status();
            if (s.phase !== "loading" && !s.changing)
              throw Error(s.error || "Model not ready");
            await delay(350);
          }
          while (j.results.length < j.total && !j.stop) {
            const i = j.results.length,
              slot = Math.floor(i / j.copies),
              track = j.tracks?.[slot];
            const request = {
              ...j.body,
              ...(track
                ? { lines: [j.body.lines[slot]], singlePass: false }
                : {}),
              seed:
                j.first === null
                  ? null
                  : (j.first + (i % j.copies)) % 2147483648,
            };
            const take = await render(
              request,
              (part) => publish(j, i, part),
              false,
              null,
              (item) =>
                store.transaction(() => {
                  const line =
                    track &&
                    store
                      .getProject(j.workspace)
                      ?.lines.find((l) => l.uid === track);
                  item.context = {
                    name: j.workspaceName,
                    position: j.positions?.[slot],
                    number: track
                      ? (line?.recordings?.length || 0) + 1
                      : j.ids.length + 1,
                  };
                  store.save("takes", item);
                  const ids = track ? [] : [...j.ids, item.id];
                  const cursor = store.record(j.workspace, {
                    track,
                    take: item.id,
                    dest: j.dest,
                    ids,
                  });
                  const results = [...j.results, { id: item.id, cursor }];
                  store.saveJob({ ...j, ids, results });
                  return { ...item, cursor };
                }),
            );
            if (!track) j.ids.push(take.id);
            j.results.push({ id: take.id, cursor: take.cursor });
            publish(j, i, { take });
          }
          j.state = j.results.length === j.total ? "done" : "stopped";
        } catch (e) {
          j.state = "error";
          j.error = e.message;
        } finally {
          lock.busy = false;
          try {
            store.saveJob(j);
          } catch (e) {
            j.state = "error";
            j.error = e.message;
          }
          for (const listener of listeners)
            if (listener.id === j.id)
              listener.send({ error: j.error || "Stopped" });
        }
      }
    } finally {
      running = false;
      for (const [id, j] of jobs)
        if (jobs.size > 100 && !["waiting", "running"].includes(j.state))
          jobs.delete(id);
    }
  }
  return {
    submit,
    subscribe,
    active,
    restore() {
      for (const j of store.unfinished()) jobs.set(j.id, j);
      if (jobs.size) start();
    },
    stop(id) {
      const j = jobs.get(id);
      if (j) {
        j.stop = true;
        store.saveJob(j);
      }
      return {};
    },
  };
}
