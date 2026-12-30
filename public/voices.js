// Voice origin is independent from the model currently reading a line.
const sourceNames = () => ({
  ...Object.fromEntries(allProfiles.map((p) => [p.family, p.name])),
  import: tr("Аудиозапись", "Recording"),
});
function originOf(v) {
  const key = v?.source || (v?.description ? defaultFamily : "import");
  return Object.hasOwn(sourceNames(), key) ? key : "import";
}
const voiceGroups = {
  get references() {
    return tr("Пользовательские голоса", "Custom voices");
  },
  ...Object.fromEntries(
    allProfiles
      .filter((p) => p.speakers)
      .map((p) => [p.key, p.voiceGroup || p.name]),
  ),
};
const voiceGroup = (v) =>
  v.builtin ? speakerInfo[v.id].profile : "references";
const sourceLabel = (v) => sourceNames()[originOf(v)];
const builtinStars = new Set(storage.data.settings.guppyBuiltinStars || []);
const speakerInfo = Object.fromEntries(
  allProfiles.flatMap((p) =>
    Object.entries(p.speakers || {}).map(([id, speaker]) => [
      id,
      { ...speaker, profile: p.key, source: p.family },
    ]),
  ),
);
function builtIn(id) {
  const speaker = speakerInfo[id];
  if (!speaker) return "";
  const name = localized(speaker.name);
  return Array.isArray(speaker.name)
    ? name +
        " · " +
        (speaker.female ? tr("Женский", "Female") : tr("Мужской", "Male"))
    : name;
}
function speakerLabel(id) {
  const { language, female } = speakerInfo[id];
  if (!language)
    return female ? tr("Женский", "Female") : tr("Мужской", "Male");
  const lang = new Intl.DisplayNames([locale], { type: "language" }).of(
    language,
  );
  return (
    (female ? tr("Женский", "Female") : tr("Мужской", "Male")) + " · " + lang
  );
}
const previewUrl = (id) =>
  "/previews/" + speakerInfo[id].source + "/" + id + ".mp3";
function stockVoices() {
  const installed = new Set(modelInfo?.items?.map((i) => itemProfile(i).key));
  return Object.entries(speakerInfo)
    .filter(([, s]) => installed.has(s.profile))
    .map(([id, s]) => ({
      id,
      name: localized(s.name),
      description: speakerLabel(id),
      builtin: true,
      source: s.source,
      favorite: builtinStars.has(id),
    }));
}
let scope = "all",
  groupFilter = "all",
  creation = "design",
  sideTab = "tags";
