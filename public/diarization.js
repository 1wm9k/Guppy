// Anonymous speaker turns, scoped to this recording only. No recognition of
// people, speaker enrollment, separation of stems, or transcription.
let diarSnapshot,diarPoll,diarBusy=false,diarRevision=0,diarFileRevision=0,diarNotice;
const diarUnavailable=new Set();
const diarKnownMissing=()=>!!diarSnapshot?.source&&diarUnavailable.has(diarSnapshot.source.id);
const diarLabel=()=>tr("Разметка спикеров","Speaker diarization");
const diarRunning=()=>fileToolRunning(diarSnapshot);
function diarAudioUnavailable(audio){
  if(!audio.isConnected||audio.dataset.source!==diarSnapshot?.source?.id||audio.error?.code===1)return;
  diarUnavailable.add(audio.dataset.source);diarSyncModel();
}
function diarSourceFailure(message){if(message===asrSourceChanged&&diarSnapshot?.source)diarUnavailable.add(diarSnapshot.source.id);}
function syncDiarNotice(){const box=$("#diarNotice");if(box){box.textContent=diarNotice?diarError(diarNotice.message):"";box.hidden=!diarNotice;}}
function setDiarNotice(message,kind="action"){diarNotice=message?{message,kind}:undefined;if(isDiarStudio()){if(!diarSnapshot&&message)paintDiar();else syncDiarNotice();}}
function diarError(message){
  if(message==="Choose a PCM16 WAV file up to 25 MB")return tr("Выберите корректный WAV PCM16","Choose a valid PCM16 WAV recording");
  if(message===fileToolConflict)return tr("Выбор записи изменился. Повторите действие.","Recording selection changed. Retry the action.");
  if(locale!=="ru")return message;
  return ({"Select and load a speaker diarization model":"Выберите и загрузите модель разметки спикеров",
    "Speaker diarization recording must be at most 2 minutes":"Запись должна быть не длиннее двух минут",
    "Speaker diarization in progress":"Разметка уже идёт","Speaker diarization interrupted; retry":"Разметка прервана, попробуйте ещё раз",
    "Speaker diarization failed":"Не удалось разметить спикеров","Invalid speaker diarization response":"Некорректный ответ модели разметки",
    "Invalid speaker turns":"Некорректные интервалы говорящих","Invalid speaker diarization sample rate":"Некорректная частота временных меток",
    "Speaker diarization model changed":"Модель изменилась. Повторите запрос","Could not save speaker diarization state":"Не удалось сохранить состояние разметки"})[message]||toolError(message);
}
function diarPage(){
  ws.innerHTML=`<section class="asrStudio diarWorkspace"><div class="asrContent"><div id="diarDraft" class="toolLayout" role="region" aria-label="${diarLabel()}"></div></div></section>`;
  paintDiar();refreshDiar();
}
function diarApply(next){
  const wasRunning=diarRunning(),changed=JSON.stringify(next)!==JSON.stringify(diarSnapshot);diarSnapshot=next;
  if(next.draft?.job?.state==="error"&&next.draft.job.error===asrSourceChanged&&next.draft.job.sourceId===next.source?.id)diarSourceFailure(asrSourceChanged);
  if(changed&&isDiarStudio())paintDiar();clearTimeout(diarPoll);
  if(diarRunning())diarPoll=setTimeout(refreshDiar,750);else if(wasRunning)refreshModel().catch(()=>{});
}
async function refreshDiar(){
  clearTimeout(diarPoll);if(diarBusy)return;const rev=++diarRevision;
  try{const next=await api("tools/diarization");if(rev===diarRevision){if(diarNotice?.kind==="refresh")setDiarNotice();diarApply(next);return next;}}
  catch(e){if(rev!==diarRevision)return;if(!diarNotice||diarNotice.kind==="refresh")setDiarNotice(e.message,"refresh");if(diarRunning())diarPoll=setTimeout(refreshDiar,3000);}
}
async function diarAction(action,body,expectedToken=diarSnapshot?.draftToken){
  if(diarBusy||!expectedToken)return;
  if(expectedToken!==diarSnapshot?.draftToken){setDiarNotice(fileToolConflict);return refreshDiar();}
  if(action==="select")++diarFileRevision;
  diarBusy=true;++diarRevision;clearTimeout(diarPoll);diarSyncModel();let refreshNeeded=false;
  try{const next=action==="upload-wav"?await uploadAudioWav("/api/tools/diarization/upload-wav",body.file,"draftToken",expectedToken):await api("tools/diarization/"+action,{...body,draftToken:expectedToken});setDiarNotice();diarApply(next);}
  catch(e){diarSourceFailure(e.message);setDiarNotice(e.message);refreshNeeded=true;}
  finally{diarBusy=false;diarSyncModel();clearTimeout(diarPoll);if(refreshNeeded)void refreshDiar();else if(diarRunning())diarPoll=setTimeout(refreshDiar,500);refreshModel().catch(()=>{});}
}
function diarStatusText(){
  const owner=fileToolOwnerText(diarSnapshot);if(owner)return owner;
  const job=fileToolJob(diarSnapshot);
  if(job?.state==="running")return tr("Размечаем говорящих…","Detecting speaker turns…");
  if(job?.state==="cancelling")return tr("Отмена · ждём завершения запроса","Cancelling · waiting for the current request");
  if(job?.state==="cancelled")return tr("Разметка отменена","Diarization cancelled");
  if(job?.state==="error")return diarError(job.error);
  if(job?.state==="ready")return tr("Разметка готова","Diarization complete");
  return "";
}
function diarSyncModel(){
  if(!isDiarStudio()||!$("#diarRun"))return;
  const field=$("#diarDraft .modelField"),item=taskModels("diar").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const key=JSON.stringify([item?.id,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if(field&&field.dataset.key!==key){field.outerHTML=modelField("diar");$("#diarDraft .modelField").dataset.key=key;icons();}
  const ready=!!item&&item.id===modelInfo?.active&&modelInfo.ready&&!modelInfo.external&&!modelInfo.changing,working=diarRunning()||diarBusy,missing=diarKnownMissing(),sourceStatus=$("#diarSourceStatus");
  $("#diarRun").disabled=working||!ready||!diarSnapshot?.source||missing||locked()||generationRecoveryBlocked();$("#diarFile").disabled=working;
  if(sourceStatus){sourceStatus.hidden=!missing;sourceStatus.textContent=missing?tr("Запись недоступна · выберите WAV заново","Recording unavailable · choose WAV again"):"";}
  syncToolWaveAvailability($("#diarAudio"),missing);
  const playback=toolWaveStates.get($("#diarAudio"));if(playback)renderToolWave(playback);
  if($("#diarCancel"))$("#diarCancel").disabled=diarBusy||!diarSnapshot.canCancel;
  for(const button of $$("#diarRecent button"))button.disabled=working;
  $("#diarModelHint").textContent=generationRecoveryBlocked()?recoveryDetail():modelInfo?.external?tr("Для разметки нужна локальная модель в Guppy.","Diarization requires a locally managed model in Guppy."):
    ready?tr("Готова · локально на CPU","Ready · local CPU"):
    item&&modelInfo?.changing?tr("Модель загружается…","Loading model…"):
    tr("Выберите и загрузите модель разметки спикеров.","Choose and load a speaker diarization model.");
}
const diarSpeaker=id=>String.fromCharCode(65+Number(id.slice(-1)));
const diarSpeakerLabel=id=>tr("Спикер ","Speaker ")+diarSpeaker(id);
function diarResultMarkup(result,timeline){
  const turns=result.speaker_turns||[];
  const speakers=[...new Set(turns.map(turn=>turn.speaker_id))],latest=new Map();let overlapping=false;
  for(const turn of timeline.rows){for(const [id,end] of latest)if(id!==turn.speaker&&end>turn.start)overlapping=true;latest.set(turn.speaker,Math.max(latest.get(turn.speaker)||0,turn.end));}
  const summary=turns.length?[tr("Спикеров","Speakers")+": "+speakers.length,tr("Интервалов","Turns")+": "+turns.length]:[];
  return markedResultHeader(tr("Говорящие","Speaker turns"),summary,"exportDiar")+(turns.length?`<small>${timeline.sourceSize>toolWaveMaxBytes?(overlapping?tr("Пересечения — одновременная речь.","Overlaps indicate simultaneous speech."):tr("Спикеры условные.","Speaker labels are anonymous.")):overlapping?tr("Пересечения — одновременная речь; отрывки звучат как в оригинале.","Overlaps indicate simultaneous speech; excerpts play the original mix."):tr("Спикеры условные; отрывки звучат как в оригинале.","Anonymous speaker labels; excerpts play the original recording.")}</small>${timeline.id?markedIntervalRows(timeline):`<small>${tr("Выберите исходную запись, чтобы прослушать отрывки.","Select the original recording to play excerpts.")}</small>`}`:`<p class="asrEmptyText" role="status">${tr("Говорящие не найдены","No speaker turns detected")}</p>`);
}
function paintDiar(){
  const root=$("#diarDraft");if(!root)return;
  if(!diarSnapshot){root.innerHTML=`<div class="asrSection"><output id="diarNotice" class="asrError" role="alert" hidden></output>${diarNotice?`<button class="outline" onclick="refreshDiar()">${tr("Повторить","Retry")}</button>`:`<p role="status">${tr("Загрузка…","Loading…")}</p>`}</div>`;syncDiarNotice();icons();return;}
  const {draft,source,result,recent}=diarSnapshot,running=diarRunning(),oldAudio=$("#diarAudio"),same=!!oldAudio&&oldAudio.dataset.source===source?.id,timeline=markedTimeline(source,result,"diar");
  root.innerHTML=`<div class="asrSection asrSetup toolSourceCard markedSourceCard">
    ${markedSourceHeading(source,"diarFile",diarLabel(),tr("Найдите, кто говорил и когда. Метки спикеров условные.","Find who spoke when. Speaker labels are anonymous."),tr("WAV PCM16 · длительные записи","PCM16 WAV · long recordings"))}
    <output id="diarNotice" class="asrError" role="alert" hidden></output>
    ${source?`<div class="asrSource"><audio id="diarAudio" data-source="${source.id}" preload="metadata" class="markedToolAudio" aria-hidden="true" tabindex="-1" onerror="diarAudioUnavailable(this)" src="/tool-inputs/${source.id}.wav"></audio><output id="diarSourceStatus" class="asrError" role="alert" hidden></output></div>`:""}
    ${result?`<section class="toolResultCard markedResult" id="diarResult" aria-label="${tr("Говорящие","Speaker turns")}">${result.sourceId!==source?.id?`<small>${esc(result.sourceName)}</small>`:""}${diarResultMarkup(result,timeline)}</section>`:""}
    </div>${toolLayoutSettings(false)}${modelField("diar")}<small id="diarModelHint"></small>
    <div class="asrActions"><button class="primary" id="diarRun" onclick="startDiar()" ${running?"disabled":""}>${icon("users")}${tr("Разметить спикеров","Detect speakers")}</button>${diarSnapshot.activeJob?`<button id="diarCancel" class="outline" onclick="diarAction('cancel',{id:diarSnapshot.activeJob.id})">${icon("square")}${tr("Отменить","Cancel")}</button>`:""}</div>
    <output id="diarJob" class="${draft.job?.state==='error'?'asrError':''}" aria-live="polite">${esc(diarStatusText())}</output></div>
    ${recent.length?`<details class="asrRecent toolRecentCard" id="diarRecent"><summary>${tr("Последние разметки","Recent diarizations")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="diarAction('select',{id:'${r.id}'})"><span>${esc(r.sourceName)}</span><small>${tr("Спикеров","Speakers")}: ${r.speakers}</small></button>`).join("")}</details>`:""}`;
  if(same)$("#diarAudio").replaceWith(oldAudio);const player=$("#diarAudio");if(player?.error)diarAudioUnavailable(player);$("#diarFile").onchange=uploadDiar;syncDiarNotice();diarSyncModel();mountToolWaves(root,timeline);icons();
}
async function uploadDiar(e){
  const rev=++diarFileRevision,file=e.target.files?.[0];if(!file||diarBusy||diarRunning())return;
  const view=$("#diarDraft"),draftToken=diarSnapshot?.draftToken;
  if(file.size>0xffffffff+8)return setDiarNotice("Recording exceeds the standard RIFF WAV format");
  if(file.size>25*1024*1024){if(rev===diarFileRevision&&view?.isConnected&&$("#diarDraft")===view&&isDiarStudio())await diarAction("upload-wav",{file},draftToken);return;}
  try{const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(rev!==diarFileRevision||!view?.isConnected||$("#diarDraft")!==view||!isDiarStudio())return;
    if(draftToken!==diarSnapshot?.draftToken)return setDiarNotice(fileToolConflict);
    if(diarBusy||diarRunning())return;await diarAction("upload",{name:file.name,audio},draftToken);}catch(error){setDiarNotice(error.message);}
}
function startDiar(){if($("#diarRun")?.disabled)return;diarAction("start",{modelKey:modelInfo.active,sourceId:diarSnapshot.source.id});}
function exportDiar(){
  const result=diarSnapshot?.result;if(!result)return;
  const {task,operation,family,variant,modelKey,sourceId,sourceName,analysisFrames,analysis_sample_rate,timestamp_rate_source,speaker_turns,sample_rate,timing}=result;
  const name=sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_")||"speakers";
  const url=URL.createObjectURL(new Blob([JSON.stringify({task,operation,family,variant,modelKey,sourceId,sourceName,analysisFrames,analysis_sample_rate,timestamp_rate_source,speaker_turns,sample_rate,timing},null,2)+"\n"],{type:"application/json"}));
  const link=document.createElement("a");link.href=url;link.download=name+"-speakers.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
