const badge = $("#modelState");
let modelTab = "installed",
  modelRevision = 0,
  lastPaint = "",
  resourceTimer;

const activeItem = () =>
  modelInfo?.items?.find((i) => i.id === modelInfo.active);
const getPhases = () => ({
  select: tr("Выбрать модель", "Choose model"),
  idle: tr("Выгружена", "Unloaded"),
  loading: tr("Загрузка…", "Loading…"),
  download: tr("Скачивание", "Downloading"),
  verify: tr("Проверка SHA-256", "Checking SHA-256"),
  paused: tr("Пауза", "Paused"),
  error: tr("Ошибка", "Error"),
  ready: tr("В памяти", "Loaded"),
  external: tr("Нет связи", "Offline"),
});
let phases = getPhases();
const modelTitle = (i) =>
  [modelInfo.families[i.family], i.variant?.replace("-", " ")]
    .filter(Boolean)
    .join(" ");
const modelName = (i) => modelTitle(i) + (i.quant ? " · " + i.quant : "");
const weight = (n) =>
  n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : Math.round(n / 1e6) + " MB";
const locked = () =>
  busy ||
  modelInfo?.busy ||
  modelInfo?.changing ||
  ["loading", "verify", "download"].includes(modelInfo?.phase);
function modelButton(id, ico, label, action, primary = false) {
  return `<button id="${id}" class="${primary ? "primary" : ""}" onclick="${action}" title="${esc(label)}">${icon(ico)}<span>${esc(label)}</span></button>`;
}
function updateModel(s) {
  phases = getPhases();
  const previous = modelInfo;
  modelInfo = s;
  $("#total").textContent = voices.length + stockVoices().length;
  const item = activeItem(),
    changing = previous?.active !== s.active || previous?.family !== s.family;
  const downloading = s.phase === "download",
    pct = downloading
      ? Math.floor(
          (s.bytes * 100) / s.catalog.find((i) => i.id === s.pending).size,
        )
      : 0;
  const name = item ? modelName(item) : s.external ? "Drama 3" : phases.select;
  const label = downloading
    ? pct + "%"
    : ["loading", "verify", "paused", "error"].includes(s.phase)
      ? phases[s.phase]
      : name;
  badge.hidden = false;
  badge.title = name + " · " + phases[s.phase];
  badge.dataset.phase = s.phase;
  if (badge.dataset.label !== label) {
    badge.dataset.label = label;
    badge.innerHTML = `<i class="led"></i><span>${esc(label)}</span>${label === name && item?.variant ? '<b class="compactModel">' + esc(item.variant.replace("-", " · ")) + "</b>" : ""}${icon("chevron-down")}`;
    icons();
  }
  if (
    page === "library" &&
    previous?.items?.length !== s.items?.length &&
    $("#query")
  )
    collection($("#query").value);
  if (changing) {
    useProfile();
    document.body.classList.toggle("noCues", !usesCues());
    if (page === "design" && creation === "clone" && $(".cloneForm")) {
      const player = $("#cloneAudio");
      if (player?.src) {
        player.pause();
        URL.revokeObjectURL(player.src);
        player.removeAttribute("src");
        player.hidden = true;
      }
      $(".modelField").outerHTML = modelField("clone");
      icons();
    } else if (
      ["speech", "settings", "design"].includes(page) &&
      project?.lines &&
      $("#workspace").childElementCount
    )
      show(page);
  }
  if (
    !changing &&
    $(".modelField") &&
    (previous?.phase !== s.phase || previous?.items?.length !== s.items?.length)
  ) {
    $(".modelField").outerHTML = modelField(
      page === "speech" ? "speech" : creation,
    );
    icons();
  }
  drawModelPicker();
  if (page === "models" && $("#modelList")) {
    const key = JSON.stringify([
      s.active,
      s.phase,
      s.items,
      s.error,
      s.changing,
      s.busy,
      s.pending,
      modelTab,
      locale,
    ]);
    if (key !== lastPaint) {
      lastPaint = key;
      drawModels();
    }
    if ($("#downloadMeter")) $("#downloadMeter").value = pct;
    if ($("#downloadRate"))
      $("#downloadRate").textContent =
        pct + "% · " + (s.rate / 1e6).toFixed(1) + " MB/s";
  }
  if (previous?.phase !== "error" && s.phase === "error" && page !== "models")
    notify(s.error);
}
async function refreshModel() {
  const rev = ++modelRevision,
    s = await api("status");
  if (rev === modelRevision) updateModel(s);
}
async function pollModel() {
  try {
    await refreshModel();
  } catch (e) {
    badge.hidden = false;
    badge.textContent = phases.external;
    delete badge.dataset.label;
    console.error(e);
  }
  setTimeout(pollModel, locked() ? 1250 : 5500);
}
async function waitForModel(key) {
  await refreshModel();
  if (key && modelInfo.active !== key && modelInfo.target !== key)
    throw Error(
      tr("Сменилась модель. Повторите запрос", "Model changed. Retry this job"),
    );
  if (modelInfo.phase === "idle" && modelInfo.active) {
    await api("model", { action: "load", id: modelInfo.active });
    await refreshModel();
  }
  while (modelInfo.phase === "loading" || modelInfo.benchmarking) {
    await new Promise((r) => setTimeout(r, 1200));
    await refreshModel();
  }
  if (!modelInfo.ready) {
    openModels();
    throw Error(modelInfo.error || phases[modelInfo.phase]);
  }
}
function openModels(tab) {
  modelTab = tab || (modelInfo?.items.length ? "installed" : "catalog");
  show("models");
}
async function changeModel(action, extra = {}, close = true) {
  if (busy && action !== "pause")
    return notify(tr("Дождитесь очереди", "Wait for the queue"));
  const button = dlg.querySelector(".primary");
  if (button) button.disabled = true;
  try {
    if (["delete", "forget"].includes(action)) await storage.flush();
    const result = await api("model", { action, ...extra });
    if (result.removedModel) {
      const removed = new Set(result.removedVoices);
      voices = voices.filter((v) => !removed.has(v.id));
      for (const id of removed) delete folders.map[id];
      if (removed.size) storage.set("voiceFolders", folders);
      notify(
        action === "delete"
          ? tr("Модель удалена с диска", "Model deleted from disk")
          : tr("Модель убрана из списка", "Model removed from list"),
      );
    }
    if (close && dlg.open) dlg.close();
    if (["use", "download"].includes(action)) modelTab = "installed";
    if (result.verified) notify(tr("SHA-256 совпадает", "SHA-256 matches"));
    await refreshModel();
  } catch (e) {
    const err = $("#modelError");
    const msg =
      locale === "ru"
        ? {
            Busy: "Дождитесь завершения операции",
            "Choose a model": "Укажите файл модели",
            "Choose folder": "Укажите полный путь к папке",
            "Expected .gguf": "Выберите файл .gguf",
            "Incomplete GGUF": "Файл скачан не полностью",
            "Expected audio.cpp GGUF · Drama 3 / S2 Pro / GigaEdge":
              "Нужен GGUF для audio.cpp — Drama 3, S2 Pro, GigaEdge или Qwen3-TTS",
            "Resume or cancel the pending download":
              "Возобновите или отмените текущее скачивание",
            "Protected file": "Файл изменился или не подтверждён",
            "Voice changed": "Данные голоса изменились. Обновите страницу.",
            "Model changed": "Файл модели изменился",
            "Invalid settings": "Проверьте путь к папке и параметры",
          }[e.message] || e.message
        : e.message;
    if (err) err.textContent = msg;
    else notify(msg);
  } finally {
    if (button) button.disabled = false;
  }
}
const canClone = (i) =>
  ["fish_drama3", "fish_audio"].includes(i.family) ||
  i.variant?.endsWith("-Base");