const folded = new Set();
function segments(items, current, handler) {
  return (
    '<div class="segments">' +
    Object.entries(items)
      .map(
        ([k, v]) =>
          `<button aria-pressed="${current === k}" onclick="${handler}('${k}')">${v}</button>`,
      )
      .join("") +
    "</div>"
  );
}
const stock = (id) => Object.hasOwn(speakerInfo, id);
function star(v) {
  const label = tr("Избранное", "Favorite");
  return `<button class="voiceStar" title="${label}" aria-label="${label}" aria-pressed="${!!v.favorite}" onclick="toggleVoiceStar('${v.id}',this)">${icon("star")}</button>`;
}
async function toggleVoiceStar(id, btn) {
  btn.disabled = true;
  try {
    if (stock(id)) {
      if (builtinStars.has(id)) builtinStars.delete(id);
      else builtinStars.add(id);
      storage.set("guppyBuiltinStars", [...builtinStars]);
    } else {
      const v = get(id);
      Object.assign(v, await api("manage", { id, favorite: !v.favorite }));
    }
    if ($("#findVoice")) drawChoices();
    if (page === "library") collection($("#query").value);
  } catch (e) {
    notify(e.message);
  } finally {
    btn.disabled = false;
  }
}
function switchScope(k) {
  scope = k;
  folder = "all";
  collection($("#query").value);
}
function foldSource(k) {
  if (folded.has(k)) folded.delete(k);
  else folded.add(k);
  collection($("#query").value);
}
function resetLibrary() {
  scope = folder = groupFilter = "all";
  folded.clear();
}
function filterFolder(id) {
  folder = folder === id ? "all" : id;
  collection($("#query").value);
}
function folderName(v) {
  return folders.names.find((f) => f.id === folders.map[v.id])?.name || "";
}
function matchesVoice(v, q) {
  return normal(
    [
      v.name,
      v.description,
      v.text,
      sourceLabel(v),
      voiceGroups[voiceGroup(v)],
      folderName(v),
      v.quant,
    ].join(" "),
  ).includes(normal(q));
}
function library(q) {
  const all = [...voices, ...stockVoices()];
  const names = voiceGroups;
  const container = $(".voiceShelf"),
    y = container?.scrollTop || 0;
  const search = $("#query");
  $("#total").textContent = all.length;
  ws.innerHTML = `<div class="voiceShelf"><div class="shelfTools row">
 ${segments({ all: tr("Все", "All"), mine: tr("Мои", "Mine"), stock: tr("Встроенные", "Built-in"), fav: tr("Избранное", "Favorites") }, scope, "switchScope")}
 <span class="grow"></span><label class="search" id="voiceSearch">${icon("search")}</label>
 <label class="originFilter">${icon("filter")}<select id="voiceOrigin" aria-label="${tr("Модели", "Models")}"><option value="all">${tr("Все модели", "All models")}</option>${Object.keys(
   names,
 )
   .filter((k) => all.some((v) => voiceGroup(v) === k) || groupFilter === k)
   .map((k) => `<option value="${k}">${names[k]}</option>`)
   .join("")}</select></label>
 <button id="folderMenu" title="${tr("Папки", "Folders")}" onclick="folderMenu()">${icon("folder-cog")}</button></div>
 ${folder !== "all" ? `<button class="folderChip" onclick="filterFolder('all')">${icon("folder")}${esc(folders.names.find((f) => f.id === folder)?.name)}${icon("x")}</button>` : ""}
 <div id="voiceGroups"></div></div>`;
  $("#voiceSearch").append(search);
  search.placeholder = tr("Найти голос", "Find a voice");
  search.oninput = () => drawGroups(search.value);
  $("#voiceOrigin").value = groupFilter;
  $("#voiceOrigin").onchange = (e) => {
    groupFilter = e.target.value;
    folder = "all";
    folded.delete(groupFilter);
    collection(search.value);
  };
  function drawGroups(term) {
    const area = $("#voiceGroups");
    clearWaves(area);
    const list = all.filter(
      (v) =>
        (scope === "all" ||
          (scope === "mine" && !v.builtin) ||
          (scope === "stock" && v.builtin) ||
          (scope === "fav" && v.favorite)) &&
        (folder === "all" || folders.map[v.id] === folder) &&
        (groupFilter === "all" || voiceGroup(v) === groupFilter) &&
        matchesVoice(v, term),
    );
    area.innerHTML =
      Object.keys(names)
        .map((k) => {
          const group = list.filter((v) => voiceGroup(v) === k);
          if (!group.length) return "";
          const hide = folded.has(k) && !term && folder === "all";
          const dirs = folders.names.filter((f) =>
            group.some((v) => folders.map[v.id] === f.id),
          );
          return `<section class="voiceGroup"><div class="row"><button class="foldVoice" onclick="foldSource('${k}')">${icon(hide ? "chevron-right" : "chevron-down")}${names[k]}<small>${group.length}</small></button>
 ${!hide && folder === "all" ? dirs.map((f) => `<button class="folderChip" onclick="filterFolder('${f.id}')">${icon("folder")}${esc(f.name)}</button>`).join("") : ""}</div>
 ${
   hide
     ? ""
     : `<div class="voiceTiles">${group
         .map(
           (
             v,
           ) => `<article><div class="row"><button class="vname" title="${esc(v.description || v.text || v.name)}" onclick="${v.builtin ? "pickLibraryVoice" : "openVoice"}('${v.id}')">${avatar(v.id)}<b>${esc(v.name)}</b></button><span class="grow"></span>${star(v)}
 ${v.builtin ? "" : `<button class="manage" title="${tr("Изменить", "Edit")}" onclick="openVoice('${v.id}')">${icon("ellipsis")}</button>`}</div>
 ${v.builtin ? wave(v) : wave(v, "", "voices")}
 <div class="row foot"><small>${esc(v.builtin ? speakerLabel(v.id) : folderName(v) || v.quant || v.description || v.text)}</small><button onclick="pickLibraryVoice('${v.id}')">${tr("В озвучку", "Use voice")}${icon("arrow-up-right")}</button></div></article>`,
         )
         .join("")}</div>`
 }
 </section>`;
        })
        .join("") ||
      `<div class="mmEmpty">${tr("Голоса не найдены", "No voices found")}<button class="outline" onclick="resetLibrary();show('library')">${tr("Сбросить фильтры", "Reset filters")}</button></div>`;
    initWaves();
    icons();
  }
  drawGroups(q);
  $(".voiceShelf").scrollTop = y;
}
function folderMenu() {
  modal(
    tr("Папки", "Folders"),
    `<div class="modelMenu"><button onclick="editFolder('add')">${icon("folder-plus")}${tr("Создать папку", "New folder")}</button>
 ${folders.names.map((f) => `<div class="row"><button onclick="dlg.close();filterFolder('${f.id}')">${icon("folder")}${esc(f.name)}</button><button title="${tr("Переименовать", "Rename")}" onclick="folder='${f.id}';editFolder('rename')">${icon("pencil")}</button><button title="${tr("Удалить", "Delete")}" onclick="folder='${f.id}';dlg.close();editFolder('remove')">${icon("trash-2")}</button></div>`).join("")}</div>`,
  );
}
function openVoice(id) {
  const v = get(id);
  editVoice(v);
  $("#editVoice").insertAdjacentHTML(
    "beforebegin",
    `<small>${esc([sourceLabel(v), v.variant, v.quant, v.seed != null ? "Seed " + v.seed : ""].filter(Boolean).join(" · "))}</small>${wave(v, "", "voices")}`,
  );
  $(".colors").insertAdjacentHTML(
    "beforebegin",
    `${
      !v.take
        ? `<label>${tr("Источник", "Origin")}<select id="manualOrigin">${Object.entries(
            sourceNames(),
          )
            .map(
              ([k, n]) =>
                `<option value="${k}" ${k === originOf(v) ? "selected" : ""}>${n}</option>`,
            )
            .join("")}</select></label>`
        : ""
    }<details><summary>${tr("Текст и параметры", "Transcript and parameters")}</summary><small>${esc(v.description)}<br>${esc(v.text)}<br>${esc(
      Object.entries(v.sampling || {})
        .map(([k, n]) => k + " " + n)
        .join(" · "),
    )}</small></details>`,
  );
  initWaves();
  icons();
}
function editInstruction() {
  const design = currentProfile().inlineDesign;
  const line = lines[active];
  modal(
    design
      ? tr("Описание голоса", "Voice description")
      : tr("Стиль речи", "Speaking style"),
    `<form><textarea id="qInstruction" rows="4" maxlength="500" autofocus
      placeholder="${design ? tr("Тёплый низкий голос рассказчика", "Warm, deep narrator voice") : tr("Тихо и радостно", "Quiet and joyful")}">${esc(instruction(line))}</textarea>
      <button class="primary">${tr("Применить", "Apply")}</button></form>`,
  );
  $("dialog form").onsubmit = (e) => {
    e.preventDefault();
    setAssignment(line, { instruction: $("#qInstruction").value.trim() });
    dlg.close();
    persist();
    turns();
  };
}
function picker() {
  if (currentProfile().inlineDesign) return editInstruction();
  modal(
    tr("Выберите голос", "Choose a voice"),
    `<small class="voiceContext">${tr("Озвучивает", "Using")} · ${sourceNames()[family()]}</small>
 <input id="findVoice" type="search" placeholder="${tr("Найти голос", "Find voice")}"><div id="choices"></div>
 ${!usesReference() ? "" : `<div class="row"><button onclick="dlg.close();creation='design';show('design')">${icon("wand-sparkles")}${tr("Создать голос", "Create voice")}</button><button onclick="importVoice()">${icon("upload")}${tr("Импорт WAV", "Import WAV")}</button></div>`}`,
  );
  $("#findVoice").oninput = drawChoices;
  drawChoices();
  $("#findVoice").focus();
}
function drawChoices() {
  listener?.pause();
  const q = $("#findVoice").value,
    group = usesReference() ? "references" : currentProfile().key,
    id = assigned(lines[active]);
  const list = (
    usesReference()
      ? voices
      : stockVoices().filter((v) => voiceGroup(v) === group)
  ).filter((v) => matchesVoice(v, q));
  const sections = [
    [tr("Избранное", "Favorites"), list.filter((v) => v.favorite)],
    [voiceGroups[group], list.filter((v) => !v.favorite)],
  ];
  const row = (v) =>
    `<div class="row pickVoice"><button class="select" onclick="choose('${v.id}')">
      ${avatar(v.id)}<span>${esc(v.name)}${v.builtin ? `<small>${esc(speakerLabel(v.id))}</small>` : ""}</span>${v.id === id ? icon("check") : ""}</button>
      ${v.id ? star(v) + `<button class="audition" title="${tr("Воспроизвести / пауза", "Play / pause")}" onclick="audition(this,'${v.id}')">${icon("play")}</button>` : ""}</div>`;
  $("#choices").innerHTML =
    (!q && currentProfile().reference === "optional"
      ? row({ id: "", name: tr("Голос модели", "Model voice") })
      : "") +
      sections
        .filter(([, items]) => items.length)
        .map(
          ([title, items]) =>
            `<details open><summary>${title} · ${items.length}</summary>${items.map(row).join("")}</details>`,
        )
        .join("") || tr("Нет совпадений", "No matches");
  icons();
}
function pickLibraryVoice(id) {
  const builtin = stock(id);
  const compatible = (i) =>
    builtin ? itemProfile(i).key === speakerInfo[id].profile : canClone(i);
  if (
    (activeItem() && compatible(activeItem())) ||
    (modelInfo?.external && !builtin)
  )
    return choose(id);
  const list = (modelInfo?.items || []).filter(compatible);
  modal(
    tr("Выберите модель озвучки", "Choose a synthesis model"),
    `<p>${builtin ? tr("Выберите модель со встроенным голосом.", "Choose a model with this built-in voice.") : tr("Для референса нужна модель с клонированием.", "A reference needs a cloning model.")}</p><div class="modelMenu">${list.map((i) => `<button onclick="loadForVoice('${i.id}','${id}')">${icon("box")}${esc(modelName(i))}</button>`).join("")}<button onclick="dlg.close();openModels('catalog')">${icon("download")}${tr("Каталог", "Catalog")}</button></div><output id="modelError"></output>`,
  );
}
async function loadForVoice(key, id) {
  const line = lines[active],
    owner = project;
  if (locked())
    return ($("#modelError").textContent = tr(
      "Дождитесь очереди",
      "Wait for the queue",
    ));
  try {
    await api("model", { action: "load", id: key });
    dlg.close();
    await refreshModel();
    while (modelInfo.changing) {
      await new Promise((r) => setTimeout(r, 700));
      await refreshModel();
    }
    if (!modelInfo.ready || modelInfo.active !== key)
      throw Error(
        modelInfo.error || tr("Модель недоступна", "Model unavailable"),
      );
    if (owner === project && lines.includes(line) && page === "library") {
      active = lines.indexOf(line);
      choose(id);
    }
  } catch (e) {
    notify(e.message);
  }
}

