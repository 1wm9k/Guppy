// Audio tools start with one real offline operation. Its draft and result
// are separate from transcription and text-to-speech. No task switch loads a model.
let toolSnapshot,toolPoll,toolBusy=false,toolRevision=0,toolFileRevision=0,toolNotice;
const fileToolConflict="Audio tool draft changed; retry selection";
const fileToolJob=snapshot=>snapshot?.activeJob||snapshot?.draft?.job;
const fileToolRunning=snapshot=>["running","cancelling"].includes(fileToolJob(snapshot)?.state);
function fileToolOwnerText(snapshot){
  if(!fileToolRunning(snapshot))return "";
  if(!snapshot.activeJob)return tr("Операция в другой копии Guppy · дождитесь завершения","Running in another Guppy instance · wait for it to finish");
  if(snapshot.activeJob.id!==snapshot.draft?.job?.id)return tr("Предыдущий запрос ещё завершается","Waiting for the previous request to settle");
  return "";
}
const toolUnavailable=new Set();
const toolKnownMissing=()=>!!toolSnapshot?.source&&toolUnavailable.has(toolSnapshot.source.id);
function toolAudioUnavailable(audio){
  if(!audio.isConnected||audio.dataset.source!==toolSnapshot?.source?.id||audio.error?.code===1)return;
  toolUnavailable.add(audio.dataset.source);toolsSyncModel();
}
function toolSourceFailure(message){if(message===asrSourceChanged&&toolSnapshot?.source)toolUnavailable.add(toolSnapshot.source.id);}
function syncToolNotice(){const box=$("#toolNotice");if(box){box.textContent=toolNotice?toolError(toolNotice.message):"";box.hidden=!toolNotice;}}
function setToolNotice(message,kind="action"){toolNotice=message?{message,kind}:undefined;if(isVadStudio()){if(!toolSnapshot&&message)paintTools();else syncToolNotice();}}
const toolRunning=()=>fileToolRunning(toolSnapshot);
const vadLabel=()=>tr("Детекция речи","Speech detection");
function toolError(message){
  if((isVadStudio()||isDiarStudio())&&message==="Choose a PCM16 WAV file up to 25 MB")return tr("Выберите корректный WAV PCM16","Choose a valid PCM16 WAV recording");
  if(message===fileToolConflict)return tr("Выбор записи изменился. Повторите действие.","Recording selection changed. Retry the action.");
  if(locale!=="ru")return message;
  return ({"Select and load a speech detection model":"Выберите и загрузите модель детекции речи",
    "Speech detection in progress":"Детекция речи уже идёт",
    "Speech detection interrupted; retry":"Детекция речи прервана, попробуйте ещё раз",
    "Speech detection failed":"Не удалось определить речевые интервалы",
    "Invalid speech detection response":"Некорректный ответ детектора речи",
    "Invalid speech segments":"Некорректные речевые интервалы",
    "Speech detection model changed":"Модель изменилась. Повторите запрос",
    "FFmpeg unavailable; choose a 16 kHz mono WAV or repair runtime":"FFmpeg недоступен. Выберите WAV 16 кГц моно или восстановите компоненты Guppy",
    "Could not convert audio to 16 kHz mono":"Не удалось преобразовать запись в 16 кГц моно",
    "Unexpected converted audio length":"Некорректная длина преобразованной записи",
    "Audio conversion timed out":"Преобразование записи заняло слишком много времени",
    "Could not save speech detection state":"Не удалось сохранить состояние детекции речи"})[message]||asrMessage(message);
}
function switchToolOperation(next){if(audioRouteIds.includes(next))return navigateRoute(next);}
function toolsPage(){
  if(isIsolationStudio())return isolationPage();
  if(isDiarStudio())return diarPage();
  if(isSimilarityStudio())return similarityPage();
  if(isConversionStudio())return conversionPage();
  if(isSeparationStudio())return separationPage();
  if(isRestorationStudio())return restorationPage();
  if(isAlignmentStudio())return alignmentPage();
  ws.innerHTML=`<section class="asrStudio vadWorkspace"><div class="asrContent"><div id="toolDraft" class="toolLayout" role="region" aria-label="${vadLabel()}"></div></div></section>`;
  paintTools();refreshTools();
}
function toolApply(next){
  const wasRunning=toolRunning(),changed=JSON.stringify(next)!==JSON.stringify(toolSnapshot);toolSnapshot=next;
  if(next.draft?.job?.state==="error"&&next.draft.job.error===asrSourceChanged&&next.draft.job.sourceId===next.source?.id)toolSourceFailure(asrSourceChanged);
  if(changed&&isVadStudio())paintTools();clearTimeout(toolPoll);
  if(toolRunning())toolPoll=setTimeout(refreshTools,750);else if(wasRunning)refreshModel().catch(()=>{});
}
async function refreshTools(){
  clearTimeout(toolPoll);if(toolBusy)return;const rev=++toolRevision;
  try{const next=await api("tools");if(rev===toolRevision){if(toolNotice?.kind==="refresh")setToolNotice();toolApply(next);return next;}}
  catch(e){if(rev!==toolRevision)return;if(!toolNotice||toolNotice.kind==="refresh")setToolNotice(e.message,"refresh");if(toolRunning())toolPoll=setTimeout(refreshTools,3000);}
}
async function toolAction(action,body,expectedToken=toolSnapshot?.draftToken){
  if(toolBusy||!expectedToken)return;
  if(expectedToken!==toolSnapshot?.draftToken){setToolNotice(fileToolConflict);return refreshTools();}
  if(action==="select")++toolFileRevision;
  toolBusy=true;++toolRevision;clearTimeout(toolPoll);toolsSyncModel();let refreshNeeded=false;
  try{const next=action==="upload-wav"?await uploadAudioWav("/api/tools/vad/upload-wav",body.file,"draftToken",expectedToken):await api("tools/"+action,{...body,draftToken:expectedToken});setToolNotice();toolApply(next);}
  catch(e){toolSourceFailure(e.message);setToolNotice(e.message);refreshNeeded=true;}
  finally{toolBusy=false;toolsSyncModel();clearTimeout(toolPoll);if(refreshNeeded)void refreshTools();else if(toolRunning())toolPoll=setTimeout(refreshTools,500);refreshModel().catch(()=>{});}
}
function toolStatusText(){
  const owner=fileToolOwnerText(toolSnapshot);if(owner)return owner;
  const job=fileToolJob(toolSnapshot);
  if(job?.state==="running")return tr("Определяем речевые интервалы…","Detecting speech intervals…");
  if(job?.state==="cancelling")return tr("Отмена · ждём завершения запроса","Cancelling · waiting for the current request");
  if(job?.state==="cancelled")return tr("Детекция отменена","Detection cancelled");
  if(job?.state==="error")return toolError(job.error);
  if(job?.state==="ready")return tr("Детекция завершена","Detection complete");
  return "";
}
function toolsSyncModel(){
  if(!isVadStudio()||!$("#toolRun"))return;
  const field=$("#toolDraft .modelField"),item=taskModels("vad").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const key=JSON.stringify([item?.id,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if(field&&field.dataset.key!==key){field.outerHTML=modelField("vad");$("#toolDraft .modelField").dataset.key=key;icons();}
  const ready=!!item&&item.id===modelInfo?.active&&modelInfo.ready&&!modelInfo.external&&!modelInfo.changing,working=toolRunning()||toolBusy;
  const missing=toolKnownMissing(),sourceStatus=$("#toolSourceStatus");
  $("#toolRun").disabled=working||!ready||!toolSnapshot?.source||missing||locked()||generationRecoveryBlocked();$("#toolFile").disabled=working;
  if(sourceStatus){sourceStatus.hidden=!missing;sourceStatus.textContent=missing?tr("Запись недоступна · выберите WAV заново","Recording unavailable · choose WAV again"):"";}
  syncToolWaveAvailability($("#toolAudio"),missing);
  const playback=toolWaveStates.get($("#toolAudio"));if(playback)renderToolWave(playback);
  if($("#toolCancel"))$("#toolCancel").disabled=toolBusy||!toolSnapshot.canCancel;
  for(const button of $$("#toolRecent button"))button.disabled=working;
  $("#toolModelHint").textContent=generationRecoveryBlocked()?recoveryDetail():modelInfo?.external?tr("Для детекции речи нужна локальная модель в Guppy.","Speech detection requires a locally managed model in Guppy."):
    ready?tr("Готова · локально на CPU","Ready · local CPU"):
    item&&modelInfo?.changing?tr("Модель загружается…","Loading model…"):
    tr("Выберите и загрузите модель детекции речи.","Choose and load a speech detection model.");
}
function vadResultMarkup(result,timeline){
  const spans=result.segments||[],rate=result.sample_rate??result.analysis_sample_rate;
  const duration=spans.reduce((sum,span)=>sum+span.end_sample-span.start_sample,0)/rate;
  const summary=spans.length?[tr("Интервалов","Intervals")+": "+spans.length,tr("Речь","Speech")+" "+asrTime(duration)]:[];
  return markedResultHeader(tr("Речевые интервалы","Speech intervals"),summary,"exportVad")+(spans.length?(timeline.id?markedIntervalRows(timeline):`<small>${tr("Выберите исходную запись, чтобы прослушать отрывки.","Select the original recording to play excerpts.")}</small>`):`<p class="asrEmptyText" role="status">${tr("Речевые интервалы не найдены","No speech detected")}</p>`);
}
function paintTools(){
  const root=$("#toolDraft");if(!root)return;
  if(!toolSnapshot){root.innerHTML=`<div class="asrSection"><output id="toolNotice" class="asrError" role="alert" hidden></output>${toolNotice?`<button class="outline" onclick="refreshTools()">${tr("Повторить","Retry")}</button>`:`<p role="status">${tr("Загрузка…","Loading…")}</p>`}</div>`;syncToolNotice();icons();return;}
  const {draft,source,result,recent}=toolSnapshot,running=toolRunning(),oldAudio=$("#toolAudio"),same=!!oldAudio&&oldAudio.dataset.source===source?.id,timeline=markedTimeline(source,result,"vad");
  root.innerHTML=`<div class="asrSection asrSetup toolSourceCard markedSourceCard">
    ${markedSourceHeading(source,"toolFile",vadLabel(),tr("Найдите участки речи в аудиозаписи.","Find the parts of a recording that contain speech."),tr("WAV PCM16 · длительные записи","PCM16 WAV · long recordings"))}
    <output id="toolNotice" class="asrError" role="alert" hidden></output>
    ${source?`<div class="asrSource"><audio id="toolAudio" data-source="${source.id}" preload="metadata" class="markedToolAudio" aria-hidden="true" tabindex="-1" onerror="toolAudioUnavailable(this)" src="/tool-inputs/${source.id}.wav"></audio><output id="toolSourceStatus" class="asrError" role="alert" hidden></output></div>`:""}
    ${result?`<section class="toolResultCard markedResult" id="toolResult" aria-label="${tr("Речевые интервалы","Speech intervals")}">${result.sourceId!==source?.id?`<small>${esc(result.sourceName)}</small>`:""}${vadResultMarkup(result,timeline)}</section>`:""}
    </div>${toolLayoutSettings(false)}${modelField("vad")}<small id="toolModelHint"></small>
    <div class="asrActions"><button class="primary" id="toolRun" onclick="startTool()" ${running?"disabled":""}>${icon("audio-lines")}${tr("Найти речь","Detect speech")}</button>${toolSnapshot.activeJob?`<button id="toolCancel" class="outline" onclick="toolAction('cancel',{id:toolSnapshot.activeJob.id})">${icon("square")}${tr("Отменить","Cancel")}</button>`:""}</div>
    <output id="toolJob" class="${draft.job?.state==='error'?'asrError':''}" aria-live="polite">${esc(toolStatusText())}</output></div>
    ${recent.length?`<details class="asrRecent toolRecentCard" id="toolRecent"><summary>${tr("Последние детекции","Recent detections")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="toolAction('select',{id:'${r.id}'})"><span>${esc(r.sourceName)}</span><small>${tr("Интервалов","Intervals")}: ${r.count}</small></button>`).join("")}</details>`:""}`;
  if(same)$("#toolAudio").replaceWith(oldAudio);const player=$("#toolAudio");if(player?.error)toolAudioUnavailable(player);$("#toolFile").onchange=uploadTool;syncToolNotice();toolsSyncModel();mountToolWaves(root,timeline);icons();
}
async function uploadTool(e){
  const rev=++toolFileRevision,file=e.target.files?.[0];if(!file||toolBusy||toolRunning())return;
  const view=$("#toolDraft"),draftToken=toolSnapshot?.draftToken;
  if(file.size>0xffffffff+8)return setToolNotice("Recording exceeds the standard RIFF WAV format");
  if(file.size>25*1024*1024){if(rev===toolFileRevision&&view?.isConnected&&$("#toolDraft")===view&&isVadStudio())await toolAction("upload-wav",{file},draftToken);return;}
  try{const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(rev!==toolFileRevision||!view?.isConnected||$("#toolDraft")!==view||!isVadStudio())return;
    if(draftToken!==toolSnapshot?.draftToken)return setToolNotice(fileToolConflict);
    if(toolBusy||toolRunning())return;await toolAction("upload",{name:file.name,audio},draftToken);}catch(error){setToolNotice(error.message);}
}
function startTool(){if($("#toolRun")?.disabled)return;toolAction("start",{modelKey:modelInfo.active,sourceId:toolSnapshot.source.id});}
function exportVad(){
  const result=toolSnapshot?.result;if(!result)return;
  const {task,operation,family,variant,modelKey,sourceId,sourceName,analysisFrames,analysis_sample_rate,timestamp_rate_source,segments,sample_rate,timing}=result;
  const name=sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_")||"speech";
  const url=URL.createObjectURL(new Blob([JSON.stringify({task,operation,family,variant,modelKey,sourceId,sourceName,analysisFrames,analysis_sample_rate,timestamp_rate_source,segments,sample_rate,timing},null,2)+"\n"],{type:"application/json"}));
  const link=document.createElement("a");link.href=url;link.download=name+"-vad.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}

async function selectFileToolFromLibrary(task,id){
  const entry={vad:["#toolDraft",refreshTools,toolAction,isVadStudio,toolRunning,setToolNotice,()=>toolFileRevision],s2s:["#isolationDraft",refreshIsolation,isolationAction,isIsolationStudio,isolationRunning,setIsolationNotice,()=>isolationFileRevision],diar:["#diarDraft",refreshDiar,diarAction,isDiarStudio,diarRunning,setDiarNotice,()=>diarFileRevision],spk:["#similarityDraft",refreshSimilarity,similarityAction,isSimilarityStudio,similarityRunning,setSimilarityNotice,()=>similarityFileRevision]}[task];
  if(!entry)return;
  const [selector,refresh,action,isCurrent,running,notice,revision]=entry,
    view=$(selector),intent=revision(),next=await refresh();
  // Loading History metadata is only preflight. A newer explicit WAV or
  // result selection in this same view owns the intent before its POST.
  if(!next||!view?.isConnected||$(selector)!==view||!isCurrent()||revision()!==intent)return;
  if(running()){notice("Busy");return;}await action("select",{id},next.draftToken);
}
