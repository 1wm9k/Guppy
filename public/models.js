const modelBox = document.createElement("dialog");
modelBox.id = "models";
document.body.append(modelBox);
const badge = $("#modelState");
let modelInfo,
  waiting = false;
const phases = {
  select: tr("Выбрать модель", "Choose model"),
  loading: tr("Загрузка модели…", "Loading model…"),
  download: tr("Скачивание", "Downloading"),
  verify: tr("Проверка SHA-256…", "Checking SHA-256…"),
  paused: tr("Скачивание приостановлено", "Download paused"),
  error: tr("Ошибка загрузки", "Load failed"),
  ready: tr("Модель загружена", "Model loaded"),
  external: tr("Нет связи с сервером", "Server unavailable"),
};
function updateModel(s) {
  const first = !modelInfo;
  modelInfo = s;
  const pct =
    s.phase === "download"
      ? Math.floor(
          (100 * s.bytes) / s.catalog.find((i) => i.id === s.pending).size,
        )
      : 0;
  badge.hidden = s.ready;
  badge.textContent =
    waiting && s.phase === "loading"
      ? tr("В очереди · загрузка модели", "Queued · loading model")
      : phases[s.phase] + (s.phase === "download" ? " " + pct + "%" : "");
  if (
    first &&
    ["select", "error", "paused", "download", "verify"].includes(s.phase)
  )
    openModels();
  if (!modelBox.open) return;
  $("#startDownload").textContent =
    s.pending &&
    s.pending === $("#quant").value &&
    s.dir === $("#modelDir").value
      ? tr("Продолжить скачивание", "Resume download")
      : tr("Скачать и загрузить", "Download and load");
  const locked = ["download", "verify"].includes(s.phase);
  $("#modelInputs").disabled = locked || s.busy || s.external;
  $("#modelPause").hidden = s.phase !== "download";
  $("#modelProgress").hidden = !locked;
  $("#modelProgress").value = pct;
  if (s.phase === "verify") $("#modelProgress").removeAttribute("value");
  const item = s.catalog.find((i) => i.id === s.pending);
  $("#modelMessage").textContent =
    phases[s.phase] +
    (s.phase === "error"
      ? " · " + s.error
      : s.phase === "download"
        ? " · " +
          pct +
          "% · " +
          (s.rate / 1e6).toFixed(1) +
          " MB/s" +
          (s.rate
            ? " · ~" +
              Math.ceil((item.size - s.bytes) / s.rate / 60) +
              " " +
              tr("мин", "min")
            : "")
        : "");
}
async function refreshModel() {
  updateModel(await api("status"));
}
async function pollModel() {
  try {
    await refreshModel();
  } catch {
    badge.hidden = false;
    badge.textContent = phases.external;
  }
  setTimeout(pollModel, modelInfo?.ready ? 6000 : 1300);
}
async function waitForModel() {
  await refreshModel();
  try {
    while (modelInfo.phase === "loading" || modelInfo.benchmarking) {
      waiting = true;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await refreshModel();
    }
    if (!modelInfo.ready) {
      openModels();
      throw Error(phases[modelInfo.phase]);
    }
  } finally {
    waiting = false;
  }
}
async function openModels() {
  if (!modelInfo) await refreshModel();
  if (modelBox.open) return;
  const s = modelInfo;
  modelBox.innerHTML = `<header><h2>Drama 3</h2><button id="modelClose" aria-label="${tr("Закрыть", "Close")}">${icon("x")}</button></header>
 <fieldset id="modelInputs">
 <strong>${tr("Открыть файл весов", "Use existing weights")}</strong>
 <div class="modelPath"><input id="modelFile" aria-label="GGUF" placeholder="Drama 3 · audio.cpp · .gguf" value="${esc(s.file)}"><button id="pickFile">${tr("Обзор", "Browse")}</button></div>
 <button id="useFile" class="primary">${tr("Загрузить с диска", "Load from disk")}</button>
 <strong>${tr("Скачать с Hugging Face", "Download from Hugging Face")}</strong>
 <select id="quant" aria-label="${tr("Квант", "Quantization")}">${s.catalog.map((i) => '<option value="' + i.id + '">' + i.id + " · " + (i.size / 1e9).toFixed(1) + " GB</option>").join("")}</select>
 <div class="modelPath"><input id="modelDir" aria-label="${tr("Папка", "Folder")}" value="${esc(s.dir)}"><button id="pickDir">${tr("Папка", "Folder")}</button></div>
 <button id="startDownload"></button>
 </fieldset>
 <progress id="modelProgress" max="100"></progress>
 <div id="modelMessage" role="status"></div><button id="modelPause">${tr("Пауза", "Pause")}</button>
 <div id="modelError" role="alert"></div>`;
  $("#quant").value = s.pending || "Q3_K_S";
  $("#modelClose").onclick = () => modelBox.close();
  async function act(data) {
    $("#modelError").textContent = "";
    try {
      const result = await api("model", data);
      if (data.action === "use") modelBox.close();
      await refreshModel();
      return result.path;
    } catch (e) {
      $("#modelError").textContent =
        locale === "ru"
          ? {
              "Expected .gguf": "Выберите файл .gguf",
              "Incomplete GGUF": "Файл скачан не полностью",
              "Expected Drama 3 GGUF for audio.cpp":
                "Нужен GGUF Drama 3 для audio.cpp",
              Busy: "Дождитесь завершения операции",
              "Choose a model": "Укажите путь к файлу",
              "Choose folder": "Укажите полный путь к папке",
              "Port 8893 is in use":
                "Порт 8893 занят. Остановите другой сервер audio.cpp.",
            }[e.message] || e.message
          : e.message;
    }
  }
  for (const folder of [true, false]) {
    const field = $(folder ? "#modelDir" : "#modelFile");
    $(folder ? "#pickDir" : "#pickFile").onclick = async () => {
      const p = await act({ action: "browse", folder });
      if (p) {
        field.value = p;
        field.dispatchEvent(new Event("input"));
      }
    };
  }
  $("#useFile").onclick = () =>
    act({
      action: "use",
      path: $("#modelFile").value.trim().replace(/^"|"$/g, ""),
    });
  $("#startDownload").onclick = () =>
    act({
      action: "download",
      id: $("#quant").value,
      path: $("#modelDir").value.trim(),
    });
  $("#modelPause").onclick = () => act({ action: "pause" });
  $("#quant").onchange = $("#modelDir").oninput = () => updateModel(modelInfo);
  icons();
  modelBox.showModal();
  updateModel(s);
}
badge.onclick = openModels;
pollModel();