function modelField(kind) {
  const id = modelInfo?.target || modelInfo?.active;
  const current = taskModels(kind).find((i) => i.id === id);
  const title = current
    ? modelName(current)
    : modelInfo?.external
      ? "Drama 3"
      : tr("Выбрать модель", "Choose model");
  return `<label class="modelField">${tr("Модель", "Model")}
    <button class="taskModel" title="${esc(title)}" value="${current?.id || ""}" aria-haspopup="dialog"
      onclick="quickModels('${kind}')" ${modelInfo?.external ? "disabled" : ""}>
      <span>${esc(current?.variant ? modelTitle(current) : title)}</span>${current?.variant ? `<small>${esc(current.quant)}</small>` : ""}${icon("chevron-down")}
    </button></label>`;
}
function sideView(k, open = true) {
  if (!$("#cuePane")) return;
  if (usesCues()) sideTab = k;
  const params = !usesCues() || sideTab === "params";
  $("#cuePane").hidden = params;
  $("#sampling").hidden = !params;
  $("#controls").setAttribute("aria-expanded", params);
  $("#cueTab").setAttribute("aria-pressed", !params);
  if (open) {
    if (localStorage.hideTags === "1") panel("hideTags");
    if (innerWidth < 851) $("aside").classList.add("pop");
  }
}
function setupSide() {
  const pane = $("aside"),
    cues = document.createElement("div");
  cues.id = "cuePane";
  cues.append(...pane.childNodes);
  pane.append(cues);
  pane.insertAdjacentHTML(
    "afterbegin",
    `<div class="row taskHead">${modelField("speech")}<button id="tagToggle" onclick="panel('hideTags')">${icon("panel-right")}</button><button class="close" onclick="this.closest('aside').classList.remove('pop')">${icon("x")}</button></div><div class="segments" id="sideTabs"><button id="cueTab" onclick="sideView('tags')">${tr("Аудиотеги", "Audio tags")}</button></div>`,
  );
  positionTagToggle();
  $("#sideTabs").append($("#controls"));
  pane.append($("#sampling"));
  $("#controls").onclick = () => sideView("params");
  $("#mobileTags").onclick = () => sideView(!usesCues() ? "params" : sideTab);
  $("#mobileTags").innerHTML =
    icon("sliders-horizontal") +
    (usesCues() ? tr("Модель и теги", "Model & tags") : tr("Модель", "Model"));
  sideView(sideTab, false);
}
function creationPage() {
  if (creation === "clone") {
    ws.innerHTML =
      '<div class="scroll full"><div class="designer"></div></div>';
    voiceForm(null, $(".designer"));
  } else if (currentProfile().design) design();
  else
    ws.innerHTML = `<div class="scroll full"><div class="designer"><h2>${tr("Дизайн голоса", "Voice design")}</h2><p>${tr("Выберите модель, которая создаёт голос по описанию. Для готовой записи перейдите в «Клонирование».", "Choose a compatible model to design a voice from a description, or open Cloning to use a recording.")}</p></div></div>`;
  $(".designer").insertAdjacentHTML(
    "afterbegin",
    `<div class="createHeader">${segments({ design: tr("Дизайн голоса", "Voice design"), clone: tr("Клонирование", "Cloning") }, creation, "createTab")}${modelField(creation)}</div>`,
  );
}
function createTab(k) {
  if (creation === k && page === "design") return;
  creation = k;
  show("design");
}
async function openTask(id, kind) {
  if (locked()) return notify(tr("Дождитесь очереди", "Wait for the queue"));
  const owner = project;
  try {
    await api("model", { action: "load", id });
    dlg.close();
    await refreshModel();
    while (modelInfo.changing) {
      await new Promise((r) => setTimeout(r, 700));
      await refreshModel();
    }
    if (modelInfo.active !== id || !modelInfo.ready)
      throw Error(
        modelInfo.error || tr("Модель недоступна", "Model unavailable"),
      );
    if (page !== "models" || owner !== project) return;
    if (kind === "speech") show("speech");
    else createTab(kind);
  } catch (e) {
    notify(e.message);
  }
}
