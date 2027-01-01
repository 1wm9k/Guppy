// Whole-file audio restoration: one original recording and one exact
// independently registered derived 48 kHz stereo WAV.
let restorationSnapshot,restorationPoll,restorationBusy=false,restorationReading=false,restorationRevision=0,restorationFileRevision=0,restorationNotice,restorationFocusId;
const restorationMissingSources=new Set(),restorationMissingOutputs=new Set(),restorationDownloading=new Set();
const restorationLabel=()=>tr("Восстановление аудио","Audio restoration");
const restorationId=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const restorationRunning=()=>["running","cancelling"].includes(restorationSnapshot?.draft?.job?.state);
const restorationSourceMissing=()=>!!(restorationSnapshot?.sourceUnavailable||restorationMissingSources.has(restorationSnapshot?.source?.id));
const restorationOutput=()=>{const r=restorationSnapshot?.result;return restorationId(r?.id)&&r.output?.id===r.id?r.output:null;};
const restorationOutputMissing=()=>!!(restorationSnapshot?.resultUnavailable||restorationSnapshot?.outputUnavailable||!restorationOutput()||restorationMissingOutputs.has(restorationOutput()?.id));
const restorationConflict="Audio restoration draft changed; retry selection",restorationSourceChanged="Recording changed; choose the original file again";
function restorationError(message){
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
    "Select and load an audio restoration model":["Выберите и загрузите модель восстановления","Choose and load an audio restoration model"],
    "Audio restoration requires a recording from 0.5 to 6 seconds":["Выберите запись от 0,5 до 6 секунд","Choose a recording from 0.5 to 6 seconds"],
    "Choose a recording first":["Сначала выберите запись","Choose a recording first"],
    "Choose a valid PCM16 WAV file up to 25 MB":["Выберите корректный WAV PCM16","Choose a valid PCM16 WAV recording"],
    [restorationSourceChanged]:["Запись изменилась. Выберите WAV заново","Recording changed. Choose WAV again"],
    [restorationConflict]:["Выбор изменился. Проверьте запись и повторите действие","Selection changed. Check the recording and retry"],
    "Audio restoration in progress":["Восстановление уже идёт","Audio restoration is already running"],
    "Audio restoration interrupted; retry":["Восстановление прервано. Повторите запрос","Restoration interrupted. Retry"],
    "Audio restoration model changed":["Модель изменилась. Повторите запрос","Model changed. Retry"],
    "Audio restoration cancelled":["Восстановление отменено","Restoration cancelled"],
    "Invalid restoration WAV":["Некорректный WAV результата","Invalid restoration WAV"],
    "Invalid restoration response":["Некорректный ответ модели","Invalid restoration response"],
    "Unexpected restoration audio format or length":["Некорректный формат или длина результата","Unexpected restoration audio format or length"],
    "Restoration response is too large":["Ответ модели слишком большой","Restoration response is too large"],
    "Audio restoration failed":["Не удалось восстановить аудио","Audio restoration failed"],
    "Restored recording unavailable":["Результат недоступен. Повторите восстановление","Result unavailable. Run restoration again"],
    "Unknown restoration recording":["Запись или результат недоступны","Recording or result unavailable"],
    "Unknown audio restoration":["Операция недоступна. Обновите состояние","Job unavailable. Refresh status"],
    "Could not save audio restoration state":["Не удалось сохранить состояние восстановления","Could not save audio restoration state"],
    "Unsupported audio restoration option":["Неподдерживаемый параметр восстановления","Unsupported audio restoration option"],
  };
  if(Object.hasOwn(known,message))return tr(...known[message]);
  if(["Busy","File exceeds 25 MB"].includes(message))return asrMessage(message);
  return tr("Не удалось выполнить операцию. Проверьте запись и повторите попытку.","Operation failed. Check the recording and try again.");
}
function syncRestorationNotice(){const box=$("#restorationNotice");if(box){box.textContent=restorationNotice?restorationError(restorationNotice.message):"";box.hidden=!restorationNotice;}}
function setRestorationNotice(message,kind="action"){restorationNotice=message?{message,kind}:undefined;if(isRestorationStudio()){if(!restorationSnapshot&&message)paintRestoration();else syncRestorationNotice();}}
function restorationFailure(message){if(message===restorationSourceChanged&&restorationSnapshot?.source)restorationMissingSources.add(restorationSnapshot.source.id);}
function restorationAudioUnavailable(audio,lane){
  if(!audio.isConnected||audio.error?.code===1)return;
  if(lane==="output"&&audio.dataset.source===restorationOutput()?.id)restorationMissingOutputs.add(audio.dataset.source);
  else if(lane==="source"&&audio.dataset.source===restorationSnapshot?.source?.id)restorationMissingSources.add(audio.dataset.source);
  restorationSyncModel();
}
function pauseOtherRestorationAudio(audio){for(const other of $$("#restorationDraft audio"))if(other!==audio)other.pause();}
function restorationPage(){
  if(restorationReading){++restorationFileRevision;restorationReading=false;}
  restorationFocusId=undefined;
  ws.innerHTML=`<section class="asrStudio restorationWorkspace"><div class="asrContent"><div id="restorationDraft" class="toolLayout" role="region" aria-label="${restorationLabel()}"></div></div></section>`;
  paintRestoration();refreshRestoration();
}
function restorationApply(next,recheck=false){
  const wasRunning=restorationRunning(),changed=JSON.stringify(next)!==JSON.stringify(restorationSnapshot);
  const newResult=wasRunning&&next.draft.job?.state==="ready"&&next.result?.id&&next.result.id!==restorationSnapshot?.result?.id;
  restorationSnapshot=next;
  if(recheck){if(!next.sourceUnavailable)restorationMissingSources.delete(next.source?.id);if(!next.outputUnavailable)restorationMissingOutputs.delete(restorationOutput()?.id);}
  const job=next.draft.job;if(job?.state==="error"&&job.sourceId===next.draft.sourceId)restorationFailure(job.error);
  if((changed||recheck)&&isRestorationStudio()){paintRestoration();if(newResult)$("#restorationResult")?.scrollIntoView({block:"nearest"});}
  clearTimeout(restorationPoll);if(restorationRunning())restorationPoll=setTimeout(refreshRestoration,750);else if(wasRunning)refreshModel().catch(()=>{});
}
async function refreshRestoration(){
  clearTimeout(restorationPoll);if(restorationBusy)return;const rev=++restorationRevision;
  try{const next=await api("tools/restoration");if(rev===restorationRevision){if(restorationNotice?.kind==="refresh")setRestorationNotice();restorationApply(next);return next;}}
  catch(e){if(rev!==restorationRevision)return;if(!restorationNotice||restorationNotice.kind==="refresh")setRestorationNotice(e.message,"refresh");if(restorationRunning())restorationPoll=setTimeout(refreshRestoration,3000);}
}
async function restorationAction(action,body,expectedToken=restorationSnapshot?.draftToken){
  if(restorationBusy||restorationReading||!expectedToken)return;
  if(expectedToken!==restorationSnapshot?.draftToken){setRestorationNotice(restorationConflict);return refreshRestoration();}
  if(action==="select")++restorationFileRevision;
  const priorFocus=$("#restorationDraft")?.contains(document.activeElement)?document.activeElement.id:null;
  restorationBusy=true;++restorationRevision;clearTimeout(restorationPoll);restorationSyncModel();if(priorFocus)restorationFocusId=priorFocus;let refreshNeeded=false;
  try{let next;if(action==="upload-wav"){const params=new URLSearchParams({name:body.file.name,draftToken:expectedToken}),response=await fetch("/api/tools/restoration/upload-wav?"+params,{method:"POST",headers:{"Content-Type":"audio/wav"},body:body.file});next=await response.json();if(!response.ok)throw Error(next.error||"Upload failed");}else next=await api("tools/restoration/"+action,{...body,draftToken:expectedToken});setRestorationNotice();restorationApply(next,action==="select");}
  catch(e){restorationFailure(e.message);setRestorationNotice(e.message);refreshNeeded=true;}
  finally{restorationBusy=false;restorationSyncModel();clearTimeout(restorationPoll);if(refreshNeeded)void refreshRestoration();else if(restorationRunning())restorationPoll=setTimeout(refreshRestoration,500);refreshModel().catch(()=>{});}
}
function restorationStatusText(){
  const job=restorationSnapshot?.draft?.job;
  if(job?.state==="running")return tr("Восстанавливаем аудио…","Restoring audio…");
  if(job?.state==="cancelling")return tr("Отмена · ждём завершения запроса","Cancelling · waiting for the current request");
  if(job?.state==="cancelled")return tr("Восстановление отменено","Restoration cancelled");
  if(job?.state==="error")return restorationError(job.error);
  if(job?.state==="ready")return restorationOutputMissing()?tr("Результат недоступен","Result unavailable"):tr("Восстановление готово","Restoration complete");
  return "";
}
function restorationSyncModel(){
  if(!isRestorationStudio()||!$("#restorationRun"))return;
  const field=$("#restorationDraft .modelField"),item=taskModels("restore").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const key=JSON.stringify([item?.id,item?.integrity,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if(field&&field.dataset.key!==key){field.outerHTML=modelField("restore");$("#restorationDraft .modelField").dataset.key=key;icons();}
  const ready=!!item&&item.id===modelInfo?.active&&modelInfo.ready&&!modelInfo.external&&!modelInfo.changing&&modelInfo.task==="s2s"&&item.integrity==="verified",working=restorationRunning()||restorationBusy||restorationReading;
  $("#restorationRun").disabled=working||!ready||!restorationSnapshot?.source||restorationSourceMissing()||locked()||generationRecoveryBlocked();
  $("#restorationFile").disabled=working;
  const sourceStatus=$("#restorationSourceStatus"),player=$("#restorationSourceAudio"),missingSource=restorationSourceMissing();
  sourceStatus.hidden=!missingSource;sourceStatus.textContent=missingSource?tr("Запись недоступна · выберите WAV заново","Recording unavailable · choose WAV again"):"";
  if(player&&missingSource){player.pause();player.hidden=true;}syncToolWaveAvailability(player,missingSource);
  const outputStatus=$("#restorationOutputStatus"),audio=$("#restorationOutputAudio"),button=$("#restorationExport"),missing=restorationOutputMissing();
  if(outputStatus){outputStatus.hidden=!missing;outputStatus.textContent=missing?tr("Результат недоступен · повторите обработку","Result unavailable · run restoration again"):"";}
  if(audio&&missing){audio.pause();audio.hidden=true;}syncToolWaveAvailability(audio,missing);if(button)button.disabled=missing||restorationDownloading.has(restorationOutput()?.id);
  const job=$("#restorationJob");job.textContent=restorationStatusText();job.classList.toggle("asrError",restorationSnapshot.draft.job?.state==="error"||restorationSnapshot.draft.job?.state==="ready"&&restorationOutputMissing());
  if($("#restorationCancel"))$("#restorationCancel").disabled=restorationBusy||restorationSnapshot.draft.job?.state==="cancelling";
  for(const button of $$("#restorationRecent button"))button.disabled=working;
  $("#restorationModelHint").textContent=generationRecoveryBlocked()?recoveryDetail():modelInfo?.external?tr("Для восстановления нужна локальная модель в Guppy.","Audio restoration requires a locally managed model in Guppy."):
    ready?tr("Готова · локально на CPU","Ready · local CPU"):item&&modelInfo?.changing?tr("Модель загружается…","Loading model…"):item&&item.integrity==="invalid"?tr("Проверьте или восстановите модель в разделе «Модели».","Verify or repair the model in Models."):tr("Выберите и загрузите модель восстановления.","Choose and load an audio restoration model.");
  if(restorationFocusId){
    if(document.activeElement!==document.body&&document.activeElement.id!==restorationFocusId){restorationFocusId=undefined;return;}
    let target=$("#"+restorationFocusId);
    if(restorationFocusId==="restorationRun"&&restorationRunning())target=$("#restorationCancel");
    if(restorationFocusId==="restorationCancel"&&restorationSnapshot.draft.job?.state==="cancelling")target=$("#restorationJob");
    if(restorationFocusId==="restorationCancel"&&!restorationRunning())target=$("#restorationRun");
    if(target&&!target.disabled){target.focus({preventScroll:true});restorationFocusId=undefined;}
  }
}
function restorationAudioMeta(item){return `${mediaDuration(item.duration)} · ${item.rate/1000} ${tr("кГц","kHz")} · ${item.channels===1?tr("моно","mono"):tr("стерео","stereo")}`;}
function restorationResultMarkup(result){
  if(!result)return restorationSnapshot.resultUnavailable?`<div class="asrSection toolResultCard" id="restorationResult"><h2>${tr("Результат восстановления","Restoration result")}</h2><output class="asrError" role="alert">${restorationError("Restored recording unavailable")}</output></div>`:"";
  const output=restorationOutput();
  return `<div class="asrSection toolResultCard" id="restorationResult"><h2>${tr("Результат восстановления","Restoration result")}</h2><div class="asrSource"><strong>${esc(result.sourceName)}</strong>
    ${output?`<small>${restorationAudioMeta(output)} · ${weight(output.size)}</small>`:""}
    ${output&&!restorationOutputMissing()?`<audio id="restorationOutputAudio" data-source="${output.id}" aria-label="${tr("Восстановленная запись","Restored recording")}" controls preload="metadata" onplay="pauseOtherRestorationAudio(this)" onerror="restorationAudioUnavailable(this,'output')" src="/tool-outputs/${output.id}.wav"></audio>`:""}
    <output id="restorationOutputStatus" class="asrError" role="alert" hidden></output></div>
    <small>${tr("Оригинал сохранён без изменений.","The original remains unchanged.")}</small>
    <div class="asrActions"><button class="outline" id="restorationExport" onclick="exportRestoration()">${icon("download")}${tr("Скачать WAV","Download WAV")}</button></div></div>`;
}
function paintRestoration(){
  const root=$("#restorationDraft");if(!root)return;
  if(!restorationSnapshot){root.innerHTML=`<div class="asrSection"><output id="restorationNotice" class="asrError" role="alert" hidden></output>${restorationNotice?`<button class="outline" onclick="refreshRestoration()">${tr("Повторить","Retry")}</button>`:`<p role="status">${tr("Загрузка…","Loading…")}</p>`}</div>`;syncRestorationNotice();icons();return;}
  const {draft,source,result}=restorationSnapshot,recent=(restorationSnapshot.recent||[]).filter(r=>restorationId(r?.id)).slice(0,40),running=restorationRunning(),oldAudio=Array.from(root.querySelectorAll("audio"));
  const focused=root.contains(document.activeElement)?document.activeElement.id:null,oldRecent=$("#restorationRecent")?.open;if(focused)restorationFocusId=focused;
  root.innerHTML=`<div class="asrSection asrSetup toolSourceCard"><h2>${restorationLabel()}</h2><small>${tr("Экспериментальное восстановление полосы частот аудио; возможны артефакты.","Experimental audio bandwidth restoration; artifacts are possible.")}</small>
    <label class="asrFile toolUpload ${source?"":"toolUploadEmpty"}"><span>${tr("Исходная запись","Source recording")} · PCM16 WAV · ${tr("длительные записи","long recordings")}</span><span class="asrChooseFile">${icon("upload")}${source?tr("Заменить WAV","Replace WAV"):tr("Выбрать WAV","Choose WAV")}<input type="file" id="restorationFile" aria-label="${tr("Исходная запись","Source recording")} · WAV" accept=".wav,audio/wav,audio/x-wav"></span></label>
    ${source?`<div class="asrSource"><strong>${esc(source.name)}</strong><small>${restorationAudioMeta(source)} · ${weight(source.size)}</small>${restorationSourceMissing()?"":`<audio id="restorationSourceAudio" data-source="${source.id}" aria-label="${tr("Исходная запись","Source recording")}" preload="metadata" controls onplay="pauseOtherRestorationAudio(this)" onerror="restorationAudioUnavailable(this,'source')" src="/tool-inputs/${source.id}.wav"></audio>`}</div>`:""}
    <output id="restorationSourceStatus" class="asrError" role="alert" hidden></output><output id="restorationNotice" class="asrError" role="alert" hidden></output>
    </div>${toolLayoutSettings(false)}${modelField("restore")}<small id="restorationModelHint"></small>
    <div class="asrActions"><button class="primary" id="restorationRun" onclick="startRestoration()" disabled>${icon("audio-lines")}${tr("Восстановить аудио","Restore audio")}</button>${running?`<button id="restorationCancel" class="outline" onclick="restorationAction('cancel',{id:restorationSnapshot.draft.job.id})">${icon("square")}${tr("Отменить","Cancel")}</button>`:""}</div>
    <output id="restorationJob" tabindex="-1" aria-live="polite">${esc(restorationStatusText())}</output></div>
    ${restorationResultMarkup(result)}
    ${recent.length?`<details class="asrRecent toolRecentCard" id="restorationRecent" ${oldRecent?"open":""}><summary>${tr("Последние обработки","Recent restorations")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="restorationAction('select',{id:'${r.id}'})"><span>${esc(r.sourceName)}</span><small>${mediaDuration(r.duration)} · ${mediaDate(r.time)}</small></button>`).join("")}</details>`:""}`;
  for(const old of oldAudio){
    const current=$("#"+old.id);
    if(current&&old.dataset.source===current.dataset.source&&!old.error){old.hidden=false;current.replaceWith(old);}else old.pause();
  }
  $("#restorationFile").onchange=uploadRestoration;syncRestorationNotice();restorationSyncModel();mountToolWaves(root);icons();
}
async function uploadRestoration(e){
  const file=e.target.files?.[0];if(!file||restorationBusy||restorationReading||restorationRunning())return;
  const rev=++restorationFileRevision,view=$("#restorationDraft"),draftToken=restorationSnapshot?.draftToken;
  const stillCurrent=()=>rev===restorationFileRevision&&view?.isConnected&&$("#restorationDraft")===view&&isRestorationStudio();
  if(file.size>0xffffffff+8)return setRestorationNotice("Recording exceeds the standard RIFF WAV format");
  if(file.size>25*1024*1024){if(stillCurrent())await restorationAction("upload-wav",{file},draftToken);return;}
  restorationReading=true;restorationSyncModel();
  try{const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(!stillCurrent()||restorationBusy||restorationRunning())return;restorationReading=false;await restorationAction("upload",{name:file.name,audio},draftToken);
  }catch(error){if(stillCurrent())setRestorationNotice(error.message);}
  finally{if(rev===restorationFileRevision){restorationReading=false;restorationSyncModel();}}
}
function startRestoration(){if($("#restorationRun")?.disabled)return;restorationAction("start",{modelKey:modelInfo.active,sourceId:restorationSnapshot.source.id});}
async function exportRestoration(){
  const result=restorationSnapshot?.result,output=restorationOutput();
  if(!result||!output||restorationOutputMissing()||restorationDownloading.has(output.id))return;
  restorationDownloading.add(output.id);restorationSyncModel();
  try{
    // Capture the exact clicked WAV owner, even if the user changes selection.
    if(output.size>25*1024*1024){
      const href="/tool-outputs/"+output.id+".wav",response=await fetch(href,{cache:"no-store",headers:{Range:"bytes=0-0"}});
      const ok=response.status===206&&response.headers.get("content-range")==="bytes 0-0/"+output.size&&response.headers.get("content-type")?.startsWith("audio/wav");await response.body?.cancel().catch(()=>{});if(!ok)throw Error();
      const name=result.sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(0,120).trim()||"recording",link=document.createElement("a");link.href=href;link.download=name+"-restored.wav";link.click();return;
    }
    const response=await fetch("/tool-outputs/"+output.id+".wav",{cache:"no-store"});
    if(!response.ok||!response.headers.get("content-type")?.startsWith("audio/wav"))throw Error();
    const blob=await response.blob();if(blob.size!==output.size)throw Error();const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer())),x=>x.toString(16).padStart(2,"0")).join("");if(digest!==output.sha)throw Error();
    const url=URL.createObjectURL(blob),name=result.sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(0,120).trim()||"recording";
    const link=document.createElement("a");link.href=url;link.download=name+"-restored.wav";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }catch{restorationMissingOutputs.add(output.id);}
  finally{restorationDownloading.delete(output.id);restorationSyncModel();}
}
async function selectRestorationFromLibrary(id){
  const view=$("#restorationDraft"),next=await refreshRestoration();
  if(!next||!view?.isConnected||$("#restorationDraft")!==view||!isRestorationStudio())return;
  if(restorationBusy||restorationRunning()){setRestorationNotice("Audio restoration in progress");return;}
  await restorationAction("select",{id},next.draftToken);
}
