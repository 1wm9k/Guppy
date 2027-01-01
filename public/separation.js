// Whole-file speech separation: one original recording, one pair of distinct
// registered WAV owners. Lane numbers are not persistent speaker identities.
let separationSnapshot,separationPoll,separationBusy=false,separationReading=false,separationRevision=0,separationFileRevision=0,separationNotice,separationFocusId;
const separationMissingSources=new Set(),separationMissingOutputs=new Set(),separationDownloading=new Set();
const separationLanes=["speaker_1","speaker_2"];
const separationLabel=()=>tr("Разделение речи","Speech separation");
const separationLaneNumber=lane=>lane==="speaker_1"?1:2;
const separationLaneLabel=lane=>tr("Дорожка ","Track ")+separationLaneNumber(lane);
const separationId=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const separationRunning=()=>["running","cancelling"].includes(separationSnapshot?.draft?.job?.state);
const separationSourceMissing=()=>!!(separationSnapshot?.sourceUnavailable||separationMissingSources.has(separationSnapshot?.source?.id));
const separationOutput=lane=>separationSnapshot?.result?.outputs?.find(o=>o.lane===lane&&separationId(o.id));
const separationOutputMissing=lane=>!!(separationSnapshot?.resultUnavailable||separationSnapshot?.outputUnavailable?.[lane]||!separationOutput(lane)||separationMissingOutputs.has(separationOutput(lane)?.id));
const separationConflict="Speech separation draft changed; retry selection",separationSourceChanged="Recording changed; choose the original file again";
function separationError(message){
  const known={
    "Generation stop could not be confirmed; check server":["Состояние сервера не подтверждено. Проверьте его перед повтором","Engine state unconfirmed. Check the engine before retrying"],
    "Choose a valid PCM16 WAV recording":["Выберите корректный WAV PCM16","Choose a valid PCM16 WAV recording"],
    "Recording exceeds the standard RIFF WAV format":["Запись превышает предел формата RIFF WAV","Recording exceeds the standard RIFF WAV format"],
    "Not enough disk space for the recording and result":["Недостаточно места на диске для записи и результата","Not enough disk space for the recording and result"],
    "Not enough available RAM for the native long audio operation":["Недостаточно доступной RAM для обработки этой записи","Not enough available RAM for the native long audio operation"],
    "Result exceeds the standard RIFF WAV format; split the recording explicitly":["Результат не помещается в формат RIFF WAV. Разделите запись вручную","Result exceeds the standard RIFF WAV format; split the recording explicitly"],
    "Recording is too short for the native separation sample rate":["Запись слишком короткая для частоты модели","Recording is too short for the native separation sample rate"],
    "Recording is shorter than one native Overtone analysis window":["Запись короче одного окна анализа Overtone (≈ 43 мс)","Recording is shorter than one native Overtone analysis window (≈ 43 ms)"],
    "Native audio request interrupted; check server before retrying":["Связь с моделью прервана. Проверьте сервер перед повтором","Native audio request interrupted; check server before retrying"],
    "Select and load a speech separation model":["Выберите и загрузите модель разделения речи","Choose and load a speech separation model"],
    "Speech separation requires a recording from 0.5 to 6 seconds":["Выберите запись от 0,5 до 6 секунд","Choose a recording from 0.5 to 6 seconds"],
    "Choose a recording containing speech, not silence":["Выберите запись с речью, а не тишину","Choose a recording containing speech, not silence"],
    "Choose a recording first":["Сначала выберите запись","Choose a recording first"],
    "Choose a valid PCM16 WAV file up to 25 MB":["Выберите корректный WAV PCM16","Choose a valid PCM16 WAV recording"],
    [separationSourceChanged]:["Запись изменилась. Выберите WAV заново","Recording changed. Choose WAV again"],
    [separationConflict]:["Выбор изменился. Проверьте запись и повторите действие","Selection changed. Check the recording and retry"],
    "Speech separation in progress":["Разделение уже идёт","Speech separation is already running"],
    "Speech separation interrupted; retry":["Разделение прервано. Повторите запрос","Separation interrupted. Retry"],
    "Speech separation model changed":["Модель изменилась. Повторите запрос","Model changed. Retry"],
    "Speech separation cancelled":["Разделение отменено","Separation cancelled"],
    "Invalid separation WAV":["Некорректный WAV результата","Invalid separation WAV"],
    "Expected exactly two separation tracks":["Модель должна вернуть две дорожки","Expected exactly two separation tracks"],
    "Invalid separation response":["Некорректный ответ модели","Invalid separation response"],
    "Invalid separation track":["Некорректная дорожка","Invalid separation track"],
    "Unexpected separation track format or length":["Некорректный формат или длина дорожки","Unexpected separation track format or length"],
    "Separation response is too large":["Ответ модели слишком большой","Separation response is too large"],
    "Speech separation failed":["Не удалось разделить речь","Speech separation failed"],
    "Separated tracks unavailable":["Дорожки недоступны. Повторите разделение","Tracks unavailable. Run separation again"],
    "Unknown separation recording":["Запись или результат недоступны","Recording or result unavailable"],
    "Unknown speech separation":["Операция недоступна. Обновите состояние","Job unavailable. Refresh status"],
    "Could not save speech separation state":["Не удалось сохранить состояние разделения","Could not save speech separation state"],
    "Unsupported speech separation option":["Неподдерживаемый параметр разделения","Unsupported speech separation option"],
  };
  if(Object.hasOwn(known,message))return tr(...known[message]);
  if(["Busy","File exceeds 25 MB"].includes(message))return asrMessage(message);
  return tr("Не удалось выполнить операцию. Проверьте запись и повторите попытку.","Operation failed. Check the recording and try again.");
}
function syncSeparationNotice(){const box=$("#separationNotice");if(box){box.textContent=separationNotice?separationError(separationNotice.message):"";box.hidden=!separationNotice;}}
function setSeparationNotice(message,kind="action"){separationNotice=message?{message,kind}:undefined;if(isSeparationStudio()){if(!separationSnapshot&&message)paintSeparation();else syncSeparationNotice();}}
function separationFailure(message){if(message===separationSourceChanged&&separationSnapshot?.source)separationMissingSources.add(separationSnapshot.source.id);}
function separationAudioUnavailable(audio,lane){
  if(!audio.isConnected||audio.error?.code===1)return;
  if(separationLanes.includes(lane)&&audio.dataset.source===separationOutput(lane)?.id)separationMissingOutputs.add(audio.dataset.source);
  else if(lane==="source"&&audio.dataset.source===separationSnapshot?.source?.id)separationMissingSources.add(audio.dataset.source);
  separationSyncModel();
}
function pauseOtherSeparationAudio(audio){for(const other of $$("#separationDraft audio"))if(other!==audio)other.pause();}
function separationPage(){
  if(separationReading){++separationFileRevision;separationReading=false;}
  separationFocusId=undefined;
  ws.innerHTML=`<section class="asrStudio separationWorkspace"><div class="asrContent"><div id="separationDraft" class="toolLayout" role="region" aria-label="${separationLabel()}"></div></div></section>`;
  paintSeparation();refreshSeparation();
}
function separationApply(next,recheck=false){
  const wasRunning=separationRunning(),changed=JSON.stringify(next)!==JSON.stringify(separationSnapshot);
  const newResult=wasRunning&&next.draft.job?.state==="ready"&&next.result?.id&&next.result.id!==separationSnapshot?.result?.id;
  separationSnapshot=next;
  if(recheck){if(!next.sourceUnavailable)separationMissingSources.delete(next.source?.id);for(const lane of separationLanes)if(!next.outputUnavailable?.[lane])separationMissingOutputs.delete(separationOutput(lane)?.id);}
  const job=next.draft.job;if(job?.state==="error"&&job.sourceId===next.draft.sourceId)separationFailure(job.error);
  if((changed||recheck)&&isSeparationStudio()){paintSeparation();if(newResult)$("#separationResult")?.scrollIntoView({block:"nearest"});}
  clearTimeout(separationPoll);if(separationRunning())separationPoll=setTimeout(refreshSeparation,750);else if(wasRunning)refreshModel().catch(()=>{});
}
async function refreshSeparation(){
  clearTimeout(separationPoll);if(separationBusy)return;const rev=++separationRevision;
  try{const next=await api("tools/separation");if(rev===separationRevision){if(separationNotice?.kind==="refresh")setSeparationNotice();separationApply(next);return next;}}
  catch(e){if(rev!==separationRevision)return;if(!separationNotice||separationNotice.kind==="refresh")setSeparationNotice(e.message,"refresh");if(separationRunning())separationPoll=setTimeout(refreshSeparation,3000);}
}
async function separationAction(action,body,expectedToken=separationSnapshot?.draftToken){
  if(separationBusy||separationReading||!expectedToken)return;
  if(expectedToken!==separationSnapshot?.draftToken){setSeparationNotice(separationConflict);return refreshSeparation();}
  if(action==="select")++separationFileRevision;
  const priorFocus=$("#separationDraft")?.contains(document.activeElement)?document.activeElement.id:null;
  separationBusy=true;++separationRevision;clearTimeout(separationPoll);separationSyncModel();if(priorFocus)separationFocusId=priorFocus;let refreshNeeded=false;
  try{let next;if(action==="upload-wav"){const params=new URLSearchParams({name:body.file.name,draftToken:expectedToken}),response=await fetch("/api/tools/separation/upload-wav?"+params,{method:"POST",headers:{"Content-Type":"audio/wav"},body:body.file});next=await response.json();if(!response.ok)throw Error(next.error||"Upload failed");}else next=await api("tools/separation/"+action,{...body,draftToken:expectedToken});setSeparationNotice();separationApply(next,action==="select");}
  catch(e){separationFailure(e.message);setSeparationNotice(e.message);refreshNeeded=true;}
  finally{separationBusy=false;separationSyncModel();clearTimeout(separationPoll);if(refreshNeeded)void refreshSeparation();else if(separationRunning())separationPoll=setTimeout(refreshSeparation,500);refreshModel().catch(()=>{});}
}
function separationStatusText(){
  const job=separationSnapshot?.draft?.job;
  if(job?.state==="running")return tr("Разделяем речь…","Separating speech…");
  if(job?.state==="cancelling")return tr("Отмена · ждём завершения запроса","Cancelling · waiting for the current request");
  if(job?.state==="cancelled")return tr("Разделение отменено","Separation cancelled");
  if(job?.state==="error")return separationError(job.error);
  if(job?.state==="ready"){
    const missing=separationLanes.filter(separationOutputMissing).length;
    return missing===2?tr("Результат недоступен","Result unavailable"):missing===1?tr("Одна дорожка недоступна","One track unavailable"):tr("Разделение готово","Separation complete");
  }
  return "";
}
function separationSyncModel(){
  if(!isSeparationStudio()||!$("#separationRun"))return;
  const field=$("#separationDraft .modelField"),item=taskModels("sep").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const key=JSON.stringify([item?.id,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if(field&&field.dataset.key!==key){field.outerHTML=modelField("sep");$("#separationDraft .modelField").dataset.key=key;icons();}
  const ready=!!item&&item.id===modelInfo?.active&&modelInfo.ready&&!modelInfo.external&&!modelInfo.changing,working=separationRunning()||separationBusy||separationReading;
  $("#separationRun").disabled=working||!ready||!separationSnapshot?.source||separationSourceMissing()||locked()||generationRecoveryBlocked();
  $("#separationFile").disabled=working;
  const sourceStatus=$("#separationSourceStatus"),player=$("#separationSourceAudio"),missingSource=separationSourceMissing();
  sourceStatus.hidden=!missingSource;sourceStatus.textContent=missingSource?tr("Запись недоступна · выберите WAV заново","Recording unavailable · choose WAV again"):"";
  if(player&&missingSource){player.pause();player.hidden=true;}syncToolWaveAvailability(player,missingSource);
  for(const lane of separationLanes){
    const number=separationLaneNumber(lane),status=$("#separationTrackStatus"+number),audio=$("#separationTrackAudio"+number),button=$("#separationExport"+number),missing=separationOutputMissing(lane);
    if(status){status.hidden=!missing;status.textContent=missing?tr("Дорожка недоступна","Track unavailable"):"";}
    if(audio&&missing){audio.pause();audio.hidden=true;}syncToolWaveAvailability(audio,missing);if(button)button.disabled=missing||separationDownloading.has(separationOutput(lane)?.id);
  }
  const job=$("#separationJob");job.textContent=separationStatusText();job.classList.toggle("asrError",separationSnapshot.draft.job?.state==="error"||separationSnapshot.draft.job?.state==="ready"&&separationLanes.some(separationOutputMissing));
  if($("#separationCancel"))$("#separationCancel").disabled=separationBusy||separationSnapshot.draft.job?.state==="cancelling";
  for(const button of $$("#separationRecent button"))button.disabled=working;
  $("#separationModelHint").textContent=generationRecoveryBlocked()?recoveryDetail():modelInfo?.external?tr("Для разделения речи нужна локальная модель в Guppy.","Speech separation requires a locally managed model in Guppy."):
    ready?tr("Готова · локально на CPU","Ready · local CPU"):item&&modelInfo?.changing?tr("Модель загружается…","Loading model…"):tr("Выберите и загрузите модель разделения речи.","Choose and load a speech separation model.");
  if(separationFocusId){
    if(document.activeElement!==document.body&&document.activeElement.id!==separationFocusId){separationFocusId=undefined;return;}
    let target=$("#"+separationFocusId);
    if(separationFocusId==="separationRun"&&separationRunning())target=$("#separationCancel");
    if(separationFocusId==="separationCancel"&&separationSnapshot.draft.job?.state==="cancelling")target=$("#separationJob");
    if(separationFocusId==="separationCancel"&&!separationRunning())target=$("#separationRun");
    if(target&&!target.disabled){target.focus({preventScroll:true});separationFocusId=undefined;}
  }
}
function separationAudioMeta(item){return `${mediaDuration(item.duration)} · ${item.rate/1000} ${tr("кГц","kHz")} · ${item.channels===1?tr("моно","mono"):tr("стерео","stereo")}`;}
function separationTrack(lane){
  const output=separationOutput(lane),number=separationLaneNumber(lane),label=separationLaneLabel(lane);
  return `<section class="separationTrack" aria-label="${label}"><strong>${label}</strong>${output?`<small>${separationAudioMeta(output)} · ${weight(output.size)}</small>`:""}
    ${output&&!separationOutputMissing(lane)?`<audio id="separationTrackAudio${number}" data-source="${output.id}" aria-label="${label}" controls preload="metadata" onplay="pauseOtherSeparationAudio(this)" onerror="separationAudioUnavailable(this,'${lane}')" src="/tool-outputs/${output.id}.wav"></audio>`:""}
    <output id="separationTrackStatus${number}" class="asrError" role="alert" hidden></output>
    <div class="asrActions"><button class="outline" id="separationExport${number}" aria-label="${tr("Скачать WAV","Download WAV")} · ${label}" onclick="exportSeparation('${lane}')">${icon("download")}${tr("Скачать WAV","Download WAV")}</button></div></section>`;
}
function separationResultMarkup(result){
  if(!result)return separationSnapshot.resultUnavailable?`<div class="asrSection toolResultCard" id="separationResult"><h2>${tr("Результат разделения","Separation result")}</h2><output class="asrError" role="alert">${separationError("Separated tracks unavailable")}</output></div>`:"";
  return `<div class="asrSection toolResultCard" id="separationResult"><h2>${tr("Результат разделения","Separation result")}</h2><small>${esc(result.sourceName)}</small>
    <div class="toolPair">${separationLanes.map(separationTrack).join("")}</div>
    <small>${result.options?.audio_chunk_duration_sec>0?tr("Две дорожки, не идентификация говорящих. Между окнами говорящие могут менять дорожки. Оригинал сохранён.","Two tracks, not speaker identities. Speakers may swap tracks between windows. Original preserved."):tr("Это две дорожки, не идентификация говорящих. Одна из них может быть пустой. Оригинал сохранён без изменений.","These are two tracks, not speaker identities. One may be silent. The original remains unchanged.")}</small></div>`;
}
function paintSeparation(){
  const root=$("#separationDraft");if(!root)return;
  if(!separationSnapshot){root.innerHTML=`<div class="asrSection"><output id="separationNotice" class="asrError" role="alert" hidden></output>${separationNotice?`<button class="outline" onclick="refreshSeparation()">${tr("Повторить","Retry")}</button>`:`<p role="status">${tr("Загрузка…","Loading…")}</p>`}</div>`;syncSeparationNotice();icons();return;}
  const {draft,source,result}=separationSnapshot,recent=(separationSnapshot.recent||[]).filter(r=>separationId(r?.id)).slice(0,40),running=separationRunning(),oldAudio=Array.from(root.querySelectorAll("audio"));
  const focused=root.contains(document.activeElement)?document.activeElement.id:null,oldRecent=$("#separationRecent")?.open;if(focused)separationFocusId=focused;
  root.innerHTML=`<div class="asrSection asrSetup toolSourceCard"><h2>${separationLabel()}</h2><small>${tr("Разделите смешанную речь на две отдельные аудиодорожки.","Separate mixed speech into two audio tracks.")}</small>
    <label class="asrFile toolUpload ${source?"":"toolUploadEmpty"}"><span>${tr("Исходная запись","Source recording")} · PCM16 WAV · ${tr("длительные записи","long recordings")}</span><span class="asrChooseFile">${icon("upload")}${source?tr("Заменить WAV","Replace WAV"):tr("Выбрать WAV","Choose WAV")}<input type="file" id="separationFile" aria-label="${tr("Исходная запись","Source recording")} · WAV" accept=".wav,audio/wav,audio/x-wav"></span></label>
    ${source?`<div class="asrSource"><strong>${esc(source.name)}</strong><small>${separationAudioMeta(source)} · ${weight(source.size)}</small>${separationSourceMissing()?"":`<audio id="separationSourceAudio" data-source="${source.id}" aria-label="${tr("Исходная запись","Source recording")}" preload="metadata" controls onplay="pauseOtherSeparationAudio(this)" onerror="separationAudioUnavailable(this,'source')" src="/tool-inputs/${source.id}.wav"></audio>`}</div>`:""}
    <output id="separationSourceStatus" class="asrError" role="alert" hidden></output><output id="separationNotice" class="asrError" role="alert" hidden></output>
    </div>${toolLayoutSettings(false)}${modelField("sep")}<small id="separationModelHint"></small>
    <div class="asrActions"><button class="primary" id="separationRun" onclick="startSeparation()" disabled>${icon("audio-lines")}${tr("Разделить речь","Separate speech")}</button>${running?`<button id="separationCancel" class="outline" onclick="separationAction('cancel',{id:separationSnapshot.draft.job.id})">${icon("square")}${tr("Отменить","Cancel")}</button>`:""}</div>
    <output id="separationJob" tabindex="-1" aria-live="polite">${esc(separationStatusText())}</output></div>
    ${separationResultMarkup(result)}
    ${recent.length?`<details class="asrRecent toolRecentCard" id="separationRecent" ${oldRecent?"open":""}><summary>${tr("Последние разделения","Recent separations")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="separationAction('select',{id:'${r.id}'})"><span>${esc(r.sourceName)}</span><small>${mediaDuration(r.duration)} · ${mediaDate(r.time)}</small></button>`).join("")}</details>`:""}`;
  for(const old of oldAudio){
    const current=$("#"+old.id);
    if(current&&old.dataset.source===current.dataset.source&&!old.error){old.hidden=false;current.replaceWith(old);}else old.pause();
  }
  $("#separationFile").onchange=uploadSeparation;syncSeparationNotice();separationSyncModel();mountToolWaves(root);icons();
}
async function uploadSeparation(e){
  const file=e.target.files?.[0];if(!file||separationBusy||separationReading||separationRunning())return;
  const rev=++separationFileRevision,view=$("#separationDraft"),draftToken=separationSnapshot?.draftToken;
  const stillCurrent=()=>rev===separationFileRevision&&view?.isConnected&&$("#separationDraft")===view&&isSeparationStudio();
  if(file.size>0xffffffff+8)return setSeparationNotice("Recording exceeds the standard RIFF WAV format");
  if(file.size>25*1024*1024){if(stillCurrent())await separationAction("upload-wav",{file},draftToken);return;}
  separationReading=true;separationSyncModel();
  try{const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(!stillCurrent()||separationBusy||separationRunning())return;separationReading=false;await separationAction("upload",{name:file.name,audio},draftToken);
  }catch(error){if(stillCurrent())setSeparationNotice(error.message);}
  finally{if(rev===separationFileRevision){separationReading=false;separationSyncModel();}}
}
function startSeparation(){if($("#separationRun")?.disabled)return;separationAction("start",{modelKey:modelInfo.active,sourceId:separationSnapshot.source.id});}
async function exportSeparation(lane){
  const result=separationSnapshot?.result,output=separationOutput(lane);
  if(!separationLanes.includes(lane)||!result||!output||separationOutputMissing(lane)||separationDownloading.has(output.id))return;
  separationDownloading.add(output.id);separationSyncModel();
  try{
    // Capture the exact clicked WAV owner. Never request the pair result ID
    // or fall back to another track, even if the user changes selection.
    if(output.size>25*1024*1024){
      const href="/tool-outputs/"+output.id+".wav",response=await fetch(href,{cache:"no-store",headers:{Range:"bytes=0-0"}});
      const ok=response.status===206&&response.headers.get("content-range")==="bytes 0-0/"+output.size&&response.headers.get("content-type")?.startsWith("audio/wav");await response.body?.cancel().catch(()=>{});if(!ok)throw Error();
      const name=result.sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(0,120).trim()||"recording",link=document.createElement("a");link.href=href;link.download=name+"-track-"+separationLaneNumber(lane)+".wav";link.click();return;
    }
    const response=await fetch("/tool-outputs/"+output.id+".wav",{cache:"no-store"});
    if(!response.ok||!response.headers.get("content-type")?.startsWith("audio/wav"))throw Error();
    const blob=await response.blob();if(blob.size!==output.size)throw Error();
    const url=URL.createObjectURL(blob),name=result.sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(0,120).trim()||"recording";
    const link=document.createElement("a");link.href=url;link.download=name+"-track-"+separationLaneNumber(lane)+".wav";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }catch{separationMissingOutputs.add(output.id);}
  finally{separationDownloading.delete(output.id);separationSyncModel();}
}
async function selectSeparationFromLibrary(id){
  const view=$("#separationDraft"),next=await refreshSeparation();
  if(!next||!view?.isConnected||$("#separationDraft")!==view||!isSeparationStudio())return;
  if(separationBusy||separationRunning()){setSeparationNotice("Speech separation in progress");return;}
  await separationAction("select",{id},next.draftToken);
}
