const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const icon = (n) => '<i data-lucide="' + n + '"></i>',
  icons = () => lucide.createIcons();
const ws = $("#workspace"),
  dlg = $("dialog");
let { lines, desc, script, seed } = JSON.parse(localStorage.draft || "{}");
lines ??= [{ voice: "", text: "" }];
desc ??= "";
script ??= demo;
seed ??= "";
let page = "speech",
  voices = [],
  takes = [],
  active = 0,
  busy = false,
  result,
  preview,
  timer,
  filter = "",
  tab = tr("Все", "All");
function notify(text) {
  clearTimeout(timer);
  $("#toast").textContent = text;
  $("#toast").className = "show";
  timer = setTimeout(() => ($("#toast").className = ""), 5000);
}
async function api(url, body) {
  const r = await fetch(
    "/api/" + url,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const data = await r.json();
  if (url === "manage" && r.status === 404)
    throw Error(
      tr(
        "Перезапустите Guppy для управления голосами",
        "Restart Guppy to manage voices",
      ),
    );
  if (!r.ok)
    throw Error(
      localizedError(data.error) || tr("Ошибка сервера", "Server error"),
    );
  return data;
}

const get = (id) => voices.find((v) => v.id === id);
const avatar = (id) =>
  '<span class="orb" style="--h:' +
  (get(id)?.hue ??
    (id
      ? (voices
          .slice()
          .reverse()
          .findIndex((v) => v.id === id) *
          137 +
          22) %
        360
      : 253)) +
  '"></span>';
const voiceBtn = (id) =>
  avatar(id) +
  esc(
    get(id)?.name ||
      (id
        ? tr("Голос удалён · Заменить", "Voice deleted · Replace")
        : tr("Голос модели", "Model voice")),
  ) +
  icon("chevron-down");
const normal = (x) => x.toLowerCase().replaceAll("ё", "е").trim();
const clean = (t) => t.replace(/\[[^\]]*\]|<[^>]+>/g, "").trim();
function modal(title, content) {
  dlg.innerHTML =
    "<header><h2>" +
    esc(title) +
    tr(
      '</h2><button aria-label="Закрыть" onclick="dlg.close()">',
      '</h2><button aria-label="Close" onclick="dlg.close()">',
    ) +
    icon("x") +
    "</button></header>" +
    content;
  if (!dlg.open) dlg.showModal();
  icons();
}
dlg.onclick = (e) => {
  if (e.target === dlg && !dlg.matches(":hover")) dlg.close();
};
dlg.onclose = () => {
  clearWaves(dlg);
  dlg.replaceChildren();
};
function confirmEdit(fn) {
  if (!lines.some((l) => l.text.trim())) return fn();
  modal(
    tr("Заменить текущий текст?", "Replace current text?"),
    tr(
      '<p>Несохранённые изменения в редакторе будут потеряны.</p><button class="primary" id="yes">Заменить</button>',
      '<p>Unsaved changes in the editor will be lost.</p><button class="primary" id="yes">Replace</button>',
    ),
  );
  $("#yes").onclick = () => {
    dlg.close();
    fn();
  };
}
function choose(id) {
  lines[active].voice = id;
  persist();
  dlg.close();
  show("speech");
}
function picker() {
  modal(
    tr("Выберите голос", "Choose a voice"),
    tr(
      '<input id="findVoice" placeholder="Поиск по библиотеке"><div id="choices"></div><div class="row"><button onclick="dlg.close();show(\'design\')">',
      '<input id="findVoice" placeholder="Search library"><div id="choices"></div><div class="row"><button onclick="dlg.close();show(\'design\')">',
    ) +
      icon("wand-sparkles") +
      tr(
        'Создать голос</button><button onclick="importVoice()">',
        'Create voice</button><button onclick="importVoice()">',
      ) +
      icon("upload") +
      tr("Загрузить WAV</button></div>", "Upload WAV</button></div>"),
  );
  const update = () => {
    $("#choices").innerHTML = [
      { id: "", name: tr("Голос модели", "Model voice") },
      ...voices,
    ]
      .filter((v) => normal(v.name).includes(normal($("#findVoice").value)))
      .map(
        (v) =>
          '<div class="row"><button class="select" onclick="choose(\'' +
          v.id +
          "')\">" +
          avatar(v.id) +
          esc(v.name) +
          (v.id === lines[active].voice ? icon("check") : "") +
          "</button>" +
          (v.id
            ? tr(
                '<button title="Прослушать" onclick="audition(this,\'',
                '<button title="Listen" onclick="audition(this,\'',
              ) +
              v.id +
              "')\">" +
              icon("play") +
              "</button>"
            : "") +
          "</div>",
      )
      .join("");
    icons();
  };
  $("#findVoice").oninput = update;
  update();
}
let listener;
function audition(btn, id) {
  const same = listener?.btn === btn && !listener.paused;
  listener?.pause();
  if (same) return;
  const a = (listener = new Audio("/voices/" + id + ".wav"));
  a.btn = btn;
  btn.innerHTML = icon("pause");
  icons();
  a.onpause = () => {
    if (listener === a || listener.btn !== btn) {
      btn.innerHTML = icon("play");
      icons();
    }
  };
  a.play();
}
dlg.addEventListener("close", () => listener?.pause());
document.addEventListener(
  "play",
  (e) => {
    listener?.pause();
    $$("audio").forEach((x) => {
      if (x !== e.target) x.pause();
    });
  },
  true,
);
function mark(i) {
  const a = $$("#turns textarea")[i],
    m = a.previousElementSibling;
  m.innerHTML =
    esc(a.value).replace(/\[[^\]\n]*\]/g, (x) => "<mark>" + x + "</mark>") +
    "\n";
  a.style.height = "auto";
  a.style.height = a.scrollHeight + "px";
}
function focusLine(i) {
  active = i;
  $$(".turn").forEach((el, k) => el.classList.toggle("active", k === i));
}
function turns() {
  clearWaves($("#turns"));
  stopMix();
  $("#turns").innerHTML = lines
    .map(
      (l, i) =>
        '<div class="turn"><div class="row">' +
        (project.editing ? editCheck(i) : "") +
        '<button class="select" onclick="focusLine(' +
        i +
        ');picker()">' +
        voiceBtn(l.voice) +
        '</button><span class="grow"></span>' +
        (project.editing ? '<div class="lineTools row"></div>' : "") +
        (lines.length > 1 || project.editing
          ? tr(
              '<button title="Озвучить реплику" onclick="generate(',
              '<button title="Render line" onclick="generate(',
            ) +
            i +
            ')">' +
            icon(project.editing ? "audio-lines" : "play") +
            (lines.length > 1
              ? tr(
                  '</button><button title="Удалить реплику" onclick="removeLine(',
                  '</button><button title="Remove line" onclick="removeLine(',
                ) +
                i +
                ')">' +
                icon("trash-2") +
                "</button>"
              : "</button>")
          : "") +
        tr(
          '</div><div class="edit"><div aria-hidden="true"></div><textarea spellcheck="false" aria-label="Реплика ',
          '</div><div class="edit"><div aria-hidden="true"></div><textarea spellcheck="false" aria-label="Line ',
        ) +
        (i + 1) +
        tr(
          '" placeholder="Введите текст или выберите аудиотег справа…"></textarea></div></div>',
          '" placeholder="Enter text or choose a cue…"></textarea></div></div>',
        ),
    )
    .join("");
  $$("#turns textarea").forEach((a, i) => {
    a.value = lines[i].text;
    a.onfocus = () => focusLine(i);
    a.oninput = () => {
      lines[i].text = a.value;
      updateStale(i);
      mark(i);
      persist();
      count();
    };
    a.onkeydown = (e) => {
      if (e.key === "/" && !a.value.slice(0, a.selectionStart).match(/\S$/)) {
        e.preventDefault();
        openSearch();
      }
    };
    mark(i);
  });
  focusLine(active);
  handles();
  refreshEdit();
  count();
  icons();
}
function removeLine(i) {
  const remove = () => {
    lines.splice(i, 1);
    active = Math.min(active, lines.length - 1);
    persist();
    turns();
  };
  if (!lines[i].text || confirm(tr("Удалить реплику?", "Remove line?")))
    remove();
}
function addLine() {
  if (lines.length >= 80) return notify(tr("До 80 реплик", "Up to 80 lines"));
  if (
    lines.length === 1 &&
    !lines[0].voice &&
    !lines[0].chosen &&
    voices.length >= 2
  )
    lines[0].voice = voices[0].id;
  const previous = lines.at(-1).voice;
  const next =
    lines.at(-2)?.voice ||
    (previous ? voices.find((v) => v.id !== previous)?.id || previous : "");
  lines.push({ text: "", voice: next });
  if (!previous)
    notify(
      tr(
        "Для разных ролей назначьте каждой реплике голос из библиотеки.",
        "Choose a library voice for each speaker.",
      ),
    );
  active = lines.length - 1;
  persist();
  turns();
  $$("#turns textarea")[active].focus();
}
function count() {
  const n = lines.reduce((s, l) => s + l.text.length, 0);
  const seconds = Math.round(
    lines.reduce((sum, l) => sum + clean(l.text).length, 0) / 13,
  );
  $("#count").textContent =
    n +
    tr(" симв.  ·  ~", " chars  ·  ~") +
    seconds +
    tr(" сек.", " sec.") +
    (seconds >= 40
      ? tr(" · Лучше по репликам", " · Render one line at a time")
      : "");
  $("#count").style.color = seconds >= 40 ? "#ad5919" : "";
  $("#examples").hidden = !!n;
}
function insert(s) {
  const a = $$("#turns textarea")[active];
  const pos = a.selectionStart;
  const prefix = pos && !/\s/.test(a.value[pos - 1]) ? " " : "";
  a.focus();
  a.setSelectionRange(pos, pos);
  if (!document.execCommand("insertText", false, prefix + "[" + s + "] ")) {
    a.setRangeText(prefix + "[" + s + "] ", pos, pos, "end");
    a.dispatchEvent(new Event("input"));
  }
  if (filter) {
    filter = "";
    $("#search").value = "";
    $("#search").dispatchEvent(new Event("input"));
  }
  if (innerWidth < 851) $("aside").classList.remove("pop");
}
function openSearch() {
  if (localStorage.hideTags === "1") panel("hideTags");
  $("aside").classList.add("pop");
  $("#search").focus();
  $("#search").select();
}
const defaults = { temperature: 1, top_p: 0.9, top_k: 4097, max_tokens: 1024 };
let sampling = { ...defaults, ...JSON.parse(localStorage.sampling || "{}") };
function controlsButton() {
  return (
    '<button id="controls" aria-controls="sampling" aria-expanded="false">' +
    icon("sliders-horizontal") +
    "<span>" +
    tr("Параметры", "Parameters") +
    "</span></button>"
  );
}
function samplingPanel() {
  const btn = $("#controls");
  const panel = document.createElement("div");
  panel.id = "sampling";
  panel.hidden = true;
  const bar = btn.parentElement;
  bar.insertAdjacentElement(
    page === "speech" ? "beforebegin" : "afterend",
    panel,
  );
  const fields = [
    [
      "temperature",
      "Temperature",
      0,
      2,
      0.01,
      tr(
        "Ниже — более предсказуемая речь. Выше — больше вариаций, но возможны артефакты.",
        "Lower values are more predictable. Higher values add variety but may cause artifacts.",
      ),
    ],
    [
      "top_p",
      "Top P",
      0,
      1,
      0.01,
      tr(
        "Оставляет варианты с заданной суммарной вероятностью. Чем ниже, тем уже выбор.",
        "Keeps candidates up to this cumulative probability. Lower values narrow the choice.",
      ),
    ],
    [
      "top_k",
      "Top K",
      1,
      4097,
      1,
      tr(
        "Число вариантов после Top P. 4097 снимает ограничение. При малых значениях возможны длинные паузы.",
        "Candidates kept after Top P. 4097 disables the limit. Small values may cause long silences.",
      ),
    ],
    [
      "max_tokens",
      tr("Лимит кадров", "Frame limit"),
      1,
      2048,
      1,
      tr(
        "Потолок на фрагмент, около 21,5 кадра в секунду. Малый лимит может оборвать речь. Доступную длину ограничивает контекст.",
        "Maximum per chunk at about 21.5 frames per second. Low values may cut speech short. Context limits apply.",
      ),
    ],
  ];
  panel.innerHTML =
    '<div class="paramGrid">' +
    fields
      .map(
        ([id, label, min, max, step, hint]) =>
          `<div><label for="${id}">${label} <small id="${id}Hint"></small><input type="number" id="${id}" min="${min}" max="${max}" step="${step}" aria-describedby="${id}Help"></label><input aria-label="${label}" type="range" min="${min}" max="${max}" step="${step}" id="${id}Range"><small id="${id}Help">${hint}</small></div>`,
      )
      .join("") +
    '</div><div class="seedRow"><label>Seed <input type="number" min="0" max="2147483647" id="seed" placeholder="' +
    tr("Случайный", "Random") +
    '" value="' +
    esc(seed) +
    '"></label><small>' +
    tr(
      "Оставьте пустым для разных дублей. Задайте число, чтобы сравнить настройки.",
      "Leave blank for a random take. Fix a number to compare settings.",
    ) +
    '</small><button id="resetParams">' +
    icon("rotate-ccw") +
    tr("Сбросить", "Reset") +
    "</button></div>";
  const syncPreset = presets(panel, refresh);
  function refresh() {
    syncPreset();
    persist();
    btn.classList.toggle(
      "changed",
      seed !== "" ||
        Object.keys(defaults).some((k) => sampling[k] !== defaults[k]),
    );
    $("#max_tokensHint").textContent =
      "≈ " + (sampling.max_tokens / 21.5).toFixed(1) + tr(" с", " s");
  }
  for (const [key] of fields) {
    const number = $("#" + key),
      range = $("#" + key + "Range");
    number.value = range.value = sampling[key];
    range.oninput = () => {
      number.value = range.value;
      sampling[key] = range.valueAsNumber;
      refresh();
    };
    number.oninput = () => {
      if (number.value !== "" && number.validity.valid) {
        range.value = number.value;
        sampling[key] = number.valueAsNumber;
        refresh();
      }
    };
    number.onblur = () => {
      number.value = sampling[key];
    };
  }
  $("#seed").oninput = (e) => {
    seed = e.target.value;
    persist();
    refresh();
  };
  $("#resetParams").onclick = () => {
    sampling = { ...defaults };
    seed = "";
    $("#seed").value = "";
    for (const [key] of fields)
      $("#" + key).value = $("#" + key + "Range").value = sampling[key];
    persist();
    refresh();
  };
  btn.onclick = () => {
    panel.hidden = !panel.hidden;
    btn.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden && page === "design")
      panel.scrollIntoView({ block: "nearest" });
  };
  refresh();
}
function speech() {
  ws.innerHTML =
    '<div class="paper"><div id="editBar" class="row"></div><div class="scroll"><div id="turns"></div><button class="outline" onclick="addLine()" id="addLine">' +
    icon("plus") +
    tr(
      'Добавить спикера</button><div id="examples"><small>Начните с примера</small>',
      'Add speaker</button><div id="examples"><small>Try an example</small>',
    ) +
    samples
      .map(
        ([n], i) => '<button onclick="example(' + i + ')">' + n + "</button>",
      )
      .join("") +
    '</div></div><div class="bar"><button id="mobileTags" onclick="openSearch()">' +
    icon("tags") +
    tr(
      'Теги</button><span id="count"></span><span class="grow"></span>',
      'Cues</button><span id="count"></span><span class="grow"></span>',
    ) +
    controlsButton() +
    tr(
      '<button id="go" class="primary" onclick="generate()"></button></div></div><aside><div class="row"><h2>Аудиотеги</h2><span class="grow"></span><button title="Справка" onclick="help()">',
      '<button id="go" class="primary" onclick="generate()"></button></div></div><aside><div class="row"><h2>Voice cues</h2><span class="grow"></span><button title="Help" onclick="help()">',
    ) +
    icon("circle-help") +
    "</button><button class=\"close\" onclick=\"this.closest('aside').classList.remove('pop')\">" +
    icon("x") +
    '</button></div><label class="search">' +
    icon("search") +
    tr(
      '<input id="search" placeholder="Поиск по настроению" value="',
      '<input id="search" placeholder="Search by mood" value="',
    ) +
    esc(filter) +
    '"><kbd>/</kbd></label><div id="tabs"></div><div id="tags"></div><button class="outline" onclick="customCue()">' +
    icon("plus") +
    tr("Своя ремарка</button></aside>", "Custom cue</button></aside>");
  $("#tabs").innerHTML = [tr("Все", "All"), "★", ...Object.keys(groups)]
    .map((n) => "<button>" + n + "</button>")
    .join("");
  function update() {
    $$("#tabs button").forEach((b) =>
      b.classList.toggle(
        "on",
        b.textContent === (filter ? tr("Все", "All") : tab),
      ),
    );
    tags();
  }
  $$("#tabs button").forEach(
    (b) =>
      (b.onclick = () => {
        filter = $("#search").value = "";
        tab = b.textContent;
        update();
      }),
  );
  $("#search").oninput = (e) => {
    filter = e.target.value;
    update();
  };
  $("#search").onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      $("#tags button")?.click();
    }
    if (e.key === "Escape") {
      filter = $("#search").value = "";
      update();
      $$("#turns textarea")[active].focus();
      $("aside").classList.remove("pop");
    }
  };
  update();
  turns();
}
function example(i) {
  lines = samples[i][1].map(([text], k) => ({
    voice: voices.length >= samples[i][1].length ? voices[k].id : "",
    text,
  }));
  if (lines.length > 1 && !lines[0].voice)
    notify(
      tr(
        "Для двух разных голосов назначьте каждой реплике голос из библиотеки.",
        "Assign a different library voice to each speaker.",
      ),
    );
  active = 0;
  turns();
  persist();
}
function help() {
  modal(
    tr("Как ставить ремарки", "Using cues"),
    tr(
      "<p>Поставьте курсор перед нужным словом и нажмите на тег. Наберите <b>/</b> в начале слова для поиска и Enter для вставки. В тексте сразу видна команда, которая уйдёт модели.</p><p>Для разных ролей назначьте каждой реплике голос из библиотеки. Без референсов личность диктора может меняться.</p><p>Ремарки задают направление. Модель может пропускать их, а длина пауз приблизительна. Длинные сцены лучше делить на дубли примерно до 40 секунд.</p>",
      " <p>Place the cursor before a word and click a cue. Type <b>/</b> at a word boundary to search, then press Enter. The editor shows the actual prompt sent to the model.</p><p>Assign a library voice to each speaker. Without references, the voice may change.</p><p>The model may skip cues. Pause lengths are approximate. Keep scenes under about 40 seconds per take.</p>",
    ),
  );
}
function design() {
  ws.innerHTML =
    tr(
      '<div class="scroll full"><div class="designer"><h2>Каким будет голос?</h2><p>Опишите возраст, тембр, характер и манеру речи.</p><textarea id="desc" maxlength="500" placeholder="Мягкий женский голос около тридцати лет, тёплый, с лёгкой хрипотцой. Говорит спокойно и чуть иронично.">',
      '<div class="scroll full"><div class="designer"><h2>What should the voice sound like?</h2><p>Describe age, tone, personality and delivery.</p><textarea id="desc" maxlength="500" placeholder="A soft female voice in her thirties, warm and slightly raspy, calm with a touch of irony.">',
    ) +
    esc(desc) +
    tr(
      '</textarea><div id="presets"></div><h3>Текст для пробы</h3><textarea id="script" maxlength="600">',
      '</textarea><div id="presets"></div><h3>Sample text</h3><textarea id="script" maxlength="600">',
    ) +
    esc(script) +
    tr(
      '</textarea><div class="row"><small>Длительность зависит от темпа речи</small><span class="grow"></span>',
      '</textarea><div class="row"><small>Duration depends on speaking pace</small><span class="grow"></span>',
    ) +
    controlsButton() +
    '<button class="primary" id="go" onclick="generate()"></button></div><div id="preview"></div></div></div>';
  const presets = {
    [tr("Рассказчик", "Narrator")]:
      "Mature male narrator, deep warm resonant voice, calm and thoughtful, unhurried delivery",
    [tr("Ведущая", "Presenter")]:
      "Young adult woman, bright clear voice, lively and confident radio host",
    [tr("Детектив", "Detective")]:
      "Middle-aged man, low gravelly voice, weary with dry humor, measured delivery",
  };
  for (const [n, s] of Object.entries(presets)) {
    const b = document.createElement("button");
    b.textContent = n;
    b.onclick = () => {
      $("#desc").value = desc = s;
      persist();
    };
    $("#presets").append(b);
  }
  $("#desc").oninput = (e) => {
    desc = e.target.value;
    persist();
  };
  $("#script").oninput = (e) => {
    script = e.target.value;
    persist();
  };
}
function goState() {
  if (!$("#go")) return;
  $("#stopAfter")?.remove();
  if (busy && progress) {
    const b = document.createElement("button");
    b.id = "stopAfter";
    b.innerHTML = icon("square");
    b.title = tr("Остановить после текущего дубля", "Stop after current take");
    b.disabled = stopAfter;
    b.onclick = () => {
      stopAfter = true;
      b.disabled = true;
    };
    $("#go").before(b);
  }
  const current = pending()[0];
  const waitingCount = pending().length - 1;
  const label =
    (current?.rendering
      ? tr("Идёт генерация", "Generating")
      : tr("Подготовка модели", "Preparing model")) +
    (progress ? " · " + progress : "") +
    (waitingCount > 0 ? " · +" + waitingCount : "");
  $("#go").classList.toggle("generating", busy);
  $("#go").setAttribute("aria-live", "polite");
  $("#go").disabled = false;
  $("#go").innerHTML = busy
    ? icon("loader-circle") +
      "<span>" +
      label +
      "<small>" +
      tr("Добавить в очередь", "Add to queue") +
      "</small></span>"
    : icon("audio-lines") +
      (page === "design"
        ? tr("Создать пробу", "Generate preview")
        : project.editing
          ? selectedLines.size
            ? tr("Выбранные", "Selected") + " · " + selectedLines.size
            : tr("По репликам", "Render lines")
          : tr("Озвучить", "Generate")) +
      (prefs.count > 1 ? " ×" + prefs.count : "") +
      " <kbd>" +
      esc(keyFor("generate").replace("Enter", "↵")) +
      "</kbd>";
  if (project.editing && page === "speech") editProgress();
  icons();
}
async function generate(i) {
  const designMode = page === "design";
  const chosen = designMode
    ? [{ voice: "", text: script }]
    : typeof i === "number"
      ? [lines[i]]
      : lines.filter(
          (l) =>
            l.text.trim() &&
            (!project.editing || !selectedLines.size || selectedLines.has(l)),
        );
  if (designMode && !desc.trim()) {
    $("#desc").focus();
    return notify(
      tr(
        "Опишите голос или выберите пример",
        "Describe the voice or pick a preset",
      ),
    );
  }
  if (!chosen.length || chosen.some((l) => !clean(l.text)))
    return notify(
      tr("Добавьте текст для озвучки", "Add some text to generate speech"),
    );

  if (!designMode && project.editing)
    return runBatch(chosen, false, null, chosen);
  return runBatch(chosen, designMode);
}
document.addEventListener("click", (e) => {
  const b = e.target.closest(".export,[data-save]");
  if (b?.dataset.id) exportTake(b.dataset.id);
  if (b?.dataset.save) saveVoice(b.dataset.save);
});
function player() {
  clearWaves($("#player"));
  if ($("#preview")) clearWaves($("#preview"));
  $("#player").innerHTML =
    page === "speech" && !project.editing && result ? deck(result) : "";
  if ($("#preview") && preview)
    $("#preview").innerHTML =
      tr("<h3>Проба голоса</h3><small>", "<h3>Voice preview</h3><small>") +
      esc(preview.description) +
      "</small>" +
      deck(preview);
  initWaves();
  icons();
}
function saveVoice(id) {
  const t = takes.find((x) => x.id === id);
  voiceForm(t);
}
function importVoice() {
  voiceForm();
}
function voiceForm(t) {
  modal(
    t
      ? tr("Сохранить голос", "Save voice")
      : tr("Импорт голоса", "Import voice"),
    tr(
      '<form><label>Имя<input required name="title" maxlength="80" placeholder="Например, Марина"></label>',
      '<form><label>Name<input required name="title" maxlength="80" placeholder="For example, Marina"></label>',
    ) +
      (t
        ? '<audio controls src="/takes/' + t.id + '.wav"></audio>'
        : tr(
            '<label>Референс WAV · до 30 секунд, 25 МБ<input required type="file" accept=".wav" name="wav"></label>',
            '<label>WAV reference · up to 30 seconds, 25 MB<input required type="file" accept=".wav" name="wav"></label>',
          )) +
      tr(
        '<label>Точная расшифровка без ремарок<textarea required maxlength="4000" name="words">',
        '<label>Exact transcript without cues<textarea required maxlength="4000" name="words">',
      ) +
      esc(t ? clean(t.lines[0].text) : "") +
      tr(
        '</textarea></label><small>Проверьте, что текст совпадает с записью.</small><output></output><button class="primary">Сохранить в библиотеку</button></form>',
        '</textarea></label><small>Check that the text matches the recording.</small><output></output><button class="primary">Save to library</button></form>',
      ),
  );
  $("dialog form").onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target,
      f = new FormData(form),
      btn = form.querySelector("button");
    btn.disabled = true;
    try {
      const b = { name: f.get("title"), text: f.get("words"), take: t?.id };
      if (!t) {
        const wav = f.get("wav");
        if (wav.size > 25000000)
          throw Error(
            tr("Максимальный размер 25 МБ", "Maximum file size is 25 MB"),
          );
        b.audio = await new Promise((ok, no) => {
          const r = new FileReader();
          r.onload = () => ok(r.result.split(",")[1]);
          r.onerror = no;
          r.readAsDataURL(wav);
        });
        const probe = new Audio(URL.createObjectURL(wav));
        try {
          await new Promise((ok, no) => {
            probe.onloadedmetadata = ok;
            probe.onerror = () =>
              no(Error(tr("Не удалось прочитать WAV", "Could not read WAV")));
          });
          if (probe.duration > 30)
            throw Error(
              tr(
                "Выберите запись до 30 секунд",
                "Choose a recording up to 30 seconds long",
              ),
            );
        } finally {
          URL.revokeObjectURL(probe.src);
        }
      }
      const v = await api("voice", b);
      voices.unshift(v);
      folder = "all";
      dlg.close();
      show("library");
      notify(tr("Голос сохранён", "Voice saved"));
    } catch (err) {
      form.querySelector("output").textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  };
}
function restore(id) {
  const t = takes.find((t) => t.id === id);
  const apply = () => {
    seed = t.seed;
    sampling = { ...defaults, ...t.sampling };
    if (t.description) {
      desc = t.description;
      script = t.lines[0].text;
      preview = t;
      show("design");
    } else {
      lines = structuredClone(t.lines);
      active = 0;
      result = t;
      show("speech");
    }
    persist();
  };
  if (t.description) {
    if (
      !desc ||
      desc === t.description ||
      confirm(
        tr(
          "Заменить текущее описание и текст пробы?",
          "Replace the current description and sample text?",
        ),
      )
    )
      apply();
  } else confirmEdit(apply);
}
function collection(q = "") {
  clearWaves(ws);
  const lib = page === "library";
  if (lib) return library(q);
  const cards = takes
    .filter((t) => normal(JSON.stringify(t)).includes(normal(q)))
    .map(
      (t) =>
        '<div class="card"><div class="row"><small>' +
        new Date(t.time).toLocaleString(locale) +
        " · Seed " +
        t.seed +
        " · " +
        (t.description
          ? tr("Проба голоса", "Voice preview")
          : t.lines
              .map((l) =>
                esc(get(l.voice)?.name || tr("Голос модели", "Model voice")),
              )
              .filter((v, i, a) => a.indexOf(v) === i)
              .join(", ")) +
        '</small><span class="grow"></span><button onclick="restore(\'' +
        t.id +
        "')\">" +
        icon("rotate-ccw") +
        tr("В редактор</button></div><p>", "Open in editor</button></div><p>") +
        esc(
          [t.description, ...t.lines.map((l) => l.text)]
            .filter(Boolean)
            .join("\n"),
        ) +
        "</p>" +
        audioRow(t) +
        "</div>",
    )
    .join("");
  ws.innerHTML =
    '<div class="scroll full"><div class="' +
    'history">' +
    (cards || emptyState(q, false)) +
    "</div></div>";
  initWaves();
  icons();
}
function show(next) {
  stopMix();
  clearWaves(document);
  page = next;
  projectBar();
  listener?.pause();
  $("#total").textContent = voices.length;
  $$("nav [data-page]").forEach((b) =>
    b.classList.toggle("selected", b.dataset.page === page),
  );
  $("h1").textContent =
    $("nav .selected").firstElementChild.nextSibling.textContent.trim();
  $("#actions").innerHTML =
    page === "speech"
      ? "<button onclick=\"confirmEdit(()=>{lines=[{voice:'',text:''}];active=0;seed='';result=null;persist();show(page)})\">" +
        icon("file-plus-2") +
        tr("Новый текст</button>", "New text</button>")
      : page === "design" || page === "settings"
        ? ""
        : tr(
            '<input placeholder="Поиск" id="query">',
            '<input placeholder="Search" id="query">',
          ) +
          (page === "library"
            ? '<button class="outline" onclick="importVoice()">' +
              icon("upload") +
              tr("Импорт WAV</button>", "Import WAV</button>")
            : "");
  ws.innerHTML = "";
  $("#player").innerHTML = "";
  if (page === "speech") speech();
  else if (page === "design") design();
  else if (page === "settings") settings();
  else {
    collection();
    $("#query").oninput = (e) => collection(e.target.value);
  }
  if ($("#addLine")) $("#addLine").title = keyFor("line");
  if ($("#controls")) samplingPanel();
  goState();
  player();
}
$$("nav [data-page]").forEach((b) => (b.onclick = () => show(b.dataset.page)));
window.onresize = () => $$("#turns textarea").forEach((a, i) => mark(i));
document.fonts.ready.then(() => window.onresize());
window.onkeydown = shortcuts;
translateNavigation();
api("data")
  .then((data) => {
    voices = data.voices;
    takes = data.takes;
    loadProject(project);
  })
  .catch((e) => notify(e.message));
