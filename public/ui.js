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
let { lines, desc, script, seed } = project;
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
  $("#toast").className = "";
  if (dlg.open) {
    const note =
      dlg.querySelector(".inlineNotice") || document.createElement("output");
    note.className = "inlineNotice";
    note.textContent = text;
    dlg.querySelector("header")?.after(note);
    timer = setTimeout(() => note.remove(), 5000);
    return;
  }
  $("#toast").textContent = text;
  $("#toast").className = "show";
  timer = setTimeout(() => ($("#toast").className = ""), 5000);
}
// Keep native constraint checks but show validation in the current Guppy view.
document.addEventListener(
  "invalid",
  (e) => {
    e.preventDefault();
    const field = e.target;
    if (field.form && field.form.querySelector(":invalid") !== field) return;
    field.focus();
    notify(
      field.type === "file"
        ? tr("Выберите WAV-файл", "Choose a WAV file")
        : field.validity.valueMissing
          ? tr("Заполните это поле", "Fill in this field")
          : tr("Проверьте значение", "Check this value"),
    );
  },
  true,
);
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
  (speakerInfo[id]?.[2] ??
    get(id)?.hue ??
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
  if (dlg.open) return;
  clearWaves(dlg);
  dlg.replaceChildren();
};
// Use a second dialog so cancelling a confirmation preserves the underlying form.
function ask(message, action = tr("Удалить", "Delete"), danger = true) {
  return new Promise((resolve) => {
    const box = document.createElement("dialog");
    box.className = "ask";
    box.setAttribute("aria-labelledby", "question");
    box.innerHTML = `<h2 id="question">${esc(message)}</h2>
      <form method="dialog" class="row"><button autofocus value="cancel">${tr("Отмена", "Cancel")}</button>
      <button class="primary${danger ? " danger" : ""}" value="yes">${esc(action)}</button></form>`;
    box.onclose = () => {
      box.remove();
      resolve(box.returnValue === "yes");
    };
    box.onclick = (e) => {
      if (e.target === box && !box.matches(":hover")) box.close();
    };
    document.body.append(box);
    box.showModal();
  });
}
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
  if (qwenKind() === "CustomVoice") lines[active].qSpeaker = id;
  else if (isGiga()) lines[active].builtin = id;
  else lines[active].voice = id;
  persist();
  dlg.close();
  show("speech");
}
let listener;
function audition(btn, id) {
  const same = listener?.btn === btn && !listener.paused;
  listener?.pause();
  if (same) return;
  document.querySelectorAll("audio").forEach((audio) => audio.pause());
  const a = (listener = new Audio(
    stock(id) ? previewUrl(id) : "/voices/" + id + ".wav",
  ));
  a.btn = btn;
  btn.innerHTML = icon("pause");
  icons();
  a.onpause = () => {
    if (listener === a || listener.btn !== btn) {
      btn.innerHTML = icon("play");
      icons();
    }
  };
  a.play().catch((e) => {
    if (listener !== a || e.name === "AbortError") return;
    a.onpause();
    btn.title = tr(
      "Превью недоступно. Нажмите для повтора.",
      "Preview unavailable. Click to retry.",
    );
    btn.innerHTML = icon("refresh-cw");
    icons();
  });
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
const cuePattern = /\[[^\[\]\n]*\]/g;
const standardCues = new Set(
  Object.values(russianGroups)
    .flat()
    .map(([, code]) => normal(code)),
);
function speechText(text) {
  if (usesCues() || !text.includes("[")) return text;
  return text
    .replace(cuePattern, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ +([.,!?…;:])/g, "$1")
    .trim();
}
const cueTip = document.createElement("div");
cueTip.id = "cueTip";
cueTip.role = "tooltip";
cueTip.hidden = true;
document.body.append(cueTip);
function closeCueTip() {
  cueTip.hidden = true;
}
document.addEventListener("scroll", closeCueTip, true);
window.addEventListener("blur", closeCueTip);
function hoverCue(e) {
  const marks =
    e.currentTarget.previousElementSibling.querySelectorAll(".skippedCue");
  for (const tag of marks) {
    for (const r of tag.getClientRects()) {
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        continue;
      cueTip.textContent = tag.dataset.hint;
      cueTip.hidden = false;
      cueTip.style.left =
        Math.max(8, Math.min(r.left, innerWidth - cueTip.offsetWidth - 8)) +
        "px";
      cueTip.style.top =
        (r.top > cueTip.offsetHeight + 12
          ? r.top - cueTip.offsetHeight - 7
          : r.bottom + 7) + "px";
      return;
    }
  }
  closeCueTip();
}
function mark(i) {
  closeCueTip();
  const a = $$("#turns textarea")[i],
    m = a.previousElementSibling;
  const html = [];
  let end = 0;
  for (const match of a.value.matchAll(cuePattern)) {
    const raw = match[0],
      tag = esc(raw);
    html.push(esc(a.value.slice(end, match.index)));
    if (!usesCues()) {
      const hint = standardCues.has(normal(raw.slice(1, -1)))
        ? tr(
            sourceNames()[family()] +
              " не поддерживает аудиотеги. Этот тег будет пропущен.",
            sourceNames()[family()] +
              " does not support audio tags. This tag will be skipped.",
          )
        : tr(
            sourceNames()[family()] +
              " не поддерживает пользовательские теги. Этот тег будет пропущен.",
            sourceNames()[family()] +
              " does not support custom tags. This tag will be skipped.",
          );
      html.push(
        `<mark class="skippedCue" data-hint="${esc(hint)}">${tag}</mark>`,
      );
    } else html.push("<mark>" + tag + "</mark>");
    end = match.index + raw.length;
  }
  const skipped = !usesCues() && end > 0;
  m.innerHTML = html.join("") + esc(a.value.slice(end)) + "\n";
  a.parentElement.classList.toggle("hasSkipped", skipped);
  a.onpointermove = skipped ? hoverCue : null;
  a.onpointerleave = a.onpointerdown = closeCueTip;
  if (skipped)
    a.setAttribute(
      "aria-description",
      tr(
        sourceNames()[family()] + " пропустит теги при озвучке",
        sourceNames()[family()] + " skips audio tags during synthesis",
      ),
    );
  else a.removeAttribute("aria-description");
  a.style.height = "auto";
  a.style.height = a.scrollHeight + "px";
}
function focusLine(i) {
  active = i;
  $$(".turn").forEach((el, k) => el.classList.toggle("active", k === i));
}
function turns() {
  closeCueTip();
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
        (isGiga()
          ? avatar(assigned(l)) + builtIn(assigned(l)) + icon("chevron-down")
          : qwenKind() === "CustomVoice"
            ? avatar(assigned(l)) +
              qwenSpeakers[assigned(l)] +
              icon("chevron-down")
            : qwenKind() === "VoiceDesign"
              ? icon("wand-sparkles") +
                esc(
                  l.qDesign?.slice(0, 32) ||
                    tr("Описание голоса", "Voice description"),
                ) +
                icon("chevron-down")
              : qwenKind() === "Base" && !l.voice
                ? icon("mic") +
                  tr("Выберите голос", "Choose voice") +
                  icon("chevron-down")
                : voiceBtn(l.voice)) +
        "</button>" +
        (qwenKind() === "CustomVoice"
          ? `<button class="qStyle" onclick="focusLine(${i});editInstruction()">${icon("sliders-horizontal")}${esc(l.qStyle?.slice(0, 23) || tr("Стиль", "Style"))}</button>`
          : "") +
        '<span class="grow"></span>' +
        (project.editing ? '<div class="lineTools row"></div>' : "") +
        (lines.length > 1 || project.editing
          ? tr(
              '<button title="Озвучить реплику" onclick="generate(',
              '<button title="Generate line" onclick="generate(',
            ) +
            i +
            ')">' +
            icon("audio-lines") +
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
          '" placeholder="Введите текст или выберите аудиотег…"></textarea></div></div>',
          '" placeholder="Enter text or choose an audio tag…"></textarea></div></div>',
        ),
    )
    .join("");
  $$("#turns textarea").forEach((a, i) => {
    if (isGiga())
      a.placeholder = tr("Введите текст на русском…", "Enter Russian text…");
    if (isQwen()) a.placeholder = tr("Введите текст…", "Enter text…");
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
      if (
        usesCues() &&
        e.key === "/" &&
        !a.value.slice(0, a.selectionStart).match(/\S$/)
      ) {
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
async function removeLine(i) {
  const remove = () => {
    lines.splice(i, 1);
    active = Math.min(active, lines.length - 1);
    persist();
    turns();
  };
  if (!lines[i].text || (await ask(tr("Удалить реплику?", "Remove line?"))))
    remove();
}
function addLine() {
  if (lines.length >= 80) return notify(tr("До 80 реплик", "Up to 80 lines"));
  if (
    usesReference() &&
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
  lines.push({
    text: "",
    voice: next,
    qSpeaker:
      lines.at(-2)?.qSpeaker ||
      (assigned(lines.at(-1)) === "vivian" ? "ryan" : "vivian"),
    builtin: assigned(lines.at(-1)) === "voice_2" ? "voice_1" : "voice_2",
  });
  if (!previous && usesReference())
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
    (!project.editing && seconds >= 40
      ? tr(" · Лучше по репликам", " · Render one line at a time")
      : "");
  $("#count").style.color = !project.editing && seconds >= 40 ? "#ad5919" : "";
  $("#examples").hidden = !!n;
  const action = $("#montageAction");
  if (action) action.innerHTML = montageLabel();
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
  if (!usesCues()) return;
  sideView("tags");
  if (localStorage.hideTags === "1") panel("hideTags");
  $("aside").classList.add("pop");
  $("#search").focus();
  $("#search").select();
}
const dramaDefaults = {
  temperature: 1,
  top_p: 0.9,
  top_k: 4097,
  max_tokens: 1024,
};
let defaults = dramaDefaults;
function useProfile() {
  defaults = isGiga()
    ? {
        synthesisSpeed: 1,
        gain_db: 0,
        noise_scale: 0.2,
        sentence_pause_ms: 500,
      }
    : isQwen()
      ? {
          temperature: 0.9,
          top_p: 1,
          top_k: 50,
          max_tokens: 1024,
          language: "auto",
        }
      : family() === "fish_audio"
        ? { temperature: 0.8, top_p: 0.8, top_k: 30, max_tokens: 1024 }
        : dramaDefaults;
  sampling = {
    ...defaults,
    ...(family() === "fish_drama3"
      ? project.sampling
      : project.modelSampling?.[family()]),
  };
}
let sampling = { ...defaults, ...project.sampling };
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
  const fields = isGiga()
    ? [
        [
          "synthesisSpeed",
          tr("Темп", "Speed"),
          0.25,
          4,
          0.05,
          tr("Темп синтеза, 1 — обычный.", "Synthesis speed. 1 is normal."),
        ],
        [
          "gain_db",
          tr("Усиление, дБ", "Gain, dB"),
          -60,
          40,
          1,
          tr(
            "Высокие значения могут вызвать искажения.",
            "High gain may cause clipping.",
          ),
        ],
        [
          "noise_scale",
          tr("Вариативность", "Variation"),
          0,
          2,
          0.01,
          tr(
            "Выше — больше вариаций звучания.",
            "Higher values add vocal variation.",
          ),
        ],
        [
          "sentence_pause_ms",
          tr("Пауза, мс", "Pause, ms"),
          0,
          5000,
          10,
          tr(
            "Между предложениями в реплике.",
            "Between sentences within one line.",
          ),
        ],
      ]
    : [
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
  if (isQwen()) fields[0][2] = fields[1][2] = 0.01;
  if (family() === "fish_audio" || isQwen()) {
    fields[2][5] = tr(
      "Число вариантов для выбора токена.",
      "Number of candidate tokens.",
    );
    fields[3][5] = tr("Лимит токенов на фрагмент.", "Token limit per segment.");
  }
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
  if (isQwen()) {
    const names = new Intl.DisplayNames([locale], { type: "language" });
    panel.insertAdjacentHTML(
      "afterbegin",
      `<label class="qLanguage">${tr("Язык речи", "Speech language")}<select id="qLanguage">
      <option value="auto">${tr("Авто", "Auto")}</option>
      ${qwenLanguages.map((code) => `<option value="${code}">${names.of(code)}</option>`).join("")}</select></label>`,
    );
    $("#qLanguage").value = sampling.language;
    $("#qLanguage").onchange = (e) => {
      sampling.language = e.target.value;
      refresh();
    };
  }
  const syncPreset = presets(panel, refresh);
  function refresh(changed = true) {
    syncPreset();
    if (changed) persist();
    btn.classList.toggle(
      "changed",
      seed !== "" ||
        Object.keys(defaults).some((k) => sampling[k] !== defaults[k]),
    );
    if (family() === "fish_drama3")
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
    if (isQwen()) $("#qLanguage").value = sampling.language;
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
  refresh(false);
}
function speech() {
  ws.innerHTML =
    '<div class="paper"><div id="editBar" class="row"></div><div class="scroll"><div id="turns"></div><button class="outline" onclick="addLine()" id="addLine">' +
    icon("plus") +
    tr("Добавить реплику", "Add line") +
    tr(
      '</button><div id="examples"><small>Начните с примера</small>',
      '</button><div id="examples"><small>Try an example</small>',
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
      'Tags</button><span id="count"></span><span class="grow"></span>',
    ) +
    controlsButton() +
    tr(
      '<button id="go" class="primary" onclick="generate()"></button></div></div><aside><div class="row"><h2>Аудиотеги</h2><span class="grow"></span><button title="Справка" onclick="help()">',
      '<button id="go" class="primary" onclick="generate()"></button></div></div><aside><div class="row"><h2>Audio tags</h2><span class="grow"></span><button title="Help" onclick="help()">',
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
    tr("Свой тег</button></aside>", "Custom tag</button></aside>");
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
    tr("Как использовать теги", "Using audio tags"),
    tr(
      "<p>Поставьте курсор перед нужным словом и нажмите на тег. Наберите <b>/</b> в начале слова для поиска и Enter для вставки. В тексте сразу видна команда, которая уйдёт модели.</p><p>Для разных ролей назначьте каждой реплике голос из библиотеки. Без референсов личность диктора может меняться.</p><p>Ремарки задают направление. Модель может пропускать их, а длина пауз приблизительна. Длинные сцены лучше делить на дубли примерно до 40 секунд.</p>",
      " <p>Place the cursor before a word and click a tag. Type <b>/</b> at a word boundary to search, then press Enter. The editor shows the actual prompt sent to the model.</p><p>Assign a library voice to each speaker. Without references, the voice may change.</p><p>The model may skip cues. Pause lengths are approximate. Keep scenes under about 40 seconds per take.</p>",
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
function renderableLines() {
  return lines.filter(
    (l) =>
      speechText(l.text).trim() &&
      (!project.editing || !selectedLines.size || selectedLines.has(l)),
  );
}
function montageLabel() {
  const n = renderableLines().length,
    copies = prefs.count;
  const ru =
    n % 10 === 1 && n % 100 !== 11
      ? "реплику"
      : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100)
        ? "реплики"
        : "реплик";
  return n
    ? tr(
        "Озвучить " + n + " " + ru,
        "Generate " + n + (n === 1 ? " line" : " lines"),
      ) +
        (copies > 1
          ? "<small>" +
            tr(
              "по " + copies + (copies < 5 ? " дубля" : " дублей"),
              copies + " takes each",
            ) +
            " · " +
            tr("всего ", "total ") +
            n * copies +
            "</small>"
          : "")
    : tr("Озвучить", "Generate");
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
      const task = pending()[0];
      task.submitted
        .then(() => api("stop", { id: task.id }))
        .catch((e) => notify(e.message));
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
        ? tr("Создать пробу", "Generate preview") +
          (prefs.previewCount > 1 ? " ×" + prefs.previewCount : "")
        : project.editing
          ? '<span id="montageAction">' + montageLabel() + "</span>"
          : tr("Озвучить", "Generate") +
            (prefs.count > 1 ? " ×" + prefs.count : "")) +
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
      : renderableLines();
  if (designMode && !$("#desc")) return;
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
function voiceForm(t, inline) {
  const draw = inline
    ? (title, html) => {
        inline.innerHTML = html;
      }
    : modal;
  draw(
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
        '<label>Exact transcript without tags<textarea required maxlength="4000" name="words">',
      ) +
      esc(t ? clean(t.lines[0].text) : "") +
      tr(
        '</textarea></label><small>Проверьте, что текст совпадает с записью.</small><output></output><button class="primary">Сохранить в библиотеку</button></form>',
        '</textarea></label><small>Check that the text matches the recording.</small><output></output><button class="primary">Save to library</button></form>',
      ),
  );
  const voiceFields = (inline || dlg).querySelector("form");
  if (inline) {
    voiceFields.className = "cloneForm";
    voiceFields.insertAdjacentHTML(
      "afterbegin",
      `<h2>${tr("Клонирование по записи", "Clone from a recording")}</h2><small>${tr("Сохраните чистую запись одного спикера. Используйте её в озвучке с Drama 3, S2 Pro или Qwen Base.", "Save a clean recording of one speaker. Use it in the editor with Drama 3, S2 Pro or Qwen Base.")}</small>`,
    );
    const file = voiceFields.elements.wav;
    file.parentNode.insertAdjacentHTML(
      "afterend",
      "<audio hidden controls></audio>",
    );
    const audio = voiceFields.querySelector("audio");
    voiceFields
      .querySelector("output")
      .insertAdjacentHTML(
        "beforebegin",
        `<label>${tr("Текст для пробы", "Sample text")}<input name="sample" maxlength="500" value="${tr("Проверим, как звучит мой голос. Слышишь разницу?", "Let's hear how my voice sounds. Can you tell the difference?")}"></label><audio controls hidden id="cloneAudio"></audio><button type="submit" class="outline" id="cloneTest">${icon("play")}${tr("Создать пробу", "Generate preview")}</button>`,
      );
    const invalidate = () => {
      const player = voiceFields.querySelector("#cloneAudio");
      if (player.src) {
        player.pause();
        URL.revokeObjectURL(player.src);
        player.removeAttribute("src");
        player.hidden = true;
      }
    };
    voiceFields.addEventListener("input", (e) => {
      if (e.target.name !== "title") invalidate();
    });
    file.onchange = () => {
      if (audio.src) URL.revokeObjectURL(audio.src);
      audio.hidden = !file.files[0];
      if (!audio.hidden) audio.src = URL.createObjectURL(file.files[0]);
    };
  }
  voiceFields.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target,
      f = new FormData(form),
      btn = e.submitter || form.querySelector(".primary"),
      testing = btn.id === "cloneTest";
    form.querySelector("output").textContent = "";
    const buttons = [...form.querySelectorAll("button")];
    buttons.forEach((b) => (b.disabled = true));
    const previous = btn.innerHTML;
    const inputs = [...form.querySelectorAll("input,textarea")];
    inputs.forEach((input) => (input.readOnly = true));
    if (inline) form.elements.wav.disabled = true;

    if (testing) btn.textContent = tr("Генерация…", "Generating…");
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
      if (testing) {
        if (
          busy ||
          !usesReference() ||
          (!$(".taskModel")?.value && !modelInfo?.external)
        )
          throw Error(
            tr(
              "Выберите Drama 3, S2 Pro или Qwen Base и дождитесь очереди",
              "Select Drama 3, S2 Pro or Qwen Base and wait for the queue",
            ),
          );
        const modelKey = modelInfo.active;
        await waitForModel(modelKey);
        const r = await fetch("/api/clone-preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...b, modelKey, sample: f.get("sample") }),
        });
        if (!r.ok) throw Error((await r.json()).error);
        const blob = await r.blob();
        if (!form.isConnected) return;
        const player = form.querySelector("#cloneAudio");
        if (player.src) URL.revokeObjectURL(player.src);
        player.src = URL.createObjectURL(blob);
        player.hidden = false;
        if (prefs.autoplay) player.play().catch(() => {});
        return;
      }
      const v = await api("voice", b);
      voices.unshift(v);
      resetLibrary();
      if (form.isConnected) {
        dlg.close();
        show("library");
      }
      notify(tr("Голос сохранён", "Voice saved"));
    } catch (err) {
      form.querySelector("output").textContent = err.message;
    } finally {
      inputs.forEach((input) => (input.readOnly = false));
      if (inline) form.elements.wav.disabled = false;
      buttons.forEach((b) => (b.disabled = false));
      btn.innerHTML = previous;
    }
  };
}
async function restore(id) {
  const t = takes.find((t) => t.id === id);
  const apply = () => {
    seed = t.seed;
    if ((t.family || "fish_drama3") === family()) {
      sampling = { ...defaults, ...t.sampling };
      if (isGiga()) {
        sampling.synthesisSpeed = sampling.speed ?? 1;
        delete sampling.speed;
      }
    }
    if (t.description) {
      creation = "design";
      desc = t.description;
      script = t.lines[0].text;
      preview = t;
      show("design");
    } else {
      lines = structuredClone(t.lines).map((l) =>
        t.family === "gigaedge_tts"
          ? { text: l.text, voice: "", builtin: l.voice }
          : t.variant === "1.7B-CustomVoice"
            ? { text: l.text, voice: "", qSpeaker: l.voice, qStyle: l.instruct }
            : t.variant === "1.7B-VoiceDesign"
              ? { text: l.text, voice: "", qDesign: l.instruct }
              : l,
      );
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
      (await ask(
        tr(
          "Заменить текущее описание и текст пробы?",
          "Replace the current description and sample text?",
        ),
        tr("Заменить", "Replace"),
        false,
      ))
    )
      apply();
  } else confirmEdit(apply);
}
let historyView;
function collection(q = "") {
  clearWaves(ws);
  const lib = page === "library";
  if (lib) return library(q);
  const legacy = new Map();
  for (const p of projects.items) {
    for (const list of [p.resultList, p.previewList])
      list?.forEach((id, i) => legacy.set(id, { name: p.name, number: i + 1 }));
    p.lines?.forEach((l, k) =>
      l.recordings?.forEach((id, i) =>
        legacy.set(id, { name: p.name, position: k + 1, number: i + 1 }),
      ),
    );
  }
  const context = (t) => t.context || legacy.get(t.id) || {};
  function heading(t) {
    const { name, position, number } = context(t);
    return (
      [
        name,
        position && tr("Реплика ", "Line ") + position,
        number && tr("Дубль ", "Take ") + number,
      ]
        .filter(Boolean)
        .join(" · ") || tr("Запись", "Recording")
    );
  }
  const term = normal(q.trim());
  const matches = (t) =>
    !term ||
    normal(
      [
        heading(t),
        ...t.lines.map(
          (l) =>
            get(l.voice)?.name ||
            qwenSpeakers[l.voice] ||
            (t.family === "gigaedge_tts" ? builtIn(l.voice) : ""),
        ),
        JSON.stringify(t),
      ].join(" "),
    ).includes(term);
  const card = (t) =>
    `<div class="card"><div class="row"><strong class="takeHeading">${esc(heading(t))}</strong><span class="grow"></span><button onclick="restore('${t.id}')">${icon("rotate-ccw")}${tr("В редактор", "Open in editor")}</button></div><p>` +
    esc(
      [t.description, ...t.lines.map((l) => l.text)].filter(Boolean).join("\n"),
    ) +
    '</p><details class="takeInfo"><summary>' +
    new Date(t.time).toLocaleString(locale) +
    " · " +
    esc(
      [sourceNames()[t.family || "fish_drama3"], t.variant]
        .filter(Boolean)
        .join(" "),
    ) +
    " · " +
    (t.description
      ? tr("Проба голоса", "Voice preview")
      : t.lines
          .map((l) =>
            esc(
              t.family === "gigaedge_tts"
                ? builtIn(l.voice)
                : qwenSpeakers[l.voice] ||
                    get(l.voice)?.name ||
                    tr("Голос модели", "Model voice"),
            ),
          )
          .filter((v, i, a) => a.indexOf(v) === i)
          .join(", ")) +
    "</summary><small>Seed " +
    esc(String(t.seed ?? "—")) +
    "</small></details>" +
    audioRow(t) +
    "</div>";
  historyView?.disconnect();
  const search = $("#query");
  const hint = tr(
    "Поиск по пространству, тексту или голосу",
    "Search history by workspace, text or voice",
  );
  search.type = "search";
  search.placeholder = hint;
  search.setAttribute("aria-label", hint);
  let root = $("#historyScroll");
  if (!root) {
    ws.innerHTML = `<div id="historyScroll" class="scroll full"><div class="history"><div class="historySearch"><label class="search">${icon("search")}</label></div><div id="historyCards"></div><button id="moreHistory">${tr("Показать ещё", "Show more")}</button></div></div>`;
    root = $("#historyScroll");
    $(".historySearch label").append(search);
  }
  root.scrollTop = 0;
  const list = $("#historyCards"),
    more = $("#moreHistory");
  list.replaceChildren();
  const results = term ? takes.filter(matches) : takes.slice();
  let offset = 0;
  function next() {
    if (!root.isConnected || offset >= results.length) return;
    const batch = results.slice(offset, offset + 12);
    offset += batch.length;
    list.insertAdjacentHTML("beforeend", batch.map(card).join(""));
    more.hidden = offset >= results.length;
    initWaves();
    icons();
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && historyView?.next === next)
        next();
    },
    { root, rootMargin: "450px 0px" },
  );
  more.onclick = next;
  more.hidden = !results.length;
  historyView = {
    next,
    disconnect: () => observer.disconnect(),
    prepend(t) {
      if (!matches(t) || list.querySelector('[data-take="' + t.id + '"]'))
        return;
      list.querySelector(".empty")?.remove();
      list.insertAdjacentHTML("afterbegin", card(t));
      initWaves();
      icons();
    },
  };
  if (!results.length) list.innerHTML = emptyState(q, false);
  else next();
  observer.observe(more);
  icons();
}
// Navigation belongs to this tab, not to the shared workspace.
const pages = $$("nav [data-page]").map((b) => b.dataset.page);
let previousPage = "speech";
function saveNavigation() {
  sessionStorage.guppyNavigation = JSON.stringify({
    page,
    previousPage,
    settingsSection,
    creation,
    modelTab,
  });
}
function restoreNavigation() {
  let nav;
  try {
    nav = JSON.parse(sessionStorage.guppyNavigation || "{}");
  } catch {
    return;
  }
  if (!pages.includes(nav?.page)) return;
  page = nav.page;
  if (pages.includes(nav.previousPage) && nav.previousPage !== "settings")
    previousPage = nav.previousPage;
  if (nav.creation === "clone") creation = "clone";
  if (nav.modelTab === "catalog") modelTab = "catalog";
  settingsSection = nav.settingsSection || "prefUI";
}
function show(next) {
  historyView?.disconnect();
  historyView = null;
  if (next === "settings" && page !== "settings") previousPage = page;
  closeCueTip();
  for (const a of $$(".cloneForm audio"))
    if (a.src) {
      a.pause();
      URL.revokeObjectURL(a.src);
    }
  stopMix();
  clearWaves(document);
  page = next;
  saveNavigation();
  document.body.dataset.page = page;
  projectBar();
  listener?.pause();
  $("#total").textContent = voices.length + stockVoices().length;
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
      : page === "design" || page === "settings" || page === "models"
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
  else if (page === "design") creationPage();
  else if (page === "settings") settings();
  else if (page === "models") modelsPage();
  else {
    collection();
    if (page === "history")
      $("#query").oninput = (e) => collection(e.target.value);
  }
  if ($("#addLine")) $("#addLine").title = keyFor("line");
  if ($("#controls")) samplingPanel();
  if (page === "speech") setupSide();
  goState();
  player();
}
$$("nav [data-page]").forEach((b) => (b.onclick = () => show(b.dataset.page)));
window.onresize = () => $$("#turns textarea").forEach((a, i) => mark(i));
document.fonts.ready.then(() => window.onresize());
window.onkeydown = shortcuts;
translateNavigation();
function startStudio() {
  api("data")
    .then((data) => {
      restoreNavigation();
      voices = data.voices;
      takes = data.takes;
      loadProject(project, true);
      resumeQueue();
    })
    .catch((e) => notify(e.message));
}
function translateNavigation() {
  document.documentElement.lang = locale;
  const titles = [
    tr("Озвучка", "Text to speech"),
    tr("Создать голос", "Create voice"),
    tr("Голоса", "Voices"),
    tr("История", "History"),
    tr("Модели", "Models"),
    tr("Настройки", "Settings"),
  ];
  $$("nav [data-page]").forEach(
    (b, i) => (b.firstElementChild.nextSibling.textContent = titles[i]),
  );
}
function changeLanguage() {
  const oldDemo = demo;
  locale = language();
  if (modelInfo) updateModel(modelInfo);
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
    ["prefData", tr("Данные", "Data")],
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
 </section><section id="prefEngine"></section><section id="prefData"><h2>${tr("Резервные копии", "Backups")}</h2>
 <p>${tr("Сохраняются база данных, голоса и записи WAV. Веса моделей и движок в копию не входят.", "Includes the database, voices and WAV recordings. Model weights and runtime files are excluded.")}</p>
 <p id="backupStatus"></p><small id="backupPath"></small></section></div></div>`;
  const status = $("#backupStatus"),
    locationLabel = $("#backupPath");
  async function refreshBackup() {
    try {
      const info = await api("backup-info", {});
      status.textContent = info.time
        ? tr("Последняя копия · ", "Last backup · ") +
          new Date(info.time).toLocaleString(locale)
        : tr("Копий пока нет", "No backups yet");
      locationLabel.textContent = info.location || info.directory;
    } catch (e) {
      status.textContent = e.message;
    }
  }
  const backupButton = document.createElement("button");
  backupButton.className = "outline";
  backupButton.id = "backup";
  backupButton.textContent = tr("Создать резервную копию", "Create backup");
  backupButton.onclick = async () => {
    backupButton.disabled = true;
    try {
      await storage.flush();
      const { path } = await api("backup", {});
      await refreshBackup();
      modal(
        tr("Резервная копия", "Backup"),
        "<p>" +
          tr("База и аудиозаписи сохранены в", "Database and audio saved to") +
          "</p><p style='overflow-wrap:anywhere'>" +
          esc(path) +
          "</p>",
      );
    } catch (e) {
      notify(e.message);
    } finally {
      backupButton.disabled = false;
    }
  };
  $("#prefData").append(backupButton);
  extraSettings();
  performanceSettings();
  const row = document.createElement("label");
  row.innerHTML =
    tr("Модель", "Model") +
    '<button id="modelChoice">' +
    tr("Выбрать", "Choose") +
    "</button>";
  row.querySelector("button").onclick = () => openModels();
  $("#prefEngine").prepend(row);
  const buttons = [...document.querySelectorAll(".prefNav button")];
  function selectSection(id) {
    settingsSection = id;
    saveNavigation();
    if (id === "prefData") refreshBackup();
    for (const button of buttons) {
      const target = button.getAttribute("aria-controls");
      button.setAttribute("aria-pressed", String(target === id));
      $("#" + target).hidden = target !== id;
    }
  }
  for (const button of buttons)
    button.onclick = () => selectSection(button.getAttribute("aria-controls"));
  selectSection(
    sections.some(([id]) => id === settingsSection)
      ? settingsSection
      : "prefUI",
  );
  for (const key of ["theme", "language"]) {
    const select = $("#" + key);
    select.value = storage.data.settings[key] || "auto";
    select.onchange = () => {
      storage.set(key, select.value);
      window.guppyTheme = storage.data.settings.theme;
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
