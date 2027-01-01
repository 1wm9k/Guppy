// Offline voice conversion: two explicit recording owners, one derived WAV.
// Every draft mutation carries the server CAS token; never auto-load or retry writes.
let conversionSnapshot,conversionPoll,conversionBusy=false,conversionReading=false,conversionRevision=0,conversionFileRevision=0,conversionNotice,conversionSeedText,conversionSeedDirty=false,conversionAdvancedOpen=false,conversionFocusId;
const conversionMissingSources=new Set(),conversionMissingOutputs=new Set();
const conversionLabel=()=>tr("Преобразование голоса","Voice conversion");
const conversionRunning=()=>["running","cancelling"].includes(conversionSnapshot?.draft?.job?.state);
const conversionSource=slot=>slot==="a"?conversionSnapshot?.sourceA:conversionSnapshot?.sourceB;
const conversionLetter=slot=>slot.toUpperCase();
const conversionSourceLabel=slot=>slot==="a"?tr("Исходная речь","Source speech"):tr("Референс голоса","Target voice");
const conversionSourceMissing=slot=>!!(conversionSnapshot?.[slot==="a"?"sourceAUnavailable":"sourceBUnavailable"]||conversionMissingSources.has(conversionSource(slot)?.id));
const conversionOutputMissing=()=>!!(conversionSnapshot?.outputUnavailable||conversionMissingOutputs.has(conversionSnapshot?.result?.id));
const conversionConflict="Voice conversion draft changed; retry selection",conversionSeedMax=4294967295;
function conversionSeedValid(){const value=Number(conversionSeedText);return String(conversionSeedText??"").trim()!==""&&Number.isSafeInteger(value)&&value>=0&&value<=conversionSeedMax;}
function conversionError(message){
  const known={
    "Select and load a voice conversion model":["Выберите и загрузите модель преобразования голоса","Choose and load a voice conversion model"],
    "Voice conversion requires recordings of at least 0.5 seconds":["Выберите записи от 0,5 секунды","Choose recordings at least 0.5 seconds long"],
    "Not enough available RAM for the native long audio operation":["Недостаточно свободной памяти. Для очень длинного референса требуется больше памяти.","Not enough available memory. Very long reference audio requires more memory."],
    "Not enough disk space for the recording and result":["Недостаточно места на диске","Not enough disk space"],
    "Result exceeds the standard RIFF WAV format; split the recording explicitly":["Результат превышает размер RIFF WAV; разделите исходную запись явно.","Result exceeds standard RIFF WAV size; split the source explicitly."],
    "Choose a recording containing a voice, not silence":["Выберите запись с голосом, а не тишину","Choose a recording containing a voice, not silence"],
    "Choose two recordings first":["Выберите исходную речь и референс голоса","Choose source speech and a target voice"],
    "Choose recording A or B":["Выберите исходную речь или референс голоса","Choose source speech or a target voice"],
    "Recording A changed; choose the original file again":["Исходная запись изменилась. Выберите WAV заново","Source recording changed. Choose WAV again"],
    "Recording B changed; choose the original file again":["Референс изменился. Выберите WAV заново","Target reference changed. Choose WAV again"],
    [conversionConflict]:["Выбор изменился. Проверьте записи и повторите действие","Selection changed. Check both recordings and retry"],
    "Invalid voice conversion seed":["Seed должен быть целым числом от 0 до 4294967295","Seed must be an integer from 0 to 4294967295"],
    "Voice conversion in progress":["Преобразование уже идёт","Voice conversion is already running"],
    "Voice conversion interrupted; retry":["Преобразование прервано. Повторите запрос","Conversion interrupted. Retry"],
    "Voice conversion model changed":["Модель изменилась. Повторите запрос","Model changed. Retry"],
    "Invalid converted WAV":["Некорректный WAV результата","Invalid converted WAV"],
    "Unexpected converted audio length":["Некорректная длина результата","Unexpected converted audio length"],
    "Invalid converted audio format":["Некорректный формат результата","Invalid converted audio format"],
    "Converted audio is silent":["Результат не содержит слышимого сигнала","Converted audio is silent"],
    "Invalid voice conversion response":["Некорректный ответ модели","Invalid voice conversion response"],
    "Unexpected voice conversion output":["Некорректный результат модели","Unexpected voice conversion output"],
    "Voice conversion response is too large":["Ответ модели слишком большой","Voice conversion response is too large"],
    "Voice conversion failed":["Не удалось преобразовать голос","Voice conversion failed"],
    "Converted recording unavailable":["Результат недоступен. Повторите преобразование","Output unavailable. Run conversion again"],
    "Unknown voice conversion recording":["Запись недоступна","Recording unavailable"],
    "Unknown voice conversion":["Операция уже недоступна. Обновите состояние","Job no longer available. Refresh status"],
    "Could not save voice conversion state":["Не удалось сохранить состояние преобразования","Could not save voice conversion state"],
    "Unsupported voice conversion option":["Неподдерживаемый параметр преобразования","Unsupported voice conversion option"],
  };
  if(Object.hasOwn(known,message))return tr(...known[message]);
  if(["Busy","File exceeds 25 MB","Choose a PCM16 WAV file up to 25 MB","Choose a valid PCM16 WAV recording"].includes(message))return asrMessage(message);
  if(message==="Recording exceeds the standard RIFF WAV format")return tr("Запись превышает предел формата RIFF WAV","Recording exceeds standard RIFF WAV size");
  return tr("Не удалось выполнить операцию. Проверьте записи и повторите попытку.","Operation failed. Check the recordings and try again.");
}
function syncConversionNotice(){const box=$("#conversionNotice");if(box){box.textContent=conversionNotice?conversionError(conversionNotice.message):"";box.hidden=!conversionNotice;}}
function setConversionNotice(message,kind="action"){conversionNotice=message?{message,kind}:undefined;if(isConversionStudio()){if(!conversionSnapshot&&message)paintConversion();else syncConversionNotice();}}
function conversionFailure(message){for(const slot of ["a","b"])if(message===`Recording ${conversionLetter(slot)} changed; choose the original file again`&&conversionSource(slot))conversionMissingSources.add(conversionSource(slot).id);}
function conversionAudioUnavailable(audio,slot){
  if(!audio.isConnected||audio.error?.code===1)return;
  if(slot==="output"&&audio.dataset.source===conversionSnapshot?.result?.id)conversionMissingOutputs.add(audio.dataset.source);
  else if((slot==="a"||slot==="b")&&audio.dataset.source===conversionSource(slot)?.id)conversionMissingSources.add(audio.dataset.source);
  conversionSyncModel();
}
function pauseOtherConversionAudio(audio){for(const other of $$("#conversionAudioA,#conversionAudioB,#conversionOutputAudio"))if(other!==audio)other.pause();}
function conversionPage(){
  // Returning creates a new owner view; an old FileReader may not upload or
  // keep this new view blocked while it finishes reading a detached input.
  if(conversionReading){++conversionFileRevision;conversionReading=false;}
  conversionFocusId=undefined;
  ws.innerHTML=`<section class="asrStudio conversionWorkspace"><div class="asrContent"><div id="conversionDraft" class="toolLayout" role="region" aria-label="${conversionLabel()}"></div></div></section>`;
  paintConversion();refreshConversion();
}
function conversionApply(next,adoptSeed=false,recheck=false){
  const wasRunning=conversionRunning(),changed=JSON.stringify(next)!==JSON.stringify(conversionSnapshot);
  const newResult=wasRunning&&next.draft.job?.state==="ready"&&next.result?.id&&next.result.id!==conversionSnapshot?.result?.id;
  conversionSnapshot=next;
  if(conversionSeedText===undefined||adoptSeed||!conversionSeedDirty){conversionSeedText=String(next.draft.seed??42);conversionSeedDirty=false;}
  if(recheck){if(!next.sourceAUnavailable)conversionMissingSources.delete(next.sourceA?.id);if(!next.sourceBUnavailable)conversionMissingSources.delete(next.sourceB?.id);if(!next.outputUnavailable)conversionMissingOutputs.delete(next.result?.id);}
  const job=next.draft.job;if(job?.state==="error"&&job.sourceAId===next.draft.sourceAId&&job.sourceBId===next.draft.sourceBId)conversionFailure(job.error);
  if((changed||adoptSeed||recheck)&&isConversionStudio()){
    paintConversion();
    // The setup can be taller than the viewport. Reveal the newly completed
    // output only in the currently open tool; never autoplay or navigate.
    if(newResult)$("#conversionResult")?.scrollIntoView({block:"nearest"});
  }
  clearTimeout(conversionPoll);if(conversionRunning())conversionPoll=setTimeout(refreshConversion,750);else if(wasRunning)refreshModel().catch(()=>{});
}
async function refreshConversion(){
  clearTimeout(conversionPoll);if(conversionBusy)return;const rev=++conversionRevision;
  try{const next=await api("tools/conversion");if(rev===conversionRevision){if(conversionNotice?.kind==="refresh")setConversionNotice();conversionApply(next);return next;}}
  catch(e){if(rev!==conversionRevision)return;if(!conversionNotice||conversionNotice.kind==="refresh")setConversionNotice(e.message,"refresh");if(conversionRunning())conversionPoll=setTimeout(refreshConversion,3000);}
}
async function conversionAction(action,body,expectedToken=conversionSnapshot?.draftToken){
  if(conversionBusy||conversionReading||!expectedToken)return;
  if(expectedToken!==conversionSnapshot?.draftToken){setConversionNotice(conversionConflict);return refreshConversion();}
  if(action==="select")++conversionFileRevision;
  const priorFocus=$("#conversionDraft")?.contains(document.activeElement)?document.activeElement.id:null;
  conversionBusy=true;++conversionRevision;clearTimeout(conversionPoll);conversionSyncModel();if(priorFocus)conversionFocusId=priorFocus;let refreshNeeded=false;
  try{let next;if(action==="upload-wav"){const params=new URLSearchParams({slot:body.slot,name:body.file.name,draftToken:expectedToken}),response=await fetch("/api/tools/conversion/upload-wav?"+params,{method:"POST",headers:{"Content-Type":"audio/wav"},body:body.file});next=await response.json();if(!response.ok)throw Error(next.error||"Upload failed");}else next=await api("tools/conversion/"+action,{...body,draftToken:expectedToken});setConversionNotice();conversionApply(next,action==="select"||action==="start",action==="select");}
  catch(e){conversionFailure(e.message);setConversionNotice(e.message);refreshNeeded=true;}
  finally{conversionBusy=false;conversionSyncModel();clearTimeout(conversionPoll);if(refreshNeeded)void refreshConversion();else if(conversionRunning())conversionPoll=setTimeout(refreshConversion,500);refreshModel().catch(()=>{});}
}
function conversionStatusText(){
  const job=conversionSnapshot?.draft?.job;
  if(job?.state==="running")return tr("Преобразуем голос…","Converting voice…");
  if(job?.state==="cancelling")return tr("Отмена · ждём завершения запроса","Cancelling · waiting for the current request");
  if(job?.state==="cancelled")return tr("Преобразование отменено","Conversion cancelled");
  if(job?.state==="error")return conversionError(job.error);
  if(job?.state==="ready")return conversionOutputMissing()||!conversionSnapshot?.result?tr("Результат недоступен","Output unavailable"):tr("Преобразование готово","Conversion complete");
  return "";
}
function conversionSyncModel(){
  if(!isConversionStudio()||!$("#conversionRun"))return;
  const field=$("#conversionDraft .modelField"),item=taskModels("vc").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const key=JSON.stringify([item?.id,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if(field&&field.dataset.key!==key){field.outerHTML=modelField("vc");$("#conversionDraft .modelField").dataset.key=key;icons();}
  const ready=!!item&&item.id===modelInfo?.active&&modelInfo.ready&&!modelInfo.external&&!modelInfo.changing,working=conversionRunning()||conversionBusy||conversionReading;
  $("#conversionRun").disabled=working||!ready||!conversionSnapshot?.sourceA||!conversionSnapshot?.sourceB||conversionSourceMissing("a")||conversionSourceMissing("b")||!conversionSeedValid()||locked()||generationRecoveryBlocked();
  for(const slot of ["a","b"]){const letter=conversionLetter(slot),file=$("#conversionFile"+letter),status=$("#conversionSourceStatus"+letter),player=$("#conversionAudio"+letter),missing=conversionSourceMissing(slot);if(file)file.disabled=working;if(status){status.hidden=!missing;status.textContent=missing?tr("Запись недоступна · выберите WAV заново","Recording unavailable · choose WAV again"):"";}if(player&&missing){player.pause();player.hidden=true;}syncToolWaveAvailability(player,missing);}
  const seed=$("#conversionSeed"),seedHint=$("#conversionSeedError");if(seed){seed.disabled=working;seed.setAttribute("aria-invalid",String(!conversionSeedValid()));}if(seedHint){seedHint.hidden=conversionSeedValid();seedHint.textContent=seedHint.hidden?"":conversionError("Invalid voice conversion seed");}
  const outputStatus=$("#conversionOutputStatus"),output=$("#conversionOutputAudio"),missingOutput=conversionOutputMissing();if(outputStatus){outputStatus.hidden=!missingOutput;outputStatus.textContent=missingOutput?conversionError("Converted recording unavailable"):"";}if(output&&missingOutput){output.pause();output.hidden=true;}syncToolWaveAvailability(output,missingOutput);if($("#conversionExport"))$("#conversionExport").disabled=missingOutput;
  const job=$("#conversionJob");if(job){job.textContent=conversionStatusText();job.classList.toggle("asrError",conversionSnapshot.draft.job?.state==="error"||conversionSnapshot.draft.job?.state==="ready"&&missingOutput);}
  if($("#conversionCancel"))$("#conversionCancel").disabled=conversionBusy||conversionSnapshot.draft.job?.state==="cancelling";
  for(const button of $$("#conversionRecent button"))button.disabled=working;
  $("#conversionModelHint").textContent=generationRecoveryBlocked()?recoveryDetail():modelInfo?.external?tr("Для преобразования нужна локальная модель в Guppy.","Voice conversion requires a locally managed model in Guppy."):
    ready?tr("Готова · локально на CPU","Ready · local CPU"):item&&modelInfo?.changing?tr("Модель загружается…","Loading model…"):tr("Выберите и загрузите модель преобразования голоса.","Choose and load a voice conversion model.");
  // Repainting a pending request can replace the focused button/input. Restore
  // focus when it becomes usable, or move from Run to its Cancel/status state.
  // Never steal focus if the user has already moved elsewhere.
  if(conversionFocusId){
    if(document.activeElement!==document.body&&document.activeElement.id!==conversionFocusId){conversionFocusId=undefined;return;}
    let target=$("#"+conversionFocusId);
    if(conversionFocusId==="conversionRun"&&conversionRunning())target=$("#conversionCancel");
    if(conversionFocusId==="conversionCancel"&&conversionSnapshot.draft.job?.state==="cancelling")target=$("#conversionJob");
    if(conversionFocusId==="conversionCancel"&&!conversionRunning())target=$("#conversionRun");
    if(target&&!target.disabled){target.focus({preventScroll:true});conversionFocusId=undefined;}
  }
}
function conversionAudioMeta(source){return `${asrTime(source.duration)} · ${source.rate/1000} ${tr("кГц","kHz")} · ${source.channels===1?tr("моно","mono"):tr("стерео","stereo")}`;}
function conversionClip(slot){
  const letter=conversionLetter(slot),source=conversionSource(slot),label=conversionSourceLabel(slot);
  return `<div class="similarityClip conversionClip"><label class="asrFile toolUpload ${source?"":"toolUploadEmpty"}"><span><b>${letter}</b> · ${label}</span><span class="asrChooseFile">${icon("upload")}${source?tr("Заменить WAV","Replace WAV"):tr("Выбрать WAV","Choose WAV")}<input type="file" id="conversionFile${letter}" data-slot="${slot}" aria-label="${label} · WAV" accept=".wav,audio/wav,audio/x-wav"></span></label>
    ${source?`<div class="asrSource"><strong>${esc(source.name)}</strong><small>${conversionAudioMeta(source)} · ${weight(source.size)}</small>${conversionSourceMissing(slot)?"":`<audio id="conversionAudio${letter}" data-source="${source.id}" aria-label="${label}" preload="metadata" controls onplay="pauseOtherConversionAudio(this)" onerror="conversionAudioUnavailable(this,'${slot}')" src="/tool-inputs/${source.id}.wav"></audio>`}</div>`:""}<output id="conversionSourceStatus${letter}" class="asrError" role="alert" hidden></output></div>`;
}
function conversionResultMarkup(result){
  if(!result)return conversionSnapshot.outputUnavailable?`<div class="asrSection toolResultCard" id="conversionResult"><h2>${tr("Преобразованная запись","Converted recording")}</h2><output id="conversionOutputStatus" class="asrError" role="alert"></output></div>`:"";
  return `<div class="asrSection toolResultCard" id="conversionResult"><h2>${tr("Преобразованная запись","Converted recording")}</h2>
    <div class="similarityPair"><span><b>A</b> <span>${esc(result.sourceAName)}</span></span><span><b>B</b> <span>${esc(result.sourceBName)}</span></span></div>
    <div class="asrSource"><small>${conversionAudioMeta(result.output)} · Seed ${esc(result.seed)}</small>${conversionOutputMissing()?"":`<audio id="conversionOutputAudio" data-source="${result.id}" aria-label="${tr("Преобразованная запись","Converted recording")}" preload="metadata" controls onplay="pauseOtherConversionAudio(this)" onerror="conversionAudioUnavailable(this,'output')" src="/tool-outputs/${result.id}.wav"></audio>`}<output id="conversionOutputStatus" class="asrError" role="alert" hidden></output></div>
    <small>${tr("Обе исходные записи сохранены без изменений.","Both original recordings remain unchanged.")}</small>
    <div class="asrActions"><button class="outline" id="conversionExport" onclick="exportConversion()">${icon("download")}${tr("Скачать WAV","Export WAV")}</button></div></div>`;
}
function paintConversion(){
  const root=$("#conversionDraft");if(!root)return;
  if(!conversionSnapshot){root.innerHTML=`<div class="asrSection"><output id="conversionNotice" class="asrError" role="alert" hidden></output>${conversionNotice?`<button class="outline" onclick="refreshConversion()">${tr("Повторить","Retry")}</button>`:`<p role="status">${tr("Загрузка…","Loading…")}</p>`}</div>`;syncConversionNotice();icons();return;}
  const {draft,result}=conversionSnapshot,recent=(conversionSnapshot.recent||[]).filter(r=>typeof r?.id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.id)).slice(0,40),running=conversionRunning(),oldAudio={a:$("#conversionAudioA"),b:$("#conversionAudioB"),output:$("#conversionOutputAudio")};
  const focused=root.contains(document.activeElement)?document.activeElement.id:null,advanced=$("#conversionAdvanced"),oldRecent=$("#conversionRecent")?.open;if(advanced)conversionAdvancedOpen=advanced.open;if(focused)conversionFocusId=focused;
  root.innerHTML=`<div class="asrSection asrSetup toolSourceCard"><h2>${conversionLabel()}</h2><small>${tr("Преобразуйте исходную речь, используя тембр референса. Используйте записи с разрешения говорящих.","Convert recorded speech using a target voice reference. Use recordings with the speakers’ permission.")}</small>
    <small>${tr("WAV PCM16 · от 0,5 с · ограничено форматом и памятью","PCM16 WAV · from 0.5 s · bounded by format and memory")}</small><output id="conversionNotice" class="asrError" role="alert" hidden></output>
    <div class="toolPair">${conversionClip("a")}${conversionClip("b")}</div></div>${toolLayoutSettings(true)}${modelField("vc")}<small id="conversionModelHint"></small><small>${tr("Для MeanVC2 заявлены английский и китайский; выбор языка не требуется.","MeanVC2 documents English and Chinese; no language selection required.")}</small>
    <details id="conversionAdvanced" class="asrRecent conversionAdvanced" ${conversionAdvancedOpen?"open":""}><summary>${tr("Дополнительные параметры","Advanced settings")}</summary><label class="asrTextLabel">Seed<input id="conversionSeed" type="number" min="0" max="${conversionSeedMax}" step="1" value="${esc(conversionSeedText??draft.seed??42)}" aria-describedby="conversionSeedHelp conversionSeedError"></label><small id="conversionSeedHelp">${tr("По умолчанию 42. Seed задаёт случайность.","Default: 42. Seed controls randomization.")}</small></details><output id="conversionSeedError" class="asrError" role="alert" hidden></output>
    <div class="asrActions"><button class="primary" id="conversionRun" onclick="startConversion()" ${running?"disabled":""}>${icon("audio-lines")}${tr("Преобразовать голос","Convert voice")}</button>${running?`<button id="conversionCancel" class="outline" onclick="conversionAction('cancel',{id:conversionSnapshot.draft.job.id})">${icon("square")}${tr("Отменить","Cancel")}</button>`:""}</div>
    <output id="conversionJob" tabindex="-1" class="${draft.job?.state==='error'?'asrError':''}" aria-live="polite">${esc(conversionStatusText())}</output></div>
    ${conversionResultMarkup(result)}
    ${recent.length?`<details class="asrRecent toolRecentCard" id="conversionRecent" ${oldRecent?"open":""}><summary>${tr("Последние преобразования","Recent conversions")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="conversionAction('select',{id:'${r.id}'})"><span>${esc(r.sourceAName)} → ${esc(r.sourceBName)}</span><small>${asrTime(r.duration)} · Seed ${esc(r.seed)}</small></button>`).join("")}</details>`:""}`;
  for(const slot of ["a","b","output"]){const id=slot==="output"?"conversionOutputAudio":"conversionAudio"+conversionLetter(slot),current=$("#"+id),old=oldAudio[slot],missing=slot==="output"?conversionOutputMissing():conversionSourceMissing(slot);if(current&&old&&old.dataset.source===current.dataset.source&&!old.error&&!missing){old.hidden=false;current.replaceWith(old);}else if(old)old.pause();}
  for(const slot of ["a","b"])$("#conversionFile"+conversionLetter(slot)).onchange=uploadConversion;
  $("#conversionSeed").oninput=e=>{conversionSeedText=e.target.value;conversionSeedDirty=true;conversionSyncModel();};$("#conversionAdvanced").ontoggle=e=>{if(e.target.isConnected)conversionAdvancedOpen=e.target.open;};
  syncConversionNotice();conversionSyncModel();mountToolWaves(root);icons();
}
async function uploadConversion(e){
  const slot=e.target.dataset.slot,file=e.target.files?.[0];if(!file||conversionBusy||conversionReading||conversionRunning())return;
  const rev=++conversionFileRevision,view=$("#conversionDraft"),draftToken=conversionSnapshot?.draftToken;
  const stillCurrent=()=>rev===conversionFileRevision&&view?.isConnected&&$("#conversionDraft")===view&&isConversionStudio();
  if(file.size>0xffffffff+8)return setConversionNotice("Recording exceeds the standard RIFF WAV format");
  if(file.size>25*1024*1024){if(stillCurrent())await conversionAction("upload-wav",{slot,file},draftToken);return;}
  conversionReading=true;conversionSyncModel();
  try{const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(!stillCurrent()||conversionBusy||conversionRunning())return;conversionReading=false;await conversionAction("upload",{slot,name:file.name,audio},draftToken);
  }catch(error){if(stillCurrent())setConversionNotice(error.message);}
  finally{if(rev===conversionFileRevision){conversionReading=false;conversionSyncModel();}}
}
function startConversion(){if($("#conversionRun")?.disabled)return;conversionAction("start",{modelKey:modelInfo.active,sourceAId:conversionSnapshot.sourceA.id,sourceBId:conversionSnapshot.sourceB.id,seed:Number(conversionSeedText)});}
async function exportConversion(){
  const result=conversionSnapshot?.result,view=$("#conversionDraft");if(!result||conversionOutputMissing())return;
  const current=()=>view?.isConnected&&isConversionStudio()&&conversionSnapshot?.result?.id===result.id;
  try{if(result.output?.size>25*1024*1024){
      const href="/tool-outputs/"+result.id+".wav",response=await fetch(href,{cache:"no-store",headers:{Range:"bytes=0-0"}});
      const ok=response.status===206&&response.headers.get("content-range")==="bytes 0-0/"+result.output.size&&response.headers.get("content-type")?.startsWith("audio/wav");await response.body?.cancel().catch(()=>{});
      if(!ok){conversionMissingOutputs.add(result.id);throw Error("Converted recording unavailable");}if(!current())return;const name=result.sourceAName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(0,120).trim()||"voice",link=document.createElement("a");link.href=href;link.download=name+"-converted.wav";link.click();return;
    }const response=await fetch("/tool-outputs/"+result.id+".wav",{cache:"no-store"});if(!response.ok||!response.headers.get("content-type")?.startsWith("audio/wav")){conversionMissingOutputs.add(result.id);throw Error("Converted recording unavailable");}
    const blob=await response.blob();if(!current())return;const url=URL.createObjectURL(blob),name=result.sourceAName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(0,120).trim()||"voice";
    const link=document.createElement("a");link.href=url;link.download=name+"-converted.wav";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }catch(error){if(current()){conversionSyncModel();setConversionNotice(error.message);}}
}

async function selectConversionFromLibrary(id){
  const view=$("#conversionDraft"),next=await refreshConversion();
  if(!next||!view?.isConnected||$("#conversionDraft")!==view||!isConversionStudio())return;
  if(conversionBusy||conversionRunning()){setConversionNotice("Voice conversion in progress");return;}
  await conversionAction("select",{id},next.draftToken);
}
