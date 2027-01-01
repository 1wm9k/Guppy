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
async function api(url, body, preferenceOwner=null) {
  const command=url==="model"&&body?beginModelCommand(body,preferenceOwner):null;
  try {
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
  }finally{if(command)settleModelCommand(command);}
}

const get = (id) => voices.find((v) => v.id === id);
const avatar = (id) =>
  '<span class="orb" style="--h:' +
  (speakerInfo[id]?.hue ??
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
// Every render is a new owner, even when replacing content in the already-open
// reusable dialog. An earlier async action must not close a later owner's UI.
let modalGeneration=0;
function currentModalOwner(){return dlg.open?modalGeneration:null;}
function ownsModal(owner){return owner!==null&&owner===currentModalOwner();}
function modal(title, content) {
  ++modalGeneration;
  stopJobsDialog();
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
  if (e.target === dlg && !dlg.matches(":hover")) {
    if(voiceModalSaving())voiceDraftSavingNotice();else dlg.close();
  }
};
dlg.addEventListener("click",e=>{
  if(voiceModalSaving()&&e.target.closest("header button")){e.preventDefault();e.stopImmediatePropagation();voiceDraftSavingNotice();}
},true);
dlg.addEventListener("cancel",e=>{if(voiceModalSaving()){e.preventDefault();voiceDraftSavingNotice();}});
dlg.onclose = () => {
  if (dlg.open) return;
  clearWaves(dlg);
  dlg.replaceChildren();
};
// Use a second dialog so cancelling a confirmation preserves the underlying form.
function ask(message, action = tr("Удалить", "Delete"), danger = true, cancel = tr("Отмена", "Cancel"), voiceDraft = false) {
  return new Promise((resolve) => {
    const box = document.createElement("dialog");
    box.className = voiceDraft?"ask voiceDraftAsk":"ask";
    const question=voiceDraft?"voiceDraftQuestion":"question";
    box.setAttribute("aria-labelledby", question);
    box.innerHTML = `<h2 id="${question}">${esc(message)}</h2>
      <form method="dialog" class="row"><button autofocus value="cancel">${esc(cancel)}</button>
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
  if (id && usesReference() && needsReferenceText(get(id))) {
    openVoice(id);
    $("#missingTranscript")?.focus();
    return;
  }
  const profile = currentProfile();
  if (profile.speakers) {
    if (profile.adapter === "hybrid" && !Object.hasOwn(profile.speakers, id)) {
      lines[active].voice = id;
      setAssignment(lines[active], { speaker: "" });
    } else setAssignment(lines[active], { speaker: id });
  } else lines[active].voice = id;
  persist();
  dlg.close();
  studioTask = "tts";
  show("speech");
}
let listener;
function audition(btn, id) {
  if(stock(id)&&!hasStockPreview(id))return;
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
function supportsCue(raw) {
  const p = currentProfile();
  return p.cues && (!p.tags || Object.hasOwn(p.tags, raw.slice(1, -1)));
}
function speechText(text) {
  if ((usesCues() && !currentProfile().tags) || !text.includes("["))
    return text;
  return text
    .replace(cuePattern, (raw) => (supportsCue(raw) ? raw : " "))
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
  let end = 0,
    skipped = false;
  for (const match of a.value.matchAll(cuePattern)) {
    const raw = match[0],
      tag = esc(raw);
    html.push(esc(a.value.slice(end, match.index)));
    if (!supportsCue(raw)) {
      skipped = true;
      const hint = usesCues()
        ? tr("Модель пропустит этот тег.", "This model skips this tag.")
        : standardCues.has(normal(raw.slice(1, -1)))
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
function linePlaceholder(profile = currentProfile()) {
  if (profile.languages.length === 1) {
    if (profile.languages[0] === "ru") return tr("Введите текст на русском…", "Enter Russian text…");
    if (profile.languages[0] === "en") return tr("Введите текст на английском…", "Enter text in English…");
  }
  return profile.cues
    ? tr("Введите текст или выберите аудиотег…", "Enter text or choose an audio tag…")
    : tr("Введите текст…", "Enter text…");
}
function lineVoiceControl(line, index) {
  const profile = currentProfile();
  if (profile.adapter === "plain")
    return '<small>' + tr("Голос модели", "Model voice") + '</small>';
  let label;
  if (profile.speakers) {
    const id = assigned(line);
    label = Object.hasOwn(profile.speakers, id)
      ? avatar(id) + esc(builtIn(id)) + icon("chevron-down")
      : voiceBtn(id);
  } else if (profile.inlineDesign) {
    label = icon("wand-sparkles") + esc(instruction(line).slice(0, 32) ||
      tr("Описание голоса", "Voice description")) + icon("chevron-down");
  } else if (profile.reference === "required" && !line.voice) {
    label = icon("mic") + tr("Выберите голос", "Choose voice") + icon("chevron-down");
  } else label = voiceBtn(line.voice);
  return `<button class="select" onclick="focusLine(${index});picker()">${label}</button>`;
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
        lineVoiceControl(l, i) +
        (currentProfile().style
          ? `<button class="qStyle" onclick="focusLine(${i});editInstruction()">${icon("sliders-horizontal")}${esc(instruction(l).slice(0, 23) || tr("Стиль", "Style"))}</button>`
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
              ? `</button><button aria-label="${tr("Удалить реплику", "Remove line")}" title="${tr("Удалить реплику · Shift+клик без подтверждения", "Remove line · Shift+click without confirmation")}" aria-description="${tr("Shift+клик без подтверждения", "Shift+click without confirmation")}" onclick="removeLine(${i},event.shiftKey && event.detail > 0)">` +
                icon("trash-2") +
                "</button>"
              : "</button>")
          : "") +
        tr(
          '</div><div class="edit"><div aria-hidden="true"></div><textarea spellcheck="false" aria-label="Реплика ',
          '</div><div class="edit"><div aria-hidden="true"></div><textarea spellcheck="false" aria-label="Line ',
        ) +
        (i + 1) +
        '" placeholder="' +
        linePlaceholder() +
        '"></textarea></div></div>',
    )
    .join("");
  $$("#turns textarea").forEach((a, i) => {
    a.value = lines[i].text;
    a.onfocus = () => focusLine(i);
    a.onpaste = (event) => handleDialoguePaste(event,a,i);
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
async function removeLine(i, skipConfirmation = false) {
  const owner = project, source = lines, line = source[i];
  if (!line || source.length < 2) return;
  // Only an actual Shift+click on this row skips its usual confirmation.
  // Keyboard-generated clicks have detail=0, and other deletion handlers
  // keep their own confirmations. This removes a draft row, not media.
  if (line.text && !skipConfirmation && !(await ask(tr("Удалить реплику?", "Remove line?")))) return;
  const index = lines.indexOf(line);
  if (project !== owner || lines !== source || index < 0 || lines.length < 2 || !$("#turns")) return;
  const current = lines[active];
  lines.splice(index, 1);
  active = current === line ? Math.min(index, lines.length - 1) : Math.max(0, lines.indexOf(current));
  persist();
  turns();
  // Preserve the active line's identity when another row was removed;
  // otherwise continue on the nearest surviving row instead of losing focus.
  $("#turns .turn.active textarea")?.focus({preventScroll:true});
}
function addLine() {
  if (lines.length >= 80) return notify(tr("До 80 реплик", "Up to 80 lines"));
  const available = voices.filter((v) => !needsReferenceText(v));
  if (
    usesReference() && !currentProfile().speakers &&
    lines.length === 1 &&
    !lines[0].voice &&
    !lines[0].chosen &&
    available.length >= 2
  )
    lines[0].voice = available[0].id;
  const previous = lines.at(-1).voice;
  const earlier = lines.at(-2)?.voice;
  const next = (available.some((v) => v.id === earlier) && earlier) ||
    (previous ? available.find((v) => v.id !== previous)?.id ||
      (available.some((v) => v.id === previous) ? previous : "") : "");
  lines.push({
    text: "",
    voice: next,
    assignments: nextAssignments(lines),
  });
  if (!previous && usesReference() && !currentProfile().speakers)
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
let defaults = readSampling();
let sampling = readSampling(project.modelSampling?.[family()]);
function useProfile() {
  defaults = readSampling();
  sampling = readSampling(project.modelSampling?.[family()]);
}
function controlsButton() {
  if(currentProfile().seedControl===false&&!Object.keys(currentProfile().parameters).length)return "";
  return (
    '<button id="controls" aria-controls="sampling" aria-expanded="false">' +
    icon("sliders-horizontal") +
    "<span>" +
    tr("Параметры", "Parameters") +
    "</span></button>"
  );
}
const numericField = (field) => ["integer", "number"].includes(field.type);
// Shared UX choice, model-specific native templates and booleans.
const cloneModeLabel = (only, key = cloneModeKey()) => key === "cross_lingual"
  ? (only ? tr("Только WAV (Cross-lingual)", "WAV only (Cross-lingual)")
    : tr("WAV + текст (Zero-shot)", "WAV + transcript (Zero-shot)"))
  : only ? tr("Только WAV", "WAV only")
  : key === "ultimate_clone" ? "Ultimate Clone"
  : tr("WAV + текст (ICL)", "WAV + transcript (ICL)");
// A stored mode describes only lines that actually used that clone template.
// Styled CosyVoice lines follow a separate instruct template regardless of the
// selected mode; model-voice/design-only VoxCPM2 lines use neither clone mode.
function takeCloneModeKey(take, profile = itemProfile(take)) {
  if (!profile) return undefined;
  const key = cloneModeKey(profile);
  if (!key) return undefined;
  if (profile.ultimateClone && !take?.lines?.some(l => l.voice)) return undefined;
  if (profile.cosyCrossClone && !take?.lines?.some(l => l.voice && !String(l.instruct || "").trim())) return undefined;
  return key;
}
function takeCloneModeCaption(take, profile = itemProfile(take)) {
  return profile?.cosyCrossClone && take?.lines?.some(l => String(l.instruct || "").trim())
    ? tr("Режим реплик без стиля: ", "Clone mode (unstyled lines): ")
    : tr("Режим клонирования: ", "Clone mode: ");
}
function cloneModeField(id, name = "", profile = currentProfile()) {
  return `<label class="cloneModeField"><span>${tr("Режим клонирования", "Clone mode")}</span><select id="${id}"${name ? ` name="${name}"` : ""} aria-describedby="${id}Help"><option value="icl">${cloneModeLabel(false,cloneModeKey(profile))}</option><option value="wav">${cloneModeLabel(true,cloneModeKey(profile))}</option></select><small id="${id}Help" data-clone-mode-help></small></label>`;
}
function syncCloneModeField(control, only, profile = currentProfile()) {
  if (!control) return;
  const key=cloneModeKey(profile),text=control.querySelector('option[value="icl"]'),wav=control.querySelector('option[value="wav"]');
  text.textContent=cloneModeLabel(false,key);
  wav.textContent=cloneModeLabel(true,key);
  // Place the model's native default first, including across form model changes.
  const first=profile.ultimateClone?wav:text;
  if(control.options[0]!==first)control.prepend(first);
  control.value = only ? "wav" : "icl";
  const help = control.closest(".cloneModeField")?.querySelector("[data-clone-mode-help]");
  if (!help) return;
  help.textContent = only
    ? tr("Голос по аудио. Расшифровка не используется.", "Voice from audio. The reference transcript is not used.")
    : tr("Используется WAV и точная расшифровка записи.", "Uses the WAV and its exact transcript.");
  if (profile.cosyCrossClone && !control.name)
    help.textContent += tr(" Реплики со стилем используют отдельный режим без расшифровки.", " Lines with style use a separate mode without a transcript.");
  if (profile.ultimateClone && !control.name) {
    help.textContent += only
      ? tr(" Стиль доступен.", " Style is available.")
      : tr(" Стиль с референсом недоступен.", " Reference lines cannot use style.");
    help.textContent += tr(" Без референса — голос модели.", " Without a reference, use the model voice.");
  }
}
function syncSamplingInputs() {
  for (const [key, field] of Object.entries(currentProfile().parameters)) {
    const control = $("#" + (field.controlId || key));
    if (key === cloneModeKey()) syncCloneModeField(control, wavOnly());
    else if (field.type === "boolean") control.checked = sampling[key];
    else control.value = sampling[key];
    if (numericField(field)) $("#" + key + "Range").value = sampling[key];
  }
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
  const parameters = Object.entries(currentProfile().parameters);
  const hasSeed=currentProfile().seedControl!==false;
  const fields = parameters
    .filter(([, field]) => numericField(field))
    .map(([id, field]) => [
      id,
      localized(field.label),
      field.min,
      field.max,
      field.step,
      localized(field.hint || ""),
    ]);
  panel.innerHTML =
    '<div class="paramGrid">' +
    fields
      .map(
        ([id, label, min, max, step, hint]) =>
          `<div><label for="${id}">${label} <small id="${id}Hint"></small><input type="number" id="${id}" min="${min}" max="${max}" step="${step}" aria-describedby="${id}Help"></label><input aria-label="${label}" type="range" min="${min}" max="${max}" step="${step}" id="${id}Range"><small id="${id}Help">${hint}</small></div>`,
      )
      .join("") +
    '</div><div class="seedRow">' +
    (hasSeed ? '<label>Seed <input type="number" min="0" max="2147483647" id="seed" placeholder="'+
      tr("Случайный","Random")+'" value="'+esc(seed)+'"></label><small>'+tr(
      "Оставьте пустым для разных дублей. Задайте число, чтобы сравнить настройки.",
      "Leave blank for a random take. Fix a number to compare settings.")+'</small>' :
      '<small>'+tr("Голос детерминированный: Seed не влияет на результат.","Deterministic voice: seed does not affect output.")+'</small>')+
    '<button id="resetParams">' +
    icon("rotate-ccw") +
    tr("Сбросить", "Reset") +
    "</button></div>";
  const modeKey=cloneModeKey(),modeVisible=!!modeKey&&!(page==="design"&&currentProfile().ultimateClone);
  if (modeVisible) {
    panel.querySelector(".paramGrid").insertAdjacentHTML("beforebegin", cloneModeField(modeKey));
    const mode = panel.querySelector("#"+modeKey);
    mode.oninput = () => {
      sampling[modeKey] = cloneModeValueForWav(currentProfile(),mode.value === "wav");
      syncCloneModeField(mode, wavOnly());
      if ($("#pickerCloneMode")) {
        syncCloneModeField($("#pickerCloneMode"), wavOnly());
        drawChoices();
      }
      refresh();
    };
  }
  for (const [key, field] of parameters) {
    if (numericField(field) || key === modeKey) continue;
    const label = document.createElement("label");
    label.className = "qLanguage";
    label.textContent = localized(field.label);
    label.title = localized(field.hint || "");
    const control = document.createElement(
      field.type === "select" ? "select" : "input",
    );
    control.id = field.controlId || key;
    if (field.type === "select") {
      const names =
        field.languageNames &&
        new Intl.DisplayNames([locale], { type: "language" });
      for (const value of field.choices) {
        const name = Object.hasOwn(field.labels || {}, value) ? localized(field.labels[value])
          : names ? (value === "auto" ? tr("Авто", "Auto") : names.of(value)) : value;
        control.add(new Option(name, value));
      }
    } else if (field.type === "boolean") control.type = "checkbox";
    else control.maxLength = field.maxLength;
    control.oninput = () => {
      sampling[key] =
        field.type === "boolean" ? control.checked : control.value;
      refresh();
    };
    label.append(control);
    panel.querySelector(".paramGrid").before(label);
  }
  syncSamplingInputs();
  const syncPreset = presets(panel, refresh);
  function refresh(changed = true) {
    syncPreset();
    if (changed) persist();
    btn.classList.toggle(
      "changed",
      (hasSeed&&seed!=="") ||
        Object.keys(defaults).some((k) => (modeVisible||k!==modeKey)&&sampling[k] !== defaults[k]),
    );
    if (currentProfile().framesPerSecond)
      $("#max_tokensHint").textContent =
        "≈ " +
        (sampling.max_tokens / currentProfile().framesPerSecond).toFixed(1) +
        tr(" с", " s");
  }
  for (const [key] of fields) {
    const number = $("#" + key),
      range = $("#" + key + "Range");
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
  if(hasSeed)$("#seed").oninput = (e) => {
    seed = e.target.value;
    persist();
    refresh();
  };
  $("#resetParams").onclick = () => {
    const keepMode=modeKey&&!modeVisible&&cloneModeEnabled();
    sampling = { ...defaults };
    if(modeKey&&!modeVisible)sampling[modeKey]=keepMode;
    if(hasSeed){seed = "";$("#seed").value = "";}
    syncSamplingInputs();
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
  const tagsForModel = currentProfile().tags;
  groups = tagsForModel
    ? {
        [tr("Звуки", "Sounds")]: Object.entries(tagsForModel).map(
          ([code, ru]) => [tr(ru, code.replaceAll("-", " ")), code, ""],
        ),
      }
    : tr(russianGroups, englishGroups);
  if (tab !== "★" && !Object.hasOwn(groups, tab)) tab = tr("Все", "All");
  ws.innerHTML =
    '<div class="paper"><div id="editBar" class="row"></div><div class="scroll"><div id="turns"></div><div class="dialogueImportToolbar"><button class="outline" onclick="addLine()" id="addLine">' +
    icon("plus") +
    tr("Добавить реплику", "Add line") + '</button><button id="importDialogue" class="outline" onclick="beginDialogueFileImport()">'+icon("file-up")+tr("Импорт текста","Import text")+
    '</button><button id="pasteRulesButton" class="outline pasteRulesButton" onclick="openPasteRules()" aria-label="'+tr("Правила вставки","Paste rules")+'" title="'+tr("Правила вставки","Paste rules")+'">'+icon("settings-2")+'<span>'+tr("Правила","Paste rules")+"</span>"+
    tr(
      '</button></div><div id="examples"><small>Начните с примера</small>',
      '</button></div><div id="examples"><small>Try an example</small>',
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
      '<button id="go" class="primary" onclick="primaryGenerate()"></button></div></div><aside><div class="row"><h2>Аудиотеги</h2><span class="grow"></span><button title="Справка" onclick="help()">',
      '<button id="go" class="primary" onclick="primaryGenerate()"></button></div></div><aside><div class="row"><h2>Audio tags</h2><span class="grow"></span><button title="Help" onclick="help()">',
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
  if (tagsForModel) $("#tags").nextElementSibling.hidden = true;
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
  const available = currentProfile().speakers ? [] : voices.filter((v) => !needsReferenceText(v));
  lines = samples[i][1].map(([text], k) => ({
    voice: available.length >= samples[i][1].length ? available[k].id : "",
    text,
  }));
  if (lines.length > 1 && !lines[0].voice && usesReference() && !currentProfile().speakers)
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
      '<div class="scroll full"><div class="designer"><h2>Каким будет голос?</h2><small id="voiceDesignRequirement" role="status" aria-live="polite"></small><p>Опишите возраст, тембр, характер и манеру речи.</p><textarea id="desc" maxlength="500" placeholder="Мягкий женский голос около тридцати лет, тёплый, с лёгкой хрипотцой. Говорит спокойно и чуть иронично.">',
      '<div class="scroll full"><div class="designer"><h2>What should the voice sound like?</h2><small id="voiceDesignRequirement" role="status" aria-live="polite"></small><p>Describe age, tone, personality and delivery.</p><textarea id="desc" maxlength="500" placeholder="A soft female voice in her thirties, warm and slightly raspy, calm with a touch of irony.">',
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
    '<button class="primary" id="go" aria-describedby="voiceDesignRequirement" onclick="primaryGenerate()"></button></div><div id="preview"></div></div></div>';
  const config = currentProfile().designPresets;
  if (config) {
    $("#desc").placeholder = config[0][2];
    $("#desc").previousElementSibling.textContent = tr(
      "Задайте пол, возраст и высоту голоса на английском через запятую.",
      "Enter gender, age and pitch in English, separated by commas.",
    );
  }
  const presets = config
    ? Object.fromEntries(config.map(([ru, en, value]) => [tr(ru, en), value]))
    : {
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
      persist();syncVoiceDesignRequirement();
    };
    $("#presets").append(b);
  }
  $("#desc").oninput = (e) => {
    desc = e.target.value;
    persist();syncVoiceDesignRequirement();
  };
  $("#script").oninput = (e) => {
    script = e.target.value;
    persist();syncVoiceDesignRequirement();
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
    copies = effectiveTakeCount();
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
let voiceDesignPreparing=null;
function ownsVoiceDesignPreparation(intent){
  return voiceDesignPreparing===intent&&page==="design"&&creation==="design"&&project===intent.project&&$("#desc")===intent.owner&&intent.owner.isConnected&&desc===intent.description&&script===intent.sample;
}
async function confirmVoiceDesignReady(gate){
  if(voiceDesignPreparing)return false;
  const owner=$("#desc");if(!owner)return false;
  const intent={owner,project,description:desc,sample:script};voiceDesignPreparing=intent;goState();
  try{
    const accepted=await refreshModelForHandoff(()=>ownsVoiceDesignPreparation(intent));
    if(!accepted||!ownsVoiceDesignPreparation(intent))return false;
    const fresh=voicePreviewGate("design");
    if(fresh.action!=="preview"){notify(fresh.hint);return false;}
    if(fresh.id!==gate.id||fresh.external!==gate.external||fresh.profile.key!==gate.profile.key||fresh.receipt!==gate.receipt){notify(tr("Модель изменилась. Повторите пробу.","Model changed. Retry the preview."));return false;}
    return true;
  }catch(error){if(ownsVoiceDesignPreparation(intent))notify(error.message);return false;}
  finally{if(voiceDesignPreparing===intent){voiceDesignPreparing=null;goState();}}
}
function syncVoiceDesignRequirement(){
  const note=$("#voiceDesignRequirement");if(!note)return;
  const gate=voicePreviewGate("design"),missing=[];
  if(!desc?.trim())missing.push(tr("описание голоса","voice description"));
  if(!script?.trim())missing.push(tr("текст для пробы","sample text"));
  const text=voiceDesignPreparing&&ownsVoiceDesignPreparation(voiceDesignPreparing)?tr("Подтверждаем состояние модели…","Confirming model status…"):gate.action!=="preview"?gate.hint:missing.length?tr("Для пробы заполните: ","For the preview, enter: ")+missing.join(", ")+".":tr("Модель готова. Можно создать пробу.","Model ready. You can generate the preview.");
  if(note.textContent!==text)note.textContent=text;
}
function syncVoicePreviewForm(form){
  const btn=form?.querySelector("#cloneTest"),note=form?.querySelector("[data-voice-preview-requirement]");if(!btn||!note)return;
  const gate=voicePreviewGate("clone"),busyForm=form.dataset.submitting==="1"||form.dataset.quickTranscribing==="1";
  const missing=[];if(!form.elements.wav.files[0])missing.push("WAV");
  if(!form.elements.title.value.trim())missing.push(tr("имя","name"));
  if(form.elements.words.required&&!form.elements.words.value.trim())missing.push(tr("расшифровка","transcript"));
  if(!form.elements.sample.value.trim())missing.push(tr("текст для пробы","sample text"));
  const text=gate.action!=="preview"?gate.hint:missing.length?tr("Для пробы заполните: ","For the preview, provide: ")+missing.join(", ")+".":tr("Модель готова. Можно создать пробу.","Model ready. You can generate the preview.");
  if(note.textContent!==text)note.textContent=text;
  btn.disabled=busyForm||gate.action==="wait";
  // Keep the preview as the first submit button, including implicit Enter.
  // Preparation must not validate/read WAV or submit the Save action.
  btn.formNoValidate=gate.action!=="preview";
  if(form.dataset.submitting==="1")return;
  const label=gate.action==="preview"?tr("Создать пробу","Generate preview"):gate.label;
  const signature=JSON.stringify([gate.action,label]);if(btn.dataset.previewLabel!==signature){btn.dataset.previewLabel=signature;btn.innerHTML=icon(gate.action==="preview"?"play":gate.action==="choose"?"box":"loader-circle")+esc(label);icons();}
}
function goState() {
  if(rawJobPreviews.size)syncRawPreviewControls();
  if(qwenPreviews.size)syncQwenMonitor();
  syncGenerationRecoveryUI();syncVoiceDesignRequirement();
  const go=$("#go");if(!go)return;
  const current=pending()[0],activeJob=busy&&current,waitingCount=pending().length-1,recovering=generationRecoveryBlocked(),oldUnconfirmed=recoveryOldJob(current);
  let queueNext=$("#queueNext");
  if(activeJob&&!recovering&&activeModelTask()==="tts"){
    if(!queueNext){
      queueNext=document.createElement("button");queueNext.id="queueNext";queueNext.type="button";queueNext.className="outline";
      queueNext.innerHTML=icon("list-plus")+"<span>"+tr("В очередь","Queue next")+"</span>";
      queueNext.title=tr("Добавить текущий текст в очередь","Add current text to queue");
      queueNext.setAttribute("aria-label",queueNext.title);
      queueNext.onclick=()=>generate();go.before(queueNext);
    }
    queueNext.disabled=modelCommandPending();
  }else if(queueNext){const focused=document.activeElement===queueNext;queueNext.remove();if(focused)go.focus({preventScroll:true});}
  const pendingStop=activeJob&&stopRequested(current),reconnecting=activeJob&&current.reconnecting;
  // Describe only the actionable TTS Stop, not recovery/cancel or other audio tools.
  let stopHint=$("#ttsStopHint");
  if(activeJob&&!pendingStop&&!recovering&&!oldUnconfirmed&&!reconnecting){
    if(!stopHint){
      stopHint=document.createElement("small");stopHint.id="ttsStopHint";
      (go.closest(".bar,.designer .row")||go).after(stopHint);
      go.setAttribute("aria-describedby",[go.getAttribute("aria-describedby"),stopHint.id].filter(Boolean).join(" "));
    }
    const hint=tr("При быстрой остановке модель может выгрузиться из видеопамяти. Тогда следующая генерация начнётся с её загрузки.","A fast stop may unload the model from GPU memory. If so, the next generation starts by reloading it.");
    if(stopHint.textContent!==hint)stopHint.textContent=hint;
  }else if(stopHint){
    stopHint.remove();
    const remaining=(go.getAttribute("aria-describedby")||"").split(/\s+/).filter(id=>id&&id!==stopHint.id);
    if(remaining.length)go.setAttribute("aria-describedby",remaining.join(" "));else go.removeAttribute("aria-describedby");
  }
  go.classList.toggle("generating",!!activeJob);
  go.dataset.action=activeJob?"stop":recovering?"recovery":"generate";
  go.setAttribute("aria-live","polite");
  go.removeAttribute("aria-disabled");
  go.disabled=false;
  if(activeJob){
    const foreign=current.p!==project?current.p?.name:"";
    const counter=recovering?"":pendingStop&&current.stopReply
      ?(current.stopReply.total>1?tr("сохранено ","saved ")+current.stopReply.completed+"/"+current.stopReply.total:"")
      :progress;
    const detail=(reconnecting?tr("Статус запроса неизвестен","Request status unknown"):oldUnconfirmed?tr("Завершение не подтверждено","Completion unconfirmed"):pendingStop?stopDetail(current):recovering?(generationRecoveryStale?tr("Статус запроса неизвестен","Request status unknown"):tr("Ожидает восстановления","Waiting for recovery")):!modelInfo?tr("Проверяем сервер","Checking engine"):current.rendering?tr("Идёт генерация","Generating"):tr("Подготовка модели","Preparing model"))+
      (counter?" · "+counter:"")+(waitingCount>0?" · +"+waitingCount:"");
    const title=reconnecting?tr("Переподключение к серверу","Reconnecting to engine"):oldUnconfirmed?tr("Завершение запроса не подтверждено","Previous request unconfirmed"):pendingStop?tr("Остановка генерации","Stopping generation"):recovering?(generationRecoveryStale?tr("Отменить задание","Cancel job"):tr("Отменить ожидающее задание","Cancel waiting job")):tr("Остановить генерацию","Stop generation");
    go.title=title+(foreign?" · "+foreign:"");
    go.setAttribute("aria-label",go.title+" · "+detail);
    // Keep focus on the same primary button after an accepted request, and
    // ignore clicks and keyboard repeats while awaiting the server receipt.
    if(pendingStop||oldUnconfirmed||reconnecting)go.setAttribute("aria-disabled","true");
    const mark=JSON.stringify([title,detail,foreign,pendingStop,oldUnconfirmed,recovering,reconnecting,locale]);
    if(go.dataset.mark!==mark){
      go.dataset.mark=mark;
      go.innerHTML=icon(reconnecting?"loader-circle":oldUnconfirmed?"alert-circle":pendingStop?"loader-circle":"square")+"<span>"+(reconnecting?tr("Переподключение…","Reconnecting…"):oldUnconfirmed?tr("Статус не подтверждён","Status unconfirmed"):pendingStop?tr("Остановка…","Stopping…"):recovering?tr("Отменить задание","Cancel job"):tr("Остановить","Stop"))+
        "<small>"+esc(detail)+(foreign?" · "+esc(foreign):"")+"</small></span>";
    }
  }else if(recovering){
    delete go.dataset.mark;go.title=recoveryHeading();go.setAttribute("aria-label",go.title);go.setAttribute("aria-disabled","true");
    go.innerHTML=icon(generationRecoveryStale?"alert-circle":"pause")+(generationRecoveryStale?tr("Статус недоступен","Status unavailable"):tr("Очередь на паузе","Queue paused"));
  }else if(modelCommandPending()){
    delete go.dataset.mark;go.title=modelCommandHint();go.setAttribute("aria-label",go.title);go.dataset.action="wait";go.disabled=true;go.textContent=tr("Дождитесь операции","Wait for the operation");
  }else if(page==="design"&&creation==="design"&&voiceDesignPreparing&&ownsVoiceDesignPreparation(voiceDesignPreparing)){
    delete go.dataset.mark;go.removeAttribute("title");go.removeAttribute("aria-label");go.dataset.action="prepare";go.disabled=true;go.textContent=tr("Проверяем модель…","Checking model…");
  }else if(page==="design"&&creation==="design"&&voicePreviewGate("design").action!=="preview"){
    const gate=voicePreviewGate("design");delete go.dataset.mark;go.removeAttribute("title");go.removeAttribute("aria-label");go.dataset.action=gate.action;go.disabled=gate.action==="wait";go.textContent=gate.label;
  }else if(activeModelTask()!=="tts"){
    delete go.dataset.mark;go.removeAttribute("title");go.removeAttribute("aria-label");
    go.disabled=!!modelInfo?.busy;
    go.textContent=tr("Выбрать модель озвучки","Choose a speech model");
  }else{
    delete go.dataset.mark;go.removeAttribute("title");go.removeAttribute("aria-label");
    go.innerHTML=icon("audio-lines")+
      (page==="design"
        ?tr("Создать пробу","Generate preview")+(effectiveTakeCount(true)>1?" ×"+effectiveTakeCount(true):"")
        :project.editing
          ?'<span id="montageAction">'+montageLabel()+"</span>"
          :tr("Озвучить","Generate")+(effectiveTakeCount()>1?" ×"+effectiveTakeCount():""))+
      " <kbd>"+esc(keyFor("generate").replace("Enter","↵"))+"</kbd>";
  }
  if(project.editing&&page==="speech")editProgress();
  icons();
}
async function generate(i) {
  if (isNonTtsStudio()) return;
  if(generationRecoveryBlocked())return showGenerationRecovery();
  if(modelCommandPending())return notify(modelCommandHint());
  if(page==="design"&&creation==="design"&&!busy){
    const gate=voicePreviewGate("design");
    if(gate.action!=="preview")return prepareVoicePreview("design");
    // Opening a ready-looking design while another tab unloaded the model
    // must not let the existing job queue auto-load it. Confirm the same
    // ready model and live editor owner before admitting an explicit job.
    if(!await confirmVoiceDesignReady(gate))return;
  }
  if (activeModelTask() !== "tts") return quickModels(page === "design" ? creation : "speech");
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
  stopMix();
  clearWaves($("#player"));
  if ($("#preview")) clearWaves($("#preview"));
  $("#player").innerHTML =
    page === "speech" && !isNonTtsStudio() && !project.editing && result ? deck(result) : "";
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
// A clone-mode change can make a previously required transcript optional.
// Dismiss only the native validation notice owned by that now-valid field;
// other missing inputs and real request errors must remain visible.
function clearResolvedTranscriptNotice(form) {
  const notice = form.transcriptNotice;
  if (!notice || !form.elements.words.validity.valid) return;
  delete form.transcriptNotice;
  if (timer !== notice.timer || !notice.node.isConnected) return;
  if (notice.node.id === "toast") notice.node.className = "";
  else notice.node.remove();
}
// Update the fields that depend on the active model, without replacing the form:
// the selected file, transcript and any manually edited sample belong to the user.
function syncVoiceForm(form, profile = voiceFormProfile()) {
  const key=cloneModeKey(profile),mode=form.elements.cloneMode,modeBlock=form.querySelector("[data-clone-mode]");
  if(modeBlock&&mode){
    // The form's choices belong to distinct model modes, not a single raw
    // checkbox. Base variants share one choice; another family starts at its
    // own project mode. Never discard the uploaded WAV, words or sample.
    const modes=form.cloneModes??=(Object.create(null));
    const previous=form.dataset.cloneModeKey;
    if(previous)modes[previous]=mode.value==="wav";
    modeBlock.hidden=!key;
    mode.disabled=!key||form.dataset.submitting==="1";
    if(key){
      if(!Object.hasOwn(modes,key))modes[key]=wavOnly(profile,sampling);
      form.dataset.cloneModeKey=key;
      syncCloneModeField(mode,modes[key],profile);
    }else delete form.dataset.cloneModeKey;
  }
  const audioOnly=!!(key&&mode?.value==="wav");
  const optional = profile.transcriptOptional||audioOnly;
  form.elements.words.required = !optional;
  clearResolvedTranscriptNotice(form);
  form.querySelector("[data-transcript-label]").textContent = optional
    ? tr("Расшифровка (необязательно)", "Transcript (optional)")
    : tr("Точная расшифровка без ремарок", "Exact transcript without tags");
  const help=form.querySelector("[data-transcript-help]");
  if(help)help.textContent=audioOnly
    ? (profile.ultimateClone
      ? tr("Можно оставить пустой или сохранить текст для Ultimate Clone.", "Leave blank or keep the transcript for Ultimate Clone.")
      : profile.cosyCrossClone
        ? tr("Можно оставить пустой или сохранить текст для Zero-shot.", "Leave blank or keep the transcript for Zero-shot.")
        : tr("Можно оставить пустой или сохранить текст для будущего режима ICL.", "Leave blank or keep the transcript for future ICL runs."))
    : tr("Проверьте, что текст совпадает с записью.", "Check that the text matches the recording.");
  form.quickTranscriptRefresh?.();
  const sample = form.elements.sample;
  if (!sample) return;
  const changed = sample.value !== sample.defaultValue;
  const next = (profile.languages||currentProfile().languages).includes("ru")
    ? tr("Проверим, как звучит мой голос. Слышишь разницу?", "Let's hear how my voice sounds. Can you tell the difference?")
    : "Let's hear how my voice sounds.";
  sample.defaultValue = next;
  if (!changed) sample.value = next;
  syncVoicePreviewForm(form);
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
      (!t?'<small data-voice-name-hint role="status" aria-live="polite"></small>':"")+
      (t
        ? '<audio controls src="/takes/' + t.id + '.wav"></audio>'
        : tr(
            '<label>Референс WAV · до 30 секунд, 25 МБ<input required type="file" accept=".wav" name="wav"></label>',
            '<label>WAV reference · up to 30 seconds, 25 MB<input required type="file" accept=".wav" name="wav"></label>',
          )) +
      `<div data-clone-mode hidden>${cloneModeField(inline ? "inlineCloneMode" : "formCloneMode", "cloneMode")}</div>` +
      '<label><span data-transcript-label></span><textarea maxlength="4000" name="words">' +
      esc(t ? clean(t.lines[0].text) : "") +
      tr(
        '</textarea></label><small data-transcript-help>Проверьте, что текст совпадает с записью.</small><output></output><small class="voiceSaveHint">Сохранение в библиотеку не запускает синтез.</small><button class="primary">Сохранить в библиотеку</button></form>',
        '</textarea></label><small data-transcript-help>Check that the text matches the recording.</small><output></output><small class="voiceSaveHint">Saving to the library does not start synthesis.</small><button class="primary">Save to library</button></form>',
      ),
  );
  const voiceFields = (inline || dlg).querySelector("form");
  if(!inline)voiceFields.prepend(voiceFields.querySelector(".voiceSaveHint"));
  if (inline) {
    voiceFields.className = "cloneForm";
    voiceFields.insertAdjacentHTML(
      "afterbegin",
      `<h2>${tr("Клонирование по записи", "Clone from a recording")}</h2><small>${tr("Сохраните чистую запись одного спикера. Используйте её в озвучке с моделями, поддерживающими клонирование.", "Save a clean recording of one speaker. Use it in the editor with models that support cloning.")}</small><small id="clonePreviewRequirement" data-voice-preview-requirement role="status" aria-live="polite"></small>`,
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
        `<label>${tr("Текст для пробы", "Sample text")}<input name="sample" maxlength="500"></label><audio controls hidden id="cloneAudio"></audio><button type="submit" class="outline" id="cloneTest" aria-describedby="clonePreviewRequirement">${icon("play")}${tr("Создать пробу", "Generate preview")}</button>`,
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
  voiceFields.addEventListener("invalid", e => {
    // The document-level handler has already displayed the first invalid
    // control. Keep its ownership only if that control is the transcript.
    if (voiceFields.querySelector(":invalid") !== e.target) return;
    delete voiceFields.transcriptNotice;
    if (e.target !== voiceFields.elements.words || !e.target.validity.valueMissing) return;
    const node = dlg.open ? dlg.querySelector(".inlineNotice") : $("#toast");
    if (node) voiceFields.transcriptNotice = { node, timer };
  }, true);
  voiceFields.elements.words.addEventListener("input",()=>clearResolvedTranscriptNotice(voiceFields));
  voiceFields.elements.cloneMode.onchange=()=>syncVoiceForm(voiceFields);
  if(!t){mountVoiceNameSuggestion(voiceFields);mountQuickTranscript(voiceFields);}
  if(inline)for(const event of ["input","change"])voiceFields.addEventListener(event,()=>syncVoicePreviewForm(voiceFields));
  syncVoiceForm(voiceFields);
  trackVoiceDraft(voiceFields,inline?"clone":"import");
  voiceFields.onsubmit = async (e) => {
    e.preventDefault();
    if(e.target.dataset.quickTranscribing==="1"||e.target.dataset.submitting==="1")return;
    const form=e.target,btn=e.submitter||form.querySelector(".primary"),testing=btn.id==="cloneTest";
    if(testing){
      const gate=voicePreviewGate("clone");
      if(gate.action!=="preview"){syncVoicePreviewForm(form);return prepareVoicePreview("clone");}
      if(!form.reportValidity())return;
      if(!form.elements.sample.value.trim()){form.elements.sample.focus();notify(tr("Введите текст для пробы","Enter sample text for the preview"));return;}
    }
    const f=new FormData(form),submitProfile=voiceFormProfile(),submitModelKey=modelInfo?.active,submitExternal=!!modelInfo?.external,submitModeKey=cloneModeKey(submitProfile);
    const samePreviewModel=()=>!!modelInfo?.external===submitExternal&&modelInfo?.active===submitModelKey&&voiceFormProfile().key===submitProfile.key;
    form.dataset.submitting="1";
    if(!testing)form.voiceDraftSaving=true;
    form.querySelector("output").textContent = "";
    const buttons = [...form.querySelectorAll("button")];
    buttons.forEach((b) => (b.disabled = true));
    const previous = btn.innerHTML;
    const inputs = [...form.querySelectorAll("input,textarea")];
    inputs.forEach((input) => (input.readOnly = true));
    const wavInput=form.elements.wav,wavDisabled=wavInput?.disabled;
    if(wavInput)wavInput.disabled=true;
    form.elements.cloneMode.disabled=true;

    btn.textContent=testing?tr("Генерация…","Generating…"):tr("Сохраняем…","Saving…");
    try {
      const b = { name: f.get("title"), text: f.get("words"), take: t?.id };
      if(submitModeKey)b.sampling={[submitModeKey]:cloneModeValueForWav(submitProfile,f.get("cloneMode")==="wav")};
      if (!t) {
        const wav = form.elements.wav.files[0];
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
        if(!form.isConnected)return;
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
        if(form.quickTranscriptReceipt){const receipt=await form.quickTranscriptReceipt(wav,b.audio);if(receipt.cancelled)return;if(receipt.referenceSha)b.referenceSha=receipt.referenceSha;}
      }
      if(!form.isConnected)return;
      if ((submitModeKey||cloneModeKey(voiceFormProfile())) && (modelInfo?.active!==submitModelKey||voiceFormProfile().key!==submitProfile.key))
        throw Error(tr("Модель изменилась. Выберите режим клонирования и повторите.", "Model changed. Check the clone mode and retry."));
      if (testing) {
        // Preview is explicit synthesis only with the same already-ready
        // model. A selection that became idle/changed during file reading
        // does not silently load another model or start a preview.
        if(!(await refreshModelForHandoff(()=>form.isConnected&&form.dataset.submitting==="1")))return;
        if(!form.isConnected)return;
        const gate=voicePreviewGate("clone");
        if(!samePreviewModel())throw Error(tr("Модель изменилась. Выберите модель и повторите пробу.","Model changed. Select the model and retry the preview."));
        if(gate.action!=="preview")throw Error(gate.hint);
        const modelKey=submitModelKey;
        const r = await fetch("/api/clone-preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...b, modelKey, sample: f.get("sample") }),
        });
        if (!r.ok) throw Error((await r.json()).error);
        const blob = await r.blob();
        if (!form.isConnected) return;
        if(!samePreviewModel())throw Error(tr("Модель изменилась. Повторите пробу.","Model changed. Retry the preview."));
        const player = form.querySelector("#cloneAudio");
        if (player.src) URL.revokeObjectURL(player.src);
        player.src = URL.createObjectURL(blob);
        player.hidden = false;
        if (prefs.autoplay) player.play().catch(() => {});
        return;
      }
      const v = await api("voice", b);
      acknowledgeVoiceDraft(form);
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
      if(wavInput)wavInput.disabled=wavDisabled;
      form.voiceDraftSaving=false;
      delete form.dataset.submitting;
      buttons.forEach((b) => (b.disabled = false));
      btn.innerHTML = previous;delete btn.dataset.previewLabel;
      if(form.isConnected){syncVoiceForm(form);form.quickTranscriptRefresh?.();syncGenerationRecoveryUI();}
    }
  };
}
async function restore(id) {
  const t = takes.find((t) => t.id === id);
  const apply = () => {
    seed = t.seed ?? "";
    const savedProfile=itemProfile(t),key=cloneModeKey();
    const savedKey=takeCloneModeKey(t,savedProfile);
    // Restore the exact historical clone choice for actual reference takes,
    // even across families. A take that never used the selected clone template
    // (VoxCPM2 design/model voice or all-styled CosyVoice) must not overwrite it.
    if(savedKey)project.modelSampling={...project.modelSampling,[t.family]:{...project.modelSampling?.[t.family],[savedKey]:cloneModeEnabled(savedProfile,t.sampling||{})}};
    if (t.family === family()) {
      const restored=readSampling(t.sampling);
      if(key&&!savedKey)restored[key]=cloneModeEnabled();
      sampling=restored;
    }
    if (t.description) {
      creation = "design";
      desc = t.description;
      script = t.lines[0].text;
      preview = t;
      show("design");
    } else {
      lines = structuredClone(t.lines).map((l) => restoreLine(l, t));
      active = 0;
      result = t;
      studioTask = "tts";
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
  if(historyMode==="files")return mediaLibraryPage(q);
  function heading(t) {
    const { name, position, number } = t.context || {};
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
        ...t.lines.map((l) => get(l.voice)?.name || builtIn(l.voice)),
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
    esc([sourceNames()[t.family], t.variant].filter(Boolean).join(" ")) +
    " · " +
    (t.description
      ? tr("Проба голоса", "Voice preview")
      : t.lines
          .map((l) =>
            esc(
              builtIn(l.voice) ||
                get(l.voice)?.name ||
                tr("Голос модели", "Model voice"),
            ),
          )
          .filter((v, i, a) => a.indexOf(v) === i)
          .join(", ")) +
    "</summary><small>Seed " +
    esc(String(t.seed ?? "—")) +
    (takeCloneModeKey(t) ? "<br>"+esc(takeCloneModeCaption(t)+cloneModeLabel(wavOnly(itemProfile(t),t.sampling||{}),takeCloneModeKey(t))) : "") +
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
    ws.innerHTML = `<div id="historyScroll" class="scroll full"><div class="history"><div class="historySearch">${historyModeBar()}<label class="search">${icon("search")}</label></div><div id="historyCards"></div><button id="moreHistory">${tr("Показать ещё", "Show more")}</button></div></div>`;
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
let previousPage = "speech";
function saveNavigation() {
  sessionStorage.guppyNavigation = JSON.stringify({
    page,
    previousPage,
    settingsSection,
    creation,
    modelTab,
    studioTask,
    toolOperation,
    modelTaskFilter,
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
  if ([...studioRouteIds,"tools"].includes(nav.studioTask)) studioTask = nav.studioTask;
  if (audioRouteIds.includes(nav.toolOperation)) toolOperation = nav.toolOperation;
  if ([...studioRouteIds,...audioRouteIds].includes(nav.modelTaskFilter)) modelTaskFilter = nav.modelTaskFilter;
  settingsSection = nav.settingsSection || "prefUI";
}
function show(next) {
  // A reselect/repaint of the same Clone screen is not a request to
  // discard a live reference. Explicit routes guard before replacing it.
  if(needsVoiceDraftLeave()){
    if(page==="design"&&next==="design"&&creation==="clone")return;
    return leaveVoiceDraft(()=>show(next));
  }
  resetToolWaves();
  if(next!=="speech"||studioTask!=="asr")discardAsrMic();
  if(next!=="settings"||page!=="settings")stopDiagnostics();
  stopMediaLibrary();
  for(const a of ws.querySelectorAll(".asrStudio audio"))a.pause();
  if(next!=="settings")espeakSettingsLanguage=undefined;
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
  syncNavigation();
  $("h1").textContent = routeTitle();
  $("h1").title = routeTitle();
  $("#actions").innerHTML =
    page === "speech" && !isNonTtsStudio()
      ? "<button onclick=\"confirmEdit(()=>{lines=[{voice:'',text:''}];active=0;seed='';result=null;persist();show(page)})\">" +
        icon("file-plus-2") +
        tr("Новый текст</button>", "New text</button>")
      : isNonTtsStudio() || page === "design" || page === "settings" || page === "models"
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
  if (page === "speech") isAsrStudio() ? asrPage() : isToolStudio() ? toolsPage() : speech();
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
  if (page === "speech" && !isNonTtsStudio()) setupSide();
  goState();
  player();
}
initNavigation();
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
      void startAppUpdates();
    })
    .catch((e) => notify(e.message));
}
function translateNavigation() {
  document.documentElement.lang = locale;
  translateNavRoutes();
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
  paintUpdateBanner();
}
window.addEventListener("languagechange", () => {
  if (language() !== locale && !dlg.open) changeLanguage();
});
function recoveryDiagnostic(message) {
  const text=String(message||"");if(locale!=="ru")return text;
  const reasons=[
    ["Deletion rollback conflict; both names retained","Конфликт восстановления: оба файла сохранены"],
    ["Deletion original reappeared; both names retained","Появился новый исходный файл: оба файла сохранены"],
    ["Deletion original reappeared","Исходный файл появился снова"],
    ["Deletion original missing or changed","Исходный файл отсутствует или изменился"],
    ["Deletion recovery file changed","Временный файл изменился"],
    ["Deletion file changed","Файл изменился"],
    ["Protected deletion file","Файл защищён или небезопасен"],
    ["Unsafe deletion directory","Небезопасный путь к папке"],
    ["Invalid deletion journal or studio path","Журнал не соответствует этой папке Guppy"],
  ];
  for(const [from,to] of reasons)if(text===from||text.startsWith(from+": "))return to+text.slice(from.length);
  return text;
}
// A backup request belongs to this tab, not a particular Settings mount.
// A remounted Data view must not offer a second backup or a previous path
// as the latest while the actual backup receipt is still pending.
let backupPending=null, backupDataView=null, backupOperationRevision=0;
function syncBackupControls(button=$("#backup")) {
  if(button?.isConnected)button.disabled=!!backupPending||button.dataset.backupChecking==="1"||button.dataset.recoveryBlocked==="1";
}
function syncDeletionRecovery(info) {
  const box=$("#deletionRecovery"),button=$("#backup");if(!box)return;
  const list=info?.recovery||[],pending=!!info?.recoveryPending||list.length>0;
  box.hidden=!pending;if(button){button.dataset.recoveryBlocked=pending?"1":"";syncBackupControls(button);}
  if(!pending){box.replaceChildren();delete box.dataset.recoveryKey;return;}
  const key=JSON.stringify([locale,list,pending]);if(box.dataset.recoveryKey===key)return;box.dataset.recoveryKey=key;
  box.innerHTML=`<h3>${tr("Восстановление удаления","Deletion recovery")}</h3><small>${list.length?tr("При конфликте Guppy сохраняет файлы и не заменяет новые записи. Перезапустите Guppy для безопасной повторной попытки. Если конфликт остаётся, проверьте указанные пути; не удаляйте временные файлы до восстановления.","On a conflict Guppy retains files rather than overwriting a recreated recording. Restart Guppy for a safe retry. If the conflict remains, review these paths; do not delete the staged files before recovery."):tr("Дождитесь завершения операции удаления.","Wait for the deletion operation to finish.")}</small>
    ${list.length?`<details><summary>${tr("Файлы для восстановления","Recovery files")} · ${list.length}</summary>${list.map(w=>`<div class="recoveryPath"><small>${esc(w.state==="committed"?tr("Удаление записано, завершение очистки ожидается","Deletion committed, cleanup pending"):tr("Восстановление исходного файла ожидается","Original file recovery pending"))}</small>${w.source?`<small>${tr("Исходный файл: ","Original: ")}${esc(w.source)}</small>`:""}${w.stage?`<small>${tr("Сохранённый временный путь: ","Retained staging path: ")}${esc(w.stage)}</small>`:""}<small>${esc(recoveryDiagnostic(w.message))}</small></div>`).join("")}</details>`:""}
    <small>${tr("Обычная резервная копия доступна после восстановления удаления.","Normal backup is available after deletion recovery.")}</small>`;
}
let settingsSection = "prefUI";
function settings() {
  const sections = [
    ["prefUI", tr("Интерфейс", "Interface")],
    ["prefEngine", tr("Модель и синтез", "Model & synthesis")],
    ["prefAudio", tr("Звук и экспорт", "Audio & export")],
    ["prefKeys", tr("Горячие клавиши", "Shortcuts")],
    ["prefData", tr("Данные", "Data")],
    ["prefDiagnostics", tr("API и диагностика", "API & diagnostics")],
    ["prefUpdate", tr("Обновления", "Updates")],
  ];
  ws.innerHTML = `<div class="scroll full"><div class="preferences"><div role="group" class="prefNav" aria-label="${tr("Разделы настроек","Settings sections")}">${sections.map(([id, label]) => `<button aria-controls="${id}">${label}</button>`).join("")}</div><section id="prefUI"><h2>${tr("Интерфейс", "Interface")}</h2>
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
 <p id="backupStatus" role="status"></p>
 <div id="verifiedBackup" hidden>
   <small id="backupPath" class="backupLocation"></small>
   <div class="row"><button id="copyBackupPath" class="outline" aria-describedby="backupPath">${tr("Скопировать путь", "Copy path")}</button>
   <small id="backupCopyStatus" role="status"></small></div>
 </div>
 <p id="backupIssue" class="backupLocation" hidden></p><div id="deletionRecovery" hidden></div>
 <button id="backup" class="outline">${tr("Создать резервную копию", "Create backup")}</button>
 <details id="backupRestore">
   <summary>${tr("Как восстановить данные вручную", "How to restore manually")}</summary>
   <ol>
     <li>${tr("Остановите Guppy и сохраните отдельно копию текущей папки data/.", "Stop Guppy and keep a separate copy of your current data/ folder.")}</li>
     <li>${tr("В новую пустую папку data/ скопируйте guppy.db и все папки с WAV из одной проверенной копии.", "Copy guppy.db and all WAV folders from one verified backup into a new, empty data/ folder.")}
       <small>voices/, takes/, asr-inputs/, tool-inputs/, tool-outputs/</small></li>
     <li>${tr("Не переносите старые файлы -wal и -shm. Запустите Guppy.", "Leave old -wal and -shm files out. Start Guppy.")}</li>
   </ol>
 </details></section><section id="prefDiagnostics"></section><section id="prefUpdate"></section></div></div>`;
  const status = $("#backupStatus"), verified = $("#verifiedBackup"),
    locationLabel = $("#backupPath"), issue = $("#backupIssue"),
    copyButton = $("#copyBackupPath"), copyStatus = $("#backupCopyStatus"), backupButton=$("#backup");
  let sectionRevision = 0, backupRevision = 0, verifiedPath = "";
  const view={refresh:refreshBackup,live:()=>backupDataView===view&&page==="settings"&&settingsSection==="prefData"&&backupButton.isConnected};
  backupDataView=view;
  // A background receipt must not overwrite a newer editor's error or
  // replace its dialog. Give the user a nonblocking notice once it closes.
  function backupNotice(text,operation){
    if(operation.revision!==backupOperationRevision)return;
    if(!dlg.open)return notify(text);
    dlg.addEventListener("close",()=>backupNotice(text,operation),{once:true});
  }
  copyButton.onclick = async () => {
    if(!view.live()||backupPending||!verifiedPath)return;
    const revision = backupRevision;
    copyStatus.textContent = "";
    try {
      await navigator.clipboard.writeText(verifiedPath);
      if(revision===backupRevision&&view.live())copyStatus.textContent=tr("Путь скопирован","Path copied");
    } catch {
      if(revision!==backupRevision||!view.live())return;
      copyStatus.textContent = tr("Буфер обмена недоступен. Скопируйте путь вручную.", "Clipboard unavailable. Copy the path manually.");
      if (document.activeElement === copyButton) window.getSelection()?.selectAllChildren(locationLabel);
    }
  };
  async function refreshBackup() {
    if(!view.live())return;
    // Switching tabs and completing a backup can start overlapping checks.
    // Invalidate a former receipt immediately, including while a new mount
    // is waiting for the same in-flight backup operation to acknowledge.
    const revision=++backupRevision;
    verified.hidden=true;verifiedPath="";
    locationLabel.textContent=copyStatus.textContent="";
    if(backupPending){
      delete backupButton.dataset.backupChecking;
      status.textContent=tr("Создаём резервную копию…","Creating backup…");
      syncBackupControls(backupButton);return;
    }
    backupButton.dataset.backupChecking="1";syncBackupControls(backupButton);
    status.textContent=tr("Проверяем копии…","Checking backups…");
    try {
      const info=await api("backup-info",{});
      if(revision!==backupRevision||!view.live()||backupPending)return;
      const sidecarIssue=info.unavailable?.reason==="sqlite-sidecars";
      // Only backup-info identifies a verified archive. The parent directory
      // and the location of a skipped archive are never copy targets.
      const path = info.location;
      if (typeof path === "string" && path.trim() && Number.isFinite(info.time) &&
          path !== info.directory && path !== info.unavailable?.location) {
        verifiedPath = path;
        locationLabel.textContent = path;
        verified.hidden = false;
        status.textContent = tr("Последняя проверенная копия · ", "Last verified backup · ") +
          new Date(info.time).toLocaleString(locale);
      } else {
        status.textContent = tr("Нет подтверждённых резервных копий", "No verified backups");
      }
      issue.hidden=!sidecarIssue;
      issue.textContent=sidecarIssue?tr("Не удалось подтвердить копию: рядом с базой есть непроверенные файлы SQLite. Она не изменена: ","A backup has unresolved SQLite sidecar files and could not be verified. Left unchanged: ")+info.unavailable.location:"";
      syncDeletionRecovery(info);
    }catch(e){if(revision===backupRevision&&view.live())status.textContent=e.message;}
    finally{if(revision===backupRevision&&view.live()){delete backupButton.dataset.backupChecking;syncBackupControls(backupButton);}}
  }
  backupButton.onclick=async()=>{
    if(backupPending||!view.live()||backupButton.disabled)return;
    const section=sectionRevision,owner=modalGeneration,operation={revision:++backupOperationRevision};
    const sameView=()=>view.live()&&sectionRevision===section&&modalGeneration===owner&&!document.querySelector("dialog[open]");
    backupPending=operation;void refreshBackup();
    let path,error;
    try{
      await storage.flush();
      ({path}=await api("backup",{}));
      if(typeof path!=="string"||!path.trim())throw Error(tr("Не подтверждён путь резервной копии","Backup path not confirmed"));
    }catch(e){error=e;}
    finally{if(backupPending===operation)backupPending=null;}
    // A real acknowledgement may outlive its originating Settings tree.
    // Refresh the *current* Data view from the verified server inventory,
    // never paint the acknowledged path into a detached/stale view. A
    // further remount owns its own fresh read and revision.
    const current=backupDataView;
    if(current?.live())await current.refresh();else syncBackupControls();
    // A later deliberate backup may already own the current view after a
    // newer verification superseded this read. Never show an older result
    // dialog or stale deferred notification over that newer operation.
    if(operation.revision!==backupOperationRevision)return;
    if(error){backupNotice(error.message,operation);return;}
    if(!sameView()){
      backupNotice(tr("Резервная копия создана. Настройки → Данные","Backup created. Settings → Data"),operation);return;
    }
    modal(tr("Резервная копия","Backup"),"<p>"+tr("База и аудиозаписи сохранены в","Database and audio saved to")+"</p><p class='backupLocation'>"+esc(path)+"</p>");
  };
  syncDeletionRecovery(modelInfo);
  dialoguePasteSettings();
  extraSettings();
  performanceSettings();
  espeakSettings();
  const row = document.createElement("label");
  row.innerHTML =
    tr("Модель", "Model") +
    '<button id="modelChoice">' +
    tr("Выбрать", "Choose") +
    "</button>";
  row.querySelector("button").onclick = () => openModels();
  const links = document.createElement("div");
  links.className = "modelLinks";
  links.innerHTML = `
    <button type="button" aria-haspopup="dialog" data-model-field="mmBackend">${tr("Устройство", "Device / backend")}${icon("chevron-right")}</button>
    <button type="button" aria-haspopup="dialog" data-model-field="mmIdle">${tr("Выгрузка при простое", "Unload when idle")}${icon("chevron-right")}</button>
    <button type="button" id="exportSpeedLink">${tr("Темп аудио при экспорте", "Export playback speed")}${icon("chevron-right")}</button>`;
  $("#prefEngine").prepend(row, links);
  syncModelSettingsLinks();
  for (const link of links.querySelectorAll("[data-model-field]")) {
    link.onclick = () => {
      if (!canOpenModelSettings()) return;
      modelSettings();
      const field = $("#" + link.dataset.modelField);
      if (!field.disabled) field.focus();
    };
  }
  $("#exportSpeedLink").onclick = () => {
    selectSection("prefAudio");
    const speed = $("#prefAudio #speed");
    speed.focus({ preventScroll: true });
    speed.scrollIntoView({ block: "center" });
  };
  const buttons = [...document.querySelectorAll(".prefNav button")];
  function selectSection(id) {
    if(settingsSection!==id)++sectionRevision;
    settingsSection = id;
    saveNavigation();
    if (id === "prefData") refreshBackup();
    for (const button of buttons) {
      const target = button.getAttribute("aria-controls");
      button.setAttribute("aria-pressed", String(target === id));
      $("#" + target).hidden = target !== id;
    }
    if(id==="prefDiagnostics")mountDiagnostics($("#prefDiagnostics"));else stopDiagnostics();
    if(id==="prefUpdate")mountUpdateSettings();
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
  const raw=String(message||"");
  if(raw==="Design preview model readiness changed; load the model and retry")return tr("Модель для пробы больше не готова. Выберите или загрузите её и повторите пробу.","The preview model is no longer ready. Select or load it and retry the preview.");
  if(raw.includes("Deletion recovery pending"))return tr("Незавершённое удаление. Откройте Настройки → Данные для восстановления.","A deletion needs recovery. Open Settings → Data for details.");
  if(raw==="Backup media changed; retry backup")return tr("Данные изменились во время копирования. Повторите резервное копирование.","Media changed during backup. Retry the backup.");
  if(locale==="ru"){
    const backupRefusals={
      "Backup speech separation staging unresolved; retry backup":"Не завершено сохранение результатов разделения речи. Повторите резервное копирование после завершения.",
      "Backup audio restoration staging unresolved; retry backup":"Не завершено сохранение результатов улучшения аудио. Повторите резервное копирование после завершения.",
      "Backup voice conversion staging unresolved; retry backup":"Не завершено сохранение результатов преобразования голоса. Повторите резервное копирование после завершения.",
      "Busy: queued or running generation; retry backup after it finishes":"Есть генерации в очереди или в процессе. Повторите резервное копирование после их завершения.",
      "Generation recovery pending; resolve it before backup":"Восстановление генерации не завершено. Завершите восстановление перед резервным копированием.",
      "Busy: audio task in progress or unresolved; retry backup after it finishes":"Аудиозадача выполняется или не завершена. Повторите резервное копирование после её завершения.",
    };
    if(Object.hasOwn(backupRefusals,raw))return backupRefusals[raw];
  }
  if(locale==="ru"&&raw.startsWith("Backup file missing or changed: "))return "Исходный файл или файл копии отсутствует либо изменился: "+raw.slice("Backup file missing or changed: ".length);
  if(locale==="ru"&&raw==="Backup database integrity check failed")return "Проверка базы резервной копии не пройдена";
  if(locale==="ru"&&raw==="Invalid backup media record")return "Некорректная запись аудио в резервной копии";
  if(locale==="ru"&&raw==="Model state changed")return "Состояние модели изменилось. Обновите список.";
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
      "Добавьте расшифровку записи в библиотеке голосов": "Add the transcript to this recording in the voice library",
      "Сервер не вернул WAV": "No WAV received",
      "Слишком большой файл": "File is too large",
      "Дождитесь предыдущей генерации": "Wait for the previous take to finish",
      "Нет связи с Drama 3. Проверьте сервер.":
        "Cannot reach Drama 3. Check your server.",
    }[message] || message
  );
}
