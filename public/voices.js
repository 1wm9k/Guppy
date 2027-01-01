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
      .map((p) => [p.speakerGroupKey, p.voiceGroup || p.name]),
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
      { ...speaker, profile: p.speakerGroupKey, source: p.family },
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
  const gender=typeof female==="boolean"?(female?tr("Женский","Female"):tr("Мужской","Male")):"";
  const lang=language?new Intl.DisplayNames([locale],{type:"language"}).of(language):"";
  return [gender,lang].filter(Boolean).join(" · ")||tr("Встроенный голос","Built-in voice");
}
const hasStockPreview=id=>!!speakerInfo[id]&&speakerInfo[id].preview!==false;
const previewUrl = (id) =>
  "/previews/" + speakerInfo[id].source + "/" + id + ".mp3";
function stockVoices() {
  const installed = new Set(modelInfo?.items?.map((i) => itemProfile(i).speakerGroupKey));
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
  const label=tr("Избранное","Favorite"),pending=!v.builtin&&voiceManagementFieldPending(v.id,"favorite"),title=pending?tr("Избранное: ждём подтверждения","Favorite: waiting for confirmation"):label;
  return `<button class="voiceStar" data-voice-star="${esc(v.id)}" title="${title}" aria-label="${label}" aria-pressed="${!!v.favorite}" aria-busy="${pending}" ${pending?"disabled":""} onclick="toggleVoiceStar('${v.id}',this)">${icon("star")}</button>`;
}
async function toggleVoiceStar(id, btn) {
  if(!stock(id)&&voiceManagementFieldPending(id,"favorite")){syncVoiceManagementStars(id);return;}
  btn.disabled = true;
  try {
    if (stock(id)) {
      if (builtinStars.has(id)) builtinStars.delete(id);
      else builtinStars.add(id);
      storage.set("guppyBuiltinStars", [...builtinStars]);
    } else {
      const v=get(id),change={favorite:!v.favorite};
      await requestVoiceManagement(v,change);
    }
    if ($("#findVoice")) drawChoices();
    if (page === "library") collection($("#query").value);
  } catch (e) {
    notify(e.message);
  } finally {
    btn.disabled=!stock(id)&&voiceManagementFieldPending(id,"favorite");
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
  const v = get(id), sourceTake=takes.find(t=>t.id===v.take);
  editVoice(v);
  $("#editVoice").insertAdjacentHTML(
    "beforebegin",
    `<small>${esc([sourceLabel(v), v.variant, v.quant, v.seed != null ? "Seed " + v.seed : ""].filter(Boolean).join(" · "))}</small><div class="voiceIdentity"><small>${tr("Идентификатор записи", "Recording ID")}</small><code>${esc(v.id)}</code></div>${technicalVoiceName(v.name)?`<small>${tr("Имя похоже на техническое. Можно изменить имя, идентификатор останется прежним.","The name looks technical. You can rename it without changing the recording ID.")}</small>`:""}${wave(v, "", "voices")}`,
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
    }${!v.text ? `<label>${tr("Добавить расшифровку", "Add transcript")}<textarea id="missingTranscript" maxlength="4000"></textarea></label>${cloneModeKey()&&!wavOnly()?`<small>${esc(cloneModeLabel(false)+tr(" требует точной расшифровки. Для клонирования без неё выберите «"," needs the exact transcript. For cloning without it, select “")+cloneModeLabel(true)+tr("» в редакторе.","” in the editor.")+(currentProfile().cosyCrossClone?tr(" Реплики со стилем не требуют расшифровки."," Lines with style do not need a transcript."):""))}</small>`:""}` : ""}<details><summary>${tr("Текст и параметры", "Transcript and parameters")}</summary><small>${esc(v.description)}<br>${esc(v.text)}<br>${esc(
      Object.entries(v.sampling || {})
        .filter(([k])=>!["ultimate_clone","cross_lingual"].includes(k)||takeCloneModeKey(sourceTake)===k)
        .map(([k, n]) => ["x_vector_only_mode","ultimate_clone","cross_lingual"].includes(k) ? takeCloneModeCaption(sourceTake)+cloneModeLabel(k==="ultimate_clone"?n!==true:n===true,k) : k + " " + n)
        .join(" · "),
    )}</small></details>`,
  );
  trackVoiceDraft($("#editVoice"),"edit");
  initWaves();
  icons();
}
function editInstruction() {
  const profile=currentProfile(),design=profile.inlineDesign;
  const line = lines[active];
  const styleHint=profile.ultimateClone&&cloneModeEnabled()&&assigned(line)
    ? `<small>${tr("Ultimate Clone не сочетает референс со стилем. Для стиля с записью выберите «Только WAV».","Ultimate Clone cannot combine a reference with style. For style with a recording, select WAV only.")}</small>`
    : profile.cosyCrossClone ? `<small>${tr("Реплика со стилем использует отдельный режим без расшифровки.","A line with style uses a separate mode without a transcript.")}</small>` : "";
  modal(
    design
      ? tr("Описание голоса", "Voice description")
      : tr("Стиль речи", "Speaking style"),
    `<form><textarea id="qInstruction" rows="4" maxlength="500" autofocus
      placeholder="${design ? tr("Тёплый низкий голос рассказчика", "Warm, deep narrator voice") : tr("Тихо и радостно", "Quiet and joyful")}">${esc(instruction(line))}</textarea>${styleHint}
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
// These adapters always need words alongside a reference recording. Conditional
// instruct paths (CosyVoice / VoxCPM) remain selectable without a transcript.
function needsReferenceText(voice, p = currentProfile(), values = sampling) {
  if(!voice||voice.text?.trim())return false;
  // CosyVoice's existing style path is chosen per line. A textless voice
  // must remain selectable in either ordinary mode; runBatch validates lines.
  if(p.cosyCrossClone)return false;
  if(cloneModeKey(p))return !wavOnly(p,values);
  return p.adapter === "fish" || (["reference", "hybrid"].includes(p.adapter) && !p.transcriptOptional);
}
function picker() {
  if (currentProfile().inlineDesign) return editInstruction();
  const modeKey=cloneModeKey();
  modal(
    tr("Выберите голос", "Choose a voice"),
    `<small class="voiceContext">${tr("Озвучивает", "Using")} · ${sourceNames()[family()]}</small>
 ${modeKey ? cloneModeField("pickerCloneMode") : ""}<input id="findVoice" type="search" placeholder="${tr("Найти голос", "Find voice")}"><div id="choices"></div>
 ${!usesReference() ? "" : `<div class="row"><button onclick="dlg.close();creation='${currentProfile().design ? "design" : "clone"}';show('design')">${icon("wand-sparkles")}${tr("Создать голос", "Create voice")}</button><button onclick="importVoice()">${icon("upload")}${tr("Импорт WAV", "Import WAV")}</button></div>`}`,
  );
  $("#findVoice").oninput = drawChoices;
  const mode=$("#pickerCloneMode");
  if(mode){
    syncCloneModeField(mode,wavOnly());
    mode.oninput=()=>{
      const field=$("#"+modeKey);
      if(field){field.value=mode.value;field.dispatchEvent(new Event("input",{bubbles:true}));}
      else{sampling[modeKey]=cloneModeValueForWav(currentProfile(),mode.value==="wav");syncCloneModeField(mode,wavOnly());persist();drawChoices();}
    };
  }
  drawChoices();
  $("#findVoice").focus();
}
function drawChoices() {
  listener?.pause();
  const q = $("#findVoice").value,
    profile = currentProfile(),
    group = profile.speakerGroupKey,
    id = assigned(lines[active]);
  const list = [
    ...(profile.reference ? voices : []),
    ...(profile.speakers ? stockVoices().filter((v) => voiceGroup(v) === group) : []),
  ].filter((v) => matchesVoice(v, q));
  const sections = [
    [tr("Избранное", "Favorites"), list.filter((v) => v.favorite)],
    [voiceGroups[group], list.filter((v) => v.builtin && !v.favorite)],
    [voiceGroups.references, list.filter((v) => !v.builtin && !v.favorite)],
  ];
  const referenceHint = v => {
    if (!v.id || v.text?.trim()) return "";
    if (profile.cosyCrossClone && !wavOnly(profile) && !String(instruction(lines[active],profile)||"").trim())
      return tr("Нужен текст для Zero-shot", "Needs transcript for Zero-shot");
    return needsReferenceText(v) ? tr("Нужна расшифровка", "Needs transcript") : "";
  };
  const row = (v) => {
    const hint = v.builtin ? speakerLabel(v.id) : referenceHint(v);
    return `<div class="row pickVoice"><button class="select" onclick="choose('${v.id}')">
      ${avatar(v.id)}<span>${esc(v.name)}${hint ? `<small>${esc(hint)}</small>` : ""}</span>${v.id === id ? icon("check") : ""}</button>
      ${v.id ? star(v) + (!v.builtin||hasStockPreview(v.id)?`<button class="audition" title="${tr("Воспроизвести / пауза", "Play / pause")}" onclick="audition(this,'${v.id}')">${icon("play")}</button>`:"") : ""}</div>`;
  };
  $("#choices").innerHTML =
    (!q && profile.reference === "optional" && !profile.speakers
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
    builtin ? itemProfile(i).speakerGroupKey === speakerInfo[id].profile : canClone(i);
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
// A model ACK describes backend state. It is not permission to dismiss,
// navigate or assign a voice in a view opened after the original request.
async function loadFromModal(key, sameView, onReady) {
  const owner=currentModalOwner();
  const canFinish=()=>sameView()&&!dlg.open&&modalGeneration===owner;
  let handoff=false;
  try {
    await api("model", { action: "load", id: key });
    const stillHere=ownsModal(owner)&&sameView();
    if(!stillHere){await refreshModel();return;}
    dlg.close();
    handoff=true;
    if(!await refreshModelForHandoff(canFinish)||!canFinish())return;
    while (modelInfo.changing) {
      await new Promise((r) => setTimeout(r, 700));
      if(!canFinish())return;
      if(!await refreshModelForHandoff(canFinish)||!canFinish())return;
    }
    if (!modelInfo.ready || modelInfo.active !== key)
      throw Error(modelInfo.error || tr("Модель недоступна", "Model unavailable"));
    onReady();
  } catch (e) {
    if(sameView()&&(ownsModal(owner)||(handoff&&canFinish())))notify(e.message);
  }
}
function loadForVoice(key, id) {
  const line=lines[active], owner=project, view=$("#query");
  if(locked())return ($("#modelError").textContent=tr("Дождитесь очереди","Wait for the queue"));
  return loadFromModal(key,()=>page==="library"&&project===owner&&lines[active]===line&&
    view!==null&&$("#query")===view,()=>choose(id));
}

function modelField(kind) {
  const id = modelInfo?.target || modelInfo?.active;
  const current = taskModels(kind).find((i) => i.id === id);
  const title = current
    ? modelName(current)
    : modelInfo?.external && !["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(kind)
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
  const sampling=$("#sampling"),controls=$("#controls");
  const params = !!sampling&&(!usesCues() || sideTab === "params");
  $("#cuePane").hidden = !usesCues()||params;
  if(sampling)sampling.hidden = !params;
  controls?.setAttribute("aria-expanded", params);
  $("#cueTab").setAttribute("aria-pressed", usesCues()&&!params);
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
  const controls=$("#controls"),sampling=$("#sampling");
  if(controls&&sampling) {
    $("#sideTabs").append(controls);
    pane.append(sampling);
    controls.onclick=()=>sideView("params");
  } else if(!usesCues())$("#sideTabs").hidden=true;
  $("#mobileTags").onclick = () => sideView(!usesCues() ? "params" : sideTab);
  $("#mobileTags").innerHTML =
    icon("sliders-horizontal") +
    (usesCues() ? tr("Модель и теги", "Model & tags") : tr("Модель", "Model"));
  sideView(sideTab, false);
}
// Local voice forms are explicit-save drafts, not workspace autosaves.
// Track the actual live DOM/File only; never persist or upload a draft.
function inlineVoiceDraft(){return document.querySelector(".cloneForm[data-voice-draft]");}
function voiceEditDraftValue(form){
  return JSON.stringify([form.querySelector("input")?.value,form.querySelector("select")?.value,
    form.querySelector("#manualOrigin")?.value,form.querySelector("#missingTranscript")?.value,
    form.querySelector(".colors [aria-pressed=true]")?.dataset.h]);
}
function trackVoiceDraft(form,kind){
  form.dataset.voiceDraft=kind;
  if(kind==="edit")form.voiceDraftBaseline=voiceEditDraftValue(form);
  if(form.contains(document.activeElement))form.voiceDraftFocus=document.activeElement;
  form.addEventListener("focusin",e=>{form.voiceDraftFocus=e.target;});
  for(const event of ["input","change"])form.addEventListener(event,()=>{form.voiceDraftAcknowledged=false;});
}
function voiceDraftChanged(form){
  if(!form?.isConnected||form.voiceDraftAcknowledged)return false;
  if(form.voiceDraftSaving)return true;
  if(form.dataset.voiceDraft==="edit")return form.voiceDraftBaseline!==voiceEditDraftValue(form);
  const fields=form.elements,changed=field=>field&&field.value!==field.defaultValue;
  // Model-dependent default sample text may change without a user edit.
  // A selected File, even without words yet, is part of the manual draft.
  return !!(changed(fields.title)||changed(fields.words)||changed(fields.sample)||fields.wav?.files.length);
}
function acknowledgeVoiceDraft(form){form.voiceDraftAcknowledged=true;form.voiceDraftSaving=false;}
function voiceDraftSavingNotice(){notify(tr("Сохраняем голос. Дождитесь подтверждения.","Saving voice. Wait for confirmation."));}
function voiceModalSaving(){return !!document.querySelector("dialog[open] form[data-voice-draft]")?.voiceDraftSaving;}
window.addEventListener("beforeunload",e=>{
  for(const form of document.querySelectorAll("form[data-voice-draft]")){
    const modal=form.closest("dialog");
    if((!modal||modal.open)&&voiceDraftChanged(form)){e.preventDefault();e.returnValue="";return;}
  }
});
let leavingVoiceDraft=null,voiceDraftPrompt=null;
function needsVoiceDraftLeave(form=inlineVoiceDraft()){return !!form&&form!==leavingVoiceDraft&&voiceDraftChanged(form);}
function leaveVoiceDraft(action){
  const form=inlineVoiceDraft();
  if(!needsVoiceDraftLeave(form))return action();
  // A submitted library write cannot safely be discarded while its server
  // result is unknown. A failed response leaves the original form intact.
  if(form.voiceDraftSaving){voiceDraftSavingNotice();return false;}
  if(voiceDraftPrompt)return false;
  const active=document.activeElement;
  const focus=active?.closest("dialog[open]")?active:form.voiceDraftFocus||active;
  const selection=typeof focus?.selectionStart==="number"?[focus.selectionStart,focus.selectionEnd,focus.selectionDirection]:null;
  const restore=()=>{
    if(!focus?.isConnected||focus.disabled)return;
    focus.focus({preventScroll:true});
    if(selection)try{focus.setSelectionRange(...selection);}catch{}
  };
  voiceDraftPrompt=form;
  return ask(tr("Черновик голоса не сохранён. Уйти и отбросить изменения?","Voice draft isn't saved. Leave and discard changes?"),
    tr("Отбросить","Discard"),true,tr("Остаться","Stay"),true).then(yes=>{
    if(inlineVoiceDraft()!==form||!form.isConnected)return false;
    if(!yes){restore();return false;}
    if(form.voiceDraftSaving){voiceDraftSavingNotice();restore();return false;}
    leavingVoiceDraft=form;
    try{return action();}finally{leavingVoiceDraft=null;}
  }).finally(()=>{voiceDraftPrompt=null;});
}

// A retained last-TTS profile is useful for editor preferences, but does
// not establish the capability or readiness of the currently selected model.
function voiceFormProfile(){
  const active=modelInfo?.items?.find(i=>i.id===modelInfo.active);
  return itemProfile(active||modelInfo)||currentProfile();
}
function voicePreviewGate(kind){
  const s=modelInfo,need=kind==="clone"?tr("Для пробы нужна модель с клонированием.","Preview needs a cloning model."):tr("Для пробы нужна модель с дизайном голоса.","Preview needs a voice-design model.");
  const choose=kind==="clone"?tr("Выбрать модель клонирования","Choose cloning model"):tr("Выбрать модель дизайна","Choose voice-design model");
  if(generationRecoveryBlocked())return {action:"wait",label:tr("Очередь на паузе","Queue paused"),hint:recoveryDetail()};
  if(modelCommandPending())return {action:"wait",label:tr("Дождитесь операции","Wait for the operation"),hint:modelCommandHint()};
  if(!s)return {action:"wait",label:tr("Проверяем модель…","Checking model…"),hint:need};
  if(busy||s.busy||s.changing||(s.target&&s.target!==s.active)||s.pending||s.verification||["loading","verify","download"].includes(s.phase))return {action:"wait",label:tr("Дождитесь операции","Wait for the operation"),hint:tr("Дождитесь завершения текущей задачи или загрузки модели.","Wait for the current task or model load to finish.")};
  const profile=voiceFormProfile(),capable=p=>!!p&&(p.workspaceTask||p.task||"tts")==="tts"&&!!p[kind==="clone"?"reference":"design"];
  const ready=(p,id,external)=>kind==="design"&&!(typeof s.designPreviewReceipt==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s.designPreviewReceipt))?{action:"wait",label:tr("Проверяем готовность модели…","Confirming model readiness…"),hint:tr("Не удалось подтвердить готовность модели для пробы. Обновите состояние.","Could not confirm model readiness for the preview. Refresh status.")}: {action:"preview",profile:p,id,external,receipt:s.designPreviewReceipt};
  if(s.external){
    if(s.ready&&activeModelTask()==="tts"&&capable(profile))return ready(profile,s.active,true);
    return {action:"wait",label:tr("Внешний движок не готов","External engine not ready"),hint:need+" "+tr("Проверьте совместимую модель на внешнем сервере.","Check the compatible model on the external server.")};
  }
  const item=s.items?.find(i=>i.id===s.active&&capable(itemProfile(i)));
  if(!item)return {action:"choose",label:choose,hint:need};
  if(item.integrity==="invalid")return {action:"choose",label:tr("Выбрать / проверить модель","Choose / verify model"),hint:tr("Файлы выбранной модели требуют проверки. ","The selected model's files require verification. ")+need};
  if(!s.ready)return {action:"choose",label:tr("Выбрать / загрузить модель","Choose / load model"),hint:(s.phase==="idle"?tr("Модель выбрана, но не загружена в память: ","Selected model is not loaded in memory: "):tr("Выбранная модель не готова: ","Selected model is not ready: "))+modelName(item)+". "+need};
  return ready(itemProfile(item),item.id,false);
}
function prepareVoicePreview(kind){
  const gate=voicePreviewGate(kind);
  if(gate.action==="choose")return quickModels(kind);
  if(gate.action!=="preview")return notify(gate.hint);
}
// Names are local labels, not recording identity. Only genuinely descriptive
// WAV basenames are offered on an explicit picker change. Never guess a name
// from hashes, UUIDs, timestamps, stock recording counters, or other IDs.
function technicalVoiceName(value){
  const name=String(value||"").trim();
  return !name||/^[0-9a-f]{8}(?:-[0-9a-f]{0,12}){0,4}[.…]*$/i.test(name)||/^[0-9a-f]{12,}$/i.test(name)||/^[\d\s._:+()\-]+$/.test(name)||/^(?:audio|record(?:ing)?|voice|sample|take|track|untitled|clip|wav|mic|output|reference|ref|technical|fixture|test|запись|голос|семпл|дубль|трек|аудио|безымянный)(?:[\s_.-]*(?:\d+|reference|recording|audio|voice|clip|sample|wav|test|fixture|technical))*$/iu.test(name)||/^(?:rec|img|dsc|mic|aud|track|take|voic[e]?)[_.-]?\d[\d_.-]*$/i.test(name);
}
function suggestVoiceName(filename){
  if(typeof filename!=="string"||!/\.wav$/i.test(filename)||/[\p{C}/\\]/u.test(filename))return "";
  const stem=filename.slice(0,-4).normalize("NFC").trim();
  if(technicalVoiceName(stem))return "";
  const name=stem.replace(/_+/g," ").replace(/\s+/g," ").trim();
  return name.length<=80&&/\p{L}.*\p{L}/u.test(name)&&!technicalVoiceName(name)?name:"";
}
function mountVoiceNameSuggestion(form){
  const field=form.elements.title,file=form.elements.wav,hint=form.querySelector("[data-voice-name-hint]");
  if(!field||!file||!hint)return;
  let edited=!!field.value,suggested="";
  field.addEventListener("input",()=>{edited=true;suggested="";hint.textContent="";});
  file.addEventListener("change",()=>{
    const picked=file.files[0];
    if(edited||field.value&&field.value!==suggested)return;
    const next=picked?suggestVoiceName(picked.name):"";
    field.value=suggested=next;
    hint.textContent=!picked?"":next?tr("Имя предложено по названию WAV. Можно изменить.","Suggested from the WAV filename. You can edit it."):tr("В имени файла нет понятного имени. Введите название голоса.","No descriptive filename. Enter a voice name.");
    // The File itself is already the draft owner; no extra autosave or
    // synthetic input event is needed to mark the suggestion as unsaved.
  });
}

function creationPage() {
  if (creation === "clone") {
    ws.innerHTML =
      '<div class="scroll full"><div class="designer"></div></div>';
    voiceForm(null, $(".designer"));
  } else if (currentProfile().design) design();
  else
    ws.innerHTML = `<div class="scroll full"><div class="designer"><h2>${tr("Дизайн голоса", "Voice design")}</h2><p>${tr("Выберите модель, которая создаёт голос по описанию. Для готовой записи перейдите в «Клонирование».", "Choose a compatible model to design a voice from a description, or open Cloning to use a recording.")}</p><small id="voiceDesignRequirement" role="status" aria-live="polite"></small><button class="primary" id="go" aria-describedby="voiceDesignRequirement" onclick="primaryGenerate()"></button></div></div>`;
  $(".designer").insertAdjacentHTML(
    "afterbegin",
    `<div class="createHeader">${segments({ design: tr("Дизайн голоса", "Voice design"), clone: tr("Клонирование", "Cloning") }, creation, "createTab")}${modelField(creation)}</div>`,
  );
}
function createTab(k) {
  if (creation === k && page === "design") return;
  return leaveVoiceDraft(()=>{creation = k;show("design");});
}
function openTask(id, kind) {
  if (locked()) return notify(tr("Дождитесь очереди", "Wait for the queue"));
  const owner=project, panel=$("#modelPanel");
  return loadFromModal(id,()=>page==="models"&&project===owner&&panel!==null&&$("#modelPanel")===panel,()=>{
    if (["speech","asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(kind)) {
      studioTask = kind === "asr" ? "asr" : ["vad","s2s","diar","spk","vc","sep","restore","align"].includes(kind) ? "tools" : "tts";
      if(["vad","s2s","diar","spk","vc","sep","restore","align"].includes(kind))toolOperation=kind;
      show("speech");
    }
    else createTab(kind);
  });
}
