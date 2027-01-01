// One original WAV and one typed timing result. No transcript guessing,
// confidence display, derivative audio or implicit synthesis/model switch.
let alignmentSnapshot,alignmentPoll,alignmentBusy=false,alignmentReading=false,alignmentRevision=0,alignmentFileRevision=0,alignmentNotice,alignmentEdit;
const alignmentMissing=new Set();
const alignmentLabel=()=>tr("Сопоставление текста","Align text");
const alignmentId=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
const alignmentJob=()=>alignmentSnapshot?.activeJob||alignmentSnapshot?.draft?.job;
const alignmentRunning=()=>["running","cancelling"].includes(alignmentJob()?.state);
const alignmentSourceMissing=()=>!!(alignmentSnapshot?.sourceUnavailable||alignmentMissing.has(alignmentSnapshot?.source?.id));
const alignmentConflict="Alignment draft changed; retry selection",alignmentChanged="Recording changed; choose the original file again";
function alignmentError(message){
  const messages={
    "Select and load an alignment model":["Выберите и загрузите модель сопоставления","Choose and load an alignment model"],
    "Alignment requires a recording from 0.5 seconds to 5 minutes":["Выберите запись от 0,5 секунды до 5 минут","Choose a recording from 0.5 seconds to 5 minutes"],
    "Transcript exceeds the alignment model context":["Текст превышает контекст модели. Разделите запись и соответствующий текст.","Transcript exceeds the model context. Split matching audio and text."],
    "Alignment returned only part of the transcript":["Модель вернула неполный текст. Проверьте соответствие текста и записи.","The model returned incomplete text. Check the matching transcript and recording."],
    "Not enough available RAM for the native long audio operation":["Недостаточно свободной оперативной памяти для записи и текста.","Not enough available memory for the recording and transcript."],
    "Not enough disk space for the recording and result":["Недостаточно места на диске","Not enough disk space"],
    "Native result metadata exceeds available memory":["Слишком большой результат для доступной памяти","Result exceeds available memory"],
    "Choose a recording first":["Сначала выберите запись","Choose a recording first"],
    "Choose a valid PCM16 WAV file up to 25 MB":["Выберите корректный WAV PCM16 до 25 МБ","Choose a valid PCM16 WAV file up to 25 MB"],
    "Choose Russian or English for alignment":["Выберите русский или английский язык","Choose Russian or English"],
    "Enter the known transcript for alignment":["Введите известный текст записи","Enter the known transcript"],
    [alignmentChanged]:["Запись изменилась. Выберите WAV заново","Recording changed. Choose WAV again"],
    [alignmentConflict]:["Выбор изменился. Проверьте запись и повторите действие","Selection changed. Check the recording and retry"],
    "Alignment in progress":["Сопоставление уже идёт","Alignment is already running"],
    "Alignment interrupted; retry":["Сопоставление прервано. Повторите запрос","Alignment interrupted. Retry"],
    "Alignment model changed":["Модель изменилась. Повторите запрос","Model changed. Retry"],
    "Alignment cancelled":["Сопоставление отменено","Alignment cancelled"],
    "Invalid alignment response":["Некорректный ответ модели","Invalid alignment response"],
    "Alignment response is too large":["Ответ модели слишком большой","Alignment response is too large"],
    "No usable alignment timings":["Модель не вернула пригодные интервалы. Проверьте запись и текст.","No usable alignment timings. Check the recording and text."],
    "Recording contains only digital silence":["В записи только нулевые аудиосэмплы","Recording contains only digital silence"],
    "Alignment failed":["Не удалось сопоставить текст","Alignment failed"],
    "Alignment result unavailable":["Результат недоступен. Повторите сопоставление","Result unavailable. Run alignment again"],
    "Unknown alignment recording":["Запись или результат недоступны","Recording or result unavailable"],
    "Unknown alignment":["Операция недоступна. Обновите состояние","Job unavailable. Refresh status"],
    "Could not save alignment state":["Не удалось сохранить состояние сопоставления","Could not save alignment state"],
    "Unsupported alignment option":["Неподдерживаемый параметр","Unsupported alignment option"]
  };
  if(Object.hasOwn(messages,message))return tr(...messages[message]);
  if(["Busy","File exceeds 25 MB","Choose a valid PCM16 WAV recording"].includes(message))return asrMessage(message);
  if(message==="Recording exceeds the standard RIFF WAV format")return tr("Запись превышает предел формата RIFF WAV","Recording exceeds the standard RIFF WAV format");
  return tr("Не удалось выполнить операцию. Проверьте запись и текст.","Operation failed. Check the recording and text.");
}
function syncAlignmentNotice(){const box=$("#alignmentNotice");if(box){box.textContent=alignmentNotice?alignmentError(alignmentNotice.message):"";box.hidden=!alignmentNotice;}}
function setAlignmentNotice(message,kind="action"){alignmentNotice=message?{message,kind}:undefined;if(isAlignmentStudio()){if(!alignmentSnapshot&&message)paintAlignment();else syncAlignmentNotice();}}
function alignmentFailure(message){if(message===alignmentChanged&&alignmentSnapshot?.source)alignmentMissing.add(alignmentSnapshot.source.id);}
function alignmentAudioUnavailable(audio){if(!audio.isConnected||audio.error?.code===1||audio.dataset.source!==alignmentSnapshot?.source?.id)return;alignmentMissing.add(audio.dataset.source);alignmentSyncModel();}
function alignmentPage(){
  if(alignmentReading){++alignmentFileRevision;alignmentReading=false;}
  ws.innerHTML=`<section class="asrStudio alignmentWorkspace"><div class="asrContent"><div id="alignmentDraft" class="toolLayout" role="region" aria-label="${alignmentLabel()}"></div></div></section>`;
  paintAlignment();refreshAlignment();
}
function alignmentApply(next,{reset=false,recheck=false}={}){
  const wasRunning=alignmentRunning(),changed=JSON.stringify(next)!==JSON.stringify(alignmentSnapshot);
  const newResult=wasRunning&&next.draft.job?.state==="ready"&&next.result?.id&&next.result.id!==alignmentSnapshot?.result?.id;
  alignmentSnapshot=next;
  if(reset||!alignmentEdit||alignmentEdit.sourceId!==next.source?.id)alignmentEdit={sourceId:next.source?.id,text:next.draft.text||"",language:next.draft.language||""};
  if(recheck&&!next.sourceUnavailable)alignmentMissing.delete(next.source?.id);
  if(next.draft.job?.state==="error"&&next.draft.job.sourceId===next.draft.sourceId)alignmentFailure(next.draft.job.error);
  if((changed||recheck||reset)&&isAlignmentStudio()){paintAlignment();if(newResult)$("#alignmentResult")?.scrollIntoView({block:"nearest"});}
  clearTimeout(alignmentPoll);if(alignmentRunning())alignmentPoll=setTimeout(refreshAlignment,750);else if(wasRunning)refreshModel().catch(()=>{});
}
async function refreshAlignment(){
  clearTimeout(alignmentPoll);if(alignmentBusy)return;const rev=++alignmentRevision;
  try{const next=await api("tools/alignment");if(rev===alignmentRevision){if(alignmentNotice?.kind==="refresh")setAlignmentNotice();alignmentApply(next);return next;}}
  catch(e){if(rev!==alignmentRevision)return;if(!alignmentNotice||alignmentNotice.kind==="refresh")setAlignmentNotice(e.message,"refresh");if(alignmentRunning())alignmentPoll=setTimeout(refreshAlignment,3000);}
}
async function alignmentAction(action,body,expectedToken=alignmentSnapshot?.draftToken){
  if(alignmentBusy||alignmentReading||!expectedToken)return;
  if(expectedToken!==alignmentSnapshot?.draftToken){setAlignmentNotice(alignmentConflict);return refreshAlignment();}
  if(action==="select")++alignmentFileRevision;
  alignmentBusy=true;++alignmentRevision;clearTimeout(alignmentPoll);alignmentSyncModel();let refreshNeeded=false;
  try{let next;if(action==="upload-wav"){const params=new URLSearchParams({name:body.file.name,draftToken:expectedToken}),response=await fetch("/api/tools/alignment/upload-wav?"+params,{method:"POST",headers:{"Content-Type":"audio/wav"},body:body.file});next=await response.json();if(!response.ok)throw Error(next.error||"Upload failed");}else next=await api("tools/alignment/"+action,{...body,draftToken:expectedToken});setAlignmentNotice();alignmentApply(next,{reset:action==="select"||action.startsWith("upload"),recheck:action==="select"||action.startsWith("upload")});}
  catch(e){alignmentFailure(e.message);setAlignmentNotice(e.message);refreshNeeded=true;}
  finally{alignmentBusy=false;alignmentSyncModel();clearTimeout(alignmentPoll);if(refreshNeeded)void refreshAlignment();else if(alignmentRunning())alignmentPoll=setTimeout(refreshAlignment,500);refreshModel().catch(()=>{});}
}
function alignmentStatusText(){
  const job=alignmentJob();
  if(job?.state==="running")return tr("Сопоставляем текст с записью…","Aligning text to recording…");
  if(job?.state==="cancelling")return tr("Отмена · ждём завершения запроса","Cancelling · waiting for the current request");
  if(job?.state==="cancelled")return tr("Сопоставление отменено","Alignment cancelled");
  if(job?.state==="error")return alignmentError(job.error);
  if(job?.state==="ready")return alignmentSnapshot.resultUnavailable?tr("Результат недоступен","Result unavailable"):tr("Интервалы сохранены","Timings saved");
  return "";
}
const alignmentTextValid=()=>!!alignmentEdit&&["ru","en"].includes(alignmentEdit.language)&&/[\p{L}\p{N}]/u.test(alignmentEdit.text)&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(alignmentEdit.text)&&alignmentEdit.text.isWellFormed?.()!==false;
function alignmentSyncModel(){
  if(!isAlignmentStudio()||!$("#alignmentRun"))return;
  const field=$("#alignmentDraft .modelField"),item=taskModels("align").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const key=JSON.stringify([item?.id,item?.integrity,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if(field&&field.dataset.key!==key){field.outerHTML=modelField("align");$("#alignmentDraft .modelField").dataset.key=key;icons();}
  const ready=!!item&&item.id===modelInfo?.active&&modelInfo.ready&&!modelInfo.external&&!modelInfo.changing&&modelInfo.task==="align"&&item.integrity==="verified";
  const working=alignmentRunning()||alignmentBusy||alignmentReading,missing=alignmentSourceMissing();
  $("#alignmentRun").disabled=working||!ready||!alignmentSnapshot?.source||missing||!alignmentTextValid()||locked()||generationRecoveryBlocked();
  $("#alignmentFile").disabled=working;$("#alignmentText").disabled=working;$("#alignmentLanguage").disabled=working;
  $("#alignmentTextCount").textContent=alignmentEdit.text.length+" "+tr("симв.","chars");
  const sourceStatus=$("#alignmentSourceStatus"),player=$("#alignmentSourceAudio");
  sourceStatus.hidden=!missing;sourceStatus.textContent=missing?tr("Запись недоступна · выберите WAV заново","Recording unavailable · choose WAV again"):"";
  if(player&&missing){player.pause();player.hidden=true;}syncToolWaveAvailability(player,missing);
  for(const button of $$("#alignmentWords button"))button.disabled=missing||!player;
  const job=$("#alignmentJob");job.textContent=alignmentStatusText();job.classList.toggle("asrError",alignmentJob()?.state==="error"||!!alignmentSnapshot.resultUnavailable);
  if($("#alignmentCancel"))$("#alignmentCancel").disabled=alignmentBusy||!alignmentSnapshot.canCancel;
  for(const button of $$("#alignmentRecent button"))button.disabled=working;
  const result=alignmentSnapshot.result,stale=$("#alignmentStale");
  if(stale)stale.hidden=!result||result.text===alignmentEdit.text&&result.language===alignmentEdit.language;
  $("#alignmentModelHint").textContent=generationRecoveryBlocked()?recoveryDetail():modelInfo?.external?tr("Требуется локальная модель в Guppy.","A locally managed Guppy model is required."):
    ready?tr("Готова · локально на CPU","Ready · local CPU"):item&&modelInfo?.changing?tr("Модель загружается…","Loading model…"):item&&item.integrity==="invalid"?tr("Проверьте или восстановите модель в разделе «Модели».","Verify or repair the model in Models."):tr("Выберите и загрузите Qwen3 Forced Aligner.","Choose and load Qwen3 Forced Aligner.");
}
function alignmentTime(sample,rate){const ms=Math.round(sample*1000/rate);return Math.floor(ms/60000)+":"+String(Math.floor(ms/1000)%60).padStart(2,"0")+"."+String(ms%1000).padStart(3,"0");}
function alignmentResultMarkup(result,wordsOpen){
  if(!result)return alignmentSnapshot.resultUnavailable?`<div class="asrSection toolResultCard" id="alignmentResult"><h2>${tr("Результат сопоставления","Alignment result")}</h2><output class="asrError" role="alert">${alignmentError("Alignment result unavailable")}</output></div>`:"";
  const words=result.words,rate=result.analysis_sample_rate,frames=result.analysisFrames;
  return `<div class="asrSection toolResultCard" id="alignmentResult"><div class="row"><h2>${tr("Интервалы слов","Word timings")}</h2><span class="grow"></span><small>${words.length} ${tr("слов","words")}</small></div>
    <output id="alignmentStale" class="asrError" role="status" hidden>${tr("Текст или язык изменены; показан предыдущий результат.","Text or language changed; showing the previous result.")}</output>
    <small>${tr("Текст этого результата","Transcript for this result")} · ${result.language==="ru"?tr("Русский","Russian"):tr("Английский","English")} · ${rate/1000} ${tr("кГц исходной записи","kHz source clock")}</small>
    <p class="alignmentTranscript">${esc(result.text)}</p>
    <div class="alignmentTimeline" role="img" aria-label="${tr("Интервалы слов на исходной записи","Word spans on original recording")}">${words.map(w=>`<span style="left:${100*w.start_sample/frames}%;width:${100*(w.end_sample-w.start_sample)/frames}%"></span>`).join("")}</div>
    <div class="row alignmentClock"><small>0:00.000</small><span class="grow"></span><small>${alignmentTime(frames,rate)}</small></div>
    <small>${tr("Нажмите на время, чтобы перейти к нему в оригинале. Модель не проверяет правильность текста.","Select a time to seek in the original. The model does not verify the transcript.")}</small>
    <details class="asrTimestamps" id="alignmentWords" ${wordsOpen?"open":""}><summary>${tr("Интервалы","Timings")} · ${words.length}</summary>${words.map((w,i)=>`<div class="asrTimestamp alignmentWord"><button class="outline" type="button" onclick="seekAlignment(${i})" title="${tr("Перейти к оригиналу","Seek original")}">${icon("skip-forward")}${alignmentTime(w.start_sample,rate)}–${alignmentTime(w.end_sample,rate)}</button><span>${esc(w.word)}</span></div>`).join("")}</details>
    <div class="asrActions"><button class="outline" id="alignmentExport" onclick="exportAlignment()">${icon("download")}${tr("Скачать JSON","Download JSON")}</button></div></div>`;
}
function paintAlignment(){
  const root=$("#alignmentDraft");if(!root)return;
  if(!alignmentSnapshot){root.innerHTML=`<div class="asrSection"><output id="alignmentNotice" class="asrError" role="alert" hidden></output>${alignmentNotice?`<button class="outline" onclick="refreshAlignment()">${tr("Повторить","Retry")}</button>`:`<p role="status">${tr("Загрузка…","Loading…")}</p>`}</div>`;syncAlignmentNotice();icons();return;}
  const {source,result}=alignmentSnapshot,recent=(alignmentSnapshot.recent||[]).filter(r=>alignmentId(r?.id)).slice(0,40);
  alignmentEdit??={sourceId:source?.id,text:"",language:""};
  const oldAudio=$("#alignmentSourceAudio"),oldWords=$("#alignmentWords"),oldRecent=$("#alignmentRecent")?.open;
  const focused=root.contains(document.activeElement)?document.activeElement.id:null,oldInput=$("#alignmentText"),selection=focused==="alignmentText"&&oldInput?[oldInput.selectionStart,oldInput.selectionEnd]:null;
  root.innerHTML=`<div class="asrSection asrSetup toolSourceCard"><h2>${alignmentLabel()}</h2><small>${tr("Привязывает слова известного текста к записи. Неверный текст тоже может получить интервалы: это не распознавание речи.","Aligns known transcript words to a recording. Incorrect text can still receive timings; this is not speech recognition.")}</small>
    <label class="asrFile toolUpload ${source?"":"toolUploadEmpty"}"><span>${tr("Исходная запись","Source recording")} · PCM16 WAV · ${tr("0,5 с – 5 мин · 8–192 кГц","0.5 s – 5 min · 8–192 kHz")}</span><span class="asrChooseFile">${icon("upload")}${source?tr("Заменить WAV","Replace WAV"):tr("Выбрать WAV","Choose WAV")}<input type="file" id="alignmentFile" aria-label="${tr("Исходная запись","Source recording")} · WAV" accept=".wav,audio/wav,audio/x-wav"></span></label>
    ${source?`<div class="asrSource"><strong>${esc(source.name)}</strong><small>${mediaDuration(source.duration)} · ${source.rate/1000} ${tr("кГц","kHz")} · ${source.channels===1?tr("моно","mono"):tr("стерео","stereo")} · ${weight(source.size)}</small>${alignmentSourceMissing()?"":`<audio id="alignmentSourceAudio" data-source="${source.id}" aria-label="${tr("Исходная запись","Source recording")}" preload="metadata" controls onerror="alignmentAudioUnavailable(this)" src="/tool-inputs/${source.id}.wav"></audio>`}</div>`:""}
    <output id="alignmentSourceStatus" class="asrError" role="alert" hidden></output>
    <label class="asrTextLabel"><span>${tr("Известный текст записи","Known transcript")}</span><textarea id="alignmentText" spellcheck="false" placeholder="${tr("Введите текст, который произнесён в записи","Enter the text spoken in the recording")}"></textarea><small id="alignmentTextCount"></small></label>
    </div>${toolLayoutSettings(true)}<div class="asrFields">${modelField("align")}<label><span>${tr("Язык текста","Transcript language")}</span><select id="alignmentLanguage"><option value="">${tr("Выберите язык","Choose language")}</option><option value="ru">${tr("Русский","Russian")}</option><option value="en">${tr("Английский","English")}</option></select></label></div>
    <output id="alignmentNotice" class="asrError" role="alert" hidden></output>
    <small id="alignmentModelHint"></small>
    <div class="asrActions"><button class="primary" id="alignmentRun" onclick="startAlignment()" disabled>${icon("audio-lines")}${tr("Сопоставить текст","Align text")}</button>${alignmentSnapshot.activeJob?`<button id="alignmentCancel" class="outline" onclick="alignmentAction('cancel',{id:alignmentSnapshot.activeJob.id})">${icon("square")}${tr("Отменить","Cancel")}</button>`:""}</div>
    <output id="alignmentJob" role="status" aria-live="polite">${esc(alignmentStatusText())}</output></div>
    ${alignmentResultMarkup(result,oldWords?oldWords.open:true)}
    ${recent.length?`<details class="asrRecent toolRecentCard" id="alignmentRecent" ${oldRecent?"open":""}><summary>${tr("Последние сопоставления","Recent alignments")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="alignmentAction('select',{id:'${r.id}'})"><span>${esc(r.sourceName)}</span><small>${r.count} ${tr("слов","words")} · ${mediaDate(r.time)}</small></button>`).join("")}</details>`:""}`;
  const player=$("#alignmentSourceAudio");if(oldAudio&&player&&oldAudio.dataset.source===player.dataset.source&&!oldAudio.error){oldAudio.hidden=false;player.replaceWith(oldAudio);}else oldAudio?.pause();
  const field=$("#alignmentText"),language=$("#alignmentLanguage");field.value=alignmentEdit.text;language.value=alignmentEdit.language;
  field.oninput=()=>{alignmentEdit.text=field.value;alignmentSyncModel();};language.onchange=()=>{alignmentEdit.language=language.value;alignmentSyncModel();};$("#alignmentFile").onchange=uploadAlignment;
  syncAlignmentNotice();alignmentSyncModel();mountToolWaves(root);icons();
  if(focused){const el=$("#"+focused);if(el&&!el.disabled){el.focus({preventScroll:true});if(selection&&el===field)el.setSelectionRange(...selection);}}
}
async function uploadAlignment(e){
  const file=e.target.files?.[0];if(!file||alignmentBusy||alignmentReading||alignmentRunning())return;
  const rev=++alignmentFileRevision,view=$("#alignmentDraft"),draftToken=alignmentSnapshot?.draftToken;
  const stillCurrent=()=>rev===alignmentFileRevision&&view?.isConnected&&$("#alignmentDraft")===view&&isAlignmentStudio();
  if(file.size>0xffffffff+8)return setAlignmentNotice("Recording exceeds the standard RIFF WAV format");
  if(file.size>25*1024*1024){if(stillCurrent())await alignmentAction("upload-wav",{file},draftToken);return;}
  alignmentReading=true;alignmentSyncModel();
  try{const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(!stillCurrent()||alignmentBusy||alignmentRunning())return;alignmentReading=false;await alignmentAction("upload",{name:file.name,audio},draftToken);
  }catch(error){if(stillCurrent())setAlignmentNotice(error.message);}
  finally{if(rev===alignmentFileRevision){alignmentReading=false;alignmentSyncModel();}}
}
function startAlignment(){if($("#alignmentRun")?.disabled)return;alignmentAction("start",{modelKey:modelInfo.active,sourceId:alignmentSnapshot.source.id,text:alignmentEdit.text,language:alignmentEdit.language});}
function seekAlignment(index){const result=alignmentSnapshot?.result,word=result?.words?.[index],audio=$("#alignmentSourceAudio");
  if(!word||!audio||alignmentSourceMissing()||audio.dataset.source!==result.sourceId)return;
  try{audio.currentTime=word.start_sample/result.analysis_sample_rate;}catch{}
}
function exportAlignment(){const result=alignmentSnapshot?.result;if(!result)return;
  const url=URL.createObjectURL(new Blob([JSON.stringify({schema:1,...result},null,2)],{type:"application/json"}));
  const name=result.sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_").slice(0,120).trim()||"recording",link=document.createElement("a");
  link.href=url;link.download=name+"-alignment.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}
async function selectAlignmentFromLibrary(id){const view=$("#alignmentDraft"),next=await refreshAlignment();if(!next||!view?.isConnected||$("#alignmentDraft")!==view||!isAlignmentStudio())return;
  if(alignmentBusy||alignmentRunning()){setAlignmentNotice("Alignment in progress");return;}await alignmentAction("select",{id},next.draftToken);
}
