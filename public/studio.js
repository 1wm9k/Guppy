const prefs = {
  autoplay: false,
  count: 1,
  previewCount: 1,
  modelPresets: {},
  stars: [],
  custom: [],
  format: "wav",
  normalize: false,
  speed: 1,
  keys: {},
  ...storage.data.settings.studio,
};
const savePrefs = () => storage.set("studio", prefs);
function audioFields() {
  return `<label>${tr("Формат", "Format")}<select id="format">${["wav", "mp3", "flac"].map((f) => '<option value="' + f + '">' + f.toUpperCase() + "</option>").join("")}</select></label>
 <label for="speed"><span id="exportSpeedLabel">${tr("Скорость воспроизведения при экспорте", "Export playback speed")}</span> <output id="rate"></output></label>
 <input aria-labelledby="exportSpeedLabel" aria-describedby="exportSpeedHint" type="range" id="speed" min="0.5" max="2" step="0.05">
 <small id="exportSpeedHint">${tr("Меняет темп готовой записи. Высота тона и скорость синтеза не меняются.", "Changes the tempo of the exported audio. Pitch and synthesis speed stay the same.")}</small>
 <label>${tr("Нормализация до −16 LUFS", "Normalize to −16 LUFS")}<input type="checkbox" id="normalize"></label>`;
}
function audioInputs(values, changed) {
  const format = $("#format"),
    speed = $("#speed"),
    normalize = $("#normalize");
  format.value = values.format;
  speed.value = values.speed;
  normalize.checked = values.normalize;
  const rate = () =>
    ($("#rate").textContent = Number(speed.value).toFixed(2) + "×");
  rate();
  for (const el of [format, speed, normalize])
    el.oninput = () => {
      Object.assign(values, {
        format: format.value,
        speed: Number(speed.value),
        normalize: normalize.checked,
      });
      rate();
      changed();
    };
}
function exportTake(id, parts) {
  const take = takes.find((t) => t.id === id);
  const opts = {
    id,
    parts,
    format: prefs.format,
    speed: prefs.speed,
    normalize: prefs.normalize,
  };
  modal(
    parts ? tr("Экспорт диалога", "Export dialogue") : tr("Экспорт", "Export"),
    `<div class="audioOptions">${parts ? `<label>${tr("Отдельные файлы в ZIP", "Separate files in ZIP")}<input type="checkbox" id="splitFiles"></label>` : ""}${audioFields()}</div>
 <audio controls id="listenExport"></audio><output id="exportError"></output>
 <div class="row"><button id="auditionExport">${icon("play")}${tr("Прослушать", "Preview")}</button>
 <button class="primary" id="downloadExport">${icon("download")}${tr("Скачать", "Download")}</button></div>`,
  );
  const audio = $("#listenExport"),
    err = $("#exportError"),
    buttons = $$("dialog .row button");
  let src,
    revision = 0;
  function clear() {
    revision++;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    if (src) URL.revokeObjectURL(src);
    src = null;
    err.textContent = "";
  }
  dlg.addEventListener("close", clear, { once: true });
  audioInputs(opts, clear);
  if (parts)
    $("#splitFiles").onchange = (e) => {
      clear();
      opts.split = e.target.checked;
      if(opts.split)opts.locale=locale;else delete opts.locale;
      $("#auditionExport").hidden = audio.hidden = opts.split;
    };
  async function processAudio(download) {
    const rev = revision;
    buttons.forEach((b) => (b.disabled = true));
    try {
      if (!src) {
        err.textContent = tr("Обработка…", "Processing…");
        const r = await fetch("/api/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(opts),
        });
        if (!r.ok) throw Error();
        const blob = await r.blob();
        if (rev !== revision) return;
        src = URL.createObjectURL(blob);
        if (!opts.split) audio.src = src;
        err.textContent = "";
      }
      if (download) {
        const link = document.createElement("a");
        link.href = src;
        link.download = parts
          ? "Guppy-dialogue." + (opts.split ? "zip" : opts.format)
          : "Drama-" + take.seed + "-" + id.slice(0, 6) + "." + opts.format;
        link.click();
      } else await audio.play();
    } catch {
      if (rev === revision)
        err.textContent = tr(
          "Проверьте FFmpeg и исходную запись.",
          "Check FFmpeg and the source recording.",
        );
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  }
  $("#auditionExport").onclick = () => processAudio(false);
  $("#downloadExport").onclick = () => processAudio(true);
}
const actions = {
  generate: ["Озвучить", "Generate", "Ctrl+Enter"],
  line: ["Добавить реплику", "Add line", "Alt+Enter"],
  search: ["Найти тег", "Find tag", "Ctrl+K"],
  params: ["Параметры", "Parameters", "Alt+P"],
  playback: ["Воспроизвести / пауза", "Play / pause", "Alt+Space"],
};
function keyFor(id) {
  return prefs.keys[id] || actions[id][2];
}
function chord(e) {
  const code = e.code.replace(/^(Key|Digit)/, "");
  if (!/^(Enter|Space|[A-Z0-9]|F\d+|Arrow\w+)$/.test(code)) return "";
  return [
    e.ctrlKey ? "Ctrl" : "",
    e.altKey ? "Alt" : "",
    e.shiftKey ? "Shift" : "",
    e.metaKey ? "Meta" : "",
    code,
  ]
    .filter(Boolean)
    .join("+");
}
let lastWave;
function playbackTarget() {
  const playing = $$("main .wave audio").find((a) => !a.paused);
  if (playing) return playing;
  const deck = $("#player .current audio,#preview .current audio");
  if (deck) return deck;
  if (lastWave?.isConnected && lastWave.closest("main")) return lastWave;
  return (
    $("#mixWave audio") ||
    $(".turn.active .wave audio") ||
    $("#turns .wave audio, #historyCards .wave audio")
  );
}
function shortcuts(e) {
  // Paste in a dialogue textarea is never a generation shortcut, even if
  // Ctrl/Cmd+V was previously assigned as a custom global shortcut.
  if(e.target?.matches?.("#turns textarea")&&(e.ctrlKey||e.metaKey)&&!e.altKey&&e.code==="KeyV")return;
  if (
    document.querySelector("dialog[open]") ||
    e.defaultPrevented ||
    e.isComposing ||
    e.repeat
  )
    return;
  if (page === "settings" && e.key === "Escape") {
    e.preventDefault();
    return show(previousPage);
  }
  const action = Object.keys(actions).find((id) => keyFor(id) === chord(e));
  if (!action) return;
  const audio = action === "playback" && playbackTarget();
  const fn = {
    generate: $("#go") && primaryGenerate,
    line: $("#turns") && addLine,
    search: usesCues() && $("#search") && openSearch,
    params:
      $("#controls") &&
      (() => (page === "speech" ? sideView("params") : $("#controls").click())),
    playback:
      audio && (() => audio.closest(".wave").querySelector(".listen").click()),
  }[action];
  if (fn) {
    e.preventDefault();
    fn();
  }
}
function extraSettings() {
  const box = $(".preferences");
  box.insertAdjacentHTML(
    "beforeend",
    `<section id="prefAudio"><h2>${tr("Воспроизведение", "Playback")}</h2>
 <label>${tr("Автоматически слушать новые дубли", "Autoplay new takes")}<input id="autoplay" type="checkbox"></label>
 <h2>${tr("Экспорт по умолчанию", "Export defaults")}</h2>${audioFields()}</section>
 <section id="prefKeys"><h2>${tr("Горячие клавиши", "Shortcuts")}</h2>
 <small>${tr("Нажмите на сочетание и введите новое с Ctrl, Alt или ⌘. Esc отменяет ввод.", "Click a shortcut and press a new combination with Ctrl, Alt or ⌘. Esc cancels.")}</small>
 <div id="shortcuts"></div><button id="resetKeys">${tr("Вернуть стандартные сочетания", "Reset shortcuts")}</button></section>`,
  );
  audioInputs(prefs, savePrefs);
  $("#autoplay").checked = prefs.autoplay;
  $("#autoplay").onchange = (e) => {
    prefs.autoplay = e.target.checked;
    savePrefs();
  };
  function draw() {
    $("#shortcuts").innerHTML = Object.entries(actions)
      .map(
        ([id, [ru, en]]) =>
          '<div class="row">' +
          tr(ru, en) +
          '<button class="outline" data-key="' +
          id +
          '">' +
          esc(keyFor(id)) +
          "</button></div>",
      )
      .join("");
    for (const b of $$("#shortcuts button[data-key]")) {
      const id = b.dataset.key;
      b.onclick = () => {
        b.focus();
        b.textContent = tr("Введите…", "Press keys…");
        b.dataset.capture = "1";
      };
      b.onblur = () => {
        b.textContent = keyFor(id);
        delete b.dataset.capture;
      };
      b.onkeydown = (e) => {
        if (!b.dataset.capture || e.key === "Tab") return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") return b.blur();
        const key = chord(e);
        if (!key || !(e.ctrlKey || e.altKey || e.metaKey)) return;
        if (Object.keys(actions).some((k) => k !== id && keyFor(k) === key))
          return notify(tr("Сочетание уже занято", "Shortcut in use"));
        prefs.keys[id] = key;
        savePrefs();
        b.blur();
      };
    }
  }
  draw();
  $("#resetKeys").onclick = () => {
    prefs.keys = {};
    savePrefs();
    draw();
  };
}
function presets(panel, refresh) {
  const countKey = page === "design" ? "previewCount" : "count";
  // Pure voice design has no reference. Its presets must not accidentally
  // change VoxCPM2's separate clone-mode choice in the speech editor.
  const hiddenCloneKey = page === "design" && currentProfile().ultimateClone ? cloneModeKey() : undefined;
  const savedPresets = (prefs.modelPresets[family()] ??= []);
  const hasSeed=currentProfile().seedControl!==false;
  panel.insertAdjacentHTML(
    "afterbegin",
    `<div class="presetBar row">
 <select id="preset" aria-label="${tr("Пресет", "Preset")}"></select>
 <button id="savePreset" title="${tr("Сохранить пресет", "Save preset")}">${icon("save")}</button>
 <button id="deletePreset" title="${tr("Удалить пресет", "Delete preset")}">${icon("trash-2")}</button>
 <span class="grow"></span><label>${tr("Дубли", "Takes")}<select title="${hasSeed?tr("При заданном Seed каждый следующий дубль прибавляет 1", "A fixed seed increments by one per take"):tr("При одинаковых параметрах дубли совпадают", "Identical settings produce identical takes")}" id="takeCount">${Array.from({ length: 8 }, (_, i) => "<option>" + (i + 1) + "</option>").join("")}</select></label></div>`,
  );
  let updateMode;
  if (currentProfile().singlePass && !panel.closest(".designer")) {
    $(".presetBar").insertAdjacentHTML(
      "beforeend",
      `<div class="dialogMode" role="group" aria-label="${tr("Режим диалога", "Dialogue mode")}" aria-describedby="modeHint">
        <button type="button" id="stitch">${tr("Склейка", "Stitch")}</button>
        <button type="button" id="singlePass">${tr("За один проход", "Single pass")}</button>
      </div>
      <small id="modeHint"></small>`,
    );
    updateMode = () => {
      $("#singlePass").setAttribute("aria-pressed", String(!!prefs.singlePass));
      $("#stitch").setAttribute("aria-pressed", String(!prefs.singlePass));
      $("#modeHint").textContent = prefs.singlePass
        ? tr(
            "Весь диалог в одном запросе. Голоса могут смешиваться.",
            "One request for the whole dialogue. Voices may blend.",
          )
        : tr(
            "При смене голоса реплики генерируются отдельно и соединяются в один дубль.",
            "Each voice change starts a new segment. Segments are joined into one take.",
          );
    };
    for (const button of panel.querySelectorAll(".dialogMode button")) {
      button.onclick = () => {
        prefs.singlePass = button.id === "singlePass";
        savePrefs();
        sync();
      };
    }
  }
  const list = $("#preset");
  function draw() {
    list.innerHTML =
      '<option value="">' +
      tr("Выбрать пресет", "Choose preset") +
      "</option>" +
      savedPresets
        .map((p, i) => '<option value="' + i + '">' + esc(p.name) + "</option>")
        .join("");
    sync();
  }
  function sync() {
    updateMode?.();
    const matches = (p) =>
      (p.count == null || p.count === prefs[countKey]) &&
      (p.singlePass == null || p.singlePass === !!prefs.singlePass) &&
      (!hasSeed||p.seed === String(seed)) &&
      Object.keys(defaults).every((k) =>
        // Older presets predate the model-specific clone mode boolean.
        // Both Qwen ICL and VoxCPM2 ordinary mode default to false.
        k === hiddenCloneKey || (k === cloneModeKey()
          ? (p.sampling?.[k] === true) === sampling[k]
          : p.sampling[k] === sampling[k]),
      );
    const index =
      list.value !== "" && matches(savedPresets[list.value])
        ? Number(list.value)
        : savedPresets.findIndex(matches);
    list.value = index < 0 ? "" : String(index);
    $("#deletePreset").disabled = index < 0;
  }
  list.onchange = () => {
    const preset = savedPresets[list.value];
    if (!preset) return sync();
    const keepMode = hiddenCloneKey && cloneModeEnabled();
    sampling = readSampling(preset.sampling);
    if (hiddenCloneKey) sampling[hiddenCloneKey] = keepMode;
    if(hasSeed)seed = preset.seed ?? "";
    prefs[countKey] = preset.count ?? prefs[countKey];
    prefs.singlePass = preset.singlePass ?? !!prefs.singlePass;
    $("#takeCount").value = prefs[countKey];
    savePrefs();
    goState();
    if(hasSeed)$("#seed").value = seed;
    syncSamplingInputs();
    persist();
    refresh();
  };
  $("#savePreset").onclick = () => {
    if (hasSeed&&!$("#seed").validity.valid) {
      $("#seed").focus();
      return notify(
        tr("Seed от 0 до 2147483647", "Seed must be between 0 and 2147483647"),
      );
    }
    modal(
      tr("Сохранить пресет", "Save preset"),
      `<form><input id="presetName" required maxlength="60" placeholder="${tr("Название", "Name")}"><small>${hasSeed?tr("Сохраняются параметры генерации, Seed, число дублей и режим диалога. Пустой Seed оставляет выбор случайным.", "Includes sampling settings, seed, take count and dialogue mode. Leave the seed empty to randomize."):tr("Сохраняются параметры генерации и число дублей.","Includes sampling settings and take count.")}</small><button class="primary">${tr("Сохранить", "Save")}</button></form>`,
    );
    $("dialog form").onsubmit = async (e) => {
      e.preventDefault();
      const name = $("#presetName").value.trim();
      if (!name) return;
      const i = savedPresets.findIndex((p) => normal(p.name) === normal(name));
      if (
        i >= 0 &&
        !(await ask(
          tr("Заменить пресет?", "Replace preset?"),
          tr("Заменить", "Replace"),
          false,
        ))
      )
        return;
      const presetSampling = { ...sampling };
      if (hiddenCloneKey) delete presetSampling[hiddenCloneKey];
      const item = {
        name,
        sampling: presetSampling,
        seed: hasSeed?String(seed):"",
        count: prefs[countKey],
        singlePass: !!prefs.singlePass,
      };
      if (i >= 0) savedPresets.splice(i, 1);
      savedPresets.unshift(item);
      savePrefs();
      draw();
      dlg.close();
    };
  };
  $("#deletePreset").onclick = async () => {
    if (
      list.value !== "" &&
      (await ask(tr("Удалить пресет?", "Delete preset?")))
    ) {
      savedPresets.splice(Number(list.value), 1);
      savePrefs();
      draw();
    }
  };
  $("#takeCount").value = prefs[countKey];
  $("#takeCount").onchange = (e) => {
    prefs[countKey] = Number(e.target.value);
    sync();
    savePrefs();
    goState();
  };
  draw();
  return sync;
}

