// The client queue remains the editor/subscription mirror. This compact
// overview is read-only and uses authoritative current server observations.
let jobsBadgeSnapshot=null,jobsDialog;
const jobLabels=()=>({waiting:tr("В очереди","Queued"),running:tr("Выполняется","Running"),stopping:tr("Запрошена остановка","Stop requested"),cancelling:tr("Отмена · ждём завершения","Cancelling · waiting for request"),done:tr("Готово","Completed"),stopped:tr("Остановлено","Stopped"),cancelled:tr("Отменено","Cancelled"),error:tr("Ошибка","Error"),recovering:tr("Ожидает восстановления","Pending recovery"),unknown:tr("Статус недоступен","Status unavailable")});
const jobTasks=()=>({tts:tr("Озвучка","Text to speech"),asr:asrLabel(),vad:vadLabel(),s2s:isolationLabel(),diar:diarLabel(),spk:similarityLabel(),vc:conversionLabel(),sep:separationLabel(),restore:restorationLabel(),align:alignmentLabel()});
const jobIcons={waiting:"clock",running:"loader-circle",stopping:"square",cancelling:"square",done:"check-check",stopped:"square",cancelled:"square",error:"alert-circle",recovering:"clock",unknown:"circle-help"};
function validJobsSummary(summary){
  return !!summary&&["queued","running","stopping","cancelling","total"].every(k=>Number.isSafeInteger(summary[k])&&summary[k]>=0)&&summary.total===summary.queued+summary.running+summary.stopping+summary.cancelling&&typeof summary.otherBusy==="boolean"&&Number.isSafeInteger(summary.observedAt);
}
function acceptJobsSummary(summary){
  if(validJobsSummary(summary)){
    if(jobsBadgeSnapshot&&summary.observedAt<jobsBadgeSnapshot.observedAt)return;
    jobsBadgeSnapshot=summary;
  }else jobsBadgeSnapshot=null;
  paintJobsBadge();
}
function paintJobsBadge(){
  const button=$("#queueBadge"),summary=jobsBadgeSnapshot;if(!button)return;
  const live=summary?.total||0,label=tr("Операции","Jobs"),recovering=generationRecoveryBlocked(),title=label+(recovering?" · "+recoveryHeading():live?" · "+tr("В работе или очереди: ","Active or queued: ")+live:summary?.otherBusy?" · "+tr("Другая операция выполняется","Another local operation is in progress"):!summary?" · "+tr("Статус пока недоступен","Status unavailable"):"");
  button.hidden=false;button.className=recovering?"recovery":live||summary?.otherBusy?"running":"";
  button.title=title;button.setAttribute("aria-label",title);
  const mark=JSON.stringify([locale,live,!!summary?.otherBusy,recovering]);
  if(button.dataset.jobsMark!==mark){
    button.dataset.jobsMark=mark;button.innerHTML=icon(recovering?"alert-circle":summary?.otherBusy&&!live?"loader-circle":"list-checks")+"<span>"+label+"</span>"+(live?'<b class="jobsCount">'+live+"</b>":"");
    icons();
  }
}
function jobsDialogActive(state){return jobsDialog===state&&dlg.open&&state.root.isConnected;}
function stopJobsDialog(state=jobsDialog){
  if(!state)return;
  clearTimeout(state.timer);state.controller?.abort();state.controller=null;
  if(jobsDialog===state)jobsDialog=null;
}
function openJobsOverview(){
  stopJobsDialog();
  modal(tr("Операции","Jobs"),`<section id="jobsOverview" aria-label="${tr("Операции Guppy","Guppy jobs")}">
    <div id="jobsRecoverySlot"></div><output id="jobsOverviewNotice" role="status" aria-live="polite">${tr("Загрузка…","Loading…")}</output>
    <button id="jobsRetry" type="button" class="outline" hidden>${icon("refresh-cw")}${tr("Повторить","Retry")}</button>
    <div id="jobs"><section class="jobsSection" id="jobsActiveSection"><div class="jobsSectionHead"><h3>${tr("В работе и ожидании","Active and pending")}</h3><small id="jobsActiveCount"></small></div><div id="jobsActiveList"></div><button id="jobsActiveMore" type="button" hidden>${tr("Показать ещё","Show more")}</button></section>
    <div class="jobsRecentTabs" role="group" aria-label="${tr("Сохранённые операции","Retained jobs")}"><button id="jobsSpeechTab" type="button" aria-pressed="true" aria-controls="jobsSpeechSection">${tr("Озвучка","Speech")} <b id="jobsSpeechTotal"></b></button><button id="jobsFileTab" type="button" aria-pressed="false" aria-controls="jobsFileSection">${tr("Инструменты","File tools")} <b id="jobsFilesTotal"></b></button></div>
    <section class="jobsSection" id="jobsSpeechSection"><div class="jobsSectionHead"><h3>${tr("Последние задания озвучки","Recent speech jobs")}</h3><small id="jobsRecentCount"></small></div><small>${tr("До 100 сохранённых заданий по порядку постановки.","Up to 100 retained jobs, by submission order.")}</small><div id="jobsRecentList"></div><button id="jobsRecentMore" type="button" hidden>${tr("Показать ещё","Show more")}</button></section>
    <section class="jobsSection" id="jobsFileSection" hidden><h3>${tr("Последние запуски инструментов","Latest file-task runs")}</h3><small>${tr("По одному сохранённому запуску на инструмент. Выбор новой записи или результата может очистить эту запись о запуске.","One retained run per tool. Choosing a new recording or result can clear that run's status.")}</small><div id="jobsFileList"></div></section></div>
    <small class="jobsFooter">${tr("Записи и результаты остаются в Студии и Истории. Управление заданиями — там же.","Recordings and results remain in Studio and History. Use their existing job controls there.")}</small></section>`);
  const root=$("#jobsOverview"),state={root,activeLimit:24,recentLimit:24,controller:null,timer:null};jobsDialog=state;
  syncGenerationRecoveryUI();
  $("#jobsRetry").onclick=()=>void fetchJobsOverview(state);
  function recentView(file){$("#jobsSpeechSection").hidden=file;$("#jobsFileSection").hidden=!file;$("#jobsSpeechTab").setAttribute("aria-pressed",String(!file));$("#jobsFileTab").setAttribute("aria-pressed",String(file));}
  $("#jobsSpeechTab").onclick=()=>recentView(false);
  $("#jobsFileTab").onclick=()=>recentView(true);
  $("#jobsActiveMore").onclick=()=>{state.activeLimit=Math.min(100,state.activeLimit+24);void fetchJobsOverview(state);};
  $("#jobsRecentMore").onclick=()=>{state.recentLimit=Math.min(100,state.recentLimit+24);void fetchJobsOverview(state);};
  dlg.addEventListener("close",()=>{const current=jobsDialog===state;stopJobsDialog(state);if(current&&!dlg.open)$("#queueBadge")?.focus({preventScroll:true});},{once:true});
  void fetchJobsOverview(state);
}
function jobSafeError(code){
  return ({stop_unconfirmed:tr("Завершение запроса к серверу не подтверждено.","The engine request was not confirmed ended."),interrupted:tr("Работа была прервана. Можно повторить в Студии.","Interrupted. Retry in Studio."),
    save:tr("Не удалось сохранить состояние.","Could not save state."),
    source_changed:tr("Исходная запись изменилась или недоступна.","Source recording changed or unavailable."),
    model_changed:tr("Модель или её файлы изменились.","Model or model files changed."),
    dependency:tr("Необходим компонент обработки аудио.","Audio processing dependency unavailable."),
    failed:tr("Операция не завершилась успешно.","Operation did not complete successfully.")})[code]||tr("Операция не завершилась успешно.","Operation did not complete successfully.");
}
function jobModelLabel(key){
  if(!key)return tr("Модель не записана","Model not recorded");
  const model=modelInfo?.items?.find(i=>i.id===key);
  return model?modelName(model):tr("Модели нет в списке","Model not in current list");
}
function jobDate(value){
  if(!Number.isFinite(value)||value<=0)return "";
  const d=new Date(value);return Number.isNaN(+d)?"":d.toLocaleString(locale,{dateStyle:"medium",timeStyle:"short"});
}
function jobRow(j){
  const task=jobTasks()[j.task]||tr("Задание","Job"),oldUnconfirmed=j.task==="tts"&&(j.errorCode==="stop_unconfirmed"||generationRecoveryRecord?.jobId===j.id),paused=j.task==="tts"&&j.state==="waiting"&&!!generationRecoveryRecord&&!generationRecoveryStale;
  const another=oldUnconfirmed&&generationRecoveryRecord?.active===true&&generationRecoveryRecord.jobId===j.id;
  const remote=j.otherInstance===true&&(j.state==="running"||j.state==="cancelling");
  const status=remote&&j.state==="cancelling"?tr("Отмена в другой копии Guppy","Cancelling in another Guppy instance"):another||remote?tr("В другой копии Guppy","In another Guppy instance"):oldUnconfirmed?tr("Завершение не подтверждено","Completion unconfirmed"):paused?tr("На паузе","Paused"):jobLabels()[j.state]||jobLabels().unknown;
  const category=j.task==="tts"&&j.destination==="preview"?tr("Проба голоса","Voice preview"):task;
  const badgeClass=another||remote?"running":oldUnconfirmed?"error":paused?"":j.state==="done"?"done":j.state==="error"?"error":j.live?"running":"";
  const progress=Number.isInteger(j.completed)&&Number.isInteger(j.total)&&j.completed>=0&&j.completed<=j.total?tr("Сохранено дублей: ","Saved takes: ")+j.completed+"/"+j.total:"";
  const start=jobDate(j.startedAt);
  const label=j.name|| (j.task==="tts"?tr("Пространство не записано","Workspace not recorded"):tr("Источник не указан","Recording not recorded"));
  const extra=j.persistence==="unsaved"?tr("Статус не подтверждён в хранилище","Status not confirmed in storage"):j.persistence==="pending"?tr("Нет активного задания в текущем процессе","Not active on the current server"):j.persistence==="unconfirmed"?tr("Сохранённые результаты не подтверждены","Saved results not confirmed"):"";
  return `<article class="job jobsRow" data-job-task="${esc(j.task)}" data-job-id="${esc(j.id||"")}" data-job-state="${esc(j.state)}"><div class="jobsRowHead"><strong>${esc(category)}</strong><span class="jobsState ${badgeClass}">${icon(jobIcons[j.state]||"circle-help")}${esc(status)}</span></div><span class="jobsName">${j.sourceKind==="tool-outputs"?esc(asrCleanedLabel())+" · ":""}${esc(label)}</span><small>${esc(jobModelLabel(j.modelKey))}${progress?" · "+esc(progress):""}</small>${start?`<small>${tr("Запуск: ","Started: ")}${esc(start)}</small>`:""}${extra?`<small class="jobsUncertain">${esc(extra)}</small>`:""}${j.state==="error"?`<small class="jobsError">${esc(jobSafeError(j.errorCode))}</small>`:""}</article>`;
}
function validJobsPage(section,limit){
  return section&&Number.isSafeInteger(section.total)&&section.total>=0&&Array.isArray(section.items)&&section.items.length<=limit&&section.items.length<=section.total;
}
// The server exposes one retained run per file task. Keep the bound tied to
// the existing typed labels rather than an independently maintained count.
function validFileRecent(rows){
  const allowed=new Set(Object.keys(jobTasks()).filter(task=>task!=="tts"));
  if(!Array.isArray(rows)||rows.length>allowed.size)return false;
  const seen=new Set();
  return rows.every(row=>{
    const task=row?.task;if(!allowed.has(task)||seen.has(task))return false;
    seen.add(task);return true;
  });
}
function jobList(id,items,empty){
  const node=$("#"+id),html=items.length?items.map(jobRow).join(""):`<p class="jobsEmpty">${esc(empty)}</p>`;
  if(node.dataset.jobMarkup!==html){node.dataset.jobMarkup=html;node.innerHTML=html;icons();}
}
function drawJobsOverview(state,payload){
  acceptJobsSummary(payload.summary);
  const {active,recent,fileRecent}=payload,summary=payload.summary;
  function shown(section){return tr("Показано ","Showing ")+section.items.length+"/"+section.total;}
  $("#jobsOverviewNotice").textContent=generationRecoveryBlocked()?(summary.total?tr("В работе или ожидании: ","Active or pending: ")+summary.total:tr("Нет ожидающих заданий.","No waiting jobs.")):summary.total?tr("В работе или очереди: ","Active or queued: ")+summary.total:summary.otherBusy?tr("Выполняется другая локальная операция.","Another local operation is in progress."):active.total?tr("В этой копии нет активных заданий.","No active jobs on this server."):tr("Нет активных заданий.","No active jobs.");
  if(payload.invalidCount)$("#jobsOverviewNotice").textContent+=" "+tr("Некоторые сохранённые записи недоступны.","Some stored job records are unavailable.");
  $("#jobsActiveSection").hidden=!active.total&&!summary.total;
  $("#jobsActiveCount").textContent=active.total?shown(active):"";
  $("#jobsRecentCount").textContent=recent.total?shown(recent):"";
  $("#jobsSpeechTotal").textContent=recent.total?String(recent.total):"";
  $("#jobsFilesTotal").textContent=fileRecent.length?String(fileRecent.length):"";
  jobList("jobsActiveList",active.items,summary.total?tr("Сведения о задании пока недоступны.","Job details unavailable."):tr("Нет заданий в очереди.","No queued jobs."));
  jobList("jobsRecentList",recent.items,tr("Нет сохранённых заданий озвучки.","No retained speech jobs."));
  jobList("jobsFileList",fileRecent,tr("Нет сохранённых запусков инструментов.","No retained file-task runs."));
  $("#jobsActiveMore").hidden=active.items.length>=active.total||state.activeLimit>=100;
  $("#jobsRecentMore").hidden=recent.items.length>=recent.total||state.recentLimit>=100;
}
async function fetchJobsOverview(state){
  if(!jobsDialogActive(state)||state.controller)return;
  clearTimeout(state.timer);const controller=new AbortController();state.controller=controller;
  const buttons=["#jobsActiveMore","#jobsRecentMore","#jobsRetry"].map(s=>$(s));
  buttons.forEach(b=>b.disabled=true);
  try{
    const query=new URLSearchParams({activeLimit:String(state.activeLimit),recentLimit:String(state.recentLimit)}),response=await fetch("/api/jobs-overview?"+query,{signal:controller.signal});
    if(!response.ok)throw Error();
    const payload=await response.json();
    if(!jobsDialogActive(state)||controller.signal.aborted)return;
    if(!validJobsSummary(payload.summary)||!validJobsPage(payload.active,state.activeLimit)||!validJobsPage(payload.recent,state.recentLimit)||!validFileRecent(payload.fileRecent))throw Error();
    $("#jobsRetry").hidden=true;drawJobsOverview(state,payload);
    state.timer=setTimeout(()=>void fetchJobsOverview(state),payload.summary.total?1250:3000);
  }catch{
    if(!jobsDialogActive(state)||controller.signal.aborted)return;
    $("#jobsOverviewNotice").textContent=tr("Не удалось обновить состояние операций.","Could not refresh job status.");
    $("#jobsRetry").hidden=false;
    state.timer=setTimeout(()=>void fetchJobsOverview(state),5000);
  }finally{if(state.controller===controller){state.controller=null;if(jobsDialogActive(state))buttons.forEach(b=>b.disabled=false);}}
}
