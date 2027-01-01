// Two explicitly selected clips. Show cosine similarity only; there is no
// threshold, identity decision, enrollment, or persistent vector store.
let similaritySnapshot,similarityPoll,similarityBusy=false,similarityReading=false,similarityRevision=0,similarityFileRevision=0,similarityNotice;
const similarityUnavailable=new Set(),similarityLabel=()=>tr("Сходство голосов","Voice similarity");
const similarityRunning=()=>fileToolRunning(similaritySnapshot);
const similaritySource=slot=>slot==="a"?similaritySnapshot?.sourceA:similaritySnapshot?.sourceB;
const similarityMissing=slot=>!!similaritySource(slot)&&similarityUnavailable.has(similaritySource(slot).id);
const similarityLetter=slot=>slot.toUpperCase();
function similarityAudioUnavailable(audio,slot){
  if(!audio.isConnected||audio.dataset.source!==similaritySource(slot)?.id||audio.error?.code===1)return;
  similarityUnavailable.add(audio.dataset.source);similaritySyncModel();
}
function similaritySourceFailure(message){for(const slot of ["a","b"])if(message===`Recording ${similarityLetter(slot)} changed; choose the original file again`&&similaritySource(slot))similarityUnavailable.add(similaritySource(slot).id);}
function pauseOtherSimilarityAudio(audio){for(const other of $$("#similarityAudioA,#similarityAudioB"))if(other!==audio)other.pause();}
function similarityError(message){
  if(message===fileToolConflict)return tr("Выбор записи изменился. Повторите действие.","Recording selection changed. Retry the action.");
  if(locale!=="ru")return message;
  return ({"Select and load a voice comparison model":"Выберите и загрузите модель сравнения голосов",
    "Voice comparison requires clips from 0.125 to 30 seconds":"Выберите записи от 0,125 до 30 секунд",
    "Choose a recording containing a voice, not silence":"Выберите запись с голосом, а не тишину",
    "Choose two recordings first":"Выберите две записи", "Choose recording A or B":"Выберите запись A или B",
    "Recording A changed; choose the original file again":"Запись A изменилась. Выберите исходный WAV заново",
    "Recording B changed; choose the original file again":"Запись B изменилась. Выберите исходный WAV заново",
    "Voice comparison in progress":"Сравнение уже идёт","Voice comparison interrupted; retry":"Сравнение прервано, попробуйте ещё раз",
    "Voice comparison failed":"Не удалось сравнить записи","Invalid voice comparison response":"Некорректный ответ модели сравнения",
    "Invalid speaker embedding":"Некорректный вектор модели","Invalid speaker embedding normalization":"Вектор модели не нормализован",
    "Invalid voice similarity":"Некорректное значение сходства","Voice comparison model changed":"Модель изменилась. Повторите запрос",
    "Could not save voice comparison state":"Не удалось сохранить состояние сравнения"})[message]||toolError(message);
}
function syncSimilarityNotice(){const box=$("#similarityNotice");if(box){box.textContent=similarityNotice?similarityError(similarityNotice.message):"";box.hidden=!similarityNotice;}}
function setSimilarityNotice(message,kind="action"){similarityNotice=message?{message,kind}:undefined;if(isSimilarityStudio()){if(!similaritySnapshot&&message)paintSimilarity();else syncSimilarityNotice();}}
function similarityPage(){
  ws.innerHTML=`<section class="asrStudio similarityWorkspace"><div class="asrContent"><div id="similarityDraft" class="toolLayout" role="region" aria-label="${similarityLabel()}"></div></div></section>`;
  paintSimilarity();refreshSimilarity();
}
function similarityApply(next){
  const wasRunning=similarityRunning(),changed=JSON.stringify(next)!==JSON.stringify(similaritySnapshot);similaritySnapshot=next;
  const job=next.draft?.job;if(job?.state==="error"&&job.sourceAId===next.sourceA?.id&&job.sourceBId===next.sourceB?.id)similaritySourceFailure(job.error);
  if(changed&&isSimilarityStudio())paintSimilarity();clearTimeout(similarityPoll);
  if(similarityRunning())similarityPoll=setTimeout(refreshSimilarity,750);else if(wasRunning)refreshModel().catch(()=>{});
}
async function refreshSimilarity(){
  clearTimeout(similarityPoll);if(similarityBusy)return;const rev=++similarityRevision;
  try{const next=await api("tools/similarity");if(rev===similarityRevision){if(similarityNotice?.kind==="refresh")setSimilarityNotice();similarityApply(next);return next;}}
  catch(e){if(rev!==similarityRevision)return;if(!similarityNotice||similarityNotice.kind==="refresh")setSimilarityNotice(e.message,"refresh");if(similarityRunning())similarityPoll=setTimeout(refreshSimilarity,3000);}
}
async function similarityAction(action,body,expectedToken=similaritySnapshot?.draftToken){
  if(similarityBusy||!expectedToken)return;
  if(expectedToken!==similaritySnapshot?.draftToken){setSimilarityNotice(fileToolConflict);return refreshSimilarity();}
  if(action==="select")++similarityFileRevision;
  similarityBusy=true;++similarityRevision;clearTimeout(similarityPoll);similaritySyncModel();let refreshNeeded=false;
  try{const next=await api("tools/similarity/"+action,{...body,draftToken:expectedToken});setSimilarityNotice();similarityApply(next);}
  catch(e){similaritySourceFailure(e.message);setSimilarityNotice(e.message);refreshNeeded=true;}
  finally{similarityBusy=false;similaritySyncModel();clearTimeout(similarityPoll);if(refreshNeeded)void refreshSimilarity();else if(similarityRunning())similarityPoll=setTimeout(refreshSimilarity,500);refreshModel().catch(()=>{});}
}
function similarityStatusText(){
  const owner=fileToolOwnerText(similaritySnapshot);if(owner)return owner;
  const job=fileToolJob(similaritySnapshot);
  if(job?.state==="running")return tr("Сравниваем записи…","Comparing recordings…");
  if(job?.state==="cancelling")return tr("Отмена · ждём завершения запроса","Cancelling · waiting for the current request");
  if(job?.state==="cancelled")return tr("Сравнение отменено","Comparison cancelled");
  if(job?.state==="error")return similarityError(job.error);
  if(job?.state==="ready")return tr("Сравнение готово","Comparison complete");
  return "";
}
function similaritySyncModel(){
  if(!isSimilarityStudio()||!$("#similarityRun"))return;
  const field=$("#similarityDraft .modelField"),item=taskModels("spk").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const key=JSON.stringify([item?.id,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if(field&&field.dataset.key!==key){field.outerHTML=modelField("spk");$("#similarityDraft .modelField").dataset.key=key;icons();}
  const ready=!!item&&item.id===modelInfo?.active&&modelInfo.ready&&!modelInfo.external&&!modelInfo.changing,working=similarityRunning()||similarityBusy||similarityReading;
  $("#similarityRun").disabled=working||!ready||!similaritySnapshot?.sourceA||!similaritySnapshot?.sourceB||similarityMissing("a")||similarityMissing("b")||locked();
  for(const slot of ["a","b"]){const letter=similarityLetter(slot),file=$("#similarityFile"+letter),status=$("#similaritySourceStatus"+letter);syncToolWaveAvailability($("#similarityAudio"+letter),similarityMissing(slot));if(file)file.disabled=working;if(status){status.hidden=!similarityMissing(slot);status.textContent=status.hidden?"":tr("Запись недоступна · выберите WAV заново","Recording unavailable · choose WAV again");}}
  if($("#similarityCancel"))$("#similarityCancel").disabled=similarityBusy||!similaritySnapshot.canCancel;
  for(const button of $$("#similarityRecent button"))button.disabled=working;
  $("#similarityModelHint").textContent=modelInfo?.external?tr("Для сравнения нужна локальная модель в Guppy.","Voice comparison requires a locally managed model in Guppy."):
    ready?tr("Готова · локально на CPU","Ready · local CPU"):
    item&&modelInfo?.changing?tr("Модель загружается…","Loading model…"):
    tr("Выберите и загрузите модель сравнения голосов.","Choose and load a voice comparison model.");
}
function similarityClip(slot){
  const letter=similarityLetter(slot),source=similaritySource(slot);
  return `<div class="similarityClip"><label class="asrFile toolUpload ${source?"":"toolUploadEmpty"}">${tr("Запись ","Recording ")}${letter}<span class="asrChooseFile">${icon("upload")}${source?tr("Заменить WAV","Replace WAV"):tr("Выбрать WAV","Choose WAV")}<input type="file" id="similarityFile${letter}" data-slot="${slot}" aria-label="${tr("Выбрать запись ","Choose recording ")}${letter}" accept=".wav,audio/wav,audio/x-wav"></span></label>
    ${source?`<div class="asrSource"><strong>${esc(source.name)}</strong><small>${asrTime(source.duration)} · ${weight(source.size)}</small><audio id="similarityAudio${letter}" data-source="${source.id}" preload="metadata" controls onplay="pauseOtherSimilarityAudio(this)" onerror="similarityAudioUnavailable(this,'${slot}')" src="/tool-inputs/${source.id}.wav"></audio><output id="similaritySourceStatus${letter}" class="asrError" role="alert" hidden></output></div>`:""}</div>`;
}
function similarityScore(score){return Number(score).toFixed(3);}
function paintSimilarity(){
  const root=$("#similarityDraft");if(!root)return;
  if(!similaritySnapshot){root.innerHTML=`<div class="asrSection"><output id="similarityNotice" class="asrError" role="alert" hidden></output>${similarityNotice?`<button class="outline" onclick="refreshSimilarity()">${tr("Повторить","Retry")}</button>`:`<p role="status">${tr("Загрузка…","Loading…")}</p>`}</div>`;syncSimilarityNotice();icons();return;}
  const {draft,result,recent}=similaritySnapshot,running=similarityRunning(),oldAudio={a:$("#similarityAudioA"),b:$("#similarityAudioB")};
  root.innerHTML=`<div class="asrSection asrSetup toolSourceCard"><h2>${similarityLabel()}</h2><small>${tr("Выберите две записи с одним говорящим в каждой.","Choose two recordings, each with a single speaking voice.")}</small>
    <small>${tr("WAV PCM16 · 0,125–30 с · до 25 МБ каждая","PCM16 WAV · 0.125–30 s · up to 25 MB each")}</small><output id="similarityNotice" class="asrError" role="alert" hidden></output>
    <div class="toolPair">${similarityClip("a")}${similarityClip("b")}</div></div>${toolLayoutSettings(false)}${modelField("spk")}<small id="similarityModelHint"></small>
    <div class="asrActions"><button class="primary" id="similarityRun" onclick="startSimilarity()" ${running?"disabled":""}>${icon("audio-lines")}${tr("Сравнить записи","Compare recordings")}</button>${similaritySnapshot.activeJob?`<button id="similarityCancel" class="outline" onclick="similarityAction('cancel',{id:similaritySnapshot.activeJob.id})">${icon("square")}${tr("Отменить","Cancel")}</button>`:""}</div>
    <output id="similarityJob" class="${draft.job?.state==='error'?'asrError':''}" aria-live="polite">${esc(similarityStatusText())}</output></div>
    ${result?`<div class="asrSection toolResultCard" id="similarityResult"><h2>${tr("Косинусная близость","Cosine similarity")}</h2><div class="similarityScore" id="similarityScore">${similarityScore(result.similarity)}</div><small>${tr("Диапазон от −1 до 1. Чем ближе к 1, тем ближе векторы модели. Это не вероятность и не подтверждение личности.","Range −1 to 1. Values closer to 1 mean closer model embeddings. This is not a probability or confirmation of identity.")}</small>
      <div class="similarityPair"><span><b>A</b> ${esc(result.sourceAName)}</span><span><b>B</b> ${esc(result.sourceBName)}</span></div><small>${tr("Эмбеддинги не сохраняются.","Embeddings are not stored.")} · ${result.embedding_dim}D ${esc(result.normalization.toUpperCase())}</small>
      <div class="asrActions"><button class="outline" onclick="exportSimilarity()">${icon("download")}${tr("Скачать JSON","Export JSON")}</button></div></div>`:""}
    ${recent.length?`<details class="asrRecent toolRecentCard" id="similarityRecent"><summary>${tr("Последние сравнения","Recent comparisons")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="similarityAction('select',{id:'${r.id}'})"><span>${esc(r.sourceAName)} · ${esc(r.sourceBName)}</span><small>${similarityScore(r.similarity)}</small></button>`).join("")}</details>`:""}`;
  for(const slot of ["a","b"]){const letter=similarityLetter(slot),source=similaritySource(slot),old=oldAudio[slot];if(old&&old.dataset.source===source?.id)$("#similarityAudio"+letter).replaceWith(old);const player=$("#similarityAudio"+letter);if(player?.error)similarityAudioUnavailable(player,slot);$("#similarityFile"+letter).onchange=uploadSimilarity;}
  syncSimilarityNotice();similaritySyncModel();mountToolWaves(root);icons();
}
async function uploadSimilarity(e){
  const slot=e.target.dataset.slot,file=e.target.files?.[0];if(!file||similarityBusy||similarityReading||similarityRunning())return;const rev=++similarityFileRevision;
  const view=$("#similarityDraft"),draftToken=similaritySnapshot?.draftToken;
  if(file.size>25*1024*1024)return setSimilarityNotice("File exceeds 25 MB");
  similarityReading=true;similaritySyncModel();try{const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(rev!==similarityFileRevision||!view?.isConnected||$("#similarityDraft")!==view||!isSimilarityStudio())return;
    if(draftToken!==similaritySnapshot?.draftToken)return setSimilarityNotice(fileToolConflict);
    if(similarityBusy||similarityRunning())return;similarityReading=false;await similarityAction("upload",{slot,name:file.name,audio},draftToken);}catch(error){setSimilarityNotice(error.message);}finally{similarityReading=false;similaritySyncModel();}
}
function startSimilarity(){if($("#similarityRun")?.disabled)return;similarityAction("start",{modelKey:modelInfo.active,sourceAId:similaritySnapshot.sourceA.id,sourceBId:similaritySnapshot.sourceB.id});}
function exportSimilarity(){
  const result=similaritySnapshot?.result;if(!result)return;
  // Export only the scalar metric and its provenance, never raw embeddings.
  const {task,operation,family,variant,modelKey,sourceAId,sourceBId,sourceAName,sourceBName,metric,similarity,embedding_dim,normalization,analysis_sample_rate,analysisFramesA,analysisFramesB}=result;
  const url=URL.createObjectURL(new Blob([JSON.stringify({task,operation,family,variant,modelKey,sourceAId,sourceBId,sourceAName,sourceBName,metric,similarity,embedding_dim,normalization,analysis_sample_rate,analysisFramesA,analysisFramesB},null,2)+"\n"],{type:"application/json"}));
  const link=document.createElement("a");link.href=url;link.download="voice-similarity.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
