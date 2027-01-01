const packageSize = (c) =>
  c.size + (c.assets || []).reduce((n, f) => n + f.size, 0);
const filters = {
  query: "",
  lang: "",
  feature: "",
  size: "",
  sort: "name",
  versions: {},
};
let directoryData,
  refreshing = false,
  lastRequest = 0;
const repoOf = (c) =>
  c.url.split("/resolve/")[0].replace("https://huggingface.co/", "");
const statsOf = (c) => directoryData?.stats[repoOf(c)];
const langsOf = (c) => itemProfile(c).languages;
const labels = () => ({
  asr: tr("Расшифровка", "Transcribe"),
  vad: tr("Детекция речи", "Speech detection"),
  s2s: tr("Изоляция голоса", "Voice isolation"),
  diar: tr("Разметка спикеров", "Speaker diarization"),
  spk: tr("Сходство голосов", "Voice similarity"),
  vc: conversionLabel(),
  sep: separationLabel(),
  restore: restorationLabel(),
  align: alignmentLabel(),
  clone: tr("Клонирование", "Cloning"),
  design: tr("Дизайн голоса", "Voice design"),
  builtin: tr("Встроенные голоса", "Built-in voices"),
  cues: tr("Аудиотеги", "Audio tags"),
  style: tr("Стиль речи", "Speaking style"),
});
function capabilities(c) {
  const p = itemProfile(c);
  if (["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(taskOf(c))) return [taskOf(c)];
  return [
    p.reference && "clone",
    p.design && "design",
    p.speakers && "builtin",
    p.cues && "cues",
    p.style && "style",
  ].filter(Boolean);
}
function capabilityText(c) {
  const features=capabilities(c).map(k=>labels()[k]);
  return features.length?features.join(" · "):itemProfile(c).adapter==="plain"?tr("Один голос","Fixed voice"):"";
}
function repoLink(c) {
  const stat = statsOf(c),
    repo = repoOf(c);
  const fmt = new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const title =
    tr(
      "Статистика всего репозитория HF",
      "Stats for the entire HF repository",
    ) + (stat ? " · " + new Date(stat.time).toLocaleString(locale) : "");
  return `<div class="repoInfo" title="${esc(title)}">
    <a target="_blank" rel="noopener noreferrer" href="https://huggingface.co/${repo}">${repo}${icon("arrow-up-right")}</a>
    ${stat ? `<span>${icon("download")}${fmt.format(stat.downloads)}</span><span>${icon("heart")}${fmt.format(stat.likes)}</span>` : ""}
    </div>`;
}
function inspectCatalog(id) {
  const c = modelInfo.catalog.find((i) => i.id === id);
  const installed = modelInfo.items.find((i) => i.catalogId === id);
  modal(
    modelName(c),
    `<small>${[weight(packageSize(c)),capabilityText(c)].filter(Boolean).join(" · ")}</small>
    ${catalogDetails(c)}
    ${
      installed
        ? modelButton(
            "inspectInstalled",
            "settings-2",
            tr("Управление", "Manage"),
            "modelDetails('" + installed.id + "')",
          )
        : modelButton(
            "inspectDownload",
            "download",
            tr("Скачать", "Download"),
            "modelPath('" + id + "')",
            true,
          )
    }`,
  );
  if ($("#inspectDownload"))
    $("#inspectDownload").disabled = !!modelInfo.pending || locked();
}
function packageDetails(c) {
  if(!c?.assets?.length)return "";
  const parts=[c,...c.assets];
  return `<details class="packageFiles"><summary>${tr("Файлы комплекта","Package files")} · ${parts.length}</summary>
    ${parts.map(part=>`<div class="row"><a target="_blank" rel="noopener noreferrer" href="${esc(part.url.replace("/resolve/","/blob/"))}">${esc(part.relativePath||part.name)} ↗</a><small>${weight(part.size)}</small></div>`).join("")}</details>`;
}
function catalogDetails(c) {
  const stat = statsOf(c),
    names = new Intl.DisplayNames([locale], { type: "language" });
  return `<div class="catalogDetails">
    <small>${tr("Репозиторий весов · скачивания за месяц и лайки", "Weights repository · monthly downloads and likes")}</small>
    ${repoLink(c)}
    ${stat?.modified ? `<small>${tr("Обновлён", "Updated")} ${new Date(stat.modified).toLocaleDateString(locale)}</small>` : ""}
    ${c.assets?.length?packageDetails(c):`<a target="_blank" rel="noopener noreferrer" href="${c.url.replace("/resolve/", "/blob/")}">${esc(c.name)} ↗</a>`}
    ${dependencyNotice(c)}
    ${itemProfile(c).original ? `<a target="_blank" rel="noopener noreferrer" href="${itemProfile(c).original}${c.variant}">${tr("Исходная модель", "Original model")} ↗</a>` : ""}
    ${itemProfile(c).languageAgnostic?`<small>${tr("Выбор языка не требуется", "No language selection required")}</small>`:`<details><summary>${tr("Языки", "Languages")} · ${langsOf(c).length}</summary>
      ${langsOf(c)
        .map((k) => names.of(k))
        .sort((a, b) => a.localeCompare(b, locale))
        .join(", ")}</details>`}
  </div>`;
}
function catalogView() {
  const select = (
    key,
    title,
    opts,
  ) => `<select data-filter="${key}" aria-label="${title}">
    ${Object.entries(opts)
      .map(
        ([v, n]) =>
          `<option value="${v}" ${filters[key] === v ? "selected" : ""}>${esc(n)}</option>`,
      )
      .join("")}</select>`;
  return `<div class="catalogBar">
    <label class="search">${icon("search")}<input type="search" id="catalogQuery" value="${esc(filters.query)}" placeholder="${tr("Поиск по каталогу", "Search catalog")}"></label>
    ${select("lang", tr("Язык", "Language"), { "": tr("Все языки", "All languages") })}
    ${select("feature", tr("Возможности", "Features"), { "": tr("Все возможности", "All features"), ...labels() })}
    ${select("size", tr("Размер файла", "File size"), { "": tr("Любой размер", "Any size"), 2: "≤ 2 GB", 4: "≤ 4 GB", 8: "≤ 8 GB", 16: "≤ 16 GB", 24: "≤ 24 GB" })}
    ${select("sort", tr("Сортировка", "Sort"), { name: tr("По названию", "Name"), downloads: tr("По скачиваниям", "Downloads"), likes: tr("По лайкам", "Likes"), newest: tr("По обновлению", "Updated"), size: tr("Сначала лёгкие", "Smallest first"), large: tr("Сначала тяжёлые", "Largest first") })}
    <button id="refreshCatalog" title="${tr("Обновить каталог и статистику HF", "Refresh catalog and HF statistics")}" onclick="refreshCatalog(true)">${icon("refresh-cw")}</button>
  </div><div id="catalogResults"></div>
  <small>${tr("Скачивания за месяц, лайки и дата обновления относятся ко всему репозиторию Hugging Face. Перед скачиванием проверьте лицензию весов.", "Monthly downloads, likes and update dates cover the whole Hugging Face repository. Check the weight license before downloading.")}</small>`;
}
function fillLanguages() {
  const el = $('[data-filter="lang"]');
  if (!el || !directoryData) return;
  const names = new Intl.DisplayNames([locale], { type: "language" });
  const codes = [...new Set(Object.values(ttsProfiles).flatMap((p) => p.languages))];
  el.length = 1;
  for (const k of codes.sort((a, b) =>
    names.of(a).localeCompare(names.of(b), locale),
  ))
    el.add(new Option(names.of(k), k));
  el.value = filters.lang;
}
async function setupCatalog() {
  const input = $("#catalogQuery");
  input.oninput = () => {
    filters.query = input.value;
    filterModels();
  };
  for (const el of $$(".catalogBar select"))
    el.onchange = () => {
      filters[el.dataset.filter] = el.value;
      filterModels();
    };
  filterModels();
  try {
    directoryData ??= await api("catalog");
    if (!input.isConnected) return;
    fillLanguages();
    filterModels();
    if (Date.now() - lastRequest > 3600000) refreshCatalog(false);
  } catch {
    /* Bundled entries still work offline. */
  }
}
async function refreshCatalog(manual) {
  if (refreshing) return;
  refreshing = true;
  lastRequest = Date.now();
  $("#refreshCatalog").disabled = true;
  try {
    const data = await api("catalog", {});
    directoryData = data;
    modelInfo.catalog = data.catalog;
    if (manual)
      notify(
        data.updated && data.live
          ? tr("Каталог и статистика обновлены", "Catalog and stats updated")
          : data.live
            ? tr(
                "Статистика HF обновлена. Используется локальный каталог.",
                "HF stats updated. Using the local catalog.",
              )
            : tr(
                "Статистика HF недоступна. Показаны сохранённые данные.",
                "HF stats unavailable. Showing saved data.",
              ),
      );
    filterModels();
  } catch (e) {
    if (manual) notify(e.message);
  } finally {
    refreshing = false;
    if ($("#refreshCatalog")) $("#refreshCatalog").disabled = false;
  }
}
function filterModels() {
  const root = $("#catalogResults");
  if (!root) return;
  const groups = new Map(),
    fields = labels();
  const terms = normal(filters.query)
    .split(/[\s._-]+/)
    .filter(Boolean);
  for (const c of modelInfo.catalog) {
    if (modelTaskFilter && taskOf(c) !== modelTaskFilter) continue;
    const key = itemProfile(c).key,
      features = capabilities(c);
    if (filters.lang && directoryData && !langsOf(c).includes(filters.lang))
      continue;
    if (filters.size && packageSize(c) > Number(filters.size) * 1e9) continue;
    if (filters.feature && !features.includes(filters.feature)) continue;
    const search = normal(
      [modelName(c), c.name, repoOf(c), ...features.map((k) => fields[k])].join(
        " ",
      ),
    );
    if (!terms.every((t) => search.includes(t))) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const rows = [...groups].map(([key, choices]) => {
    const selected =
      choices.find((c) => c.id === (filters.versions[key] || "Q3_K_S")) ||
      choices[0];
    return { key, choices, selected };
  });
  const score = (c) => {
    const stat = statsOf(c);
    return (
      {
        downloads: stat?.downloads,
        likes: stat?.likes,
        newest: Date.parse(stat?.modified),
        size: -packageSize(c),
        large: packageSize(c),
      }[filters.sort] || 0
    );
  };
  rows.sort(
    (a, b) =>
      score(b.selected) - score(a.selected) ||
      modelTitle(a.selected).localeCompare(modelTitle(b.selected), locale),
  );
  root.innerHTML =
    rows
      .map(({ key, choices, selected: c }) => {
        const copies=modelInfo.items.filter(i=>i.catalogId===c.id),installed=copies.length>0;
        const invalid=installed&&copies.every(i=>i.integrity==="invalid");
        const found=installed&&copies.every(i=>i.discovered&&i.integrity!=="verified"),hint=invalid?copies[0]:found?copies.find(i=>i.integrity!=="invalid"):null;
        return `<div class="mmItem row" data-family="${c.family}">
      <div class="grow"><button class="catalogTitle" onclick="inspectCatalog('${c.id}')"><strong>${esc(modelTitle(c))}</strong>${icon("chevron-right")}</button>
        ${capabilityText(c)?`<small>${capabilityText(c)}</small>`:""}${dependencyBadge(c)}${hint?integrityBadge(hint):""}${repoLink(c)}</div>
      <select aria-label="${esc(modelTitle(c))}" data-version="${key}">
        ${choices.map((v) => `<option value="${v.id}" ${v === c ? "selected" : ""}>${esc(v.quant)} · ${weight(packageSize(v))}</option>`).join("")}</select>
      <button class="outline" ${!installed && (locked() || modelInfo.pending) ? "disabled" : ""} onclick="${installed ? "openModels('installed')" : "modelPath('" + c.id + "')"}">${installed ? found?tr("Найдена","Found"):tr("Установлено", "Installed") : tr("Скачать", "Download")}</button>
    </div>`;
      })
      .join("") ||
    `<div class="mmEmpty">${tr("Нет подходящих моделей", "No matching models")}<button class="outline" id="clearCatalog">${tr("Сбросить фильтры", "Reset filters")}</button></div>`;
  for (const el of $$("[data-version]"))
    el.onchange = () => {
      filters.versions[el.dataset.version] = el.value;
      filterModels();
    };
  if ($("#clearCatalog"))
    $("#clearCatalog").onclick = () => {
      Object.assign(filters, { query: "", lang: "", feature: "", size: "" });
      drawModels();
    };
  icons();
}
