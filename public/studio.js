let modelInfo;
const family = () => modelInfo?.family || "fish_drama3",
  isGiga = () => family() === "gigaedge_tts";
const isQwen = () => family() === "qwen3_tts";
const usesCues = () => ["fish_drama3", "fish_audio"].includes(family());
const qwenKind = () =>
  isQwen()
    ? modelInfo.items
        .find((i) => i.id === modelInfo.active)
        ?.variant?.split("-")[1]
    : "";
const qwenSpeakers = {
  vivian: "Vivian",
  serena: "Serena",
  uncle_fu: "Uncle Fu",
  dylan: "Dylan",
  eric: "Eric",
  ryan: "Ryan",
  aiden: "Aiden",
  ono_anna: "Ono Anna",
  sohee: "Sohee",
};
const qwenLanguages = [
  "zh",
  "en",
  "ja",
  "ko",
  "de",
  "fr",
  "ru",
  "pt",
  "es",
  "it",
];
const usesReference = () => usesCues() || qwenKind() === "Base";
const instruction = (l) =>
  qwenKind() === "VoiceDesign"
    ? l.qDesign || ""
    : qwenKind() === "CustomVoice"
      ? l.qStyle || ""
      : "";
const builtIn = (id) =>
  id === "voice_2"
    ? tr("Голос 2 · Мужской", "Voice 2 · Male")
    : tr("Голос 1 · Женский", "Voice 1 · Female");
const assigned = (l) =>
  isGiga()
    ? l.builtin || "voice_1"
    : qwenKind() === "CustomVoice"
      ? l.qSpeaker || "vivian"
      : qwenKind() === "VoiceDesign"
        ? ""
        : l.voice;