function customCue(index = -1) {
  const saved = prefs.custom[index];
  modal(
    tr("Свой тег", "Custom tag"),
    `<form>
 <label>${tr("Название в студии", "Display name")}<input id="cueName" maxlength="60" placeholder="${tr("Сдерживает смех", "Holding back laughter")}" value="${esc(saved?.[0])}"></label>
 <label>${tr("Подсказка для модели", "Model prompt")}<input required id="cuePrompt" maxlength="200" placeholder="trying not to laugh" value="${esc(saved?.[1])}"></label>
 <small>${tr("Студия добавит квадратные скобки. Это подсказка для актёрской подачи, модель может её пропустить.", "Brackets are added automatically. The model may skip a tag.")}</small>
 <div class="row"><button class="primary" value="save">${tr("Сохранить", "Save")}</button><button value="insert">${tr("Вставить один раз", "Insert once")}</button>${saved ? '<button type="button" id="removeCue">' + icon("trash-2") + "</button>" : ""}</div></form>`,
  );
  if (saved)
    $("#removeCue").onclick = async () => {
      if (!(await ask(tr("Удалить тег?", "Delete tag?")))) return;
      prefs.custom.splice(index, 1);
      prefs.stars = prefs.stars.filter((s) => s !== saved[1]);
      savePrefs();
      tags();
      dlg.close();
    };
  $("dialog form").onsubmit = (e) => {
    e.preventDefault();
    const prompt = $("#cuePrompt").value.replace(/[[\]]/g, "").trim();
    if (!prompt) return;
    const name = $("#cueName").value.trim() || prompt;
    if (e.submitter?.value === "insert") {
      dlg.close();
      insert(prompt);
      return;
    }
    const item = [name, prompt, ""];
    if (saved) {
      prefs.custom[index] = item;
      prefs.stars = prefs.stars.map((s) => (s === saved[1] ? prompt : s));
    } else prefs.custom.unshift(item);
    savePrefs();
    dlg.close();
    $("#tabs button").click();
    $("#tags").scrollTop = 0;
  };
}
function tags() {
  const q = normal(filter),
    fav = tab === "★" && !q;
  const entries = [
    [tr("Мои теги", "My tags"), currentProfile().tags ? [] : prefs.custom],
    ...Object.entries(groups),
  ];
  $("#tags").innerHTML =
    entries
      .map(([name, arr], i) => {
        if (!q && !fav && tab !== tr("Все", "All") && name !== tab) return "";
        const items = arr
          .map(([label, cmd, words], idx) => {
            const starred = prefs.stars.includes(cmd);
            if (fav && !starred) return "";
            const hay = normal([name, label, cmd, words].join(" "));
            if (
              q &&
              !hay.includes(q) &&
              !(q.length > 3 && hay.includes(q.slice(0, -1)))
            )
              return "";
            return `<span class="cue"><button data-cue="${esc(cmd)}" title="[${esc(cmd)}]">${esc(label)}</button><button class="star" aria-pressed="${starred}" title="${starred ? tr("Убрать из избранного", "Unfavorite") : tr("В избранное", "Favorite")}">${starred ? "★" : "☆"}</button>${i === 0 ? '<button data-edit="' + idx + '" title="' + tr("Изменить", "Edit") + '">…</button>' : ""}</span>`;
          })
          .join("");
        return items
          ? '<article class="c' +
              (i - 1) +
              '"><h3>' +
              name +
              "</h3>" +
              items +
              "</article>"
          : "";
      })
      .join("") ||
    "<p>" +
      (fav
        ? tr(
            "Нажмите ☆ рядом с тегом, чтобы добавить его сюда.",
            "Click ☆ next to a tag to pin it here.",
          )
        : tr("Нет совпадений", "No matches")) +
      "</p>";
  for (const btn of $$("[data-cue]")) {
    const cmd = btn.dataset.cue;
    btn.onclick = () => insert(cmd);
    btn.nextElementSibling.onclick = () => {
      prefs.stars = prefs.stars.includes(cmd)
        ? prefs.stars.filter((s) => s !== cmd)
        : [...prefs.stars, cmd];
      savePrefs();
      tags();
    };
  }
  for (const btn of $$("[data-edit]"))
    btn.onclick = () => customCue(Number(btn.dataset.edit));
}
let progress = "";
const jobs = [];
const pending = () =>
  jobs.filter((j) => ["waiting", "running"].includes(j.state));