const canDesign = (i) =>
  i.family === "fish_drama3" || i.variant === "1.7B-VoiceDesign";
function taskModels(kind) {
  return (modelInfo?.items || []).filter(
    (i) => kind === "speech" || (kind === "clone" ? canClone(i) : canDesign(i)),
  );
}
function quickModels(kind = "speech") {
  if (!modelInfo || modelInfo.external) return openModels();
  const hint = tr("Поиск по установленным моделям", "Search installed models");
  modal(
    tr("Выбор модели", "Choose model"),
    `<label class="search">${icon("search")}<input type="search" id="modelSearch"
      placeholder="${hint}" aria-label="${hint}" autofocus></label>
    <div id="modelPicker" data-kind="${kind}"></div><output id="modelError"></output>`,
  );
  $("#modelSearch").oninput = drawModelPicker;
  drawModelPicker();
}
function drawModelPicker() {
  const root = $("#modelPicker");
  if (!root) return;
  const s = modelInfo,
    items = taskModels(root.dataset.kind);
  const selected = s.target || s.active;
  const blocked = locked() || !!s.pending;
  const query = normal($("#modelSearch").value);
  const terms = query.split(/[\s._-]+/).filter(Boolean);
  const key = JSON.stringify([
    items,
    selected,
    s.phase,
    s.ready,
    blocked,
    query,
  ]);
  if (root.dataset.key === key) return;
  root.dataset.key = key;
  const groups = new Map();
  for (const i of items) {
    const name = ["fish_drama3", "fish_audio"].includes(i.family)
      ? "Fish Audio"
      : i.family === "gigaedge_tts"
        ? "GigaEdge"
        : s.families[i.family];
    const text = normal([name, modelName(i), i.name].join(" "));
    if (!terms.every((term) => text.includes(term))) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(i);
  }
  const row = (i) => {
    const current = i.id === selected;
    const duplicate = items.some(
      (v) => v !== i && modelName(v) === modelName(i),
    );
    return `<button class="modelOption" value="${i.id}" title="${esc(i.file || i.name)}"
      aria-current="${current}" ${blocked ? "disabled" : ""} onclick="pickModel(this.value)">
      <span>${esc(i.variant?.replace("-", " ") || s.families[i.family])}${i.quant ? `<small>${esc(i.quant)}</small>` : ""}
        ${duplicate ? `<em>${esc(i.name)}</em>` : ""}</span>
      ${current ? `<small data-phase="${s.phase}"><i class="led"></i>${phases[s.phase]}</small>` : ""}
      <small>${weight(i.size)}</small>
    </button>`;
  };
  const results = [...groups]
    .map(
      ([name, list]) =>
        `<section><h3>${esc(name)}</h3>${list.map(row).join("")}</section>`,
    )
    .join("");
  const empty = items.length
    ? tr("Модели не найдены", "No matching models")
    : tr(
        "Для этой задачи пока нет установленных моделей.",
        "No installed models for this task yet.",
      );
  root.innerHTML = `<div class="modelResults">${results || `<p role="status">${empty}</p>`}</div>`;
  if (blocked)
    root.insertAdjacentHTML(
      "beforeend",
      `<p>${s.pending ? tr("Проверьте загрузку в менеджере моделей.", "Check the download in Manage models.") : tr("Дождитесь завершения операции", "Wait for the current operation to finish")}</p>`,
    );
  root.insertAdjacentHTML(
    "beforeend",
    `<footer>
    ${modelButton("manage", "settings-2", tr("Управление моделями", "Manage models"), "dlg.close();openModels()")}
    ${s.ready && items.some((i) => i.id === s.active) ? modelButton("release", "power", tr("Выгрузить", "Unload"), "pickModel()") : ""}
  </footer>`,
  );
  if ($("#release")) $("#release").disabled = blocked;
  icons();
}
async function pickModel(id) {
  if (locked() || modelInfo.pending) return drawModelPicker();
  if (id && id === modelInfo.active && modelInfo.ready) return dlg.close();
  const root = $("#modelPicker");
  root.inert = true;
  try {
    await changeModel(id ? "load" : "unload", id ? { id } : {});
  } finally {
    root.inert = false;
  }
}
badge.onclick = () => quickModels();
function modelsPage() {
  ws.innerHTML = `<div class="modelScroll"><section id="modelPanel"><div class="row mmHeader">
 <button id="installedTab" onclick="openModels('installed')">${tr("Установленные", "Installed")}</button>
 <button id="catalogTab" onclick="openModels('catalog')">${tr("Каталог", "Catalog")}</button><span class="grow"></span>
 ${modelButton("mmImport", "plus", tr("Добавить GGUF", "Add GGUF"), "modelPath()")}
 ${modelButton("mmSettings", "settings-2", tr("Настройки", "Settings"), "modelSettings()")}</div>
 <div id="resources"></div><div id="modelList"></div></section></div>`;
  lastPaint = "";
  if (modelInfo) updateModel(modelInfo);
  else refreshModel();
  const target = $("#resources");
  async function measure() {
    if (!target.isConnected) return;
    try {
      if (document.hidden) {
        resourceTimer = setTimeout(measure, 5000);
        return;
      }
      const r = await api("resources"),
        g = r.gpu;
      const bar = (label, used, total) =>
        `<div>${label}<progress max="${total}" value="${used}"></progress><small>${used.toFixed(1)} / ${total.toFixed(1)} GiB</small></div>`;
      target.innerHTML =
        bar("RAM", (r.total - r.free) / 2 ** 30, r.total / 2 ** 30) +
        (g.total
          ? bar("VRAM", (g.total - g.free) / 1024, g.total / 1024)
          : "<small>VRAM —</small>");
    } catch {}
    if (target.isConnected) resourceTimer = setTimeout(measure, 3500);
  }
  clearTimeout(resourceTimer);
  measure();
}
function drawModels() {
  const s = modelInfo,
    installed = modelTab === "installed";
  $("#installedTab").setAttribute("aria-pressed", installed);
  $("#catalogTab").setAttribute("aria-pressed", !installed);
  $("#mmImport").disabled = $("#mmSettings").disabled = locked() || s.external;
  if (s.external) {
    $("#modelList").textContent = tr(
      "Управление на внешнем сервере",
      "Managed by external server",
    );
    return;
  }
  const progress = s.pending
    ? `<div class="mmNotice">${esc(s.catalog.find((c) => c.id === s.pending)?.name)} · ${phases[s.phase]}
 ${s.phase === "download" ? `<progress id="downloadMeter" max="100"></progress><small id="downloadRate"></small><button onclick="changeModel('pause')">${tr("Пауза", "Pause")}</button>` : !locked() ? `<button onclick="changeModel('download',{path:modelInfo.dir,id:modelInfo.pending})">${tr("Продолжить", "Resume")}</button><button onclick="changeModel('cancel')">${tr("Отменить", "Cancel")}</button>` : ""}</div>`
    : "";
  const note = s.error ? `<p class="mmError">${esc(s.error)}</p>` : "";
  $("#modelList").innerHTML =
    note +
    progress +
    (installed
      ? s.items
          .map((i) => {
            const active = (s.target || s.active) === i.id,
              loaded = active && s.ready;
            return `<div class="mmItem row"><div class="grow"><strong>${esc(modelName(i))}</strong>${active ? `<small class="mmStatus">${phases[s.phase]}</small>` : ""}<small title="${esc(i.file)}">${weight(i.size)} · ${esc(i.name)}</small></div>
 <button class="outline" ${locked() ? "disabled" : ""} onclick="changeModel('${loaded ? "unload" : "load"}',{id:'${i.id}'})">${loaded ? tr("Выгрузить", "Unload") : tr("Загрузить", "Load")}</button>
 <button class="removeModel" title="${tr("Удалить модель", "Remove model")}" ${locked() || s.pending ? "disabled" : ""} onclick="confirmWeight('${i.id}')">${icon("trash-2")}</button>
 <button title="${tr("Подробнее", "Details")}" onclick="modelDetails('${i.id}')">${icon("ellipsis")}</button></div>`;
          })
          .join("") ||
        `<div class="mmEmpty">${tr("Добавьте файл GGUF или выберите модель из каталога.", "Add a GGUF file or choose a model from the catalog.")}<button class="outline" onclick="openModels('catalog')">${tr("Открыть каталог", "Browse catalog")}</button></div>`
      : catalogView());
  if (!installed) setupCatalog();
  icons();
}
function modelPath(id) {
  const c = modelInfo.catalog.find((i) => i.id === id);
  modal(
    c ? modelName(c) : tr("Добавить GGUF", "Add GGUF"),
    `<small>${c ? weight(c.size) + " · " + tr("Папка загрузки", "Download directory") : tr("Совместимый с audio.cpp файл Drama 3, S2 Pro, GigaEdge или Qwen3-TTS", "audio.cpp weights for Drama 3, S2 Pro, GigaEdge or Qwen3-TTS")}</small>
 <div class="modelPath"><input id="modelFile" aria-label="Path" value="${c ? esc(modelInfo.dir) : ""}" placeholder=".gguf"><button id="browseFile">${tr("Обзор", "Browse")}</button></div>
 ${c ? catalogDetails(c) : ""}
 <button id="useFile" class="primary">${c ? tr("Скачать и загрузить", "Download and load") : tr("Загрузить", "Load")}</button><output id="modelError"></output>`,
  );
  $("#browseFile").onclick = () => pickPath($("#modelFile"), !!c);
  $("#useFile").onclick = () =>
    changeModel(c ? "download" : "use", {
      path: $("#modelFile").value.trim().replace(/^"|"$/g, ""),
      id,
    });
}
async function pickPath(field, folder) {
  try {
    const r = await api("model", { action: "browse", folder });
    if (r.path) field.value = r.path;
  } catch (e) {
    $("#modelError").textContent = e.message;
  }
}
function modelSettings() {
  const s = modelInfo;
  modal(
    tr("Настройки моделей", "Model settings"),
    `<div class="audioOptions">
 <label>${tr("Загружать последнюю модель при запуске", "Load last model on startup")}<input id="mmAuto" type="checkbox" ${s.auto ? "checked" : ""}></label>
 <label>${tr("Выгружать после простоя", "Unload when idle")}<select id="mmIdle">${[0, 5, 15, 30, 60].map((n) => `<option value="${n}">${n ? n + tr(" мин", " min") : tr("Никогда", "Never")}</option>`).join("")}</select></label>
 <label>${tr("Устройство", "Backend")}<select id="mmBackend"><option value="auto">${tr("Авто", "Auto")}</option><option value="cpu">CPU</option></select></label>
 <small>${tr("В памяти остаётся одна модель. Авто использует GPU текущей сборки.", "One model stays in memory. Auto uses the GPU backend of this build.")}</small>
 <div class="modelPath"><input id="mmDir" value="${esc(s.dir)}"><button onclick="pickPath($('#mmDir'),true)">${tr("Папка", "Folder")}</button></div>
 <button class="primary" id="saveModels">${tr("Сохранить", "Save")}</button><output id="modelError"></output></div>`,
  );
  $("#mmIdle").value = s.idle;
  $("#mmBackend").value = s.backend;
  $("#saveModels").onclick = () =>
    changeModel("settings", {
      auto: $("#mmAuto").checked,
      idle: +$("#mmIdle").value,
      backend: $("#mmBackend").value,
      dir: $("#mmDir").value.trim(),
    });
}
function modelDetails(id) {
  const i = modelInfo.items.find((m) => m.id === id);
  modal(
    modelName(i),
    `<div class="modelMenu"><small style="overflow-wrap:anywhere">${esc(i.file)}</small>
 ${modelButton("useSpeech", "audio-lines", tr("Озвучка", "Text to speech"), "openTask('" + id + "','speech')")}
 ${canDesign(i) ? modelButton("useDesign", "wand-sparkles", tr("Дизайн голоса", "Voice design"), "openTask('" + id + "','design')") : ""}
 ${canClone(i) ? modelButton("useClone", "mic", tr("Клонирование", "Cloning"), "openTask('" + id + "','clone')") : ""}
 ${modelButton("openFolder", "folder-open", tr("Открыть папку", "Open folder"), "changeModel('folder',{id:'" + id + "'})")}
 ${i.catalogId ? modelButton("checkWeight", "shield-check", tr("Проверить SHA-256", "Verify SHA-256"), "verifyWeight('" + id + "')") : ""}
 ${i.id === modelInfo.active ? modelButton("mmTune", "sliders-horizontal", tr("Производительность", "Performance"), "dlg.close();settingsSection='prefEngine';show('settings')") : ""}
 ${modelButton("deleteWeight", "trash-2", tr("Удалить модель…", "Remove model…"), "confirmWeight('" + id + "')")}
 <output id="modelError"></output></div>`,
  );
}
function confirmWeight(id) {
  const i = modelInfo.items.find((m) => m.id === id);
  if (!i || locked() || modelInfo.pending)
    return notify(
      tr("Завершите текущую операцию", "Finish the current operation first"),
    );
  const used = new Set(
    projects.items.flatMap((p) => (p.lines || []).map((l) => l.voice)),
  );
  const linked = voices.filter(
    (v) =>
      v.modelKey === id &&
      v.take &&
      takes.some((t) => t.id === v.take && t.modelKey === id),
  );
  const removable = linked.filter((v) => !used.has(v.id));
  const kept = linked.length - removable.length;
  modal(
    tr("Удалить модель?", "Remove model?"),
    `<div class="removeOptions">
    <strong>${esc(modelName(i))} · ${weight(i.size)}</strong>
    <small>${esc(i.file)}</small>
    <label><input id="eraseWeight" type="checkbox" ${i.owned ? "checked" : ""}>${tr("Удалить GGUF с диска навсегда", "Permanently delete the GGUF from disk")}</label>
    ${
      removable.length
        ? `<label><input id="eraseVoices" type="checkbox">${tr("Удалить голоса, созданные этой моделью", "Delete voices created with this model")} (${removable.length})</label>
      <small>${esc(removable.map((v) => v.name).join(", "))}</small>`
        : ""
    }
    ${kept ? `<small>${tr("Сохранятся голоса из ваших пространств", "Voices kept because they are used in your workspaces")} · ${kept}</small>` : ""}
    <small>${tr("История, дубли и импортированные записи сохранятся.", "History, takes and imported recordings will be kept.")}</small>
    <div class="row"><button autofocus onclick="dlg.close()">${tr("Отмена", "Cancel")}</button>
    <button class="primary" id="deleteConfirm"></button></div><output id="modelError"></output></div>`,
  );
  const erase = $("#eraseWeight"),
    purge = $("#eraseVoices"),
    button = $("#deleteConfirm");
  function sync() {
    button.textContent = erase.checked
      ? tr("Удалить с диска", "Delete from disk")
      : tr("Убрать из списка", "Remove from list");
    button.classList.toggle("danger", erase.checked || !!purge?.checked);
  }
  erase.onchange = sync;
  if (purge) purge.onchange = sync;
  sync();
  button.onclick = () =>
    changeModel(erase.checked ? "delete" : "forget", {
      id,
      confirm: i.name,
      confirmPath: erase.checked ? i.file : undefined,
      voiceIds: purge?.checked ? removable.map((v) => v.id) : [],
    });
}
async function verifyWeight(id) {
  $("#checkWeight").disabled = true;
  $("#modelError").textContent = phases.verify;
  await changeModel("verify", { id });
}
pollModel();
