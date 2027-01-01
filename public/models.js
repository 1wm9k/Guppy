const badge = $("#modelState");
let modelTaskFilter = "", modelTab = "installed",
  modelRevision = 0,
  lastPaint = "",
  resourceTimer;

const activeItem = () =>
  modelInfo?.items?.find((i) => i.id === modelInfo.active);
const modelStatusId=s=>s.target||(s.phase==="error"?(s.failedModel||(!s.pending?s.active:null)):s.active);
const getPhases = () => ({
  select: tr("Выбрать модель", "Choose model"),
  idle: tr("Выгружена", "Unloaded"),
  loading: tr("Загрузка…", "Loading…"),
  download: tr("Скачивание", "Downloading"),
  verify: tr("Проверка SHA-256", "Checking SHA-256"),
  paused: tr("Пауза", "Paused"),
  error: tr("Ошибка", "Error"),
  ready: tr("В памяти", "Loaded"),
  external: tr("Нет связи", "Offline"),
});
let phases = getPhases();
const modelTitle = (i) =>
  [modelInfo.families[i.family], i.variant?.replace("-", " ")]
    .filter(Boolean)
    .join(" ");
const modelName = (i) => modelTitle(i) + (i.quant ? " · " + i.quant : "");
// Keep ordinary rows compact. Identical model/quant/filename copies get the
// shortest distinct folder suffix, so native and legacy copies are selectable.
function modelLocation(i,items=modelInfo.items) {
  const peers=items.filter(v=>v!==i&&modelName(v)===modelName(i)&&v.name===i.name);
  if(!peers.length||!i.file)return i.name;
  const directories=file=>String(file||"").split(/[\\/]+/).filter(Boolean).slice(0,-1);
  const own=directories(i.file),others=peers.map(v=>directories(v.file));
  for(let n=1;n<=own.length;n++) {
    const suffix=own.slice(-n).join("/");
    if(others.every(parts=>parts.slice(-n).join("/")!==suffix))return i.name+" · "+suffix;
  }
  return i.name+" · "+(own.join("/")||i.file);
}
const integrityText=i=>({
  verified:tr("SHA-256 совпадает","SHA-256 verified"),unchecked:tr("SHA-256 ещё не проверена","SHA-256 not checked yet"),
  unknown:tr("Свои веса · контрольная сумма неизвестна","Custom weights · checksum unknown"),
  invalid:tr("Проверка весов не пройдена","Weight verification failed"),
})[i?.integrity]||"";
const integrityBadge=i=>i.integrity==="invalid"?`<small class="dependencyHint">${esc(integrityText(i))}</small>`:i.discovered&&i.integrity!=="verified"?`<small class="dependencyHint">${i.catalogId?tr("Найдена · SHA-256 ещё не проверена","Found · SHA-256 pending"):tr("Найдена · контрольная сумма неизвестна","Found · checksum unknown")}</small>`:"";
const verificationPct=v=>Math.min(100,Math.floor(v.bytes*100/(v.total||1)));
const verificationLabel=pct=>tr("Проверка SHA-256", "Checking SHA-256")+" · "+pct+"%";
function verificationMarkup(v) {
  const pct=verificationPct(v);
  return `<div class="verifyProgress row"><small class="verifyPercent">${verificationLabel(pct)}</small><progress max="100" value="${pct}" aria-label="SHA-256"></progress><button class="outline" onclick="cancelVerification()">${tr("Отменить", "Cancel")}</button></div>`;
}
function syncVerification(s) {
  const v=s.pending?null:s.verification,key=v?JSON.stringify([v.token??null,v.id,v.kind,locale]):"";
  for(const slot of $$("[data-verification-slot]")) {
    if(!v){if(slot.childElementCount)slot.replaceChildren();delete slot.dataset.verifyKey;continue;}
    if(slot.dataset.verifyKey!==key||!slot.firstElementChild){slot.innerHTML=verificationMarkup(v);slot.dataset.verifyKey=key;}
    else{
      // Do not replace the Cancel button on each status poll. Keyboard
      // focus and pointer activation survive changing progress values.
      const pct=verificationPct(v);slot.querySelector(".verifyPercent").textContent=verificationLabel(pct);
      slot.querySelector("progress").value=pct;
    }
  }
  const detail=$("#integrityDetail");
  if(detail)detail.textContent=integrityText(s.items.find(i=>i.id===detail.dataset.id));
}
async function cancelVerification() {
  try{await api("model",{action:"cancel-verify"});await refreshModel();}catch(e){notify(modelError(e.message));}
}
const needsEspeak=i=>itemProfile(i)?.dependency==="espeak";
const espeakLanguageFor=i=>needsEspeak(i)?(itemProfile(i).dependencyGroup||itemProfile(i).languages[0]):null;
const espeakAt=(language,s)=>!language||s?.external||language===(s?.espeakLanguage||"ru")
  ?s?.espeak:s?.espeakByLanguage?.[language]||s?.espeak;