function translateNavigation() {
  document.documentElement.lang = locale;
  const titles = [
    tr("Текст в речь", "Text to speech"),
    tr("Создать голос", "Create voice"),
    tr("Мои голоса", "Voices"),
    tr("История", "History"),
    tr("Настройки", "Settings"),
  ];
  $$("nav button").forEach(
    (b, i) => (b.firstElementChild.nextSibling.textContent = titles[i]),
  );
}
function changeLanguage() {
  const oldDemo = demo;
  locale = language();
  groups = tr(russianGroups, englishGroups);
  samples = tr(russianSamples, englishSamples);
  demo = tr(russianDemo, englishDemo);
  if (script === oldDemo) script = demo;
  filter = "";
  tab = tr("Все", "All");
  translateNavigation();
  show(page);
}
window.addEventListener("languagechange", () => {
  if (language() !== locale && !dlg.open) changeLanguage();
});
let settingsSection = "prefUI";
function settings() {
  const sections = [
    ["prefUI", tr("Интерфейс", "Interface")],
    ["prefEngine", tr("Модель и скорость", "Model & performance")],
    ["prefAudio", tr("Звук и экспорт", "Audio & export")],
    ["prefKeys", tr("Горячие клавиши", "Shortcuts")],
  ];
  ws.innerHTML = `<div class="scroll full"><div class="preferences"><div role="group" class="prefNav">${sections.map(([id, label]) => `<button aria-controls="${id}">${label}</button>`).join("")}</div><section id="prefUI"><h2>${tr("Интерфейс", "Interface")}</h2>
 <label>${tr("Тема", "Theme")}<select id="theme">
 <option value="auto">${tr("Как в системе", "System")}</option>
 <option value="light">${tr("Светлая", "Light")}</option>
 <option value="dark">${tr("Тёмная", "Dark")}</option>
 </select></label>
 <label>${tr("Язык интерфейса", "Interface language")}<select id="language">
 <option value="auto">${tr("Как в системе", "System")}</option>
 <option value="ru">Русский</option>
 <option value="en">English</option>
 </select></label>
 </section><section id="prefEngine"></section></div></div>`;
  extraSettings();
  performanceSettings();
  const row = document.createElement("label");
  row.innerHTML =
    tr("Модель", "Model") +
    '<button id="modelChoice">Drama 3 · ' +
    tr("Выбрать", "Choose") +
    "</button>";
  row.querySelector("button").onclick = () => openModels();
  $("#prefEngine").prepend(row);
  const buttons = [...document.querySelectorAll(".prefNav button")];
  function selectSection(id) {
    settingsSection = id;
    for (const button of buttons) {
      const target = button.getAttribute("aria-controls");
      button.setAttribute("aria-pressed", String(target === id));
      $("#" + target).hidden = target !== id;
    }
  }
  for (const button of buttons)
    button.onclick = () => selectSection(button.getAttribute("aria-controls"));
  selectSection(settingsSection);
  for (const key of ["theme", "language"]) {
    const select = $("#" + key);
    select.value = localStorage[key] || "auto";
    select.onchange = () => {
      localStorage[key] = select.value;
      if (key === "theme") applyTheme();
      else {
        changeLanguage();
        $("#language").focus();
      }
    };
  }
}

function localizedError(message) {
  if (locale === "ru") return message;
  return (
    {
      "Неверная запись": "Invalid record",
      "Проверьте текст и длину полей": "Check the text and field lengths",
      "Выберите запись одного голоса": "Choose a single voice recording",
      "Не удалось прочитать WAV. Проверьте файл и установку FFmpeg.":
        "Cannot read WAV. Check your file and FFmpeg installation.",
      "Проверьте реплики": "Check your lines",
      "Максимум 16 голосов": "Up to 16 voices",
      "Для диалога с референсами выберите голос в каждой реплике":
        "Choose a voice for every line of dialogue",
      "Seed от 0 до 2147483647": "Seed must be between 0 and 2147483647",
      "Сервер не вернул WAV": "No WAV received",
      "Слишком большой файл": "File is too large",
      "Дождитесь предыдущей генерации": "Wait for the previous take to finish",
      "Нет связи с Drama 3. Проверьте сервер.":
        "Cannot reach Drama 3. Check your server.",
    }[message] || message
  );
}