// A durable server barrier is not a successful stop. Until an operator
// confirms the old engine request ended, all previously queued work is paused.
let generationRecoveryRecord=null,generationRecoveryStale=false,generationRecoveryBusy=false,generationRecoveryAcked,generationRecoveryDialog;
const generationRecoveryId=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const fileGenerationRecovery=()=>["sep","restore","asr","vad","diar","s2s","vc","align"].includes(generationRecoveryRecord?.scope);
const generationRecoveryBlocked=()=>!!generationRecoveryRecord||generationRecoveryStale;
const generationRecoveryError="Generation stop could not be confirmed; check server";
const generationRecoveryErrorText=()=>tr("Завершение генерации не подтверждено. Проверьте сервер.",generationRecoveryError);
const isGenerationRecoveryError=text=>text===generationRecoveryError||text===generationRecoveryErrorText();
function acceptGenerationRecovery(info){
  const before=JSON.stringify([generationRecoveryRecord,generationRecoveryStale,generationRecoveryAcked]);
  if(Object.hasOwn(info,"generationRecovery")){
    const r=info.generationRecovery;
    if(r===null){generationRecoveryRecord=null;generationRecoveryStale=false;generationRecoveryAcked=undefined;}
    else if(r&&generationRecoveryId(r.id)&&["external","managed","unknown"].includes(r.kind)&&(r.jobId===null||generationRecoveryId(r.jobId))&&Number.isSafeInteger(r.time)&&r.time>=0&&(r.active===undefined||typeof r.active==="boolean")&&(r.scope===undefined||["sep","restore","asr","vad","diar","s2s","vc","align"].includes(r.scope))){
      if(generationRecoveryAcked!==r.id)generationRecoveryAcked=undefined;
      generationRecoveryRecord=r;generationRecoveryStale=false;
    }else generationRecoveryStale=true;
  }else if(generationRecoveryRecord)generationRecoveryStale=true;
  return before!==JSON.stringify([generationRecoveryRecord,generationRecoveryStale,generationRecoveryAcked]);
}
function markGenerationRecoveryUncertain(knownOnly=false){
  if(knownOnly&&!generationRecoveryBlocked())return;
  generationRecoveryStale=true;goState();paintJobsBadge();
}
function recoveryCanConfirm(id){
  return !!generationRecoveryRecord&&generationRecoveryRecord.id===id&&generationRecoveryRecord.active!==true&&!generationRecoveryStale&&!generationRecoveryBusy&&generationRecoveryAcked!==id;
}
function recoveryOldJob(j){return generationRecoveryBlocked()&&generationRecoveryRecord?.jobId===j?.id;}
function recoveryHeading(){
  return generationRecoveryStale?tr("Статус сервера недоступен","Engine status unavailable"):generationRecoveryRecord?.active===true?tr("Другая копия Guppy выполняет запрос","Another Guppy instance is processing"):tr("Очередь приостановлена","Queue paused");
}
function recoveryDetail(){
  if(generationRecoveryAcked&&generationRecoveryRecord?.id===generationRecoveryAcked)return tr("Подтверждение отправлено. Обновите состояние.","Confirmation sent. Refresh status.");
  if(generationRecoveryStale)return tr("Статус запроса неизвестен. Не отправляем новые задания до обновления.","Request status is unknown. We won't submit new jobs until status is refreshed.");
  if(generationRecoveryRecord?.active===true)return tr("Дождитесь завершения в другой копии Guppy. Подтверждение пока недоступно.","Wait for the other Guppy instance to finish. Confirmation is unavailable.");
  return fileGenerationRecovery()?tr("Состояние сервера не подтверждено. Предыдущая аудиооперация ещё может выполняться; новые задания не запускаются.","Engine state unconfirmed. The previous audio request may still be running; no new jobs will start."):tr("Предыдущая генерация могла продолжиться. Новые задания не запускаются.","The previous generation may still be running. No new jobs will start.");
}
async function refreshGenerationRecovery(){
  try{await refreshModel();}catch{markGenerationRecoveryUncertain(true);}
}
function syncRecoveryStrip(host,id){
  let strip=$("#"+id);
  if(!host||!generationRecoveryBlocked()){
    if(strip){const focused=strip.contains(document.activeElement);strip.remove();if(focused&&id==="generationRecoveryStudio")$("#go")?.focus({preventScroll:true});}
    return;
  }
  if(!strip){
    strip=document.createElement("section");strip.id=id;strip.className="generationRecoveryStrip";
    strip.innerHTML=icon("alert-circle")+'<div role="status" aria-live="polite"><strong></strong><small></small></div><button type="button" class="outline"></button>';
    host.prepend(strip);icons();
  }else if(strip.parentElement!==host)host.prepend(strip);
  strip.querySelector("strong").textContent=recoveryHeading();
  strip.querySelector("small").textContent=recoveryDetail();
  const button=strip.querySelector("button"),canConfirm=recoveryCanConfirm(generationRecoveryRecord?.id);
  button.textContent=generationRecoveryBusy?tr("Подтверждаем…","Confirming…"):canConfirm?tr("Подтвердить состояние…","Confirm engine idle…"):tr("Обновить статус","Refresh status");
  button.disabled=generationRecoveryBusy;
  button.onclick=()=>canConfirm?openGenerationRecovery(button):void refreshGenerationRecovery();
}
function syncGenerationRecoveryDialog(){
  const view=generationRecoveryDialog;if(!view?.box.open)return;
  const same=generationRecoveryRecord?.id===view.id,eligible=recoveryCanConfirm(view.id);
  if(!eligible&&!generationRecoveryBusy)view.check.checked=false;
  view.check.disabled=!eligible;view.submit.disabled=!eligible||!view.check.checked;
  view.submit.textContent=generationRecoveryBusy?tr("Подтверждаем…","Confirming…"):tr("Возобновить очередь","Resume queue");
  view.notice.textContent=!same?tr("Состояние изменилось. Закройте окно и проверьте актуальный статус.","Recovery state changed. Close and review the current status."):
    generationRecoveryStale?view.error||tr("Статус не подтверждён. Закройте окно и обновите состояние.","Status is unconfirmed. Close and refresh status."):
    generationRecoveryRecord?.active===true?tr("Другая копия Guppy всё ещё выполняет запрос. Дождитесь её завершения.","Another Guppy instance is still processing. Wait for it to finish."):view.error||"";
}
function syncGenerationRecoveryUI(){
  const host=page==="speech"?(isNonTtsStudio()?$(".asrContent"):$("#workspace .bar")):
    page==="design"?$("#go")?.parentElement||$(".designer"):null;
  syncRecoveryStrip(host,"generationRecoveryStudio");
  syncRecoveryStrip($("#jobsRecoverySlot"),"generationRecoveryJobs");
  const clone=$("#cloneTest");if(clone)syncVoicePreviewForm(clone.closest("form"));
  for(const form of $$("form:has(.quickTranscript)"))form.quickTranscriptRefresh?.();
  restorationSyncModel();
  separationSyncModel();
  asrSyncModel();toolsSyncModel();diarSyncModel();
  alignmentSyncModel();
  syncGenerationRecoveryDialog();
}
function showGenerationRecovery(){
  const button=$("#generationRecoveryStudio button");
  if(button){button.scrollIntoView({block:"nearest"});button.focus({preventScroll:true});}
  else openJobsOverview();
}
function openGenerationRecovery(origin){
  const id=generationRecoveryRecord?.id;
  if(!recoveryCanConfirm(id)||generationRecoveryDialog?.box.open)return;
  const box=document.createElement("dialog");box.className="ask generationRecoveryConfirm";box.setAttribute("aria-labelledby","generationRecoveryTitle");box.setAttribute("aria-describedby","generationRecoveryInstructions");
  box.innerHTML=`<h2 id="generationRecoveryTitle">${tr("Подтвердите, что сервер свободен","Confirm the engine is idle")}</h2>
    <p id="generationRecoveryInstructions">${fileGenerationRecovery()?tr("Guppy не смог подтвердить завершение аудиооперации. Проверьте в самом сервере, что она завершилась, или перезапустите сервер самостоятельно.","Guppy could not confirm the audio request ended. Check in the engine itself that it has finished, or restart the engine yourself."):tr("Guppy не смог подтвердить завершение предыдущего запроса. Проверьте в самом сервере, что генерация закончилась, или перезапустите сервер самостоятельно.","Guppy could not confirm the previous request ended. Check in the engine itself that generation has finished, or restart the engine yourself.")}</p>
    <p>${tr("Guppy не проверяет, свободен ли сервер, и не останавливает внешний процесс. После подтверждения ожидающие задания продолжатся.","Guppy cannot verify that the engine is idle or stop an external process. After confirmation, waiting jobs will resume.")}</p>
    <form><label class="generationRecoveryCheck"><input type="checkbox" required>${fileGenerationRecovery()?tr("Я проверил, что аудиооперация завершилась, или перезапустил сервер.","I checked that the audio request ended, or restarted the engine."):tr("Я проверил, что генерация закончилась, или перезапустил сервер.","I checked that generation ended, or restarted the engine.")}</label><output role="status" aria-live="polite"></output><div class="row"><button type="button" data-cancel autofocus>${tr("Отмена","Cancel")}</button><button type="submit" class="primary" disabled>${tr("Возобновить очередь","Resume queue")}</button></div></form>`;
  const view={id,box,origin,check:box.querySelector("input"),submit:box.querySelector('button[type="submit"]'),notice:box.querySelector("output"),error:""};
  generationRecoveryDialog=view;view.check.onchange=syncGenerationRecoveryDialog;box.querySelector("[data-cancel]").onclick=()=>box.close();
  box.onclose=()=>{box.remove();if(generationRecoveryDialog===view)generationRecoveryDialog=undefined;if(origin?.isConnected&&!origin.disabled)origin.focus({preventScroll:true});else if(dlg.open)$("#jobsSpeechTab")?.focus({preventScroll:true});else $("#go")?.focus({preventScroll:true});};
  box.querySelector("form").onsubmit=async e=>{
    e.preventDefault();if(!view.check.checked||!recoveryCanConfirm(view.id))return;
    generationRecoveryBusy=true;view.error="";syncGenerationRecoveryUI();let acknowledged=false;
    try{
      const reply=await api("stop-recovery",{id:view.id,confirm:true});
      if(reply?.recovered!==true)throw Error();
      acknowledged=true;
      // Acknowledge only the exact operator-reviewed barrier. Even a
      // successful response is not a fresh status read or a native probe.
      generationRecoveryAcked=view.id;if(generationRecoveryRecord?.id===view.id)generationRecoveryStale=true;
      await refreshModel();
      if(generationRecoveryRecord?.id!==view.id){if(box.open)box.close();}
      else view.error=tr("Подтверждение отправлено. Закройте окно и обновите статус.","Confirmation sent. Close and refresh status.");
    }catch{
      if(generationRecoveryRecord?.id===view.id)generationRecoveryStale=true;
      view.error=acknowledged?tr("Подтверждение принято. Обновите статус сервера.","Confirmation received. Refresh engine status."):tr("Не удалось подтвердить восстановление. Проверьте актуальный статус.","Could not confirm recovery. Check the current status.");
      view.check.checked=false;
      await refreshGenerationRecovery();
      if(!generationRecoveryBlocked()&&box.open)box.close();
    }finally{generationRecoveryBusy=false;goState();paintJobsBadge();}
  };
  document.body.append(box);box.showModal();syncGenerationRecoveryDialog();
}
let stopNoticeOwner;
function showStopNotice(message){
  notify(message);stopNoticeOwner={timer,node:dlg.open?dlg.querySelector(".inlineNotice"):$("#toast")};
}
function clearStopNotice(){
  // Clear only our own terminal confirmation when new speech begins; never
  // dismiss an unrelated API/validation error from another operation.
  if(stopNoticeOwner&&stopNoticeOwner.timer===timer){clearTimeout(timer);if(stopNoticeOwner.node?.id==="toast")stopNoticeOwner.node.className="";else stopNoticeOwner.node?.remove();}
  stopNoticeOwner=undefined;
}
const stopRequested=j=>!!(j?.stopPending||j?.stopReply||j?.stop===true);
const isStoppedTake=(data,id)=>data?.error==="Stopped"&&data.code==="JOB_STOPPED"&&data.jobId===id;
function stopStatus(j){
  if(j.stopPending)return tr("Запрашиваем остановку…","Requesting stop…");
  if(j.stopReply?.state==="done")return tr("Получаем сохранённые дубли…","Receiving saved takes…");
  if(j.stopReply?.state==="error")return tr("Получаем статус задания…","Receiving job status…");
  if(j.stopReply?.state==="stopped")return tr("Генерация остановлена","Generation stopped");
  if((j.stopReply?.mode||j.stopMode)==="after"||!j.stopReply&&j.stop===true&&!j.stopMode)
    return tr("Остановка после текущего дубля","Stopping after current take");
  return tr("Остановка · ждём завершения запроса","Stop requested · waiting for request");
}
function stopDetail(j){
  if(j.stopPending)return tr("Отправляем запрос","Sending request");
  if(j.stopReply?.state==="done"||j.stopReply?.state==="stopped")return tr("Получаем сохранённые дубли","Receiving saved takes");
  if(j.stopReply?.state==="error")return tr("Получаем статус задания","Receiving job status");
  if((j.stopReply?.mode||j.stopMode)==="after"||!j.stopReply&&j.stop===true&&!j.stopMode)return tr("После текущего дубля","After current take");
  return tr("Ждём завершения запроса","Waiting for current request");
}
function jobPreviewStopping(id){
  const j=jobs.find(j=>j.id===id);
  return !!(j&&(j.stopReply?.mode==="now"&&["stopping","stopped"].includes(j.stopReply.state)||j.stop===true&&j.stopMode==="now"));
}
async function stopGeneration(j){
  if(!j||!pending().includes(j)||stopRequested(j)||recoveryOldJob(j)||j.reconnecting)return;
  clearStopNotice();j.stopPending=true;goState();
  try{
    await j.submitted;
    // The click belongs to this exact job, not whichever job becomes current.
    if(!pending().includes(j))return;
    const reply=await api("stop",{id:j.id,mode:"now"});
    if(reply?.id!==j.id||!["stopping","stopped","done","error"].includes(reply.state)||
      !["now","after",null].includes(reply.mode)||!Number.isInteger(reply.completed)||!Number.isInteger(reply.total)||
      reply.total!==j.total||reply.completed<0||reply.completed>reply.total)throw Error();
    j.stopReply=reply;
    if(reply.mode==="now"&&["stopping","stopped"].includes(reply.state)){
      j.stop=true;j.stopMode="now";stopJobPreview(j.id);
    }
  }catch(e){
    if(isGenerationRecoveryError(e.message)){markGenerationRecoveryUncertain();void refreshGenerationRecovery();}
    else if(pending().includes(j))showStopNotice(tr("Остановка не подтверждена. Повторите попытку.","Stop not confirmed. Try again."));
  }finally{j.stopPending=false;goState();}
}
function primaryGenerate(){
  const current=pending()[0];
  if(busy&&current)return stopGeneration(current);
  if(generationRecoveryBlocked())return;
  return generate();
}
function jobStatus(j) {
  if(["waiting","running"].includes(j.state)){
    if(j.reconnecting)return tr("Переподключение к серверу","Reconnecting to engine");
    if(recoveryOldJob(j))return generationRecoveryRecord?.active===true?tr("В другой копии Guppy","In another Guppy instance"):tr("Завершение не подтверждено","Completion unconfirmed");
    if(stopRequested(j))return stopStatus(j);
    if(generationRecoveryBlocked())return generationRecoveryStale?tr("Статус запроса неизвестен","Request status unknown"):tr("Ожидает восстановления","Waiting for recovery");
  }
  return {
    waiting: tr("В очереди", "Queued"),
    running: tr("Генерация", "Generating"),
    done: tr("Готово", "Ready"),
    error: tr("Ошибка", "Error"),
    stopped: tr("Остановлено", "Stopped"),
  }[j.state];
}
function jobIcon(j) {
  return icon(
    {
      waiting: "clock",
      running: "loader-circle",
      done: "check-check",
      error: "alert-circle",
      stopped: "square",
    }[j.state],
  );
}
function queueBadge() { paintJobsBadge(); }
function queueMenu() { openJobsOverview(); }
// Profiles with no exposed seed or sampling parameters do not expose the
// take-count control either. Keep the saved count for other profiles without
// silently multiplying deterministic requests while this control is hidden.
function effectiveTakeCount(designMode = false, profile = currentProfile()) {
  return profile.seedControl === false && !Object.keys(profile.parameters).length
    ? 1
    : prefs[designMode ? "previewCount" : "count"];
}
function runBatch(chosen, designMode, retry, tracks) {
  if(generationRecoveryBlocked())return showGenerationRecovery();
  if(modelCommandPending())return notify(modelCommandHint());
  if (activeModelTask() !== "tts") return quickModels(designMode ? "design" : "speech");
  const copies = effectiveTakeCount(designMode),readyOnly=designMode&&!retry,readyReceipt=readyOnly?modelInfo?.designPreviewReceipt:undefined;
  if(readyOnly&&!readyReceipt)return notify(tr("Подтвердите готовность модели для пробы.","Confirm model readiness for the preview."));
  if (modelInfo?.target && modelInfo.target !== modelInfo.active)
    return notify(tr("Идёт смена модели", "Switching model"));
  if (!modelInfo?.active && !modelInfo?.external) return openModels();
  if (modelInfo?.benchmarking)
    return notify(tr("Идёт тест скорости", "Benchmark in progress"));
  unlockMonitor();
  if (
    retry &&
    ((retry.modelKey && retry.modelKey !== modelInfo?.active) ||
      (retry.family || defaultFamily) !== family())
  )
    return notify(
      tr("Выберите исходную модель", "Select the original model first"),
    );
  const p = currentProfile();
  const voiceOf = l => retry ? l.voice : assigned(l);
  const referenceId = l => {
    const id = voiceOf(l);
    return id && !Object.hasOwn(p.speakers || {}, id) ? id : "";
  };
  if (usesReference() && chosen.some((l) => referenceId(l) && !get(referenceId(l))))
    return notify(tr("Замените удалённый голос", "Replace the deleted voice"));
  const modeValues = retry ? retry.sampling || {} : sampling;
  const ultimate = p.ultimateClone && cloneModeEnabled(p, modeValues);
  const lineStyle = l => retry ? l.instruct : instruction(l);
  const designStyle = retry ? retry.description : designMode ? desc : "";
  if (ultimate && chosen.some(l => referenceId(l) && String(designStyle || lineStyle(l) || "").trim()))
    return notify(tr("Ultimate Clone: уберите стиль в репликах с референсом или выберите «Только WAV»", "Ultimate Clone: remove style from reference lines or select WAV only"));
  const missing = usesReference() && chosen.find((l) => {
    const v = get(referenceId(l));
    if (!v || v.text?.trim()) return false;
    // CosyVoice3 already supported per-line instruct with reference audio
    // only. The new cross-lingual template is also WAV-only, but an ordinary
    // zero-shot line still requires the exact words. Whitespace is no style.
    if(p.cosyCrossClone)return !wavOnly(p,modeValues)&&!String(lineStyle(l)||"").trim();
    return needsReferenceText(v, p, modeValues) || ultimate;
  });
  if (missing) {
    notify(tr("Добавьте расшифровку записи в библиотеке голосов", "Add the transcript to this recording in the voice library"));
    openVoice(referenceId(missing));
    $("#missingTranscript")?.focus();
    return;
  }
  if (currentProfile().reference === "required" && chosen.some((l) => !l.voice))
    return notify(
      tr(
        "Выберите голос в каждой реплике",
        "Choose a reference for every line",
      ),
    );
  const first = currentProfile().seedControl===false || retry || seed == null || seed === "" ? null : Number(seed);
  if (
    first !== null &&
    (!Number.isInteger(first) || first < 0 || first > 2147483647)
  )
    return notify(tr("Проверьте Seed", "Check seed"));
  clearStopNotice();persist();
  const task = {
    id: crypto.randomUUID(),
    p: project,
    state: "waiting",
    index: 0,
    tracks,
    copies,
    total: retry ? 1 : copies * (tracks?.length || 1),
    first,
    retry,
    dest: designMode ? "preview" : "result",
    ...(readyOnly?{readyOnly:true,readyReceipt}:{}),
    body: structuredClone({
      description: retry ? retry.description : designMode ? desc : "",
      modelKey: modelInfo?.target || modelInfo?.active,
      lines: chosen.map((l) => ({
        text: speechText(l.text),
        voice: retry ? l.voice : assigned(l),
        instruct: retry ? l.instruct : instruction(l),
      })),
      singlePass: retry
        ? (retry.singlePass ?? !!prefs.singlePass)
        : !!prefs.singlePass,
      sampling: retry ? retry.sampling : sampling,
    }),
  };
  jobs.push(task);
  task.submitted = submitTask(task);
  task.submitted.catch(() => {});
  queueBadge();
  if (!busy) drain();
  else goState();
}
let submissions = Promise.resolve();
function submitTask(j) {
  const payload = {
    id: j.id,
    workspace: j.p.id,
    body: j.body,
    tracks: j.tracks?.map((l) => l.uid),
    copies: j.copies,
    first: j.first,
    retry: j.retry?.id,
    dest: j.dest,
    interruptible: true,
    ...(j.readyOnly===true?{readyOnly:true,readyReceipt:j.readyReceipt}:{}),
  };
  const submitted = submissions.then(async () => {
    await storage.flush();
    return api("enqueue", payload);
  });
  submissions = submitted.catch(() => {});
  return submitted;
}
function resumeQueue() {
  for (const j of storage.data.jobs) {
    const p = projects.items.find((p) => p.id === j.workspace);
    if (p)
      jobs.push({
        ...j,
        p,
        tracks: j.tracks?.map((id) => p.lines.find((l) => l.uid === id)),
        index: j.results.length,
        submitted: Promise.resolve(),
      });
  }
  if (pending().length) drain();
}
function again(id) {
  const t = takes.find((x) => x.id === id);
  const line = project.lines.find((l) => l.recordings?.includes(id));
  runBatch(t.lines, !!t.description, t, line ? [line] : undefined);
}
// A broken subscription is not a terminal job receipt. Wait for a real
// status response and subscribe to the SAME job/index as an ordinary final
// reader. Never submit, retry inference or overwrite the editor draft.
async function receiveJobTake(j,index){
  const body={id:j.id,index};let monitored=false,monitorMuted=false;
  try{return await requestTake(body);}
  catch(error){if(!(error instanceof JobTakeTransportError))throw error;monitored=!!error.monitorReceived;monitorMuted=!!error.monitorMuted;}
  try{
    for(;;){
      j.reconnecting=true;markGenerationRecoveryUncertain();
      await new Promise(resolve=>setTimeout(resolve,1250));
      try{await refreshModel();}catch{continue;}
      j.reconnecting=false;goState();
      try{
        const take=await jobTakeJson({...body,live:false});
        if(!isStoppedTake(take,j.id)){
          if(monitored)take.monitored=true;
          if(monitorMuted||jobPreviewStopping(j.id))take.monitorMuted=true;
        }
        return take;
      }catch(error){if(!(error instanceof JobTakeTransportError))throw error;}
    }
  }finally{j.reconnecting=false;goState();}
}
async function drain() {
  busy = true;
  while (pending().length) {
    const j = pending()[0],
      p = j.p,
      key = j.dest + "List";
    const ids = j.retry
      ? p[key]?.includes(j.retry.id)
        ? [...p[key]]
        : [j.retry.id]
      : [...(j.ids || [])];
    j.state = "running";
    try {
      progress = "";
      goState();
      await j.submitted;
      for (let i = j.index; i < j.total; i++) {
        j.index = i + 1;
        j.rendering = false;
        progress = j.total > 1 ? j.index + "/" + j.total : "";
        queueBadge();
        goState();
        if (!stopRequested(j)&&(modelInfo?.phase === "loading" || modelInfo?.phase === "idle")) {
          await refreshModel();
          // A stopped waiting/preparing job should subscribe for its exact
          // terminal receipt, not remain in a client-side loading loop.
          while (modelInfo?.phase === "loading"&&!stopRequested(j)) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            await refreshModel();
          }
        }
        j.rendering = true;
        goState();
        const slot = Math.floor(i / j.copies);
        const t = await receiveJobTake(j,i);
        // Only the server's exact terminal receipt stops the client mirror.
        // Another take may have committed before the stop request arrived.
        if(isStoppedTake(t,j.id)){j.state="stopped";j.index=i;break;}
        p.cursor = t.cursor;
        if (!takes.some((x) => x.id === t.id)) takes.unshift(t);
        if (j.tracks) {
          const line = j.tracks[slot];
          if (p.lines.includes(line)) {
            (line.recordings ??= []).push(t.id);
            if (!line.pinned) line.chosen = t.id;
          }
          if (p !== project) p.unread = true;
          else if (page === "speech" && p.editing && lines.includes(line)) {
            const index = lines.indexOf(line);
            refreshEdit(index);
            if (
              !t.monitored && !t.monitorMuted &&
              prefs.autoplay &&
              !dlg.open &&
              line.chosen === t.id &&
              j.total === 1
            )
              $$(".turn")
                [index].querySelector("audio")
                ?.play()
                .catch(() => {});
          }
        } else {
          ids.push(t.id);
          p[key] = ids;
          p[j.dest] = t.id;
          if (project === p) {
            if (j.dest === "preview") preview = t;
            else result = t;
            if (page === (j.dest === "preview" ? "design" : "speech")) {
              player();
              $("#preview")?.scrollIntoView({ block: "nearest" });
              if (!t.monitored && !t.monitorMuted && prefs.autoplay && !dlg.open)
                $("#player .current audio,#preview .current audio")
                  ?.play()
                  .catch(() =>
                    notify(tr("Нажмите воспроизведение", "Press play")),
                  );
            }
          } else p.unread = true;
        }
        if (page === "history") historyView?.prepend(t);
      }
      if(j.state!=="stopped")j.state="done";
      if(j.state==="stopped")showStopNotice((project!==p?p.name+" · ":"")+
        (pending().length?tr("Предыдущее задание остановлено · сохранено ","Previous generation stopped · saved "):tr("Генерация остановлена · сохранено ","Generation stopped · saved "))+j.index+"/"+j.total);
      else if(stopRequested(j))showStopNotice((project!==p?p.name+" · ":"")+tr("Генерация уже завершилась","Generation already completed"));
      else if(project!==p)notify(p.name+" · "+jobStatus(j));
    } catch (e) {
      j.state = "error";
      j.error = e.message;
      if(isGenerationRecoveryError(e.message)){markGenerationRecoveryUncertain();void refreshGenerationRecovery();}
      else notify(localizedError(e.message)||e.message);
      if(j.readyOnly===true)refreshModel().catch(()=>{});
    }
    projectBar();
  }
  busy = false;
  progress = "";
  goState();
}
// Workspaces and preferences are loaded before the UI starts.
const projects = {
  items: storage.data.items,
  current: storage.data.settings.current,
};
let project =
  projects.items.find((p) => p.id === projects.current) || projects.items[0];