const espeakFor=(i,s=modelInfo)=>espeakAt(espeakLanguageFor(i),s);
let espeakSettingsLanguage;
const settingsEspeak=s=>espeakAt(espeakSettingsLanguage,s);
const settingsEspeakLanguage=()=>espeakSettingsLanguage||modelInfo?.espeakLanguage||"ru";
const espeakLanguageLabel=()=>settingsEspeakLanguage()==="kokoro"?tr("Языки Kokoro","Kokoro languages"):settingsEspeakLanguage()==="en"?tr("Английский","English"):tr("Русский","Russian");
function espeakLabel(info) {
  return ({missing:tr("Не найден","Missing"),detected:tr("Обнаружен · не проверен","Detected · not verified"),
    ready:tr("Проверен синтезом","Verified by synthesis"),error:tr("Ошибка зависимости","Dependency error"),
    external:tr("На внешнем сервере","On external server")})[info?.status]||tr("Не проверен","Not checked");
}
function espeakErrorText(message) {
  const text=String(message||"");
  if(locale!=="ru"||!text.startsWith("eSpeak-ng: "))return text;
  const detail=text.slice("eSpeak-ng: ".length);
  const rules=[
    ["Install eSpeak-ng or configure library and data paths","Установите eSpeak-ng отдельно или укажите библиотеку и папку данных"],
    ["Specify both library and data paths","Укажите оба пути — библиотеку и данные"],
    ["Dependency changed; configure and reload","Файлы зависимости изменились. Проверьте пути и загрузите модель снова"],
    ["Unsupported eSpeak-ng platform","Неподдерживаемая платформа eSpeak-ng"],
    ["Unsupported eSpeak-ng library architecture: ","Не подходит архитектура библиотеки: "],
    ["Expected an eSpeak-ng shared library: ","Нужна библиотека eSpeak-ng: "],
    ["Missing library: ","Не найдена библиотека: "],
    ["Invalid library: ","Некорректная библиотека: "],
    ["Missing data directory: ","Не найдена папка данных: "],
    ["Choose the espeak-ng-data directory: ","Выберите именно папку espeak-ng-data: "],
    ["Missing or unsafe data file: ","Отсутствует или небезопасен файл данных: "],
    ["Library changed","Библиотека изменилась"],
  ];
  for(const [from,to] of rules)if(detail===from||from.endsWith(" ")&&detail.startsWith(from))return "eSpeak-ng: "+to+detail.slice(from.length);
  return "eSpeak-ng: "+tr("Не удалось запустить фонемизатор.","Phonemizer failed.")+" "+detail;
}
function missingEspeak(i,s=modelInfo) {
  return needsEspeak(i)&&["missing","error"].includes(espeakFor(i,s)?.status);
}
function dependencyBadge(i,s=modelInfo) {
  return missingEspeak(i,s)?`<small class="dependencyHint">eSpeak-ng · ${esc(espeakLabel(espeakFor(i,s)))}</small>`:"";
}
function dependencyNotice(i) {
  if(!needsEspeak(i))return "";
  const s=espeakFor(i);
  const hardware=itemProfile(i).backend==="cpu"?tr(" Только CPU."," CPU only."):"";
  return `<div class="dependencyNotice"><small>eSpeak-ng · ${esc(espeakLabel(s))}. ${tr("Для этой модели нужен отдельно установленный фонемизатор.","This model requires a separately installed phonemizer.")}${hardware}</small>
    ${!modelInfo?.external&&s?.status!=="ready"?`<button class="outline" onclick="openEspeakSettings('${espeakLanguageFor(i)}')">${tr("Настроить eSpeak-ng","Configure eSpeak-ng")}</button>`:""}</div>`;
}
function openEspeakSettings(language) {
  return leaveVoiceDraft(()=>{
    espeakSettingsLanguage=language;
    if(dlg.open)dlg.close();settingsSection="prefEngine";show("settings");
    const details=$("#espeakPaths");if(details)details.open=true;
    $("#espeakCard")?.scrollIntoView({block:"nearest"});
  });
}
function updateEspeakCard(info) {
  const status=$("#espeakState"),error=$("#espeakReason");if(!status||!info)return;
  status.textContent=espeakLabel(info);
  if($("#espeakLanguage"))$("#espeakLanguage").textContent=espeakLanguageLabel();
  const card=$("#espeakCard"),library=$("#espeakLibrary"),data=$("#espeakData");
  if(card&&library&&data&&info.status&&!card.dataset.pathsInitialized){
    library.value=info.library||"";data.value=info.data||"";card.dataset.pathsInitialized="1";
  }
  if(error){error.textContent=info.error?espeakErrorText(info.error):"";error.hidden=!info.error;}
}
function espeakSettings() {
  const root=$("#prefEngine");if(!root)return;
  const info=settingsEspeak(modelInfo)||{},el=document.createElement("section");el.id="espeakCard";
  root.append(el);
  if(modelInfo?.external||info.status==="external") {
    el.innerHTML=`<h3>eSpeak-ng</h3><small>${tr("Фонемизатор настраивается на внешнем сервере.","Configure the phonemizer on the external server.")}</small>`;return;
  }
  el.innerHTML=`<h3>eSpeak-ng · <span id="espeakLanguage">${espeakLanguageLabel()}</span> <small id="espeakState"></small></h3>
    <small>${tr("Дополнительный фонемизатор. Нужен только совместимым моделям, например sanoTTS, Chotu-TTS и Kale-TTS.","Optional phonemizer. Required only for compatible models such as sanoTTS, Chotu-TTS and Kale-TTS.")} <a href="https://github.com/espeak-ng/espeak-ng/releases/tag/1.52.0" target="_blank" rel="noopener noreferrer">${tr("Официальная установка 1.52.0","Official 1.52.0 installation")} ↗</a></small>
    <small id="espeakReason" hidden></small>
    <details id="espeakPaths"><summary>${tr("Пути к библиотеке и данным","Library and data paths")}</summary>
      <small>${tr("Установите eSpeak-ng отдельно из официального источника. Linux: espeak-ng и libespeak-ng1. Не выбирайте незнакомые DLL.","Install eSpeak-ng separately from an official source. Linux: espeak-ng and libespeak-ng1. Do not select unfamiliar DLLs.")}</small>
      <label>${tr("Библиотека (.dll / .so)","Shared library (.dll / .so)")}<input id="espeakLibrary" type="text" placeholder="libespeak-ng.so.1" value="${esc(info.library||"")}"></label>
      <label>${tr("Папка espeak-ng-data","espeak-ng-data folder")}<input id="espeakData" type="text" value="${esc(info.data||"")}"></label>
      <div class="row"><button id="espeakDetect" class="outline">${tr("Найти","Detect")}</button><button id="espeakAuto" class="outline">${tr("Автоопределение","Use automatic")}</button><button id="espeakSave" class="primary">${tr("Сохранить пути","Save paths")}</button></div>
      <output id="espeakResult"></output>
    </details>`;
  updateEspeakCard(info);
  const fields={library:$("#espeakLibrary"),data:$("#espeakData")},output=$("#espeakResult");
  for(const field of Object.values(fields))field.oninput=()=>{el.dataset.pathsInitialized="1";};
  const clean=value=>value.trim().replace(/^"|"$/g,"");
  const fill=s=>{fields.library.value=s?.library||"";fields.data.value=s?.data||"";};
  const report=(message,error=false)=>{output.dataset.kind=error?"error":"notice";output.textContent=message;};
  async function run(action,extra={}) {
    const buttons=[...el.querySelectorAll("button")];buttons.forEach(b=>b.disabled=true);
    try {
      const language=espeakSettingsLanguage;
      const result=await api("model",{action,...extra,...(language&&language!==(modelInfo?.espeakLanguage||"ru")?{language}:{})});
      if(!el.isConnected)return;
      if(action==="espeak-detect") {
        if(result.espeak?.library&&result.espeak?.data){fill(result.espeak);report(tr("Пути найдены. Сохраните, чтобы использовать.","Paths found. Save to use them."));}
        else report(espeakErrorText(result.espeak?.error)||espeakLabel(result.espeak));
      } else {
        fill(result.espeak);updateEspeakCard(result.espeak);await refreshModel();
        report(result.espeak?.status==="missing"
          ? tr("Автоопределение сохранено. eSpeak-ng не найден.","Automatic detection saved. eSpeak-ng was not found.")
          : tr("Пути сохранены. Загрузите модель для проверки.","Paths saved. Load a model to verify."));
      }
    } catch(e){report(modelError(e.message),true);}
    finally{buttons.forEach(b=>b.disabled=false);}
  }
  $("#espeakDetect").onclick=()=>run("espeak-detect");
  $("#espeakSave").onclick=()=>run("espeak-settings",{library:clean(fields.library.value),data:clean(fields.data.value)});
  $("#espeakAuto").onclick=()=>run("espeak-settings",{library:"",data:""});
}
const recoveryHint=()=>tr("Есть незавершённое удаление. Откройте Настройки → Данные для восстановления.","A deletion needs recovery. Open Settings → Data for details.");
function openRecoverySettings(){return leaveVoiceDraft(()=>{if(dlg.open)dlg.close();settingsSection="prefData";show("settings");});}
function recoveryNotice(s) {
  if(!s?.recoveryPending&&!s?.recovery?.length)return "";
  return `<div class="mmNotice recoveryNotice"><small>${esc(s.recovery?.length?recoveryHint():tr("Удаление ещё не завершено.","Deletion is still in progress."))}</small><button class="outline" onclick="openRecoverySettings()">${tr("Подробнее","Details")}</button></div>`;
}
function modelError(message) {
  if(locale!=="ru")return message;
  const text=String(message||"");
  if(text.startsWith("eSpeak-ng: "))return espeakErrorText(text);
  const exact={
    Busy:"Дождитесь завершения операции",
    "Choose a model":"Укажите файл модели",
    "Choose folder":"Укажите полный путь к папке",
    "Expected .gguf":"Выберите файл .gguf",
    "Incomplete GGUF":"Файл скачан не полностью",
    "Expected supported audio.cpp GGUF":"Нужен поддерживаемый GGUF для audio.cpp",
    "Resume or cancel the pending download":"Возобновите или отмените текущее скачивание",
    "Protected file":"Файл изменился или не подтверждён",
    "Voice changed":"Данные голоса изменились. Обновите страницу.",
    "Model changed":"Файл модели изменился",
    "Invalid settings":"Проверьте путь к папке и параметры",
    "Could not save model settings; retry":"Не удалось сохранить настройки модели. Повторите попытку.",
    "Invalid model scan request":"Неверный запрос поиска",
    "Model discovery changed; refresh and rescan":"Папка или список изменились. Обновите и повторите поиск.",
    "Choose a real model folder without links":"Выберите настоящую папку без ссылок.",
    "Model folder unavailable":"Папка недоступна.",
    "Model discovery limit reached; choose a smaller folder":"Слишком большая папка. Выберите более узкую.",
    "Could not scan model folder":"Не удалось просканировать папку.",
    "Could not save discovered models; rescan":"Не удалось сохранить найденные модели. Повторите поиск.",
    "Verification cancelled":"Проверка отменена",
    "Catalog model identity changed":"Файл не соответствует модели из каталога",
    "Catalog manifest unavailable":"Контрольная сумма из каталога недоступна",
    "Invalid pending package directory":"Папка незавершённой загрузки изменилась",
    "Native models root mismatch":"Папка моделей audio.cpp не совпадает с папкой пакета",
    "Native loaded model mismatch":"audio.cpp загрузил не тот файл или вариант модели",
    "Native package path mismatch":"Путь пакета не совпадает с установленной моделью",
    "Invalid native manager response":"Некорректный ответ менеджера audio.cpp",
    "Insufficient disk space":"Недостаточно места",
    "Expected package directory":"Укажите папку пакета",
    "Native package manifest changed":"Состав проверенного пакета изменился",
    "Invalid package checksum or size":"Некорректная сумма или размер файла пакета",
    "Unsupported PocketTTS artifact":"Поддерживается только проверенный английский PocketTTS Q8_0",
    "Unsupported PocketTTS Small artifact":"Поддерживается только проверенный PocketTTS Small English 18M ReFL F32",
    "Unsupported Kale-TTS 1 artifact":"Поддерживается только проверенный Kale-TTS 1 Nano F32",
    "Unsupported Kokoro artifact":"Поддерживается только проверенный Kokoro 82M Q8_0",
    "Unsupported KittenTTS artifact":"Поддерживается только проверенный KittenTTS Mini 0.8",
    "Unsupported Voice Isolator v1 artifact":"Поддерживается только проверенный Voice Isolator v1 Realtime F32",
    "Unsupported Voice Isolator v1 variant":"Поддерживается только вариант Voice Isolator v1 Realtime",
    "Unsupported Nemotron 3 Diarization artifact":"Поддерживается только проверенный Nemotron 3 Diarization Q8_0",
    "Unsupported WeSpeaker artifact":"Поддерживается только проверенный WeSpeaker ResNet34-LM F32",
    "Unsupported MeanVC2 artifact":"Поддерживается только проверенный MeanVC2 Q4_K",
    "Unsupported MeanVC2 variant":"Поддерживается только вариант MeanVC2 120ms-40ms",
    "Unsupported Gradium Phonon artifact":"Поддерживается только проверенный английский Gradium Phonon 31M Q8_0",
    "Unsupported sanoTTS artifact":"Поддерживается только проверенный русский sanoTTS RU F32",
    "Unsupported sanoTTS config":"Конфигурация русского sanoTTS не соответствует проверенному комплекту",
  };
  if(Object.hasOwn(exact,text))return exact[text];
  const prefixes=[
    ["Unsafe or missing native package directory: ","Небезопасная или отсутствующая папка пакета: "],
    ["Unsafe native package directory: ","Небезопасная папка пакета: "],
    ["Unsafe package directory: ","Небезопасная папка пакета: "],
    ["Unsafe model partial file: ","Небезопасный временный файл: "],
    ["Unsafe package path: ","Небезопасный путь пакета: "],
    ["Expected regular file: ","Нужен обычный файл: "],
    ["package is not installed: ","Пакет не установлен: "],
    ["unknown package id: ","Неизвестный пакет: "],
    ["Model partial file changed: ","Временный файл изменился: "],
    ["Missing or incomplete package file: ","Файл пакета отсутствует или не скачан: "],
    ["SHA-256 mismatch: ","Контрольная сумма SHA-256 не совпадает: "],
    ["Package file changed: ","Файл пакета изменился: "],
    ["Unexpected or changed package file: ","Файл пакета изменился: "],
    ["Incomplete package file: ","Неполный файл пакета: "],
    ["Model folder does not support safe publication: ","Файловая система не поддерживает безопасное завершение загрузки: "],
  ];
  for(const [from,to] of prefixes)if(text.startsWith(from))return to+text.slice(from.length).replace(" (partial retained; move it before retrying)"," (переместите временный файл перед повтором)");
  return text;
}
const modelSize=i=>{
  const c=modelInfo?.catalog?.find(c=>c.id===i.catalogId);
  return c?packageSize(c):i.size;
};
const weight = (n) =>
  n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 1e6 ? Math.round(n / 1e6) + " MB" :
  n >= 1000 ? Math.round(n / 1000) + " KB" : n + " B";
