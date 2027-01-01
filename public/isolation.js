// A separate draft and typed output. Changing Audio tools never loads a model.
let isolationSnapshot,isolationPoll,isolationBusy=false,isolationRevision=0,isolationFileRevision=0,isolationNotice;
const isolationMissingSources=new Set(),isolationMissingOutputs=new Set();
let isolationHandoffBusy=false,isolationHandoffNotice;
const isolationLabel=()=>tr("Изоляция голоса","Voice isolation");
const isolationRunning=()=>fileToolRunning(isolationSnapshot);
const isolationSourceMissing=()=>!!isolationSnapshot?.source&&isolationMissingSources.has(isolationSnapshot.source.id);
const isolationOutputMissing=()=>!!isolationSnapshot?.result&&isolationMissingOutputs.has(isolationSnapshot.result.id);
function isolationError(message){
  if(message===fileToolConflict)return tr("Выбор записи изменился. Повторите действие.","Recording selection changed. Retry the action.");
  if(locale!=="ru")return message;
  return ({"Select and load a voice isolation model":"Выберите и загрузите модель изоляции голоса",
    "Invalid long audio response":"Модель вернула некорректный результат", "Result exceeds the standard RIFF WAV format; split the recording explicitly":"Результат не помещается в формат RIFF WAV. Разделите исходную запись.",
    "Voice isolation interrupted; retry":"Изоляция прервана, попробуйте ещё раз",
    "Voice isolation in progress":"Изоляция уже идёт","Voice isolation failed":"Не удалось изолировать голос",
    "Voice isolation model changed":"Модель изменилась. Повторите запрос",
    "Invalid voice isolation response":"Некорректный ответ модели изоляции",
    "Invalid isolated WAV":"Некорректный WAV результата","Invalid isolated audio format":"Некорректный формат изолированного аудио",
    "Unexpected isolated audio length":"Некорректная длина результата","Voice isolation response is too large":"Ответ модели слишком большой",
    "Isolated recording unavailable":"Результат недоступен. Повторите обработку",
    "Could not save voice isolation state":"Не удалось сохранить состояние изоляции"})[message]||asrMessage(message);
}
function isolationSyncNotice(){const box=$("#isolationNotice");if(box){box.textContent=isolationNotice?isolationError(isolationNotice.message):"";box.hidden=!isolationNotice;}}
function setIsolationNotice(message,kind="action"){isolationNotice=message?{message,kind}:undefined;if(isIsolationStudio()){if(!isolationSnapshot&&message)paintIsolation();else isolationSyncNotice();}}
function isolationFailure(message){if(message===asrSourceChanged&&isolationSnapshot?.source)isolationMissingSources.add(isolationSnapshot.source.id);}
function isolationAudioUnavailable(audio,kind){
  if(!audio.isConnected||audio.error?.code===1)return;
  if(kind==="source"&&audio.dataset.source===isolationSnapshot?.source?.id)isolationMissingSources.add(audio.dataset.source);
  if(kind==="output"&&audio.dataset.source===isolationSnapshot?.result?.id)isolationMissingOutputs.add(audio.dataset.source);
  isolationSyncModel();
}
function pauseOtherIsolationAudio(audio){for(const other of $$("#isolationSourceAudio,#isolationOutputAudio"))if(other!==audio)other.pause();}
function isolationPage(){
  ws.innerHTML=`<section class="asrStudio isolationWorkspace"><div class="asrContent"><div id="isolationDraft" class="toolLayout" role="region" aria-label="${isolationLabel()}"></div></div></section>`;
  paintIsolation();refreshIsolation();
}
function isolationApply(next){
  const wasRunning=isolationRunning(),changed=JSON.stringify(next)!==JSON.stringify(isolationSnapshot);isolationSnapshot=next;
  if(next.draft?.job?.state==="error"&&next.draft.job.error===asrSourceChanged&&next.draft.job.sourceId===next.source?.id)isolationFailure(asrSourceChanged);
  if(changed&&isIsolationStudio())paintIsolation();clearTimeout(isolationPoll);
  if(isolationRunning())isolationPoll=setTimeout(refreshIsolation,750);else if(wasRunning)refreshModel().catch(()=>{});
}
async function refreshIsolation(){
  clearTimeout(isolationPoll);if(isolationBusy)return;const rev=++isolationRevision;
  try{const next=await api("tools/isolation");if(rev===isolationRevision){if(isolationNotice?.kind==="refresh")setIsolationNotice();isolationApply(next);return next;}}
  catch(e){if(rev!==isolationRevision)return;if(!isolationNotice||isolationNotice.kind==="refresh")setIsolationNotice(e.message,"refresh");if(isolationRunning())isolationPoll=setTimeout(refreshIsolation,3000);}
}
async function isolationAction(action,body,expectedToken=isolationSnapshot?.draftToken){
  if(isolationBusy||!expectedToken)return;
  if(expectedToken!==isolationSnapshot?.draftToken){setIsolationNotice(fileToolConflict);return refreshIsolation();}
  if(action==="select")++isolationFileRevision;
  isolationBusy=true;++isolationRevision;clearTimeout(isolationPoll);isolationSyncModel();let refreshNeeded=false;
  try{const next=action==="upload-wav"?await uploadAudioWav("/api/tools/isolation/upload-wav",body.file,"draftToken",expectedToken):await api("tools/isolation/"+action,{...body,draftToken:expectedToken});setIsolationNotice();isolationApply(next);}
  catch(e){isolationFailure(e.message);setIsolationNotice(e.message);refreshNeeded=true;}
  finally{isolationBusy=false;isolationSyncModel();clearTimeout(isolationPoll);if(refreshNeeded)void refreshIsolation();else if(isolationRunning())isolationPoll=setTimeout(refreshIsolation,500);refreshModel().catch(()=>{});}
}
function isolationStatusText(){
  const owner=fileToolOwnerText(isolationSnapshot);if(owner)return owner;
  const job=fileToolJob(isolationSnapshot);
  if(job?.state==="running")return tr("Изолируем голос…","Isolating voice…");
  if(job?.state==="cancelling")return tr("Отмена · ждём завершения запроса","Cancelling · waiting for the current request");
  if(job?.state==="cancelled")return tr("Изоляция отменена","Isolation cancelled");
  if(job?.state==="error")return isolationError(job.error);
  if(job?.state==="ready"&&isolationSnapshot?.resultUnavailable)return isolationError("Isolated recording unavailable");
  if(job?.state==="ready")return tr("Изоляция завершена","Isolation complete");
  return "";
}
function isolationSyncModel(){
  if(!isIsolationStudio()||!$("#isolationRun"))return;
  const field=$("#isolationDraft .modelField"),item=taskModels("s2s").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const key=JSON.stringify([item?.id,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if(field&&field.dataset.key!==key){field.outerHTML=modelField("s2s");$("#isolationDraft .modelField").dataset.key=key;icons();}
  const ready=!!item&&item.id===modelInfo?.active&&modelInfo.ready&&!modelInfo.external&&!modelInfo.changing,working=isolationRunning()||isolationBusy||isolationHandoffBusy;
  $("#isolationRun").disabled=working||!ready||!isolationSnapshot?.source||isolationSourceMissing()||locked();$("#isolationFile").disabled=working;
  const originalStatus=$("#isolationSourceStatus"),outputStatus=$("#isolationOutputStatus");
  if(originalStatus){originalStatus.hidden=!isolationSourceMissing();originalStatus.textContent=originalStatus.hidden?"":tr("Запись недоступна · выберите WAV заново","Recording unavailable · choose WAV again");}
  if(outputStatus){outputStatus.hidden=!isolationOutputMissing();outputStatus.textContent=outputStatus.hidden?"":tr("Результат недоступен · повторите обработку","Output unavailable · run isolation again");}
  syncToolWaveAvailability($("#isolationSourceAudio"),isolationSourceMissing());syncToolWaveAvailability($("#isolationOutputAudio"),isolationOutputMissing());
  if($("#isolationExport"))$("#isolationExport").disabled=isolationOutputMissing();
  const handoff=$("#isolationToAsr"),handoffNotice=$("#isolationHandoffNotice");
  if(handoff)handoff.disabled=working||isolationOutputMissing()||asrBusy||asrRunning()||!!locked();
  if(handoffNotice){
    const visible=isolationHandoffNotice?.id===isolationSnapshot?.result?.id;
    handoffNotice.textContent=visible?(isolationHandoffNotice.message===asrSourceChanged?tr("Очищенная запись изменилась или недоступна. Повторите изоляцию.","Cleaned recording changed or unavailable. Run isolation again."):asrMessage(isolationHandoffNotice.message)):"";handoffNotice.hidden=!visible;
  }
  if($("#isolationCancel"))$("#isolationCancel").disabled=isolationBusy||!isolationSnapshot.canCancel;
  for(const button of $$("#isolationRecent button"))button.disabled=working;
  $("#isolationModelHint").textContent=modelInfo?.external?tr("Для изоляции нужна локальная модель в Guppy.","Voice isolation requires a locally managed model in Guppy."):
    ready?tr("Готова · локально на CPU","Ready · local CPU"):
    item&&modelInfo?.changing?tr("Модель загружается…","Loading model…"):
    tr("Выберите и загрузите модель изоляции.","Choose and load a voice isolation model.");
}
function paintIsolation(){
  const root=$("#isolationDraft");if(!root)return;
  if(!isolationSnapshot){root.innerHTML=`<div class="asrSection"><output id="isolationNotice" class="asrError" role="alert" hidden></output>${isolationNotice?`<button class="outline" onclick="refreshIsolation()">${tr("Повторить","Retry")}</button>`:`<p role="status">${tr("Загрузка…","Loading…")}</p>`}</div>`;isolationSyncNotice();icons();return;}
  const {draft,source,result,recent}=isolationSnapshot,running=isolationRunning(),oldSource=$("#isolationSourceAudio"),oldOutput=$("#isolationOutputAudio");
  root.innerHTML=`<div class="asrSection asrSetup toolSourceCard"><h2>${isolationLabel()}</h2><small>${tr("Отделите голос от фонового шума в записи.","Isolate the voice from background noise in a recording.")}</small>
    <label class="asrFile toolUpload ${source?"":"toolUploadEmpty"}">${tr("Аудиофайл","Audio file")}<span class="asrChooseFile">${icon("upload")}${source?tr("Заменить WAV","Replace WAV"):tr("Выбрать WAV","Choose WAV")}<input type="file" id="isolationFile" aria-label="${tr("Выбрать WAV","Choose WAV")}" accept=".wav,audio/wav,audio/x-wav"></span></label>
    <small>${tr("WAV PCM16 · длительные записи","PCM16 WAV · long recordings")}</small><output id="isolationNotice" class="asrError" role="alert" hidden></output>
    ${source?`<div class="asrSource"><strong>${tr("Оригинал","Original")}: ${esc(source.name)}</strong><small>${asrTime(source.duration)} · ${source.rate/1000} ${tr("кГц","kHz")} · ${source.channels===1?tr("моно","mono"):tr("стерео","stereo")}</small><audio id="isolationSourceAudio" data-source="${source.id}" preload="metadata" controls onplay="pauseOtherIsolationAudio(this)" onerror="isolationAudioUnavailable(this,'source')" src="/tool-inputs/${source.id}.wav"></audio><output id="isolationSourceStatus" class="asrError" role="alert" hidden></output></div>`:""}
    </div>${toolLayoutSettings(false)}${modelField("s2s")}<small id="isolationModelHint"></small>
    <div class="asrActions"><button class="primary" id="isolationRun" onclick="startIsolation()" ${running?"disabled":""}>${icon("audio-lines")}${tr("Изолировать голос","Isolate voice")}</button>${isolationSnapshot.activeJob?`<button id="isolationCancel" class="outline" onclick="isolationAction('cancel',{id:isolationSnapshot.activeJob.id})">${icon("square")}${tr("Отменить","Cancel")}</button>`:""}</div>
    <output id="isolationJob" class="${draft.job?.state==='error'?'asrError':''}" aria-live="polite">${esc(isolationStatusText())}</output></div>
    ${result?`<div class="asrSection toolResultCard" id="isolationResult"><h2>${tr("Изолированный голос","Isolated voice")}</h2><small>${esc(result.sourceName)}</small>
      <div class="asrSource"><strong>${tr("Результат","Output")}</strong><small>${asrTime(result.output.duration)} · ${result.output.rate/1000} ${tr("кГц","kHz")} · ${tr("моно","mono")}</small><audio id="isolationOutputAudio" data-source="${result.id}" preload="metadata" controls onplay="pauseOtherIsolationAudio(this)" onerror="isolationAudioUnavailable(this,'output')" src="/tool-outputs/${result.id}.wav"></audio><output id="isolationOutputStatus" class="asrError" role="alert" hidden></output></div>
      <small>${tr("Оригинал сохранён без изменений.","The original recording remains unchanged.")}</small><div class="asrActions"><button class="outline" id="isolationExport" onclick="exportIsolation()">${icon("download")}${tr("Скачать WAV","Export WAV")}</button><button class="outline" id="isolationToAsr" onclick="transcribeIsolated()">${icon("file-text")}${tr("Расшифровать очищенную запись","Transcribe cleaned recording")}</button></div><output id="isolationHandoffNotice" class="asrError" role="alert" hidden></output></div>`:""}
    ${recent.length?`<details class="asrRecent toolRecentCard" id="isolationRecent"><summary>${tr("Последние обработки","Recent isolations")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="isolationAction('select',{id:'${r.id}'})"><span>${esc(r.sourceName)}</span><small>${asrTime(r.duration)}</small></button>`).join("")}</details>`:""}`;
  if(oldSource&&oldSource.dataset.source===source?.id)$("#isolationSourceAudio").replaceWith(oldSource);
  if(oldOutput&&oldOutput.dataset.source===result?.id)$("#isolationOutputAudio").replaceWith(oldOutput);
  for(const [id,kind] of [["isolationSourceAudio","source"],["isolationOutputAudio","output"]]){const player=$("#"+id);if(player?.error)isolationAudioUnavailable(player,kind);}
  $("#isolationFile").onchange=uploadIsolation;isolationSyncNotice();isolationSyncModel();mountToolWaves(root);icons();
}
async function uploadIsolation(e){
  const rev=++isolationFileRevision,file=e.target.files?.[0];if(!file||isolationBusy||isolationRunning()||isolationHandoffBusy)return;
  const view=$("#isolationDraft"),draftToken=isolationSnapshot?.draftToken;
  if(file.size>0xffffffff+8)return setIsolationNotice("Recording exceeds the standard RIFF WAV format");
  if(file.size>25*1024*1024){if(view?.isConnected&&isIsolationStudio()&&draftToken===isolationSnapshot?.draftToken)await isolationAction("upload-wav",{file},draftToken);return;}
  try{const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(rev!==isolationFileRevision||!view?.isConnected||$("#isolationDraft")!==view||!isIsolationStudio())return;
    if(draftToken!==isolationSnapshot?.draftToken)return setIsolationNotice(fileToolConflict);
    if(isolationBusy||isolationRunning()||isolationHandoffBusy)return;await isolationAction("upload",{name:file.name,audio},draftToken);}catch(error){setIsolationNotice(error.message);}
}
function startIsolation(){if($("#isolationRun")?.disabled)return;isolationAction("start",{modelKey:modelInfo.active,sourceId:isolationSnapshot.source.id});}
async function exportIsolation(){
  const result=isolationSnapshot?.result;if(!result||isolationOutputMissing())return;
  try{
    if(result.output.size>25*1024*1024){
      const href="/tool-outputs/"+result.id+".wav?"+new URLSearchParams({expected_sha:result.output.sha,expected_original:result.sourceId});
      const response=await fetch(href,{cache:"no-store",headers:{Range:"bytes=0-0"}});
      const ok=response.status===206&&response.headers.get("content-range")==="bytes 0-0/"+result.output.size&&response.headers.get("content-type")?.startsWith("audio/wav");
      await response.body?.cancel().catch(()=>{});if(!ok){isolationMissingOutputs.add(result.id);isolationSyncModel();throw Error("Isolated recording unavailable");}
      const link=document.createElement("a");link.href=href;link.download=(result.sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(0,120).trim()||"voice")+"-isolated.wav";link.click();return;
    }
    const response=await fetch("/tool-outputs/"+result.id+".wav");if(!response.ok){isolationMissingOutputs.add(result.id);isolationSyncModel();throw Error("Isolated recording unavailable");}
    const url=URL.createObjectURL(await response.blob()),name=result.sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_")||"voice";
    const link=document.createElement("a");link.href=url;link.download=name+"-isolated.wav";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }catch(error){setIsolationNotice(error.message);}
}

// Explicit user handoff, not an automatic recipe runner. The currently
// loaded isolation model remains untouched until the user chooses another.
async function transcribeIsolated(){
  const output=isolationSnapshot?.result;
  if(!output||$("#isolationToAsr")?.disabled||isolationHandoffBusy)return;
  const rev=++isolationFileRevision,view=$("#isolationDraft");++asrFileRevision;
  const stillCurrent=()=>!!view?.isConnected&&$("#isolationDraft")===view&&isIsolationStudio()&&isolationFileRevision===rev&&isolationSnapshot?.result?.id===output.id;
  isolationHandoffBusy=true;isolationHandoffNotice=undefined;isolationSyncModel();
  let asrHeld=false,navigate=false;
  try{
    const selection=await api("asr/selection");
    if(!stillCurrent())return;
    if(selection.hasSource&&!(selection.sourceKind==="tool-outputs"&&selection.sourceId===output.id&&selection.sha===output.output.sha)){
      const confirmed=await ask(tr("Заменить входную запись в распознавании на очищенную? Сохранённые расшифровки останутся в истории.","Use the cleaned recording instead of the current transcription input? Saved transcripts remain in history."),tr("Использовать запись","Use recording"),false);
      if(!confirmed||!stillCurrent())return;
    }
    if(asrBusy||asrRunning()||locked())throw Error("Busy");
    asrHeld=true;asrBusy=true;const revision=++asrRevision;clearTimeout(asrPoll);++asrFileRevision;asrSyncModel();
    const next=await api("asr/use-isolated",{outputId:output.id,sha:output.output.sha,size:output.output.size,selectionToken:selection.token});
    if(revision===asrRevision){setAsrNotice();asrApply(next,true);}
    navigate=stillCurrent();
  }catch(e){
    if(stillCurrent())isolationHandoffNotice={id:output.id,message:e.message};
  }finally{
    if(asrHeld){asrBusy=false;asrSyncModel();}
    isolationHandoffBusy=false;isolationSyncModel();
    if(navigate&&stillCurrent())switchStudio("asr");
    else if(asrHeld&&isAsrStudio())refreshAsr();
  }
}