const prefs = {
  autoplay: false,
  count: 1,
  previewCount: 1,
  presets: [],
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
 <label>${tr("Скорость без изменения тона", "Speed with pitch preserved")} <output id="rate"></output></label>
 <input aria-label="${tr("Скорость", "Speed")}" type="range" id="speed" min="0.5" max="2" step="0.05">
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
    generate: $("#go") && generate,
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
    for (const b of $$("[data-key]")) {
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
  const savedPresets =
    family() === "fish_drama3"
      ? prefs.presets
      : ((prefs.modelPresets ??= {})[family()] ??= []);
  panel.insertAdjacentHTML(
    "afterbegin",
    `<div class="presetBar row">
 <select id="preset" aria-label="${tr("Пресет", "Preset")}"></select>
 <button id="savePreset" title="${tr("Сохранить пресет", "Save preset")}">${icon("save")}</button>
 <button id="deletePreset" title="${tr("Удалить пресет", "Delete preset")}">${icon("trash-2")}</button>
 <span class="grow"></span><label>${tr("Дубли", "Takes")}<select title="${tr("При заданном Seed каждый следующий дубль прибавляет 1", "A fixed seed increments by one per take")}" id="takeCount">${Array.from({ length: 8 }, (_, i) => "<option>" + (i + 1) + "</option>").join("")}</select></label></div>`,
  );
  let updateMode;
  if (usesCues() && !panel.closest(".designer")) {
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
      p.seed === String(seed) &&
      Object.keys(defaults).every((k) => p.sampling[k] === sampling[k]);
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
    sampling = { ...preset.sampling };
    seed = preset.seed;
    prefs[countKey] = preset.count ?? prefs[countKey];
    prefs.singlePass = preset.singlePass ?? !!prefs.singlePass;
    $("#takeCount").value = prefs[countKey];
    savePrefs();
    goState();
    $("#seed").value = seed;
    for (const key of Object.keys(defaults)) {
      if (key === "language")
        $("#qLanguage").value = sampling.language || "auto";
      else $("#" + key).value = $("#" + key + "Range").value = sampling[key];
    }
    persist();
    refresh();
  };
  $("#savePreset").onclick = () => {
    if (!$("#seed").validity.valid) {
      $("#seed").focus();
      return notify(
        tr("Seed от 0 до 2147483647", "Seed must be between 0 and 2147483647"),
      );
    }
    modal(
      tr("Сохранить пресет", "Save preset"),
      `<form><input id="presetName" required maxlength="60" placeholder="${tr("Название", "Name")}"><small>${tr("Сохраняются параметры генерации, Seed, число дублей и режим диалога. Пустой Seed оставляет выбор случайным.", "Includes sampling settings, seed, take count and dialogue mode. Leave the seed empty to randomize.")}</small><button class="primary">${tr("Сохранить", "Save")}</button></form>`,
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
      const item = {
        name,
        sampling: { ...sampling },
        seed: String(seed),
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
    [tr("Мои теги", "My tags"), prefs.custom],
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
let progress = "",
  stopAfter = false;
const jobs = [];
const pending = () =>
  jobs.filter((j) => ["waiting", "running"].includes(j.state));
function jobStatus(j) {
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
function queueBadge() {
  const b = $("#queueBadge"),
    q = pending(),
    j = q[0] || jobs.at(-1);
  b.hidden = !j;
  if (!j) return;
  b.className = j.state;
  b.innerHTML =
    jobIcon(j) +
    "<span>" +
    jobStatus(j) +
    "</span> " +
    (q.length ? q.length + " · " + (j.index || 1) + "/" + j.total : "");
  b.title = j.p.name + " · " + jobStatus(j);
  if (dlg.open && $("#jobs")) queueMenu();
  icons();
}
function queueMenu() {
  modal(
    tr("Очередь", "Queue"),
    '<div id="jobs">' +
      jobs
        .slice(-50)
        .reverse()
        .map(
          (j) =>
            '<div class="job ' +
            j.state +
            '"><div class="row">' +
            jobIcon(j) +
            esc(jobStatus(j)) +
            " · " +
            j.index +
            "/" +
            j.total +
            '<span class="grow"></span>' +
            esc(j.p.name) +
            "</div><small>" +
            esc(j.error || j.body.lines[0].text.slice(0, 90)) +
            "</small></div>",
        )
        .join("") +
      "</div>",
  );
}
function runBatch(chosen, designMode, retry, tracks) {
  const countKey = designMode ? "previewCount" : "count";
  if (modelInfo?.target && modelInfo.target !== modelInfo.active)
    return notify(tr("Идёт смена модели", "Switching model"));
  if (!modelInfo?.active && !modelInfo?.external) return openModels();
  if (modelInfo?.benchmarking)
    return notify(tr("Идёт тест скорости", "Benchmark in progress"));
  unlockMonitor();
  if (
    retry &&
    ((retry.modelKey && retry.modelKey !== modelInfo?.active) ||
      (retry.family || "fish_drama3") !== family())
  )
    return notify(
      tr("Выберите исходную модель", "Select the original model first"),
    );
  if (usesReference() && chosen.some((l) => l.voice && !get(l.voice)))
    return notify(tr("Замените удалённый голос", "Replace the deleted voice"));
  if (qwenKind() === "Base" && chosen.some((l) => !l.voice))
    return notify(
      tr(
        "Для Qwen3-TTS Base выберите голос в каждой реплике",
        "Choose a reference for each Qwen3-TTS Base line",
      ),
    );
  const first = retry || seed === "" ? null : Number(seed);
  if (
    first !== null &&
    (!Number.isInteger(first) || first < 0 || first > 2147483647)
  )
    return notify(tr("Проверьте Seed", "Check seed"));
  persist();
  const task = {
    id: crypto.randomUUID(),
    p: project,
    state: "waiting",
    index: 0,
    tracks,
    copies: prefs[countKey],
    total: retry ? 1 : prefs[countKey] * (tracks?.length || 1),
    first,
    retry,
    dest: designMode ? "preview" : "result",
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
    stopAfter = false;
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
        if (modelInfo?.phase === "loading" || modelInfo?.phase === "idle") {
          await refreshModel();
          while (modelInfo?.phase === "loading") {
            await new Promise((resolve) => setTimeout(resolve, 500));
            await refreshModel();
          }
        }
        j.rendering = true;
        goState();
        const slot = Math.floor(i / j.copies);
        const t = await requestTake({ id: j.id, index: i });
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
              !t.monitored &&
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
              if (!t.monitored && prefs.autoplay && !dlg.open)
                $("#player .current audio,#preview .current audio")
                  ?.play()
                  .catch(() =>
                    notify(tr("Нажмите воспроизведение", "Press play")),
                  );
            }
          } else p.unread = true;
        }
        if (page === "history") historyView?.prepend(t);
        if (stopAfter) break;
      }
      j.state = stopAfter && j.index < j.total ? "stopped" : "done";
      if (project !== p) notify(p.name + " · " + jobStatus(j));
    } catch (e) {
      j.state = "error";
      j.error = e.message;
      notify(e.message);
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
  Object.assign(project, {
    lines,
    desc,
    script: script === demo ? undefined : script,
    seed,
    sampling: family() === "fish_drama3" ? sampling : project.sampling,
    modelSampling: { ...project.modelSampling, [family()]: sampling },
    result: result?.id,
    preview: preview?.id,
  });
  projects.current = project.id;
  storeProjects();
}
function loadProject(p, initial = false) {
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
  if (!initial) persist();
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
        const next = { id: crypto.randomUUID(), name };
        projects.items.push(next);
        dlg.close();
        loadProject(next);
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
  projects.items.splice(i, 1);
  storage.remove(p.id);
  if (project === p) {
    dlg.close();
    loadProject(projects.items[0]);
  } else {
    storeProjects();
    projectMenu();
    projectBar();
  }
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
  const editor = ["speech", "design"].includes(page);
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
  for (const b of $$("nav [data-page]")) b.title = b.textContent.trim();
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
      const d = a.duration || 0,
        time = a.currentTime;
      const width = c.clientWidth,
        h = c.clientHeight;
      c.width = width * 2;
      c.height = h * 2;
      const ctx = c.getContext("2d");
      ctx.scale(2, 2);
      const style = getComputedStyle(c);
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
      c.setAttribute(
        "aria-valuenow",
        String(Math.round((100 * time) / (d || 1))),
      );
      w.querySelector("small").textContent =
        (time ? clockTime(time) + " / " : "") + (d ? clockTime(d) : "–:––");
    }
    w.loadPeaks = async () => {
      a.preload = "metadata";
      try {
        bins = await peaks(a.src);
      } catch {
        c.title = tr("Волна недоступна", "Waveform unavailable");
      }
      draw();
    };
    lazyWaves.observe(w);
    w.redraw = draw;
    function select(play, seek) {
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
      if (at != null) a.currentTime = at >= a.duration ? 0 : at;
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
    btn.onclick = () => (a.paused ? select(true) : a.pause());
    const num = w.querySelector(".takeNo");
    if (num) num.onclick = () => select(false);
    c.onclick = (e) =>
      select(false, (e.offsetX / c.clientWidth) * (a.duration || 0));
    c.onkeydown = (e) => {
      if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        select(
          false,
          Math.max(
            0,
            Math.min(
              a.duration - 0.01,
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
  collection($("#query").value);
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
function editVoice(v) {
  modal(
    tr("Изменить голос", "Edit voice"),
    '<form id="editVoice"><input required maxlength="80" value="' +
      esc(v.name) +
      '"><select><option value="">' +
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
  $("#editVoice").onsubmit = (e) => {
    e.preventDefault();
    manage(
      v,
      {
        name: $("#editVoice input").value,
        hue,
        source: $("#manualOrigin")?.value,
      },
      $("#editVoice select").value,
    );
  };
  $("#removeVoice").onclick = async () => {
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
      )
    )
      manage(v, { remove: true, confirmUsed: !!used.length });
  };
}
async function manage(v, change, target) {
  try {
    if (change.remove) await storage.flush();
    const saved = await api("manage", { id: v.id, ...change });
    if (change.remove) {
      voices = voices.filter((x) => x !== v);
      delete folders.map[v.id];
    } else Object.assign(v, saved);
    if (target !== undefined) folders.map[v.id] = target;
    if (dlg.open) dlg.close();
    $("#total").textContent = voices.length + stockVoices().length;
    saveFolders();
  } catch (e) {
    notify(e.message);
  }
}
