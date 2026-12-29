const prefs = {
  autoplay: false,
  count: 1,
  presets: [],
  stars: [],
  custom: [],
  format: "wav",
  normalize: false,
  speed: 1,
  keys: {},
  ...JSON.parse(localStorage.studio || "{}"),
};
const savePrefs = () => (localStorage.studio = JSON.stringify(prefs));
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
function exportTake(id) {
  const take = takes.find((t) => t.id === id);
  const opts = {
    id,
    format: prefs.format,
    speed: prefs.speed,
    normalize: prefs.normalize,
  };
  modal(
    tr("Экспорт", "Export"),
    `<div class="audioOptions">${audioFields()}</div>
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
        audio.src = src;
        err.textContent = "";
      }
      if (download) {
        const link = document.createElement("a");
        link.href = src;
        link.download =
          "Drama-" + take.seed + "-" + id.slice(0, 6) + "." + opts.format;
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
  line: ["Добавить спикера", "Add speaker", "Alt+Enter"],
  search: ["Найти тег", "Find cue", "Ctrl+K"],
  params: ["Параметры", "Parameters", "Alt+P"],
  playback: ["Пуск / пауза", "Play / pause", "Alt+Space"],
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
function shortcuts(e) {
  if (
    document.querySelector("dialog[open]") ||
    e.defaultPrevented ||
    e.isComposing ||
    e.repeat
  )
    return;
  const action = Object.keys(actions).find((id) => keyFor(id) === chord(e));
  if (!action) return;
  const audio = $("#player audio,#preview audio");
  const fn = {
    generate: $("#go") && generate,
    line: $("#turns") && addLine,
    search: $("#search") && openSearch,
    params: $("#controls") && (() => $("#controls").click()),
    playback: audio && (() => (audio.paused ? audio.play() : audio.pause())),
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
    `<h2>${tr("Воспроизведение", "Playback")}</h2>
 <label>${tr("Автоматически слушать новые дубли", "Autoplay new takes")}<input id="autoplay" type="checkbox"></label>
 <h2>${tr("Экспорт по умолчанию", "Export defaults")}</h2>${audioFields()}
 <h2>${tr("Горячие клавиши", "Shortcuts")}</h2>
 <small>${tr("Нажмите на сочетание и введите новое с Ctrl, Alt или ⌘. Esc отменяет ввод.", "Click a shortcut and press a new combination with Ctrl, Alt or ⌘. Esc cancels.")}</small>
 <div id="shortcuts"></div><button id="resetKeys">${tr("Вернуть стандартные сочетания", "Reset shortcuts")}</button>`,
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
  panel.insertAdjacentHTML(
    "afterbegin",
    `<div class="presetBar row">
 <select id="preset" aria-label="${tr("Пресет", "Preset")}"></select>
 <button id="savePreset" title="${tr("Сохранить пресет", "Save preset")}">${icon("save")}</button>
 <button id="deletePreset" title="${tr("Удалить пресет", "Delete preset")}">${icon("trash-2")}</button>
 <span class="grow"></span><label>${tr("Дубли", "Takes")}<select title="${tr("При заданном Seed каждый следующий дубль прибавляет 1", "A fixed seed increments by one per take")}" id="takeCount">${Array.from({ length: 8 }, (_, i) => "<option>" + (i + 1) + "</option>").join("")}</select></label></div>`,
  );
  const list = $("#preset");
  function draw() {
    list.innerHTML =
      '<option value="">' +
      tr("Выбрать пресет", "Choose preset") +
      "</option>" +
      prefs.presets
        .map((p, i) => '<option value="' + i + '">' + esc(p.name) + "</option>")
        .join("");
    sync();
  }
  function sync() {
    const index = prefs.presets.findIndex(
      (p) =>
        p.seed === String(seed) &&
        Object.keys(defaults).every((k) => p.sampling[k] === sampling[k]),
    );
    list.value = index < 0 ? "" : String(index);
    $("#deletePreset").disabled = index < 0;
  }
  list.onchange = () => {
    const preset = prefs.presets[list.value];
    if (!preset) return sync();
    sampling = { ...preset.sampling };
    seed = preset.seed;
    $("#seed").value = seed;
    for (const key of Object.keys(defaults))
      $("#" + key).value = $("#" + key + "Range").value = sampling[key];
    persist();
    refresh();
  };
  $("#savePreset").onclick = () => {
    if (!$("#seed").validity.valid) return $("#seed").reportValidity();
    modal(
      tr("Сохранить пресет", "Save preset"),
      `<form><input id="presetName" required maxlength="60" placeholder="${tr("Название", "Name")}"><small>${tr("Сохраняются параметры генерации и Seed. Пустой Seed оставляет выбор случайным.", "Includes sampling settings and seed. Leave the seed empty to randomize.")}</small><button class="primary">${tr("Сохранить", "Save")}</button></form>`,
    );
    $("dialog form").onsubmit = (e) => {
      e.preventDefault();
      const name = $("#presetName").value.trim();
      if (!name) return;
      const i = prefs.presets.findIndex((p) => normal(p.name) === normal(name));
      if (i >= 0 && !confirm(tr("Заменить пресет?", "Replace preset?"))) return;
      const item = { name, sampling: { ...sampling }, seed: String(seed) };
      if (i >= 0) prefs.presets.splice(i, 1);
      prefs.presets.unshift(item);
      savePrefs();
      draw();
      dlg.close();
    };
  };
  $("#deletePreset").onclick = () => {
    if (list.value !== "" && confirm(tr("Удалить пресет?", "Delete preset?"))) {
      prefs.presets.splice(Number(list.value), 1);
      savePrefs();
      draw();
    }
  };
  $("#takeCount").value = prefs.count;
  $("#takeCount").onchange = (e) => {
    prefs.count = Number(e.target.value);
    savePrefs();
    goState();
  };
  draw();
  return sync;
}

function customCue(index = -1) {
  const saved = prefs.custom[index];
  modal(
    tr("Своя ремарка", "Custom cue"),
    `<form>
 <label>${tr("Название в студии", "Display name")}<input id="cueName" maxlength="60" placeholder="${tr("Сдерживает смех", "Holding back laughter")}" value="${esc(saved?.[0])}"></label>
 <label>${tr("Подсказка для модели", "Model prompt")}<input required id="cuePrompt" maxlength="200" placeholder="trying not to laugh" value="${esc(saved?.[1])}"></label>
 <small>${tr("Студия добавит квадратные скобки. Это подсказка для актёрской подачи, модель может её пропустить.", "Brackets are added automatically. The model may skip a performance cue.")}</small>
 <div class="row"><button class="primary" value="save">${tr("Сохранить", "Save")}</button><button value="insert">${tr("Вставить один раз", "Insert once")}</button>${saved ? '<button type="button" id="removeCue">' + icon("trash-2") + "</button>" : ""}</div></form>`,
  );
  if (saved)
    $("#removeCue").onclick = () => {
      if (!confirm(tr("Удалить тег?", "Delete cue?"))) return;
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
    [tr("Мои теги", "My cues"), prefs.custom],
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
            "Click ☆ next to a cue to pin it here.",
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
const batches = { speech: [], design: [] };
function switchTake(t) {
  if (page === "design") preview = t;
  else result = t;
  player();
}
function takePicker(t) {
  const list = batches[page] || [];
  if (list.length < 2 || !list.includes(t)) return "";
  return (
    '<select class="takePicker" aria-label="' +
    tr("Дубль", "Take") +
    '">' +
    list
      .map(
        (item, i) =>
          "<option " +
          (item === t ? "selected" : "") +
          ' value="' +
          i +
          '">' +
          tr("Дубль ", "Take ") +
          (i + 1) +
          "</option>",
      )
      .join("") +
    "</select>"
  );
}
async function runBatch(chosen, designMode) {
  const dest = designMode ? "design" : "speech";
  const total = prefs.count,
    first = seed === "" ? null : Number(seed);
  if (
    first !== null &&
    (!Number.isInteger(first) || first < 0 || first > 2147483647)
  )
    return notify(tr("Проверьте Seed", "Check seed"));
  const body = structuredClone({
    description: designMode ? desc : "",
    lines: chosen,
    sampling,
  });
  const list = [];
  busy = true;
  stopAfter = false;
  try {
    await waitForModel();
    for (let j = 0; j < total; j++) {
      progress = total > 1 ? j + 1 + " / " + total : "";
      goState();
      const t = await api("render", {
        ...body,
        seed: first === null ? null : (first + j) % 2147483648,
      });
      takes.unshift(t);
      list.push(t);
      batches[dest] = list;
      if (designMode) preview = t;
      else result = t;
      if (page === "history") collection($("#query").value);
      if (page === dest) {
        player();
        $("#preview")?.scrollIntoView({ block: "nearest" });
        if (prefs.autoplay && !dlg.open)
          $("#player audio,#preview audio")
            ?.play()
            .catch(() =>
              notify(
                tr(
                  "Браузер заблокировал автовоспроизведение",
                  "Browser blocked autoplay",
                ),
              ),
            );
      }
      if (stopAfter) break;
    }
    if (page !== dest)
      notify(
        tr("Готово! Дубли в истории.", "Done! Find your takes in History."),
      );
  } catch (e) {
    notify(e.message);
  } finally {
    busy = false;
    progress = "";
    goState();
  }
}