// Own the unresolved model command before its POST reaches the server.
// A picker, a direct Load button, or an earlier view can otherwise race while
// the last accepted status still says idle. All such routes share this lock.
let modelCommandIntent=null;
const modelCommandPending=()=>!!modelCommandIntent;
const modelCommandMatches=(action,id)=>modelCommandIntent?.action===action&&modelCommandIntent.id===id;
const modelCommandHint=()=>tr("Дождитесь подтверждения операции с моделью.","Wait for the model operation to be confirmed.");
const modelCommandActions=new Set(["load","unload","use","download","cancel","delete","forget","verify","tune","espeak-settings","scan"]);
const modelCommandExempt=new Set(["browse","folder","espeak-detect","pause","cancel-verify"]);
function syncModelCommandControls(){
  if(!modelInfo)return;
  asrSyncModel();toolsSyncModel();isolationSyncModel();diarSyncModel();similaritySyncModel();conversionSyncModel();separationSyncModel();restorationSyncModel();alignmentSyncModel();
  syncModelSettingsLinks();syncStartupPreference();drawModelPicker();goState();
  if(page==="models"&&$("#modelList")){lastPaint="";drawModels();}
}
function beginModelCommand(body,preferenceOwner=null){
  const action=body.action;
  if(modelCommandExempt.has(action))return null;
  if(modelCommandIntent)throw Error(modelCommandHint());
  // The existing shared preference form remains the single owner of
  // startup/settings writes; do not let an engine change race its receipt.
  if(!modelCommandActions.has(action))return null;
  // Save & scan is one preference intent with a separately guarded scan
  // command. Only its exact accepted folder may acquire the command owner
  // while that preference is still pending; direct rescans use the usual lock.
  const ownedScan=action==="scan"&&preferenceOwner&&startupPreferenceIntent===preferenceOwner&&preferenceOwner.scanDir===body.expectedDir;
  if(startupPreferenceIntent&&!ownedScan)throw Error(pendingPreferenceText());
  const intent={action,id:body.id};modelCommandIntent=intent;
  try{syncModelCommandControls();}catch(e){if(modelCommandIntent===intent)modelCommandIntent=null;throw e;}
  return intent;
}
function settleModelCommand(intent){
  if(!intent||modelCommandIntent!==intent||intent.afterRevision!==undefined)return;
  intent.afterRevision=modelRevision+1;
  // Normal callers refresh after their receipt. If a failed/removed caller
  // does not, request one fresh status without replaying the command.
  setTimeout(()=>{if(modelCommandIntent===intent&&modelRevision<intent.afterRevision)refreshModel().catch(()=>{});},0);
}
function acceptModelCommandStatus(revision){
  if(modelCommandIntent?.afterRevision!==undefined&&revision>=modelCommandIntent.afterRevision){modelCommandIntent=null;return true;}
  return false;
}
const locked = () =>
  modelCommandPending() || generationRecoveryBlocked() ||
  busy ||
  modelInfo?.busy ||
  modelInfo?.changing ||
  ["loading", "verify", "download"].includes(modelInfo?.phase);