function storeProjects(p = project) {
  storage.workspace(p);
  if (storage.data.settings.current !== projects.current)
    storage.set("current", projects.current);
}
function persist() {
  // The Qwen Base mode remains a project setting while another Qwen variant
  // is active, but readSampling filters it out of that variant's requests.
  const savedCloneMode=project.modelSampling?.[family()]?.x_vector_only_mode;
  const savedSampling=family()==="qwen3_tts"&&!currentProfile().xVectorClone&&typeof savedCloneMode==="boolean"
    ? {...sampling,x_vector_only_mode:savedCloneMode}:sampling;
  Object.assign(project, {
    lines,
    desc,
    script: script === demo ? undefined : script,
    seed,
    modelSampling: { ...project.modelSampling, [family()]: savedSampling },
    result: result?.id,
    preview: preview?.id,
  });
  projects.current = project.id;
  storeProjects();
}
function loadProject(p, initial = false) {
  // Choosing the already open workspace is navigation, not an edit. Keep
  // its cursor/selection and don't schedule an unnecessary metadata write.
  if(!initial&&p===project)return;
  if(!initial&&needsVoiceDraftLeave())return leaveVoiceDraft(()=>loadProject(p,initial));
  selectedLines.clear();
  project = p;
  p.unread = false;
  lines = p.lines || [{ voice: "", text: "" }];
  desc = p.desc || "";
  script = p.script ?? demo;
  seed = p.seed ?? "";
  useProfile();
  active = 0;
  result = takes.find((t) => t.id === p.result);
  preview = takes.find((t) => t.id === p.preview);
  if (!initial) { studioTask = "tts"; persist(); }
  show(initial ? page : page === "design" ? "design" : "speech");
}
function projectMenu() {
  modal(
    tr("Рабочие пространства", "Workspaces"),
    projects.items
      .map(
        (p, i) =>
          '<div class="row project"><button class="grow ' +
          (p === project ? "selected" : "") +
          '" onclick="dlg.close();loadProject(projects.items[' +
          i +
          '])">' +
          (p.unread ? "● " : "") +
          esc(p.name) +
          '</button><button title="' +
          tr("Переименовать", "Rename") +
          '" onclick="nameProject(' +
          i +
          ')">' +
          icon("pencil") +
          '</button><button title="' +
          tr("Удалить", "Delete") +
          '" onclick="dropProject(' +
          i +
          ')" ' +
          (projects.items.length === 1 ? "disabled" : "") +
          ">" +
          icon("trash-2") +
          "</button></div>",
      )
      .join("") +
      '<button class="outline" onclick="nameProject()">' +
      icon("plus") +
      tr("Новое пространство", "New workspace") +
      "</button>",
  );
}
function nameForm(title, label, initial, save, back) {
  modal(
    title,
    '<form id="nameForm"><label>' +
      esc(label) +
      '<input type="text" maxlength="60" required autocomplete="off"></label><div class="row"><button type="button">' +
      tr("Отмена", "Cancel") +
      '</button><button type="submit" class="primary">' +
      (initial ? tr("Сохранить", "Save") : tr("Создать", "Create")) +
      "</button></div></form>",
  );
  const form = $("#nameForm"),
    field = form.querySelector("input"),
    submit = form.querySelector(".primary");
  field.value = initial;
  field.oninput = () => (submit.disabled = !field.value.trim());
  field.oninput();
  field.focus();
  field.select();
  form.querySelector("[type=button]").onclick = () =>
    back ? back() : dlg.close();
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = field.value.trim();
    if (name) save(name);
  };
}
function nameProject(i) {
  const p = projects.items[i];
  nameForm(
    p
      ? tr("Переименовать пространство", "Rename workspace")
      : tr("Новое пространство", "New workspace"),
    tr("Название пространства", "Workspace name"),
    p?.name || "",
    (name) => {
      if (p) {
        p.name = name;
        storeProjects(p);
        projectMenu();
        projectBar();
      } else {
        return leaveVoiceDraft(()=>{
          const next = { id: crypto.randomUUID(), name };
          projects.items.push(next);
          dlg.close();
          loadProject(next);
        });
      }
    },
    projectMenu,
  );
}
async function dropProject(i) {
  const p = projects.items[i];
  if (projects.items.length === 1) return;
  if (pending().some((j) => j.p === p))
    return notify(tr("Дождитесь очереди", "Wait for the queue"));
  if (
    !(await ask(
      tr(
        "Удалить пространство и его текст? ",
        "Delete workspace and its text? ",
      ) + p.name,
    ))
  )
    return;
  const remove=()=>{
    const index=projects.items.indexOf(p);if(index<0||projects.items.length===1)return;
    projects.items.splice(index, 1);
    storage.remove(p.id);
    if (project === p) {
      dlg.close();
      loadProject(projects.items[0]);
    } else {
      storeProjects();
      projectMenu();
      projectBar();
    }
  };
  return project===p?leaveVoiceDraft(remove):remove();
}
function panel(key) {
  localStorage[key] = localStorage[key] === "1" ? "0" : "1";
  projectBar();
  window.onresize();
  $$(".wave").forEach((w) => w.redraw?.());
}
const desktop = matchMedia("(min-width:851px)");
desktop.onchange = () => projectBar();
function positionTagToggle() {
  const b = $("#tagToggle");
  if (!b) return;
  const hidden = document.body.classList.contains("hideTags");
  b.title = hidden
    ? tr("Показать параметры", "Show parameters")
    : tr("Скрыть параметры", "Hide parameters");
  b.setAttribute("aria-expanded", String(!hidden));
  (hidden ? $("#actions") : $(".taskHead"))?.append(b);
}
function projectBar() {
  for (const key of ["compactNav", "hideTags"])
    document.body.classList.toggle(key, localStorage[key] === "1");
  const editor = ["speech", "design"].includes(page) && !isNonTtsStudio();
  $("#navToggle").title = document.body.classList.contains("compactNav")
    ? tr("Развернуть меню", "Expand menu")
    : tr("Свернуть меню", "Collapse menu");
  $("#navToggle").setAttribute(
    "aria-expanded",
    String(!document.body.classList.contains("compactNav")),
  );
  const bar = $("#projectBar"),
    toggle = $("#navToggle");
  if (editor && desktop.matches) $(".brandRow").after(bar);
  else $("main > header").prepend(bar);
  bar.innerHTML =
    (page === "settings"
      ? `<button id="settingsBack" title="${tr("Назад", "Back")} (Esc)" aria-keyshortcuts="Escape" onclick="show(previousPage)">${icon("arrow-left")}${tr("Назад", "Back")}</button>`
      : "") +
    (editor
      ? `<button id="projectName" title="${esc(project.name)}" onclick="projectMenu()">${icon("folder")}<span>` +
        esc(project.name) +
        "</span>" +
        (projects.items.some((p) => p.unread) ? "●" : "") +
        icon("chevron-down") +
        "</button>"
      : "");
  const besideProject =
    editor &&
    desktop.matches &&
    !document.body.classList.contains("compactNav");
  (besideProject ? bar : $(".brandRow")).append(toggle);
  positionTagToggle();
  syncNavigation();
  queueBadge();
  icons();
}
function moveLine(from, to) {
  if (from === to || to < 0 || to >= lines.length) return;
  const current = lines[active];
  lines.splice(to, 0, lines.splice(from, 1)[0]);
  active = lines.indexOf(current);
  persist();
  turns();
  $$(".grip")[to].focus();
}
function handles() {
  if (lines.length < 2) return;
  let drag = -1;
  const clear = () =>
    $$(".turn").forEach((el) => el.classList.remove("before", "after"));
  $$(".turn").forEach((el, i) => {
    const b = document.createElement("button");
    b.className = "grip";
    b.draggable = true;
    b.title = tr("Переместить · Alt + ↑/↓", "Move · Alt + ↑/↓");
    b.innerHTML = icon("grip-vertical");
    el.firstElementChild.prepend(b);
    b.onkeydown = (e) => {
      if (e.altKey && ["ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        moveLine(i, i + (e.key === "ArrowDown" ? 1 : -1));
      }
    };
    b.ondragstart = (e) => {
      drag = i;
      e.dataTransfer.setData("text/plain", String(i));
      e.dataTransfer.effectAllowed = "move";
    };
    b.ondragend = () => {
      clear();
      drag = -1;
    };
    const after = (e) =>
      e.clientY > el.getBoundingClientRect().top + el.offsetHeight / 2;
    el.ondragover = (e) => {
      if (drag < 0) return;
      e.preventDefault();
      clear();
      el.classList.add(after(e) ? "after" : "before");
    };
    el.ondrop = (e) => {
      if (drag < 0) return;
      e.preventDefault();
      clear();
      moveLine(drag, i + Number(after(e)) - Number(drag < i));
    };
  });
  icons();
}
const peaksCache = new Map();
let decoding;
async function peaks(url) {
  if (peaksCache.has(url)) return peaksCache.get(url);
  decoding ??= new OfflineAudioContext(1, 1, 24000);
  const buffer = await decoding.decodeAudioData(
    await (await fetch(url)).arrayBuffer(),
  );
  const data = buffer.getChannelData(0),
    bins = new Float32Array(500);
  for (let i = 0; i < data.length; i++) {
    const k = Math.floor((i * 500) / data.length);
    bins[k] = Math.max(bins[k], Math.abs(data[i]));
  }
  const peak = Math.max(0.001, ...bins);
  const values = bins.map((x) => Math.sqrt(x / peak));
  if (peaksCache.size >= 128) peaksCache.delete(peaksCache.keys().next().value);
  peaksCache.set(url, values);
  return values;
}
function wave(t, n = "", kind = "takes", current = false) {
  if(t.builtin&&!hasStockPreview(t.id))return `<small>${tr("Нет готового превью", "No prerecorded preview")}</small>`;
  return (
    '<div class="wave ' +
    (current ? "current" : "") +
    '" data-take="' +
    t.id +
    '"><audio hidden preload="none" src="' +
    (t.builtin ? previewUrl(t.id) : "/" + kind + "/" + t.id + ".wav") +
    '"></audio><button class="listen" title="' +
    tr("Воспроизвести / пауза", "Play / pause") +
    '">' +
    icon("play") +
    "</button>" +
    (n
      ? '<button class="takeNo">' + tr("Дубль ", "Take ") + n + "</button>"
      : "") +
    '<canvas tabindex="0" role="slider" aria-label="' +
    tr("Позиция", "Seek") +
    '"></canvas><small>–:––</small></div>'
  );
}
function timing(t) {
  return t.metrics
    ? '<small class="timing" title="' +
        tr(
          "Время синтеза / длительность аудио. Ниже 1 — быстрее реального времени.",
          "Synthesis time / audio length. Below 1 is faster than real time.",
        ) +
        '">' +
        t.metrics.elapsed.toFixed(1) +
        tr(" с", " s") +
        " · RTF " +
        t.metrics.rtf.toFixed(2) +
        "</small>"
    : "";
}
function deck(t) {
  const list = project[page === "design" ? "previewList" : "resultList"];
  const items = list?.includes(t.id)
    ? list.map((id) => takes.find((x) => x.id === id)).filter(Boolean)
    : [t];
  return (
    '<div class="deck"><div class="waves">' +
    items
      .map((x, i) => wave(x, items.length > 1 ? i + 1 : "", "takes", x === t))
      .join("") +
    '</div><div class="row deckTools"><input type="range" min="0" max="1" step=".01" value="' +
    (localStorage.guppyVolume || 1) +
    '" title="' +
    tr("Громкость", "Volume") +
    '"><span class="grow"></span>' +
    '<span class="timingSlot">' +
    timing(t) +
    "</span>" +
    '<span class="tools">' +
    takeTools(t) +
    "</span></div></div>"
  );
}
function takeTools(t) {
  return (
    '<button title="' +
    tr("Ещё дубль", "Another take") +
    '" onclick="again(\'' +
    t.id +
    "')\">" +
    icon("rotate-cw") +
    "<span>" +
    tr("Ещё дубль", "Another take") +
    '</span></button><button class="export" data-id="' +
    t.id +
    '" title="' +
    tr("Экспорт", "Export") +
    '">' +
    icon("download") +
    "</button>" +
    (t.lines.length === 1
      ? '<button class="outline" data-save="' +
        t.id +
        '" title="' +
        tr("Сохранить голос", "Save voice") +
        '">' +
        icon("bookmark-plus") +
        "<span>" +
        tr("Сохранить голос", "Save voice") +
        "</span></button>"
      : "")
  );
}
function audioRow(t) {
  return (
    '<div class="audioRow">' +
    wave(t) +
    '<span class="tools">' +
    takeTools(t) +
    "</span></div>"
  );
}
function clockTime(s) {
  return Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
}
const lazyWaves = new IntersectionObserver((entries) => {
  for (const e of entries)
    if (e.isIntersecting) {
      lazyWaves.unobserve(e.target);
      e.target.loadPeaks();
    }
});
function initWaves() {
  const current = $(".deck .current");
  if (current)
    current.parentElement.scrollTop =
      current.offsetTop -
      current.parentElement.clientHeight / 2 +
      current.offsetHeight / 2;
  for (const w of $$(".wave:not([data-init])")) {
    w.dataset.init = 1;
    const a = w.querySelector("audio"),
      btn = w.querySelector(".listen"),
      c = w.querySelector("canvas"),
      deck = w.closest(".deck");
    let bins, frame;
    a.volume = Number(localStorage.guppyVolume || 1);
    function draw() {
      const projection=w.mixProjection,timeline=w.mixTimeline;
      const d=projection?.duration??(timeline?timeline.frames/timeline.rate:a.duration||0),time=projection?.time??(timeline?mixFrame(timeline,a.currentTime)/timeline.rate:a.currentTime);
      const width = c.clientWidth,
        h = c.clientHeight;
      c.width = width * 2;
      c.height = h * 2;
      const ctx = c.getContext("2d");
      ctx.scale(2, 2);
      const style = getComputedStyle(c);
      const mixPosition=timeline?mixFrame(timeline,a.currentTime):0;
      if(timeline&&typeof drawMixTimeline==="function")drawMixTimeline(ctx,c,width,h,timeline,mixPosition,"background");
      if (bins)
        for (let x = 0; x < width; x += 4) {
          const y = Math.max(
            2,
            bins[Math.floor((x / width) * bins.length)] * (h - 3),
          );
          ctx.fillStyle =
            x / width < time / d
              ? style.color
              : style.getPropertyValue("--rest");
          ctx.beginPath();
          ctx.roundRect(x, (h - y) / 2, 2.7, y, 1.35);
          ctx.fill();
        }
      if(timeline&&typeof drawMixTimeline==="function")drawMixTimeline(ctx,c,width,h,timeline,mixPosition,"foreground");
      c.setAttribute("aria-valuenow",String(Math.round((100*time)/(d||1))));
      if(timeline&&typeof mixTimelineLabel==="function")c.setAttribute("aria-valuetext",clockTime(time)+" / "+clockTime(d)+" · "+mixTimelineLabel(timeline,mixPosition));
      else if(projection)c.setAttribute("aria-valuetext",tr("В общем диалоге: ","Dialogue playback: ")+clockTime(time)+" / "+clockTime(d));
      else c.removeAttribute("aria-valuetext");
      w.querySelector("small").textContent=(time?clockTime(time)+" / ":"")+(d?clockTime(d):"–:––");
      if(timeline)syncMixTimeline(w);
    }
    w.loadPeaks = async () => {
      a.preload = "metadata";
      try {
        bins = await peaks(a.src);
      } catch {
        c.title = tr("Волна недоступна", "Waveform unavailable");
      }
      if(w.isConnected)draw();
    };
    lazyWaves.observe(w);
    w.redraw = draw;
    function select(play, seek) {
      mixWaveInteraction(w,play,seek);
      let at = seek;
      if (deck && !w.classList.contains("current")) {
        const old = deck.querySelector(".current"),
          audio = old.querySelector("audio");
        if (!audio.paused) {
          at ??= audio.currentTime;
          play = true;
        }
        audio.pause();
        old.classList.remove("current");
        w.classList.add("current");
        const t = takes.find((x) => x.id === w.dataset.take);
        if (page === "design") preview = t;
        else result = t;
        persist();
        deck.querySelector(".tools").innerHTML = takeTools(t);
        deck.querySelector(".timingSlot").innerHTML = timing(t);
        icons();
        old.redraw();
      }
      if (at != null) a.currentTime = w.mixTimeline?Math.max(0,Math.min(w.mixTimeline.frames/w.mixTimeline.rate,at)):at>=a.duration?0:at;
      if (play) {
        if (a.error) a.load();
        a.play().catch((e) => {
          if (e.name !== "AbortError")
            notify(
              stock(w.dataset.take)
                ? tr(
                    "Превью недоступно. Повторите при подключении к сети.",
                    "Preview unavailable. Retry when online.",
                  )
                : e.message,
            );
        });
      }
      draw();
    }
    btn.onclick=()=>{if(a.paused)select(true);else{a.pause();if(w.mixTimeline)draw();}};
    const num = w.querySelector(".takeNo");
    if (num) num.onclick = () => select(false);
    c.onclick = (e) =>
      select(false,(e.offsetX/c.clientWidth)*(w.mixTimeline?w.mixTimeline.frames/w.mixTimeline.rate:a.duration||0));
    c.onkeydown = (e) => {
      if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        select(
          false,
          Math.max(
            0,
            Math.min(
              w.mixTimeline?w.mixTimeline.frames/w.mixTimeline.rate:a.duration-0.01,
              a.currentTime + (e.key === "ArrowLeft" ? -1 : 1),
            ),
          ),
        );
      }
    };
    function tick() {
      draw();
      if (!a.paused && w.isConnected) frame = requestAnimationFrame(tick);
    }
    a.onplay = () => {
      if (w.closest("main")) lastWave = a;
      btn.innerHTML = icon("pause");
      icons();
      cancelAnimationFrame(frame);
      tick();
    };
    a.onpause = () => {
      cancelAnimationFrame(frame);
      btn.innerHTML = icon("play");
      icons();
      draw();
    };
    a.onloadedmetadata = a.onseeked = draw;
    if(w.mixTimeline){a.onseeking=draw;a.onended=()=>{cancelAnimationFrame(frame);draw();};}
  }
  const volume = $(".deckTools input");
  if (volume)
    volume.oninput = () => {
      localStorage.guppyVolume = volume.value;
      for (const a of $$(".wave audio")) a.volume = volume.valueAsNumber;
    };
}
window.addEventListener("resize", () =>
  $$(".wave").forEach((w) => w.redraw?.()),
);
function clearWaves(scope) {
  for (const w of scope.querySelectorAll(".wave")) {
    if (w.contains(lastWave)) lastWave = null;
    lazyWaves.unobserve(w);
    w.querySelector("audio").pause();
  }
}
const folders = storage.data.settings.voiceFolders || { names: [], map: {} };
let folder = "all";
function emptyState(q, lib) {
  const next = lib ? "design" : "speech";
  return (
    '<div class="empty">' +
    icon(q ? "search" : lib ? "library" : "history") +
    "<p>" +
    (q
      ? tr("Ничего не найдено", "No results")
      : lib
        ? tr("Здесь пока нет голосов", "No voices here yet")
        : tr("Здесь появятся ваши дубли", "Your takes will appear here")) +
    "</p>" +
    (q
      ? ""
      : '<button class="primary" onclick="show(\'' +
        next +
        "')\">" +
        (next === "design"
          ? tr("Создать голос", "Create voice")
          : tr("Озвучить текст", "Text to speech")) +
        "</button>" +
        (lib
          ? '<button onclick="importVoice()"> ' +
            tr("Импорт WAV", "Import WAV") +
            "</button>"
          : "")) +
    "</div>"
  );
}
function folderOptions(current) {
  return folders.names
    .map(
      (f) =>
        '<option value="' +
        f.id +
        '" ' +
        (f.id === current ? "selected" : "") +
        ">" +
        esc(f.name) +
        "</option>",
    )
    .join("");
}
function saveFolders() {
  storage.set("voiceFolders", folders);
  if(page==="library"&&$("#query"))collection($("#query").value);
}
async function editFolder(action) {
  const f = folders.names.find((x) => x.id === folder);
  if (action === "remove") {
    if (
      !(await ask(
        tr(
          "Удалить папку? Голоса останутся в библиотеке.",
          "Remove folder? Voices will stay in the library.",
        ),
      ))
    )
      return;
    folders.names = folders.names.filter((x) => x !== f);
    for (const id in folders.map)
      if (folders.map[id] === folder) delete folders.map[id];
    folder = "all";
  } else {
    return nameForm(
      action === "add"
        ? tr("Новая папка", "New folder")
        : tr("Переименовать папку", "Rename folder"),
      tr("Название папки", "Folder name"),
      action === "add" ? "" : f.name,
      (name) => {
        if (action === "add") {
          folder = crypto.randomUUID();
          folders.names.push({ id: folder, name });
        } else f.name = name;
        dlg.close();
        saveFolders();
      },
    );
  }
  saveFolders();
}
function markVoiceCardDeleted(form){
  if(!form?.isConnected)return;
  // A prior confirmed deletion may finish after a new card for this same
  // voice was opened. Never discard newer typed fields or suggest saving a
  // deleted owner; keep the card visible for copying, not editing the DB.
  form.dataset.voiceOwnerDeleted="1";
  for(const button of form.querySelectorAll("button.primary,#removeVoice"))button.disabled=true;
  let notice=form.querySelector("[data-voice-owner-deleted]");
  if(!notice){notice=document.createElement("output");notice.dataset.voiceOwnerDeleted="";notice.className="asrError";notice.setAttribute("role","alert");form.prepend(notice);}
  notice.textContent=tr("Этот голос удалён. Поля оставлены для копирования; сохранение недоступно.","This voice was deleted. Your fields remain for copying; saving is unavailable.");
  const owner=form.closest("dialog");if(owner){clearWaves(owner);for(const wave of owner.querySelectorAll(".wave"))wave.remove();}
}
function editVoice(v) {
  modal(
    tr("Изменить голос", "Edit voice"),
    '<form id="editVoice"><label>'+tr("Имя голоса","Voice name")+'<input required maxlength="80" value="' +
      esc(v.name) +
      '"></label><select><option value="">' +
      tr("Без папки", "No folder") +
      "</option>" +
      folderOptions(folders.map[v.id]) +
      '</select><div class="row colors">' +
      [0, 25, 55, 110, 170, 205, 245, 280, 330]
        .map(
          (h) =>
            '<button type="button" class="orb" style="--h:' +
            h +
            '" data-h="' +
            h +
            '" aria-pressed="' +
            (v.hue === h) +
            '" aria-label="' +
            h +
            '"></button>',
        )
        .join("") +
      '</div><div class="row"><button type="button" id="removeVoice">' +
      icon("trash-2") +
      tr("Удалить", "Delete") +
      '</button><span class="grow"></span><button class="primary">' +
      tr("Сохранить", "Save") +
      "</button></div></form>",
  );
  let hue = v.hue;
  for (const el of $$(".colors button"))
    el.onclick = () => {
      hue = Number(el.dataset.h);
      for (const b of $$(".colors button"))
        b.setAttribute("aria-pressed", String(b === el));
    };
  const ownerForm=$("#editVoice");ownerForm.dataset.voiceOwner=v.id;
  ownerForm.onsubmit = async (e) => {
    e.preventDefault();
    const form=e.currentTarget;if(form.voiceDraftSaving||form.dataset.voiceOwnerDeleted==="1")return;
    const change={name:form.querySelector("input").value,hue,source:form.querySelector("#manualOrigin")?.value,text:form.querySelector("#missingTranscript")?.value.trim()||undefined};
    const target=form.querySelector("select").value;
    form.voiceDraftSaving=true;
    const controls=[...form.querySelectorAll("input,textarea,select,button")].map(el=>[el,el.disabled]);
    const button=form.querySelector(".primary"),previous=button.innerHTML;button.textContent=tr("Сохраняем…","Saving…");
    for(const [el] of controls)el.disabled=true;
    try{await manage(v,change,target,form);}
    finally{form.voiceDraftSaving=false;button.innerHTML=previous;for(const [el,disabled] of controls)el.disabled=disabled;if(form.dataset.voiceOwnerDeleted==="1")markVoiceCardDeleted(form);}
  };
  $("#removeVoice").onclick = async () => {
    if(ownerForm.dataset.voiceOwnerDeleted==="1")return;
    if (pending().some((j) => j.body.lines.some((l) => l.voice === v.id)))
      return notify(tr("Голос используется в очереди", "Voice in queue"));
    const used = projects.items
      .filter((p) => p.lines?.some((l) => l.voice === v.id))
      .map((p) => p.name);
    if (
      await ask(
        tr("Удалить голос ", "Delete voice ") +
          v.name +
          "? " +
          (used.length
            ? tr("Потребуется заменить в ", "Replace in ") + used.join(", ")
            : ""),
      )&&ownerForm.dataset.voiceOwnerDeleted!=="1"
    )
      manage(v, { remove: true, confirmUsed: !!used.length });
  };
}
const voiceManagementPending=new Map();
const voiceManagementKeys=["name","hue","source","text","favorite"];
function voiceManagementFields(change){return change.remove===true?["remove"]:voiceManagementKeys.filter(k=>Object.hasOwn(change,k)&&change[k]!==undefined);}
function voiceManagementFieldPending(id,field){return !!voiceManagementPending.get(id)?.has(field);}
function syncVoiceManagementStars(id){
  const pending=voiceManagementFieldPending(id,"favorite");
  for(const button of $$("button.voiceStar[data-voice-star]"))if(button.dataset.voiceStar===id){
    button.disabled=pending;button.setAttribute("aria-busy",String(pending));
    button.title=pending?tr("Избранное: ждём подтверждения","Favorite: waiting for confirmation"):tr("Избранное","Favorite");
  }
}
function beginVoiceManagement(id,change){
  const fields=voiceManagementFields(change),pending=voiceManagementPending.get(id)||new Map();
  // Same-field requests for the same live voice cannot overlap even when
  // the Library or picker remounts. Unrelated fields/voices and explicit
  // deletion remain independent; do not infer server order from ACK order.
  if(fields.some(field=>pending.has(field)))throw Error(tr("Дождитесь подтверждения предыдущего изменения голоса.","Wait for confirmation of the previous voice change."));
  const token={id,fields};for(const field of fields)pending.set(field,token);voiceManagementPending.set(id,pending);
  if(fields.includes("favorite"))syncVoiceManagementStars(id);return token;
}
function finishVoiceManagement(token){
  const pending=voiceManagementPending.get(token.id);if(!pending)return;
  for(const field of token.fields)if(pending.get(field)===token)pending.delete(field);
  if(!pending.size)voiceManagementPending.delete(token.id);
  if(token.fields.includes("favorite"))syncVoiceManagementStars(token.id);
}
async function requestVoiceManagement(v,change){
  const token=beginVoiceManagement(v.id,change);
  try{
    if(change.remove)await storage.flush();
    const saved=await api("manage",{id:v.id,...change});applyVoiceManagementReceipt(v,saved,change);return saved;
  }finally{finishVoiceManagement(token);}
}
function applyVoiceManagementReceipt(v,saved,change){
  const id=v.id,removed=change.remove===true;
  if(removed){
    // A verified History read may have replaced the cache object since the
    // write started. Reconcile only the actual voice ID, never a colliding
    // take, and never reconstruct an already deleted voice from an old ACK.
    voices=voices.filter(current=>current.id!==id);
  }else{
    if(saved?.id!==id)throw Error(tr("Не подтверждён идентификатор голоса","Voice receipt ID not confirmed"));
    // A Favorite receipt can contain an old name (and vice versa). Apply
    // only fields requested by this operation and confirmed in its receipt;
    // another independently acknowledged field keeps its current value.
    const patch={};for(const k of voiceManagementFields(change))if(Object.hasOwn(saved,k))patch[k]=saved[k];
    const current=get(id);if(current)Object.assign(current,patch);
    if(current!==v)Object.assign(v,patch);
  }
  mediaVoiceAcknowledged(get(id)||v,removed);
}
async function manage(v, change, target, form) {
  const owner=currentModalOwner();
  const notifyHere=text=>{if(!dlg.open||ownsModal(owner))notify(text);};
  try {
    const saved=await requestVoiceManagement(v,change);
    if(change.remove)delete folders.map[v.id];
    if(target!==undefined&&get(v.id))folders.map[v.id]=target;
    if(change.remove&&dlg.open&&!ownsModal(owner)){
      const newer=$("#editVoice");if(newer?.dataset.voiceOwner===v.id)markVoiceCardDeleted(newer);
    }
    // A successful save may have committed *before* deletion while its
    // response arrives afterward. It cannot acknowledge a still-existing
    // voice or close the newer card already marked unavailable.
    if(form&&!change.remove&&(form.dataset.voiceOwnerDeleted==="1"||!get(v.id)))markVoiceCardDeleted(form);
    else{
      if(form)acknowledgeVoiceDraft(form);
      if(ownsModal(owner)&&(!form||form.isConnected))dlg.close();
    }
    $("#total").textContent = voices.length + stockVoices().length;
    saveFolders();
    if(change.remove&&saved.recovery?.length){notifyHere(recoveryHint());await refreshModel().catch(()=>{});}
  } catch (e) {
    notifyHere(e.message);
  }
}
