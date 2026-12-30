const selectedLines = new Set();
const lineTake = (l) => takes.find((t) => t.id === l.chosen);
const outdated = (l, t) =>
  t &&
  (speechText(t.lines[0].text).trim() !== speechText(l.text).trim() ||
    t.lines[0].voice !== assigned(l) ||
    (t.lines[0].instruct || "") !== instruction(l).trim() ||
    (t.family || "fish_drama3") !== family() ||
    (t.modelKey && t.modelKey !== modelInfo?.active));
const gapOf = (l) => l.gap ?? 300;
function editCheck(i) {
  return `<input type="checkbox" class="pickLine" aria-label="${tr("Выбрать реплику", "Select line")} ${i + 1}" ${selectedLines.has(lines[i]) ? "checked" : ""} onchange="selectLine(${i},this.checked)">`;
}
function selectLine(i, on) {
  if (on) selectedLines.add(lines[i]);
  else selectedLines.delete(lines[i]);
  editSummary();
  goState();
}
function editSummary() {
  const target = $("#editSummary");
  if (!target) return;
  const group = lines.filter((l) => speechText(l.text).trim() || l.chosen);
  const done = group.filter((l) => {
    const t = lineTake(l);
    return t && !outdated(l, t);
  }).length;
  target.textContent = selectedLines.size
    ? tr("Выбрано ", "Selected ") + selectedLines.size
    : tr("Готово ", "Ready ") + done + " / " + group.length;
  $("#clearPick").hidden = !selectedLines.size;
}
function toggleEdit() {
  project.editing = !project.editing;
  selectedLines.clear();
  persist();
  show("speech");
}
function editProgress() {
  const queue = pending().filter((j) => j.p === project && j.tracks);
  $$(".turn").forEach((el, i) => {
    const l = lines[i];
    const job = queue.find((j) =>
      j.tracks
        .slice(Math.floor(Math.max(0, j.index - 1) / j.copies))
        .includes(l),
    );
    el.classList.toggle("processing", !!job);
    const status = el.querySelector(".lineStatus");
    if (status)
      status.textContent = job
        ? job.tracks[Math.floor(Math.max(0, job.index - 1) / job.copies)] === l
          ? jobStatus(job)
          : tr("В очереди", "Queued")
        : "";
  });
}
function updateStale(i) {
  if (!project.editing) return;
  stopMix();
  const badge = $$(".turn")[i].querySelector(".stale");
  if (badge) badge.hidden = !outdated(lines[i], lineTake(lines[i]));
  editSummary();
}
function refreshEdit(index) {
  if (!$("#editBar")) return;
  for (const l of selectedLines)
    if (!lines.includes(l)) selectedLines.delete(l);
  const enabled = !!project.editing;
  if (index == null) {
    $("#editBar").classList.toggle("on", enabled);
    $("#editBar").innerHTML =
      `<button id="editSwitch" aria-pressed="${enabled}" onclick="toggleEdit()">${icon("list-music")}${tr("Монтаж", "Edit dialogue")}</button>` +
      (enabled
        ? `<small id="editSummary"></small><button id="clearPick" title="${tr("Снять выделение", "Clear selection")}" onclick="selectedLines.clear();turns()">${icon("x")}</button>
      <span class="grow"></span>
      <button id="mixPlay" onclick="mixDialogue()">${icon("play")}${tr("Слушать всё", "Play all")}</button>
      <button id="mixExport" onclick="mixDialogue(true)">${icon("download")}${tr("Экспорт", "Export")}</button>`
        : "");
  }
  if (!enabled) return;
  stopMix();
  const rows = $$(".turn");
  for (const [i, l] of lines.entries()) {
    if (index != null && index !== i) continue;
    const row = rows[i],
      t = lineTake(l),
      stale = outdated(l, t);
    const tools = row.querySelector(".lineTools");
    tools.innerHTML =
      `<small class="lineStatus"></small>` +
      (t
        ? `
      <small class="stale" ${stale ? "" : "hidden"}>${tr("Устарел", "Outdated")}</small>
      <button class="versions" onclick="versions(${i})">${icon("history")}${tr("Дубль ", "Take ")}${l.recordings.indexOf(l.chosen) + 1} / ${l.recordings.length}</button>
      <button class="pinTake" aria-pressed="${!!l.pinned}" title="${l.pinned ? tr("Открепить", "Unpin") : tr("Закрепить при перегенерации", "Keep this take on regeneration")}" onclick="pinLine(${i})">${icon("pin")}</button>`
        : "");
    if (index != null && row.dataset.current === (t?.id || "")) continue;
    row.dataset.current = t?.id || "";
    clearWaves(row);
    row.querySelector(".clip")?.remove();
    row.insertAdjacentHTML(
      "beforeend",
      `<div class="clip">${t ? wave(t) : ""}${i < lines.length - 1 ? `<label class="pause">${icon("timer")}${tr("Пауза", "Pause")} <input type="number" min="0" max="10000" step="50" value="${gapOf(l)}" onchange="setGap(${i},this)">${tr("мс", "ms")}</label>` : ""}</div>`,
    );
  }
  editSummary();
  if (index == null) goState();
  editProgress();
  initWaves();
  icons();
}
function setGap(i, el) {
  el.value = lines[i].gap = Math.round(
    Math.min(10000, Math.max(0, el.valueAsNumber || 0)),
  );
  stopMix();
  persist();
}
function pinLine(i) {
  lines[i].pinned = !lines[i].pinned;
  persist();
  refreshEdit(i);
}
function versions(i) {
  const l = lines[i];
  modal(
    tr("Дубли реплики ", "Line takes · ") + (i + 1),
    l.recordings
      .map((id, k) => {
        const t = takes.find((t) => t.id === id);
        if (!t) return "";
        return `<div class="version"><div class="row"><button aria-pressed="${id === l.chosen}" onclick="pickVersion(${i},${k})">${icon(id === l.chosen ? "circle-check" : "circle")}${tr("Дубль ", "Take ")}${k + 1}</button><small>${outdated(l, t) ? tr("Устарел", "Outdated") : ""}</small><span class="grow"></span><button title="${tr("Экспорт", "Export")}" onclick="clearWaves(dlg);exportTake('${t.id}')">${icon("download")}</button></div><small>${esc(t.lines[0].text)}</small>${wave(t)}</div>`;
      })
      .reverse()
      .join(""),
  );
  initWaves();
}
function pickVersion(i, k) {
  lines[i].chosen = lines[i].recordings[k];
  persist();
  dlg.close();
  refreshEdit(i);
}
let mixUrl, mixRequest;
function stopMix() {
  mixRequest?.abort();
  mixRequest = null;
  if (mixUrl) {
    URL.revokeObjectURL(mixUrl);
    mixUrl = null;
  }
  if ($("#mixWave")) {
    clearWaves($("#player"));
    $("#player").replaceChildren();
  }
}
async function mixDialogue(download = false) {
  const group = lines.filter((l) => speechText(l.text).trim() || l.chosen);
  if (!group.length || group.some((l) => !lineTake(l)))
    return notify(tr("Сначала озвучьте все реплики", "Render all lines first"));
  const parts = group.map((l) => ({ id: l.chosen, gap: gapOf(l) }));
  const stale = group.some((l) => outdated(l, lineTake(l)));
  if (stale && !download)
    notify(
      tr("В диалоге есть устаревшие дубли", "Dialogue includes outdated takes"),
    );
  if (download) {
    exportTake(null, parts);
    if (stale)
      $("#listenExport").insertAdjacentHTML(
        "beforebegin",
        `<small class="stale">${tr("Экспорт включает устаревшие дубли", "Export includes outdated takes")}</small>`,
      );
    return;
  }
  stopMix();
  const req = (mixRequest = new AbortController());
  const btn = $("#mixPlay");
  btn.disabled = true;
  try {
    const r = await fetch("/api/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parts, format: "wav", speed: 1 }),
      signal: req.signal,
    });
    if (!r.ok) throw Error();
    const blob = await r.blob();
    if (req.signal.aborted) return;
    mixUrl = URL.createObjectURL(blob);
    $("#player").innerHTML =
      `<div class="row" id="mixWave">${wave({ id: "mix" }).replace("/takes/mix.wav", mixUrl)}<button title="${tr("Закрыть", "Close")}" onclick="stopMix()">${icon("x")}</button></div>`;
    initWaves();
    icons();
    await $("#mixWave audio").play();
  } catch (error) {
    if (!req.signal.aborted && error.name !== "AbortError")
      notify(
        tr("Не удалось воспроизвести диалог", "Cannot play this dialogue"),
      );
  } finally {
    btn.disabled = false;
  }
}
document.addEventListener(
  "play",
  (e) => {
    if (e.target.tagName === "AUDIO")
      for (const a of $$("audio")) if (a !== e.target && !a.paused) a.pause();
  },
  true,
);