function modelButton(id, ico, label, action, primary = false) {
  return `<button id="${id}" class="${primary ? "primary" : ""}" onclick="${action}" title="${esc(label)}">${icon(ico)}<span>${esc(label)}</span></button>`;
}
function updateModel(s) {
  phases = getPhases();
  const previous = modelInfo;
  modelInfo = s;
  const recoveryChanged=s!==previous&&acceptGenerationRecovery(s);
  acceptJobsSummary(s.jobSummary);
  $("#total").textContent = voices.length + stockVoices().length;
  const item = activeItem(),
    changing = previous?.active !== s.active || previous?.family !== s.family;
  const downloading = s.phase === "download",pendingWeight=s.pending&&s.catalog.find(i=>i.id===s.pending),
    pct = pendingWeight?Math.min(100,Math.floor((s.bytes||0)*100/packageSize(pendingWeight))):0;
  const failed=s.phase==="error"&&s.items.find(i=>i.id===s.failedModel);
  const name = failed ? modelName(failed) : item ? modelName(item) : s.external ? "Drama 3" : phases.select;
  const label = downloading
    ? pct + "%"
    : ["loading", "verify", "paused", "error"].includes(s.phase)
      ? phases[s.phase]
      : name;
  badge.hidden = false;
  badge.title = name + " · " + phases[s.phase] + (failed?.file ? " · "+failed.file : "");
  badge.dataset.phase = s.phase;
  if (badge.dataset.label !== label) {
    badge.dataset.label = label;
    badge.innerHTML = `<i class="led"></i><span>${esc(label)}</span>${label === name && item?.variant ? '<b class="compactModel">' + esc(item.variant.replace("-", " · ")) + "</b>" : ""}${icon("chevron-down")}`;
    icons();
  }
  if (
    page === "library" &&
    previous?.items?.length !== s.items?.length &&
    $("#query")
  )
    collection($("#query").value);
  if (changing) {
    if (!isNonTtsStudio()) useProfile();
    document.body.classList.toggle("noCues", !usesCues());
    if (page === "design" && creation === "clone" && $(".cloneForm")) {
      const player = $("#cloneAudio");
      if (player?.src) {
        player.pause();
        URL.revokeObjectURL(player.src);
        player.removeAttribute("src");
        player.hidden = true;
      }
      $(".modelField").outerHTML = modelField("clone");
      syncVoiceForm($(".cloneForm"));
      icons();
    } else if (
      !isNonTtsStudio() && ["speech", "settings", "design"].includes(page) &&
      project?.lines &&
      $("#workspace").childElementCount
    )
      show(page);
  }
  if (
    !changing &&
    $(".modelField") &&
    (previous?.phase !== s.phase || previous?.items?.length !== s.items?.length)
  ) {
    $(".modelField").outerHTML = modelField(
      page === "speech" ? studioModelKind() : creation,
    );
    icons();
  }
  asrSyncModel(); toolsSyncModel(); isolationSyncModel(); diarSyncModel(); similaritySyncModel(); conversionSyncModel(); separationSyncModel(); restorationSyncModel(); alignmentSyncModel();
  if(changing)for(const form of $$("dialog[open] form[data-voice-draft=import]"))if(form.dataset.submitting!=="1")syncVoiceForm(form);
  for(const form of $$("form:has(.quickTranscript)"))form.quickTranscriptRefresh?.();
  if(recoveryChanged||previous?.task!==s.task||previous?.busy!==s.busy||page==="design"&&(previous?.phase!==s.phase||previous?.ready!==s.ready||previous?.active!==s.active||previous?.target!==s.target||previous?.pending!==s.pending||previous?.changing!==s.changing||previous?.verification!==s.verification||previous?.designPreviewReceipt!==s.designPreviewReceipt||previous?.items?.find(i=>i.id===s.active)?.integrity!==s.items?.find(i=>i.id===s.active)?.integrity))goState();
  updateEspeakCard(settingsEspeak(s));
  syncModelSettingsLinks();
  drawModelPicker();
  if (page === "models" && $("#modelList")) {
    const key = JSON.stringify([
      s.active,
      s.target,
      s.failedModel,
      s.espeak,s.espeakByLanguage,s.recovery,s.recoveryPending,
      s.phase,
      s.items,
      s.dir,
      s.error,
      s.changing,
      s.busy,
      s.pending,
      modelCommandPending(),
      modelTab,
      modelTaskFilter,
      locale,
    ]);
    if (key !== lastPaint) {
      lastPaint = key;
      drawModels();
    }
    if ($("#downloadMeter")) $("#downloadMeter").value = pct;
    if ($("#downloadRate"))
      $("#downloadRate").textContent =
        pct + "%" + (s.phase==="download"?" · "+((s.rate||0)/1e6).toFixed(1)+" MB/s":"");
  }
  syncVerification(s);
  syncDeletionRecovery(s);
  if(s.recovery?.length&&JSON.stringify(previous?.recovery)!==JSON.stringify(s.recovery)&&!(page==="settings"&&settingsSection==="prefData"))notify(recoveryHint());
  if (previous?.phase !== "error" && s.phase === "error" && page !== "models"&&!generationRecoveryBlocked())
    notify(modelError(s.error));
}
let latestModelRefresh=null;
function refreshModel() {
  const rev=++modelRevision;
  const result=api("status").then(s=>{
    if(rev!==modelRevision)return false;
    const commandAccepted=acceptModelCommandStatus(rev);
    updateModel(s);
    acceptStartupPreferenceStatus(s,rev);
    if(commandAccepted)syncModelCommandControls();
    return true;
  });
  let supersede;
  const superseded=new Promise(resolve=>{supersede=()=>resolve(false);});
  latestModelRefresh?.supersede();
  latestModelRefresh={result,superseded,supersede};
  return result;
}
// A discarded response is not a fresh status. For a model hand-off, follow
// superseding requests until one is accepted, without changing ordinary polls
// or imposing a time limit on the native model's actual loading phase.
async function refreshModelForHandoff(stillOwned){
  const expires=Date.now()+15000;
  const timeoutMessage=()=>tr("Не удалось подтвердить состояние модели","Could not confirm model status");
  if(!stillOwned())return false;
  refreshModel();
  let pending=latestModelRefresh;
  while(stillOwned()){
    const remaining=expires-Date.now();
    if(remaining<=0)throw Error(timeoutMessage());
    let timerId,accepted;
    try{
      accepted=await Promise.race([pending.result,pending.superseded,new Promise((_,reject)=>{
        timerId=setTimeout(()=>reject(Error(timeoutMessage())),remaining);
      })]);
    }catch(error){
      if(!stillOwned())return false;
      if(pending===latestModelRefresh)throw error;
    }finally{clearTimeout(timerId);}
    if(!stillOwned())return false;
    if(accepted&&pending===latestModelRefresh)return true;
    pending=latestModelRefresh;
  }
  return false;
}
async function pollModel() {
  try {
    await refreshModel();
  } catch (e) {
    badge.hidden = false;
    badge.textContent = phases.external;
    delete badge.dataset.label;
    acceptJobsSummary(null);
    markGenerationRecoveryUncertain(true);console.error(e);
  }
  setTimeout(pollModel, locked() ? 1250 : 5500);
}
async function waitForModel(key) {
  await refreshModel();
  if (key && modelInfo.active !== key && modelInfo.target !== key)
    throw Error(
      tr("Сменилась модель. Повторите запрос", "Model changed. Retry this job"),
    );
  if (modelInfo.phase === "idle" && modelInfo.active) {
    await api("model", { action: "load", id: modelInfo.active });
    await refreshModel();
  }
  while (modelInfo.phase === "loading" || modelInfo.benchmarking) {
    await new Promise((r) => setTimeout(r, 1200));
    await refreshModel();
  }
  if (!modelInfo.ready) {
    // Voice preview failures stay in the user's form; don't navigate away
    // automatically or ask to discard merely because a model isn't ready.
    if(!inlineVoiceDraft())openModels();
    throw Error(modelError(modelInfo.error) || phases[modelInfo.phase]);
  }
}
function openModels(tab, task) {
  return leaveVoiceDraft(()=>{
    if (task !== undefined) { modelTaskFilter = task; filters.query = ""; filters.lang = ""; filters.feature = ""; filters.size = ""; }
    modelTab = tab || (modelInfo?.items.length ? "installed" : "catalog");
    show("models");
  });
}
// Explicit folder selection / settings Save & scan / Rescan in either tab.
let modelScanBusy=false,modelScanResult;
const scanReason=code=>({
  found:tr("Добавлена","Added"),alternate:tr("Добавлена · отдельная копия","Added · separate copy"),
  duplicate:tr("Уже зарегистрирована","Already registered"),companion:tr("Компонент пакета","Package companion"),
  unsupported:tr("Не поддерживается","Unsupported"),invalid:tr("Повреждён или неполный GGUF","Invalid or truncated GGUF"),
  incomplete:tr("Неполный комплект","Incomplete package"),ambiguous:tr("Неоднозначная модель","Ambiguous model"),
  unsafe:tr("Ссылка или путь вне папки","Link or path outside folder"),unreadable:tr("Нет доступа","Cannot read"),
  missing:tr("Файл отсутствует","File missing"),changed:tr("Файл изменился","File changed"),
  depth:tr("Слишком глубокая папка","Folder depth limit"),metadata_limit:tr("Большие метаданные · ручной импорт","Large metadata · manual import"),
  tensor_type:tr("Неизвестный тип тензора · ручной импорт","Unknown tensor type · manual import"),
  scan_limit:tr("Достигнут лимит поиска","Scan limit reached")
})[code]||tr("Пропущена","Skipped");
function drawModelScan(){
  const area=$("#modelScan");if(!area)return;
  area.hidden=!!modelInfo?.external;
  const report=modelScanResult?.report,error=modelScanResult?.error;
  const showsFor=value=>String(value||"").replace(/[\\/]+$/,"");
  const current=showsFor(modelScanResult?.dir)===showsFor(modelInfo?.dir);
  const blocked=!modelInfo||locked()||!!startupPreferenceIntent||modelScanBusy||!!modelInfo?.pending;
  const key=JSON.stringify([modelInfo?.dir,blocked,modelScanBusy,modelScanResult,locale]);
  if(area.dataset.key===key)return;area.dataset.key=key;
  const expanded=area.querySelector("details")?.open;
  area.innerHTML=`<div class="modelScanBar"><small title="${esc(modelInfo?.dir||"")}">${tr("Папка моделей","Model folder")}: ${esc(modelInfo?.dir||"")}</small><div class="modelScanActions"><button type="button" class="outline" id="mmChooseFolder" ${blocked?"disabled":""}>${icon("folder-open")}${tr("Выбрать папку","Choose folder")}</button><button type="button" class="outline" id="mmScan" ${blocked?"disabled":""}>${icon("refresh-cw")}${modelScanBusy?tr("Поиск…","Scanning…"):current&&report?tr("Повторить поиск","Rescan"):tr("Найти модели","Scan models")}</button></div></div>
  ${current&&error?`<p class="mmError" role="status">${esc(modelError(error))}</p>`:""}
  ${current&&report?`<details id="modelScanReport" ${expanded?"open":""}><summary>${tr("Добавлено: ","Added: ")}${report.added} · ${tr("Пропущено: ","Skipped: ")}${report.skipped}</summary><small>${tr("Проверены только структура GGUF и расположение. Веса не загружались; SHA-256 каталожных моделей проверяется отдельно.","Only GGUF structure and location were checked. No weights loaded; catalog SHA-256 verification is separate.")}</small>${report.limited?`<small class="mmError">${tr("Достигнут лимит поиска: выберите более узкую папку.","Scan limit reached: choose a smaller folder.")}</small>`:""}<div class="modelScanRows">${report.rows.map(r=>`<div><span>${esc(r.path)}</span><small>${esc(scanReason(r.reason))}${r.verification==="pending"?" · "+tr("SHA-256 не проверена","SHA-256 pending"):""}</small></div>`).join("")}</div></details>`:""}`;
  $("#mmChooseFolder").onclick=()=>{if(!blocked)modelSettings(true);};
  $("#mmScan").onclick=()=>{if(!blocked)void scanModelsNow(modelInfo.dir);};icons();
}
async function scanModelsNow(dir,preference=null){
  const owned=preference&&startupPreferenceIntent===preference&&preference.scanDir===dir;
  if(modelScanBusy||!dir||modelCommandPending()||!owned&&(locked()||startupPreferenceIntent)||modelInfo?.pending)return false;modelScanBusy=true;modelScanResult=null;drawModelScan();
  try{
    const reply=await api("model",{action:"scan",expectedDir:dir},preference),report=reply.discovery;
    if(!report||typeof report.root!=="string"||!Number.isSafeInteger(report.added)||!Number.isSafeInteger(report.skipped)||!Array.isArray(report.rows)||report.rows.length>1024||report.rows.some(r=>typeof r.path!=="string"||typeof r.reason!=="string"))throw Error("Could not scan model folder");
    modelScanResult={dir:report.root,report};return true;
  }catch(e){modelScanResult={dir,error:e.message};return false;}
  finally{modelScanBusy=false;await refreshModel().catch(()=>{});drawModelScan();}
}
async function changeModel(action, extra = {}, close = true, scanAfter=false) {
  if (busy && action !== "pause")
    return notify(tr("Дождитесь очереди", "Wait for the queue"));
  const owner=currentModalOwner(), panel=$("#modelPanel"), tab=modelTab;
  const button=owner!==null?dlg.querySelector(".primary"):null;
  const errorOutput=$("#modelError");
  const preference=action==="settings"?beginModelPreference(extra):null;
  if(action==="settings"&&!preference)return;
  const notifyHere=text=>{if(!dlg.open||ownsModal(owner))notify(text);};
  if (button) button.disabled = true;
  // Import/manual recheck can take a while, but status and Cancel remain live.
  const progressPoll=["use","verify"].includes(action)?setInterval(()=>refreshModel().catch(()=>{}),350):null;
  try {
    if (["delete", "forget"].includes(action)) await storage.flush();
    const result = await api("model", { action, ...extra });
    if (result.removedModel) {
      const removed = new Set(result.removedVoices);
      voices = voices.filter((v) => !removed.has(v.id));
      for (const id of removed) delete folders.map[id];
      if (removed.size) storage.set("voiceFolders", folders);
      if(result.recovery?.length)notifyHere(tr("Модель убрана из списка. Очистка требует внимания в Настройки → Данные.","Model removed from list. Cleanup needs attention in Settings → Data."));
      else notifyHere(action === "delete"?tr("Модель удалена с диска", "Model deleted from disk"):tr("Модель убрана из списка", "Model removed from list"));
    }
    if(action==="settings"&&scanAfter){
      if(button)button.textContent=tr("Поиск моделей…","Scanning models…");
      await refreshModel().catch(()=>{});
      // expectedDir is a stale-selection guard, not a permission to scan
      // any supplied path. The server scans only its durable model root.
      const dir=typeof result.dir==="string"?result.dir:extra.dir;preference.scanDir=dir;
      await scanModelsNow(dir,preference);
      if(button?.isConnected&&ownsModal(owner))button.textContent=Object.keys(extra).length===1?tr("Использовать папку и найти модели","Use folder & scan"):tr("Сохранить и найти модели","Save & scan");
    }
    modelPreferenceSettled(preference);
    const stillHere=owner===currentModalOwner()&&panel===$("#modelPanel")&&tab===modelTab;
    if (close && ownsModal(owner)) dlg.close();
    if (stillHere && (["use", "download"].includes(action)||scanAfter)) {
      modelTab="installed";
      if(action==="settings"&&scanAfter&&Object.keys(extra).length===1){modelTaskFilter="";if($("#modelTaskFilter"))$("#modelTaskFilter").value="";saveNavigation();}
    }
    if (result.verified) notifyHere(tr("SHA-256 совпадает", "SHA-256 matches"));
    await refreshModel();
  } catch (e) {
    modelPreferenceSettled(preference);
    const msg=modelError(e.message);
    if (errorOutput?.isConnected&&(!dlg.contains(errorOutput)||ownsModal(owner))) errorOutput.textContent=msg;
    else notifyHere(msg);
    await refreshModel().catch(()=>{});
  } finally {
    clearInterval(progressPoll);
    if(preference)syncStartupPreference();
    else if (button) button.disabled = false;
  }
}
function taskModels(kind) {
  return (modelInfo?.items || []).filter(
    (i) => ["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(kind) ? taskOf(i) === kind : taskOf(i) === "tts" && (kind === "speech" || (kind === "clone" ? canClone(i) : canDesign(i))),
  );
}
function quickModels(kind = "speech") {
  if (!modelInfo || modelInfo.external) return openModels(undefined, ["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(kind) ? kind : "tts");
  const hint = tr("Поиск по установленным моделям", "Search installed models");
  modal(
    tr("Выбор модели", "Choose model"),
    `<label class="search">${icon("search")}<input type="search" id="modelSearch"
      placeholder="${hint}" aria-label="${hint}" autofocus></label>
    <div data-verification-slot></div><div id="modelPicker" data-kind="${kind}"></div><output id="modelError"></output>`,
  );
  $("#modelSearch").oninput = drawModelPicker;
  drawModelPicker();syncVerification(modelInfo);
}
function drawModelPicker() {
  const root = $("#modelPicker");
  if (!root) return;
  const s = modelInfo,
    items = taskModels(root.dataset.kind);
  const selected = s.target || s.active;
  const statusId=modelStatusId(s);
  const blocked = locked() || !!s.pending || !!startupPreferenceIntent;
  const query = normal($("#modelSearch").value);
  const terms = query.split(/[\s._-]+/).filter(Boolean);
  const key = JSON.stringify([
    items,
    selected,
    statusId,
    s.espeak?.status,s.espeakByLanguage?.ru?.status,s.espeakByLanguage?.en?.status,s.espeakByLanguage?.kokoro?.status,
    s.phase,
    s.ready,
    blocked,
    query,
  ]);
  if (root.dataset.key === key) return;
  root.dataset.key = key;
  const groups = new Map();
  for (const i of items) {
    const name = itemProfile(i).group || s.families[i.family];
    const text = normal([name, modelName(i), i.name, i.file].join(" "));
    if (!terms.every((term) => text.includes(term))) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(i);
  }
  const row = (i) => {
    const current = i.id === selected;
    const showStatus=i.id===statusId;
    const duplicate = items.some(
      (v) => v !== i && modelName(v) === modelName(i),
    );
    return `<button class="modelOption" value="${i.id}" title="${esc(i.file || i.name)}"
      aria-current="${current}" ${blocked ? "disabled" : ""} onclick="pickModel(this.value)">
      <span>${esc(i.variant?.replace("-", " ") || s.families[i.family])}${i.quant ? `<small>${esc(i.quant)}</small>` : ""}
        ${duplicate ? `<em>${esc(modelLocation(i,items))}</em>` : ""}${missingEspeak(i,s)?`<em>${esc("eSpeak-ng · "+espeakLabel(espeakFor(i,s)))}</em>`:""}${i.integrity==="invalid"?`<em>${esc(integrityText(i))}</em>`:""}</span>
      ${showStatus ? `<small data-phase="${s.phase}"><i class="led"></i>${phases[s.phase]}</small>` : ""}
      <small>${weight(modelSize(i))}</small>
    </button>`;
  };
  const results = [...groups]
    .map(
      ([name, list]) => {
        const redundant = list.length === 1 && !list[0].variant &&
          name === s.families[list[0].family];
        return `<section>${redundant ? "" : `<h3>${esc(name)}</h3>`}${list.map(row).join("")}</section>`;
      },
    )
    .join("");
  const empty = items.length
    ? tr("Модели не найдены", "No matching models")
    : tr(
        "Для этой задачи пока нет установленных моделей.",
        "No installed models for this task yet.",
      );
  root.innerHTML = `<div class="modelResults">${results || `<p role="status">${empty}</p>`}</div>`;
  if (blocked)
    root.insertAdjacentHTML(
      "beforeend",
      `<p>${s.pending ? tr("Проверьте загрузку в менеджере моделей.", "Check the download in Manage models.") : tr("Дождитесь завершения операции", "Wait for the current operation to finish")}</p>`,
    );
  root.insertAdjacentHTML(
    "beforeend",
    `<footer>
    ${modelButton("manage", "settings-2", tr("Управление моделями", "Manage models"), `dlg.close();openModels('${items.length ? "installed" : "catalog"}','${["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(root.dataset.kind) ? root.dataset.kind : "tts"}')`)}
    ${s.ready && items.some((i) => i.id === s.active) ? modelButton("release", "power", tr("Выгрузить", "Unload"), "pickModel()") : ""}
  </footer>`,
  );
  if ($("#release")) $("#release").disabled = blocked;
  icons();
}
async function pickModel(id) {
  if (locked() || modelInfo.pending || startupPreferenceIntent) return drawModelPicker();
  if (id && id === modelInfo.active && modelInfo.ready) return dlg.close();
  const root = $("#modelPicker");
  root.inert = true;
  try {
    await changeModel(id ? "load" : "unload", id ? { id } : {});
  } finally {
    root.inert = false;
  }
}
badge.onclick = () => quickModels(studioModelKind());
function modelsPage() {
  ws.innerHTML = `<div class="modelScroll"><section id="modelPanel"><div class="row mmHeader">
 <button id="installedTab" onclick="openModels('installed')">${tr("Установленные", "Installed")}</button>
 <button id="catalogTab" onclick="openModels('catalog')">${tr("Каталог", "Catalog")}</button><span class="grow"></span>
 ${modelButton("mmImport", "plus", tr("Добавить GGUF", "Add GGUF"), "modelPath()")}
 ${modelButton("mmSettings", "settings-2", tr("Настройки", "Settings"), "modelSettings()")}</div>
 <label class="mmTaskFilter"><span>${tr("Задача", "Task")}</span><select id="modelTaskFilter" aria-label="${tr("Задача", "Task")}"><option value="">${tr("Все задачи", "All tasks")}</option><option value="tts">${tr("Озвучка", "Text to speech")}</option><option value="asr">${tr("Расшифровка", "Transcribe")}</option><option value="vad">${tr("Детекция речи", "Speech detection")}</option><option value="s2s">${tr("Изоляция голоса", "Voice isolation")}</option><option value="diar">${tr("Разметка спикеров", "Speaker diarization")}</option><option value="spk">${tr("Сходство голосов", "Voice similarity")}</option><option value="vc">${conversionLabel()}</option><option value="sep">${separationLabel()}</option><option value="restore">${restorationLabel()}</option><option value="align">${alignmentLabel()}</option></select></label><div id="modelScan"></div><div id="resources"></div><div data-verification-slot></div><div id="modelList"></div></section></div>`;
  $("#modelTaskFilter").value = modelTaskFilter;
  $("#modelTaskFilter").onchange = e => { modelTaskFilter = e.target.value; if ((["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(modelTaskFilter) && filters.feature !== modelTaskFilter) || (modelTaskFilter === "tts" && ["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(filters.feature))) filters.feature = ""; if(["vad","s2s","diar","spk","vc","sep","restore","align"].includes(modelTaskFilter))filters.lang=""; saveNavigation(); drawModels(); };
  lastPaint = "";
  if (modelInfo) updateModel(modelInfo);
  else refreshModel();
  const target = $("#resources");
  async function measure() {
    if (!target.isConnected) return;
    try {
      if (document.hidden) {
        resourceTimer = setTimeout(measure, 5000);
        return;
      }
      const r = await api("resources"),
        g = r.gpu;
      const bar = (label, used, total) =>
        `<div>${label}<progress max="${total}" value="${used}"></progress><small>${used.toFixed(1)} / ${total.toFixed(1)} GiB</small></div>`;
      target.innerHTML =
        bar("RAM", (r.total - r.free) / 2 ** 30, r.total / 2 ** 30) +
        (g.total
          ? bar("VRAM", (g.total - g.free) / 1024, g.total / 1024)
          : "<small>VRAM —</small>");
    } catch {}
    if (target.isConnected) resourceTimer = setTimeout(measure, 3500);
  }
  clearTimeout(resourceTimer);
  measure();
}
function drawModels() {
  const s = modelInfo,
    installed = modelTab === "installed";
  $("#installedTab").setAttribute("aria-pressed", installed);
  $("#catalogTab").setAttribute("aria-pressed", !installed);
  $("#mmImport").disabled = $("#mmSettings").disabled = !canOpenModelSettings();
  drawModelScan();
  if (s.external) {
    $("#modelList").textContent = tr(
      "Управление на внешнем сервере",
      "Managed by external server",
    );
    return;
  }
  const progress = s.pending
    ? `<div class="mmNotice" title="${esc(s.pendingDirectory||s.dir)}">${esc(s.catalog.find((c) => c.id === s.pending)?.name)} · ${phases[s.phase]}
 ${["download","verify"].includes(s.phase) ? `<progress id="downloadMeter" max="100"></progress><small id="downloadRate"></small><button onclick="changeModel('pause')">${tr("Пауза", "Pause")}</button>` : !locked() ? `<button onclick="changeModel('download',{path:modelInfo.dir,id:modelInfo.pending})">${tr("Продолжить", "Resume")}</button><button onclick="changeModel('cancel')">${tr("Отменить", "Cancel")}</button>` : ""}</div>`
    : "";
  const note = s.error ? `<p class="mmError">${esc(modelError(s.error))}</p>` : "";
  $("#modelList").innerHTML =
    recoveryNotice(s)+note +
    progress +
    (installed
      ? s.items
          .filter(i => !modelTaskFilter || taskOf(i) === modelTaskFilter)
          .map((i) => {
            const active = (s.target || s.active) === i.id,
              loaded = active && s.ready,
              showStatus = modelStatusId(s)===i.id;
            return `<div class="mmItem row"><div class="grow"><strong>${esc(modelName(i))}</strong>${showStatus ? `<small class="mmStatus">${phases[s.phase]}</small>` : ""}<small title="${esc(i.file)}">${weight(modelSize(i))} · ${esc(modelLocation(i,s.items))}</small>${dependencyBadge(i,s)}${integrityBadge(i)}</div>
 <button class="outline" ${locked() ? "disabled" : ""} onclick="changeModel('${loaded ? "unload" : "load"}',{id:'${i.id}'})">${loaded ? tr("Выгрузить", "Unload") : tr("Загрузить", "Load")}</button>
 <button class="removeModel" title="${tr("Удалить модель", "Remove model")}" ${locked() || s.pending ? "disabled" : ""} onclick="confirmWeight('${i.id}')">${icon("trash-2")}</button>
 <button title="${tr("Подробнее", "Details")}" onclick="modelDetails('${i.id}')">${icon("ellipsis")}</button></div>`;
          })
          .join("") ||
        `<div class="mmEmpty">${tr("Выберите папку с моделями, добавьте GGUF вручную или откройте каталог.", "Choose a folder of models, add a GGUF manually, or browse the catalog.")}<button class="outline" onclick="openModels('catalog')">${tr("Открыть каталог", "Browse catalog")}</button></div>`
      : catalogView());
  if (!installed) setupCatalog();
  icons();
}
function modelPath(id) {
  const c = modelInfo.catalog.find((i) => i.id === id);
  modal(
    c ? modelName(c) : tr("Добавить GGUF", "Add GGUF"),
    `<small>${c ? weight(packageSize(c)) + " · " + tr("Папка загрузки", "Download directory") : tr("Поддерживаемый файл GGUF для audio.cpp", "Supported audio.cpp GGUF weights")}</small>
 <div class="modelPath"><input id="modelFile" aria-label="Path" value="${c ? esc(modelInfo.dir) : ""}" placeholder=".gguf"><button id="browseFile">${tr("Обзор", "Browse")}</button></div>
 ${c?.nativePackage ? `<small>${tr("Новый пакет: ", "New package: ")}${esc(c.nativePackage.directory)}. ${tr("Старые файлы и начатые загрузки остаются в своей папке.", "Existing files and started downloads stay in their folder.")}</small>` : ""}
 ${c ? catalogDetails(c) : ""}
 <button id="useFile" class="primary">${c ? tr("Скачать и загрузить", "Download and load") : tr("Загрузить", "Load")}</button><div data-verification-slot></div><output id="modelError"></output>`,
  );
  $("#browseFile").onclick = () => pickPath($("#modelFile"), !!c);
  $("#useFile").onclick = () =>
    changeModel(c ? "download" : "use", {
      path: $("#modelFile").value.trim().replace(/^"|"$/g, ""),
      id,
    });
}
const modelPathIntent=new WeakMap();
async function pickPath(field, folder) {
  const owner=currentModalOwner();if(!field?.isConnected||!ownsModal(owner)||field.disabled)return false;
  const intent={edited:false};modelPathIntent.set(field,intent);const edited=()=>{intent.edited=true;};field.addEventListener("input",edited);
  const stillOwned=()=>ownsModal(owner)&&field.isConnected&&dlg.contains(field)&&!field.disabled&&modelPathIntent.get(field)===intent&&!intent.edited;
  try {
    const r=await api("model", {action:"browse",folder});
    if(stillOwned()&&typeof r.path==="string"&&r.path){field.value=r.path;return true;}
  } catch(e) {if(stillOwned()&&$("#modelError"))$("#modelError").textContent=modelError(e.message);}
  finally{field.removeEventListener("input",edited);if(modelPathIntent.get(field)===intent)modelPathIntent.delete(field);}
  return false;
}
function canOpenModelSettings() {
  return !!modelInfo && !modelInfo.external && !locked();
}
function syncModelSettingsLinks() {
  for (const link of $$("#prefEngine [data-model-field]"))
    link.disabled = !canOpenModelSettings();
}
function modelSettings(folderOnly=false) {
  const s=modelInfo;if(!s||s.external)return;
  const pathField=`<div class="modelPath"><input id="mmDir" aria-label="${tr("Папка моделей","Model folder")}" value="${esc(s.dir)}"><button type="button" id="mmBrowseDir">${tr("Обзор","Browse")}</button></div>`;
  modal(folderOnly?tr("Папка моделей","Model folder"):tr("Настройки моделей","Model settings"),
    `<div class="audioOptions">
 ${folderOnly?`<small>${tr("Выберите папку с GGUF. Guppy найдёт модели во вложенных папках и добавит их без загрузки. Можно также ввести путь вручную.","Choose a folder containing GGUF files. Guppy finds models in subfolders and adds them without loading. You can also enter the path manually.")}</small>${pathField}`:`<label>${tr("Загружать последнюю модель при запуске", "Load last model on startup")}<input id="mmAuto" type="checkbox" ${s.auto ? "checked" : ""}></label>
 <label>${tr("Выгружать после простоя", "Unload when idle")}<select id="mmIdle">${[0, 5, 15, 30, 60].map((n) => `<option value="${n}">${n ? n + tr(" мин", " min") : tr("Никогда", "Never")}</option>`).join("")}</select></label>
 <label>${tr("Устройство", "Device / backend")}<select id="mmBackend"><option value="auto">${tr("Авто", "Auto")}</option><option value="cpu">CPU</option></select></label>
 <small>${tr("Авто — выбор устройства зависит от сборки. CPU — только процессор.", "Auto lets the build choose the device. CPU uses only the processor.")}</small>${pathField}`}
 <button class="primary" id="saveModels">${folderOnly?tr("Использовать папку и найти модели","Use folder & scan"):tr("Сохранить и найти модели", "Save & scan")}</button><small id="mmSettingsPending" role="status" hidden></small><output id="modelError"></output></div>`);
  const owner=currentModalOwner(),field=$("#mmDir"),save=$("#saveModels");
  if(!folderOnly){$("#mmIdle").value=s.idle;$("#mmBackend").value=s.backend;}
  if(startupPreferenceIntent)save.closest(".audioOptions").dataset.waitingPreference="1";
  syncStartupPreference();
  const submit=()=>{
    if(!ownsModal(owner)||!field.isConnected||save.disabled||!field.value.trim())return;
    const dir=field.value.trim();
    return changeModel("settings",folderOnly?{dir}:{auto:$("#mmAuto").checked,idle:+$("#mmIdle").value,backend:$("#mmBackend").value,dir},true,true);
  };
  save.onclick=submit;
  $("#mmBrowseDir").onclick=async()=>{const chosen=await pickPath(field,true);if(folderOnly&&chosen)await submit();};
  if(folderOnly&&!field.disabled)field.focus({preventScroll:true});
}
function modelDetails(id) {
  const i = modelInfo.items.find((m) => m.id === id);
  modal(
    modelName(i),
    `<div class="modelMenu"><small style="overflow-wrap:anywhere">${esc(i.file)}</small>
 <small id="integrityDetail" data-id="${esc(i.id)}">${esc(integrityText(i))}</small>
 ${packageDetails(modelInfo.catalog.find(c=>c.id===i.catalogId))}
 ${dependencyNotice(i)}
 ${taskOf(i) === "asr" ? modelButton("useAsr", "file-text", tr("Расшифровка", "Transcribe"), "openTask('" + id + "','asr')") : taskOf(i) === "vad" ? modelButton("useVad", "audio-lines", tr("Детекция речи", "Speech detection"), "openTask('" + id + "','vad')") : taskOf(i) === "s2s" ? modelButton("useIsolation", "audio-lines", tr("Изоляция голоса", "Voice isolation"), "openTask('" + id + "','s2s')") : taskOf(i) === "diar" ? modelButton("useDiar", "users", tr("Разметка спикеров", "Speaker diarization"), "openTask('" + id + "','diar')") : taskOf(i) === "spk" ? modelButton("useSimilarity", "audio-lines", tr("Сходство голосов", "Voice similarity"), "openTask('" + id + "','spk')") : taskOf(i) === "vc" ? modelButton("useConversion", "audio-lines", conversionLabel(), "openTask('" + id + "','vc')") : taskOf(i) === "sep" ? modelButton("useSeparation", "audio-lines", separationLabel(), "openTask('" + id + "','sep')") : taskOf(i) === "restore" ? modelButton("useRestoration", "audio-lines", restorationLabel(), "openTask('" + id + "','restore')") : taskOf(i) === "align" ? modelButton("useAlignment", "file-text", alignmentLabel(), "openTask('" + id + "','align')") : modelButton("useSpeech", "audio-lines", tr("Озвучка", "Text to speech"), "openTask('" + id + "','speech')")}
 ${canDesign(i) ? modelButton("useDesign", "wand-sparkles", tr("Дизайн голоса", "Voice design"), "openTask('" + id + "','design')") : ""}
 ${canClone(i) ? modelButton("useClone", "mic", tr("Клонирование", "Cloning"), "openTask('" + id + "','clone')") : ""}
 ${modelButton("openFolder", "folder-open", tr("Открыть папку", "Open folder"), "changeModel('folder',{id:'" + id + "'})")}
 ${i.catalogId ? modelButton("checkWeight", "shield-check", tr("Проверить SHA-256", "Verify SHA-256"), "verifyWeight('" + id + "')") : ""}
 ${i.id === modelInfo.active && taskOf(i) === "tts" ? modelButton("mmTune", "sliders-horizontal", tr("Производительность", "Performance"), "leaveVoiceDraft(()=>{dlg.close();settingsSection='prefEngine';show('settings')})") : ""}
 ${modelButton("deleteWeight", "trash-2", tr("Удалить модель…", "Remove model…"), "confirmWeight('" + id + "')")}
 <div data-verification-slot></div><output id="modelError"></output></div>`,
  );syncVerification(modelInfo);
}
function confirmWeight(id) {
  const i = modelInfo.items.find((m) => m.id === id);
  if (!i || locked() || modelInfo.pending)
    return notify(
      tr("Завершите текущую операцию", "Finish the current operation first"),
    );
  const used = new Set(
    projects.items.flatMap((p) => (p.lines || []).map((l) => l.voice)),
  );
  const linked = voices.filter(
    (v) =>
      v.modelKey === id &&
      v.take &&
      takes.some((t) => t.id === v.take && t.modelKey === id),
  );
  const removable = linked.filter((v) => !used.has(v.id));
  const kept = linked.length - removable.length;
  modal(
    tr("Удалить модель?", "Remove model?"),
    `<div class="removeOptions">
    <strong>${esc(modelName(i))} · ${weight(i.size)}</strong>
    <small>${esc(i.file)}</small>
    ${modelInfo.catalog.find((c) => c.id === i.catalogId)?.assets ? `<small>${tr("Дополнительные файлы комплекта останутся на диске.", "Companion files will remain on disk.")}</small>` : ""}
    <label><input id="eraseWeight" type="checkbox" ${i.owned ? "checked" : ""}>${tr("Удалить GGUF с диска навсегда", "Permanently delete the GGUF from disk")}</label>
    ${
      removable.length
        ? `<label><input id="eraseVoices" type="checkbox">${tr("Удалить голоса, созданные этой моделью", "Delete voices created with this model")} (${removable.length})</label>
      <small>${esc(removable.map((v) => v.name).join(", "))}</small>`
        : ""
    }
    ${kept ? `<small>${tr("Сохранятся голоса из ваших пространств", "Voices kept because they are used in your workspaces")} · ${kept}</small>` : ""}
    <small>${tr("История, дубли и импортированные записи сохранятся.", "History, takes and imported recordings will be kept.")}</small>
    <div class="row"><button autofocus onclick="dlg.close()">${tr("Отмена", "Cancel")}</button>
    <button class="primary" id="deleteConfirm"></button></div><output id="modelError"></output></div>`,
  );
  const erase = $("#eraseWeight"),
    purge = $("#eraseVoices"),
    button = $("#deleteConfirm");
  function sync() {
    button.textContent = erase.checked
      ? tr("Удалить с диска", "Delete from disk")
      : tr("Убрать из списка", "Remove from list");
    button.classList.toggle("danger", erase.checked || !!purge?.checked);
  }
  erase.onchange = sync;
  if (purge) purge.onchange = sync;
  sync();
  button.onclick = () =>
    changeModel(erase.checked ? "delete" : "forget", {
      id,
      confirm: i.name,
      confirmPath: erase.checked ? i.file : undefined,
      voiceIds: purge?.checked ? removable.map((v) => v.id) : [],
    });
}
async function verifyWeight(id) {
  const button=$("#checkWeight");button.disabled=true;
  $("#modelError").textContent="";
  try{await changeModel("verify",{id});}finally{button.disabled=false;}
}
pollModel();
