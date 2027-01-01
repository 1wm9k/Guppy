// Studio tasks have independent drafts and outputs. Merely changing the
// workspace never changes the loaded engine session.
let studioTask = "tts", toolOperation = "vad", asrSnapshot, asrPoll, asrBusy = false, asrRevision = 0, asrFileRevision = 0, asrNotice, asrSubtitlePending, asrMic;
const asrEdits = new Map(), asrUnavailable = new Set();
const isAsrStudio = () => page === "speech" && studioTask === "asr";
const isToolStudio = () => page === "speech" && studioTask === "tools";
const isVadStudio = () => isToolStudio() && toolOperation === "vad";
const isIsolationStudio = () => isToolStudio() && toolOperation === "s2s";
const isDiarStudio = () => isToolStudio() && toolOperation === "diar";
const isSimilarityStudio = () => isToolStudio() && toolOperation === "spk";
const isConversionStudio = () => isToolStudio() && toolOperation === "vc";
const isSeparationStudio = () => isToolStudio() && toolOperation === "sep";
const isRestorationStudio = () => isToolStudio() && toolOperation === "restore";
const isAlignmentStudio = () => isToolStudio() && toolOperation === "align";
const isNonTtsStudio = () => isAsrStudio() || isToolStudio();
const studioModelKind = () => isAsrStudio() ? "asr" : isToolStudio() ? toolOperation : "speech";
const asrLabel = () => tr("Расшифровка", "Transcribe");
const toolLabel = () => tr("Аудиоинструменты", "Audio tools");
// Existing task handoffs use the same guarded route as the navigation.
function switchStudio(task) {
  if(task==="tools")return navigateRoute(toolOperation);
  if(studioRouteIds.includes(task))return navigateRoute(task);
}
async function uploadAudioWav(endpoint,file,tokenKey,token){
  const q=new URLSearchParams({name:file.name,[tokenKey]:token}),r=await fetch(endpoint+"?"+q,{method:"POST",headers:{"Content-Type":"audio/wav"},body:file});
  const data=await r.json();if(!r.ok)throw Error(data.error||"Upload failed");return data;
}
function asrMessage(message) {
  if(isAsrStudio()&&message==="Choose a PCM16 WAV file up to 25 MB")return tr("Выберите корректный WAV PCM16","Choose a valid PCM16 WAV recording");
  if (locale !== "ru") return message;
  return ({
    "Busy":"Дождитесь завершения операции",
    "Recording exceeds the standard RIFF WAV format":"Запись превышает предел формата RIFF WAV", "Normalized recording exceeds the standard RIFF WAV format":"Запись после преобразования превышает предел формата RIFF WAV",
    "Not enough available RAM for the native long audio operation":"Недостаточно доступной RAM для обработки этой записи","Not enough disk space for the recording and result":"Недостаточно свободного места для записи и результата",
    "Native result metadata exceeds available memory":"Недостаточно доступной памяти для метаданных результата","Recording exceeds the native transcription HTTP request limit":"Запись превышает действительный предел HTTP-запроса модели распознавания",
    "Generation stop could not be confirmed; check server":"Состояние сервера не подтверждено. Проверьте его перед повтором", "Transcription in progress":"Расшифровка уже идёт",
    "File exceeds 25 MB":"Файл больше 25 МБ", "Choose a PCM16 WAV file up to 25 MB":"Выберите WAV PCM16 размером до 25 МБ", "Choose a valid PCM16 WAV recording":"Выберите корректный WAV PCM16",
    "Recording must be at most 10 minutes":"Запись должна быть не длиннее 10 минут", "Select and load a transcription model":"Выберите и загрузите модель распознавания",
    "Transcription interrupted; retry":"Расшифровка прервана, попробуйте ещё раз", "Recording changed; choose the original file again":"Файл изменился. Выберите исходную запись заново",
    "Transcription model changed":"Модель изменилась. Повторите запрос", "Transcription draft changed; retry selection":"Выбор записи изменился. Повторите действие", "Invalid cleaned recording selection":"Неверный выбор очищенной записи", "Invalid transcript response":"Некорректный ответ распознавания",
    "Choose a recording first":"Сначала выберите запись", "Invalid transcript text":"Проверьте длину текста", "Transcription failed":"Не удалось распознать речь",
    "Could not save transcription state":"Не удалось сохранить состояние расшифровки",
    "Invalid subtitle request":"Неверный запрос субтитров", "Unknown transcript recording":"Исходная запись не найдена",
    "Original recognition has no usable segment timestamps":"Нет подходящих таймкодов исходного распознавания",
    "Original recognition timing does not match the recording":"Таймкоды исходного распознавания не соответствуют записи",
    "Subtitle export is too large":"Файл субтитров слишком большой", "Could not export original recognition subtitles":"Не удалось скачать субтитры исходного распознавания",
    "Microphone permission denied":"Нет разрешения на использование микрофона", "Microphone unavailable":"Микрофон недоступен. Выберите WAV",
    "Microphone recording interrupted":"Запись с микрофона прервана", "No microphone audio recorded":"Нет записанного звука", "Could not use microphone recording":"Не удалось использовать запись с микрофона"
  })[message] || modelError(message);
}
// Upload/action errors belong to this card, not the global toast. A failed
// recording never obscures the TTS Generate button after switching tasks.
function syncAsrNotice(){const box=$("#asrNotice");if(box){box.textContent=asrNotice?asrMessage(asrNotice.message):"";box.hidden=!asrNotice;}}
function setAsrNotice(message,kind="action"){asrNotice=message?{message,kind}:undefined;if(isAsrStudio()){if(!asrSnapshot&&message)paintAsr();else syncAsrNotice();}}
const asrSourceChanged="Recording changed; choose the original file again";
const asrKind=record=>record?.sourceKind===undefined?"asr-inputs":record.sourceKind==="asr-inputs"||record.sourceKind==="tool-outputs"?record.sourceKind:null;
const asrOwnerKey=record=>asrKind(record)&&/^[a-f0-9-]{36}$/.test(record?.sourceId||"")?asrKind(record)+"/"+record.sourceId+(asrKind(record)==="tool-outputs"?"/"+(record.sourceReceipt?.sha||""):""):"";
const asrCleanedLabel=()=>tr("Очищенная запись","Cleaned recording");
function asrAudioURL(draft){
  const kind=asrKind(draft);
  if(!kind||! /^[a-f0-9-]{36}$/.test(draft.sourceId||""))return "";
  const base="/"+kind+"/"+draft.sourceId+".wav";
  if(kind==="asr-inputs")return base;
  const r=draft.sourceReceipt;
  if(!/^[a-f0-9]{64}$/.test(r?.sha||"")||! /^[a-f0-9-]{36}$/.test(r?.originalId||""))return "";
  return base+"?"+new URLSearchParams({expected_sha:r.sha,expected_original:r.originalId});
}
const asrKnownMissing=()=>!!asrSnapshot?.source&&(asrSnapshot.sourceUnavailable===true||asrUnavailable.has(asrOwnerKey(asrSnapshot.draft)));
function asrAudioUnavailable(audio){
  if(!audio.isConnected||audio.dataset.owner!==asrOwnerKey(asrSnapshot?.draft)||audio.error?.code===1)return;
  asrUnavailable.add(audio.dataset.owner);asrSyncModel();
}
function asrSourceFailure(message){if(message===asrSourceChanged&&asrSnapshot?.source)asrUnavailable.add(asrOwnerKey(asrSnapshot.draft));}

const asrRunning = () => ["running","cancelling"].includes(asrSnapshot?.draft?.job?.state);
const asrLanguage = () => ({ru:tr("Русский","Russian"), en:tr("Английский","English"), uk:tr("Украинский","Ukrainian")});
function asrPage() {
  ws.innerHTML = `<section class="asrStudio"><div class="asrContent"><div id="asrDraft" role="region" aria-label="${asrLabel()}"></div></div></section>`;
  paintAsr(); refreshAsr();
}
function asrApply(next,verifiedSelection=false) {
  const wasRunning = asrRunning(), changed = JSON.stringify(next) !== JSON.stringify(asrSnapshot);
  if(asrSnapshot?.result?.id!==next.result?.id||asrOwnerKey(asrSnapshot?.result)!==asrOwnerKey(next.result))asrSubtitlePending=undefined;
  if(asrMic&&asrMic.token!==next.selectionToken){discardAsrMic(false);setAsrNotice("Transcription draft changed; retry selection","microphone");}
  // If a non-lossy refresh observes a changed persisted base, do not mark
  // a local edit clean simply because the user typed its *old* base again.
  const entry=asrEdits.get(next.result?.id);
  if(entry&&!entry.pending&&!entry.current&&asrEffective(next.result)!==entry.base){
    entry.current={id:next.result.id,text:asrEffective(next.result)};
  }
  asrSnapshot = next;
  if(verifiedSelection)asrUnavailable.delete(asrOwnerKey(next.draft));
  else if(changed&&next.draft?.job?.state==="error"&&next.draft.job.error===asrSourceChanged&&asrOwnerKey(next.draft.job)===asrOwnerKey(next.draft))asrSourceFailure(asrSourceChanged);
  if ((changed||verifiedSelection) && isAsrStudio()) paintAsr();
  clearTimeout(asrPoll);
  if (asrRunning()) asrPoll = setTimeout(refreshAsr, 750);
  else if (wasRunning) refreshModel().catch(()=>{});
}
async function refreshAsr() {
  clearTimeout(asrPoll);
  if (asrBusy) return;
  const revision = ++asrRevision;
  try { const next = await api("asr"); if(revision === asrRevision){if(asrNotice?.kind==="refresh")setAsrNotice();asrApply(next);} }
  catch(e) { if (revision !== asrRevision) return; setAsrNotice(e.message,"refresh"); if(asrRunning()) asrPoll=setTimeout(refreshAsr,3000); }
}
async function asrAction(action, body, done, errorKind="action") {
  if (asrBusy) return;
  if(action==="select")++asrFileRevision;
  if(["select","upload","upload-wav"].includes(action))asrSubtitlePending=undefined;
  const editEpoch=asrEditEpoch;asrBusy=true; ++asrRevision; clearTimeout(asrPoll); asrSyncModel();
  try { const next=action==="upload-wav"?await uploadAudioWav("/api/asr/upload-wav",body.file,"selectionToken",body.selectionToken):await api("asr/"+action,body); setAsrNotice(); done?.(); asrApply(editEpoch===asrEditEpoch?next:await api("asr")); }
  catch(e) { asrSourceFailure(e.message);setAsrNotice(e.message,errorKind); }
  finally { asrBusy=false; asrSyncModel(); clearTimeout(asrPoll); if(asrRunning())asrPoll=setTimeout(refreshAsr,500); refreshModel().catch(()=>{}); }
}
function asrFlag() {
  const job=asrSnapshot?.draft?.job;
  if(job?.state === "cancelling") return tr("Отмена · ждём завершения запроса", "Cancelling · waiting for the current request");
  if(job?.state === "running") return tr("Распознаём запись…", "Transcribing recording…");
  if(job?.state === "cancelled") return tr("Расшифровка отменена", "Transcription cancelled");
  if(job?.state === "error") return asrMessage(job.error);
  if(job?.state==="ready"&&!asrSnapshot.result)return tr("Расшифровка недоступна","Transcript unavailable");
  return "";
}
// A saved job says nothing about the current engine. Use the same accepted
// status as the model picker, including its in-flight target.
function asrModelState(item) {
  const s=modelInfo;
  if(generationRecoveryBlocked())return {hint:recoveryDetail()};
  if(!s)return {hint:tr("Проверяем состояние модели…","Checking model status…")};
  if(modelCommandPending())return {hint:modelCommandMatches("load",item?.id)?tr("Запрашиваем загрузку…","Requesting model load…"):modelCommandHint()};
  if(s.external)return {hint:tr("Для распознавания нужна локальная модель в Guppy.","Transcription requires a locally managed model in Guppy.")};
  if(s.pending)return {hint:tr("Проверьте скачивание в разделе «Модели».","Check the download in Manage models.")};
  if(!item)return {hint:tr("Выберите модель распознавания.","Choose a transcription model.")};
  if(s.phase==="loading"||s.target)return {hint:tr("Модель загружается…","Loading model…")};
  if(s.changing)return {hint:tr("Состояние модели меняется…","Model status is changing…")};
  if(item.integrity==="invalid")return {hint:tr("Модель недоступна. Проверьте файлы в разделе «Модели».","Model unavailable. Verify files in Manage models.")};
  if(s.phase==="idle"){
    return {hint:tr("Модель не загружена в память","Model not loaded"),load:itemProfile(item).name};
  }
  if(s.phase==="ready"&&s.ready&&s.task==="asr")
    return {hint:tr("Модель в памяти · локально на CPU","Model loaded · local CPU"),ready:true};
  return {hint:tr("Модель недоступна. Проверьте раздел «Модели».","Model unavailable. Check Manage models.")};
}
async function loadAsrModel(button){
  if(!isAsrStudio()||button!==$("#asrLoad")||button.hidden||button.disabled||locked()||startupPreferenceIntent||button.value!==modelInfo?.active)return;
  const id=button.value;
  if(document.activeElement===button)$("#asrModelHint").focus({preventScroll:true});
  await changeModel("load",{id},false);
}
// Only the result's recorded profile can name its producer, even after
// the corresponding installation has been removed.
function asrResultModel(result){
  const profile=result?.family&&itemProfile(result);
  return profile?.task==="asr"?[profile.name,result.variant].filter(Boolean).join(" "):"";
}
function asrSyncModel() {
  if(!isAsrStudio() || !$("#asrRun")) return;
  const field=$("#asrDraft .modelField");
  const item=taskModels("asr").find(i=>i.id===(modelInfo?.target||modelInfo?.active));
  const modelKey=JSON.stringify([item?.id,modelInfo?.external,modelInfo?.phase,modelInfo?.changing,modelInfo?.items?.length,locale]);
  if (field && field.dataset.key !== modelKey) {
    field.outerHTML=modelField("asr"); $("#asrDraft .modelField").dataset.key=modelKey; icons();
  }
  const {hint,ready=false,load}=asrModelState(item);
  const working=asrRunning()||asrBusy||!!asrMic;
  asrSyncMic();
  const missing=asrKnownMissing(),sourceStatus=$("#asrSourceStatus");
  $("#asrRun").disabled=working||!ready||!asrSnapshot?.source||missing||locked();
  if(sourceStatus){sourceStatus.hidden=!missing;sourceStatus.textContent=missing?(asrKind(asrSnapshot.draft)==="tool-outputs"?tr("Очищенная запись недоступна · выберите другой WAV","Cleaned recording unavailable · choose another WAV"):tr("Запись недоступна · выберите WAV заново", "Recording unavailable · choose WAV again")):"";}
  for(const button of $$(".asrTimestamp button"))button.disabled=missing;
  asrSyncSubtitles();
  for(const id of ["asrFile","asrLanguage"]) if($("#"+id)) $("#"+id).disabled=working;
  if($("#asrCancel"))$("#asrCancel").disabled=asrBusy||asrSnapshot.draft.job?.state==="cancelling"||asrSnapshot.canCancel===false;
  for(const button of $$("#asrRecent button"))button.disabled=working;
  asrSyncEdit();
  const different=$("#asrDifferentModel"),key=asrSnapshot.result?.modelKey;
  if(different)different.hidden=!item||modelInfo.external||!(/^[a-f0-9]{20}$/.test(key))||item.id===key;
  const status=$("#asrModelHint"),button=$("#asrLoad");
  if(status.textContent!==hint)status.textContent=hint;
  status.classList.toggle("asrReady",ready);
  button.hidden=!load;
  button.disabled=!load||working||locked()||!!startupPreferenceIntent;
  if(load){
    button.value=item.id;
    button.textContent=tr("Загрузить ","Load ")+load;
  }
}
// Only user-edited transcripts have an in-memory entry. A result retains the
// exact persisted base seen on edit even if a refresh observes a newer tab.
const asrDisplayText=value=>value.replace(/\r\n?/g,"\n");
const asrEffective=result=>result.editedText??result.text;
function asrGuardUnload(e){e.preventDefault();e.returnValue="";}
function asrTrimEdit(id,e){
  if(!e.pending&&!e.uncertain&&!e.current&&e.text===asrDisplayText(e.base)){
    asrEdits.delete(id);
  }
  if(asrEdits.size)window.addEventListener("beforeunload",asrGuardUnload);
  else window.removeEventListener("beforeunload",asrGuardUnload);
}
function asrInput(result,input){
  const present=asrEdits.has(result.id),e=asrEdits.get(result.id)??{base:asrEffective(result),sourceName:result.sourceName,sourceKind:asrKind(result),revision:0};
  e.text=input.value;++e.revision;e.error=false;asrEdits.set(result.id,e);
  asrTrimEdit(result.id,e);asrSyncEdit();
  if(present!==asrEdits.has(result.id))asrRefreshRecent();
}
let asrAckId,asrEditEpoch=0;
function asrSyncEdit(){
  const result=asrSnapshot?.result,input=$("#asrText");
  if(!result||!input||input.dataset.result!==result.id)return;
  const e=asrEdits.get(result.id),current=e?.current,save=$("#asrSave"),status=$("#asrEditStatus");
  save.disabled=asrBusy||!e||!!e.pending||!!current;
  const message=e?.pending?tr("Сохраняем…","Saving…"):e?.error?
    tr("Сохранение не подтверждено. Текст остался здесь. Попробуйте ещё раз.","Save not confirmed. Your text is still here. Try again."):
    current?tr("В другой вкладке сохранён другой текст. Ваш вариант оставлен в поле.","Another editor saved different text. Your version is still in the field."):
    e?tr("Есть несохранённые правки","Unsaved edits"):asrAckId===result.id?tr("Правки сохранены","Edits saved"):"";
  if(status.textContent!==message)status.textContent=message;
  status.classList.toggle("asrError",!!current||!!e?.error);
  $("#asrConflict").hidden=!current;
  const other=$("#asrOtherText"),value=current?(current.text||tr("(Пустой текст)","(Empty text)")):"";
  if(other.textContent!==value)other.textContent=value;
  for(const button of $$("#asrConflict button"))button.disabled=!!e?.pending||asrBusy;
}
async function asrSaveEdit(choice="save"){
  const result=asrSnapshot?.result,id=result?.id,e=asrEdits.get(id);
  if(!e||e.pending||asrBusy||!["save","mine","saved"].includes(choice))return;
  if(e.current?choice==="save":choice!=="save")return;
  const expectedText=e.current?.text??e.base,text=choice==="saved"?expectedText:e.text,revision=e.revision;
  e.pending=true;e.error=false;asrSyncEdit();let acknowledged=false;
  try{
    const response=await fetch("/api/asr/edit",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id,text,expectedText})});
    const body=await response.json();
    if(response.status===409&&body.current?.id===id&&typeof body.current.text==="string"&&(result.longRecording||body.current.text.length<=200000)){
      // Verified under the database lock. Never silently accept the remote
      // version, even if a third editor races an explicit resolution.
      e.current=body.current;e.uncertain=false;return;
    }
    if(!response.ok||body.editReceipt?.id!==id||body.editReceipt.text!==text)throw Error();
    e.base=text;e.current=null;e.uncertain=false;
    if(choice==="saved"&&e.revision===revision)e.text=asrDisplayText(text);
    asrAckId=id;acknowledged=true;
    // A response includes the server's *global* ASR selection: do not
    // switch this tab to whichever result another editor selected. Only
    // update the acknowledged record and its existing recent row here.
    if(asrSnapshot?.result?.id===id)asrSnapshot.result={...asrSnapshot.result,editedText:text};
    const row=asrSnapshot?.recent?.find(r=>r.id===id);if(row)row.text=text.slice(0,160);
    // Invalidate any older passive refresh still travelling to this tab.
    ++asrRevision;++asrEditEpoch;
    if(asrRunning()&&!asrBusy){clearTimeout(asrPoll);asrPoll=setTimeout(refreshAsr,500);}
  }catch{e.error=true;e.uncertain=true;}
  finally{
    e.pending=false;asrTrimEdit(id,e);
    if(isAsrStudio()&&asrSnapshot?.result?.id===id){
      const input=$("#asrText");if(acknowledged&&input&&input.value!==e.text)input.value=e.text;
      asrSyncEdit();if(acknowledged)asrRefreshRecent();
    }else if(isAsrStudio())asrRefreshRecent();
  }
}
function asrRecentItems(){
  const recent=asrSnapshot?.recent??[],ids=new Set(recent.map(r=>r.id));
  // The server intentionally caps recents. Pin local dirty rows that fell
  // outside its window so navigation never strands an unsaved transcript.
  return [...[...asrEdits].filter(([id])=>!ids.has(id)).map(([id,e])=>({id,sourceName:e.sourceName,sourceKind:e.sourceKind,text:e.text.slice(0,160)})),...recent].filter(r=>/^[a-f0-9-]{36}$/.test(r.id));
}
function asrRecentHTML(){
  const recent=asrRecentItems();if(!recent.length)return "";
  return `<summary>${tr("Последние расшифровки","Recent transcripts")} · ${recent.length}</summary>${recent.map(r=>`<button class="asrRecentRow" onclick="asrAction('select',{id:'${r.id}'})"><span>${r.sourceKind==="tool-outputs"?esc(asrCleanedLabel())+" · ":""}${esc(r.sourceName)}${asrEdits.has(r.id)?" · "+tr("Не сохранено","Unsaved"):""}</span><small>${esc(r.text||tr("Без текста","No text"))}</small></button>`).join("")}`;
}
function asrRefreshRecent(){const recent=$("#asrRecent");if(recent){recent.innerHTML=asrRecentHTML();recent.hidden=!recent.firstElementChild;asrSyncModel();}}
const asrHasSubtitleTiming=result=>result?.task==="asr"&&result.family==="tinyasr"&&result.variant==="EN-RU-UK"&&Number.isSafeInteger(result.sample_rate)&&result.sample_rate>0&&Array.isArray(result.segments)&&result.segments.length>0&&result.segments.every(s=>typeof s?.text==="string"&&s.text.trim());
function asrSyncSubtitles(){
  const result=asrSnapshot?.result,hint=$("#asrSubtitleHint"),missing=asrKnownMissing(),timed=asrHasSubtitleTiming(result);
  for(const button of $$("#asrSubtitleActions button"))button.disabled=!timed||missing||asrSubtitlePending?.id===result?.id;
  if(hint)hint.textContent=timed&&!missing?tr("Субтитры: исходный текст и таймкоды. Правки только в TXT.","Subtitles: original text and timing. Edits affect TXT only."):
    tr("Субтитры недоступны без исходной записи и таймкодов.","Subtitles require the original recording and timing.");
}
const asrTime = n => Number(n).toFixed(2)+tr(" с"," s");
function asrTimestamps(result) {
  if(!result.sample_rate) return "";
  const lists=[["segments",tr("Фрагменты","Segments")],["words",tr("Слова","Words")]];
  return lists.filter(([key])=>result[key]?.length).map(([key,title])=>{
    const spans=result[key],max=200;
    return `<details class="asrTimestamps"><summary>${title} · ${spans.length}</summary><div>${spans.slice(0,max).map(span=>`<div class="asrTimestamp"><button title="${tr("Перейти к моменту", "Seek to time")}" onclick="asrSeek(${span.start_sample / result.sample_rate})">${asrTime(span.start_sample/result.sample_rate)}–${asrTime(span.end_sample/result.sample_rate)}</button><span>${esc(key==="words"?span.word:span.text||"")}</span></div>`).join("")}${spans.length>max?`<small>${tr("Показаны первые", "Showing first")} ${max}</small>`:""}</div></details>`;
  }).join("");
}
function asrSeek(time) { const audio=$("#asrAudio"); if(!asrKnownMissing() && audio && Number.isFinite(audio.duration) && time>=0 && time<=audio.duration)audio.currentTime=time; }
function paintAsr() {
  const root=$("#asrDraft"); if(!root)return;
  if(!asrSnapshot) { root.innerHTML=`<div class="asrSection"><output id="asrNotice" class="asrError" role="alert" hidden></output>${asrNotice?`<button class="outline" onclick="refreshAsr()">${tr("Повторить", "Retry")}</button>`:`<p role="status">${tr("Загрузка…", "Loading…")}</p>`}</div>`; syncAsrNotice(); icons(); return; }
  const {draft,source,result}=asrSnapshot, running=asrRunning();
  const cleaned=asrKind(draft)==="tool-outputs",owner=asrOwnerKey(draft),audioURL=asrAudioURL(draft);
  const oldAudio=$("#asrAudio"), sameAudio=!!oldAudio && oldAudio.dataset.owner===owner&&!asrSnapshot.sourceUnavailable&&!!audioURL;
  const producer=asrResultModel(result);
  const edited=result && (asrEdits.get(result.id)?.text??asrEffective(result));
  const oldInput=$("#asrText"),focus=oldInput&&document.activeElement===oldInput&&oldInput.dataset.result===result?.id?
    {start:oldInput.selectionStart,end:oldInput.selectionEnd,direction:oldInput.selectionDirection,top:oldInput.scrollTop}:null;
  const recentOpen=$("#asrRecent")?.open;
  root.innerHTML=`<div class="asrSection asrSetup"><h2>${tr("Запись", "Recording")}</h2>
    <label class="asrFile">${tr("Аудиофайл", "Audio file")}<span class="asrChooseFile">${icon("upload")}${source?(cleaned?tr("Выбрать другой WAV","Choose another WAV"):tr("Заменить WAV", "Replace WAV")):tr("Выбрать WAV", "Choose WAV")}<input type="file" id="asrFile" aria-label="${tr("Выбрать WAV", "Choose WAV")}" accept=".wav,audio/wav,audio/x-wav"></span></label>
    <small>${tr("WAV PCM16 · длительные записи", "PCM16 WAV · long recordings")}</small>
    <div id="asrMicArea" class="asrMicArea"></div>
    <output id="asrNotice" class="asrError" role="alert" hidden></output>
    ${source?`<div class="asrSource">${cleaned?`<small class="asrCleanedBadge">${icon("audio-lines")}${asrCleanedLabel()} · ${source.rate/1000} ${tr("кГц","kHz")}</small>`:""}<strong>${esc(source.name)}</strong><small>${asrTime(source.duration)} · ${weight(source.size)}</small>${!asrSnapshot.sourceUnavailable&&audioURL?`<audio id="asrAudio" data-source="${source.id}" data-owner="${esc(owner)}" preload="metadata" controls onerror="asrAudioUnavailable(this)" src="${esc(audioURL)}"></audio>`:""}<output id="asrSourceStatus" class="asrError" role="alert" hidden></output></div>`:""}
    <div class="asrFields">${modelField("asr")}<label>${tr("Язык записи", "Recording language")}<select id="asrLanguage">${Object.entries(asrLanguage()).map(([code,name])=>`<option value="${code}" ${draft.language===code?"selected":""}>${name}</option>`).join("")}</select></label></div>
    <small id="asrModelHint" role="status" tabindex="-1"></small>
    <div class="asrActions"><button type="button" class="outline" id="asrLoad" onclick="loadAsrModel(this)" hidden></button><button class="primary" id="asrRun" onclick="startAsr()" ${running?"disabled":""}>${icon("file-text")}${tr("Расшифровать", "Transcribe")}</button>${running?`<button id="asrCancel" class="outline" onclick="asrAction('cancel',{id:asrSnapshot.draft.job.id})">${icon("square")}${tr("Отменить", "Cancel")}</button>`:""}</div>
    <output id="asrJob" class="${draft.job?.state==='error'?'asrError':''}" aria-live="polite">${esc(asrFlag())}</output>
    </div>
    ${result?`<div class="asrSection asrResult"><h2>${tr("Сохранённая расшифровка", "Saved transcript")}</h2><small>${asrKind(result)==="tool-outputs"?esc(asrCleanedLabel())+" · ":""}${esc(result.sourceName)} · ${asrLanguage()[result.requestLanguage]||esc(result.requestLanguage)}${producer?` · ${esc(producer)}<span id="asrDifferentModel" hidden> · ${tr("Сейчас выбрана другая модель","A different model is selected")}</span>`:""}</small>
      ${result.text.trim()?"":`<p class="asrEmptyText" role="status">${tr("Речь не распознана", "No speech recognized")}</p>`}
      <label class="asrTextLabel">${tr("Распознанный текст", "Recognized text")}<textarea id="asrText" data-result="${result.id}" ${result.longRecording?"":'maxlength="200000"'} rows="6" aria-describedby="asrEditStatus"></textarea></label>
      <div class="asrActions"><button class="outline" id="asrSave">${icon("save")}${tr("Сохранить правки", "Save edits")}</button><button class="outline" onclick="exportAsr()">${icon("download")}${tr("Скачать TXT", "Export TXT")}</button></div>
      <output id="asrEditStatus" aria-live="polite"></output>
      <div id="asrConflict" hidden><details><summary>${tr("Сохранённый вариант","View saved version")}</summary><pre id="asrOtherText"></pre></details><div class="asrActions"><button type="button" class="outline" onclick="asrSaveEdit('saved')">${tr("Взять сохранённый","Use saved version")}</button><button type="button" class="outline" onclick="asrSaveEdit('mine')">${tr("Сохранить мой вариант","Save my version")}</button></div></div>
      <small id="asrSubtitleHint"></small><div class="asrActions" id="asrSubtitleActions"><button type="button" class="outline" aria-label="${tr("Скачать SRT · исходное распознавание","Export SRT · original recognition")}" onclick="exportAsrSubtitles('srt')">${icon("download")}SRT</button><button type="button" class="outline" aria-label="${tr("Скачать VTT · исходное распознавание","Export VTT · original recognition")}" onclick="exportAsrSubtitles('vtt')">${icon("download")}VTT</button></div>
      ${asrTimestamps(result)}</div>`:""}
    <details class="asrRecent" id="asrRecent" ${asrRecentItems().length?"":"hidden"} ${recentOpen?"open":""}>${asrRecentHTML()}</details>`;
  if(sameAudio&&$("#asrAudio"))$("#asrAudio").replaceWith(oldAudio);
  else if(oldAudio){oldAudio.pause();oldAudio.removeAttribute("src");oldAudio.load();}
  const player=$("#asrAudio");if(player?.error)asrAudioUnavailable(player);
  $("#asrFile").onchange=uploadAsr;
  $("#asrLanguage").onchange=e=>asrAction("language",{language:e.target.value});
  if(result){
    const input=$("#asrText");input.value=edited;
    input.oninput=()=>{asrAckId=undefined;asrInput(asrSnapshot.result,input);};
    $("#asrSave").onclick=()=>asrSaveEdit();
    if(focus){input.focus({preventScroll:true});input.setSelectionRange(focus.start,focus.end,focus.direction);input.scrollTop=focus.top;}
  }
  syncAsrNotice(); asrSyncModel(); icons();
}
async function uploadAsr(e) {
  const revision=++asrFileRevision, file=e.target.files?.[0]; if(!file)return;
  if(asrBusy||asrRunning()||asrMic)return;
  const selectionToken=asrSnapshot?.selectionToken;if(!selectionToken)return setAsrNotice("Transcription draft changed; retry selection");
  if(file.size>0xffffffff+8)return setAsrNotice("Recording exceeds the standard RIFF WAV format");
  if(file.size>25*1024*1024){await asrAction("upload-wav",{file,selectionToken});return;}
  try {
    const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(revision!==asrFileRevision||!isAsrStudio()||asrRunning()||asrBusy||asrMic)return;
    if(selectionToken!==asrSnapshot?.selectionToken)return setAsrNotice("Transcription draft changed; retry selection");
    await asrAction("upload",{name:file.name,audio,selectionToken});
  }catch(error){if(revision===asrFileRevision&&isAsrStudio())setAsrNotice(error.message);}
}
function startAsr() {
  if(asrMic||$("#asrRun")?.disabled)return;
  asrAction("start",{modelKey:modelInfo.active,sourceKind:asrKind(asrSnapshot.draft),sourceId:asrSnapshot.source.id,language:$("#asrLanguage").value});
}
const asrExportName=result=>(result.sourceName.replace(/\.wav$/i,"").replace(/[^\p{L}\p{N}._ -]/gu,"_")||"transcript")+(asrKind(result)==="tool-outputs"?"-isolated":"");
function exportAsr() {
  const result=asrSnapshot?.result;if(!result)return;
  const name=asrExportName(result);
  const url=URL.createObjectURL(new Blob([$("#asrText").value],{type:"text/plain;charset=utf-8"}));
  const link=document.createElement("a");link.href=url;link.download=name+".txt";link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}

async function exportAsrSubtitles(format){
  const result=asrSnapshot?.result;
  if(!["srt","vtt"].includes(format)||!isAsrStudio()||!asrHasSubtitleTiming(result)||asrKnownMissing()||asrSubtitlePending?.id===result.id)return;
  const request={id:result.id,owner:asrOwnerKey(result),name:asrExportName(result)+"-raw."+format,long:result.longRecording===true};
  asrSubtitlePending=request;asrSyncSubtitles();
  const current=()=>asrSubtitlePending===request&&isAsrStudio()&&asrSnapshot?.result?.id===request.id&&asrOwnerKey(asrSnapshot.result)===request.owner;
  try{
    const href="/api/asr/subtitles?"+new URLSearchParams({id:request.id,format}),response=await fetch(href,{cache:"no-store"});
    if(!response.ok){const body=await response.json().catch(()=>({}));throw Error(body.error||"Could not export original recognition subtitles");}
    const expectedType=format==="srt"?"application/x-subrip":"text/vtt";
    if(response.headers.get("content-type")?.split(";")[0]!==expectedType)throw Error("Could not export original recognition subtitles");
    const length=Number(response.headers.get("content-length"));
    if(request.long&&Number.isSafeInteger(length)&&length>2*1024*1024){
      await response.body?.cancel().catch(()=>{});if(!current())return;if(asrNotice?.kind==="subtitle")setAsrNotice();
      const link=document.createElement("a");link.href=href;link.download=request.name;link.click();return;
    }
    const bytes=await response.blob();if(!current())return;
    if(!bytes.size||bytes.size>2*1024*1024)throw Error("Could not export original recognition subtitles");
    if(asrNotice?.kind==="subtitle")setAsrNotice();
    const url=URL.createObjectURL(bytes),link=document.createElement("a");link.href=url;link.download=request.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }catch(e){if(current()){asrSourceFailure(e.message);setAsrNotice(e.message,"subtitle");asrSyncModel();}}
  finally{if(asrSubtitlePending===request){asrSubtitlePending=undefined;if(isAsrStudio())asrSyncSubtitles();}}
}

// Microphone capture is a volatile local WAV source, never a native live ASR
// call. The exact observed draft token is carried only by explicit Use WAV.
const asrMicMaxBytes=25*1024*1024;
const asrMicSupported=()=>!!(navigator.mediaDevices?.getUserMedia&&window.AudioContext&&window.AudioWorkletNode);
const asrMicCurrent=m=>asrMic===m&&isAsrStudio();
const asrMicLimit=rate=>Math.min(Math.floor((asrMicMaxBytes-44)/2),600*rate);
function asrMicWav(m){
  if(!Number.isSafeInteger(m.rate)||m.rate<8000||m.rate>192000||!m.frames||m.frames>asrMicLimit(m.rate))throw Error("No microphone audio recorded");
  const size=m.frames*2,h=new ArrayBuffer(44),v=new DataView(h),ascii=(at,text)=>[...text].forEach((c,i)=>v.setUint8(at+i,c.charCodeAt(0)));
  ascii(0,"RIFF");v.setUint32(4,36+size,true);ascii(8,"WAVEfmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,m.rate,true);v.setUint32(28,m.rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);ascii(36,"data");v.setUint32(40,size,true);
  const blob=new Blob([h,...m.parts],{type:"audio/wav"});if(blob.size!==44+size)throw Error("Microphone recording interrupted");return blob;
}
function asrMicStopTracks(m){for(const track of m.stream?.getTracks()||[]){track.onended=null;track.stop();}}
function asrMicRelease(m){
  clearTimeout(m.wait);clearTimeout(m.idle);clearTimeout(m.deadline);asrMicStopTracks(m);
  if(m.node){m.node.port.onmessage=null;m.node.port.close();m.node.onprocessorerror=null;m.node.disconnect();}
  m.source?.disconnect();if(m.context&&m.context.state!=="closed")m.context.close().catch(()=>{});
  m.node=m.source=m.context=m.stream=null;
}
function discardAsrMic(update=true){
  const m=asrMic;if(!m)return;asrMic=undefined;asrMicRelease(m);
  const preview=$("#asrMicPreview");if(m.url&&preview?.src===m.url){preview.pause();preview.removeAttribute("src");preview.load();}
  if(m.url)URL.revokeObjectURL(m.url);m.parts=[];m.blob=null;
  if(update&&isAsrStudio())asrSyncModel();
}
function asrMicFail(m,message){if(!asrMicCurrent(m))return;discardAsrMic(false);setAsrNotice(message,"microphone");asrSyncModel();}
function asrMicClock(m){const label=$("#asrMicElapsed");if(label&&m.rate)label.textContent=asrTime(m.frames/m.rate);}
function asrSyncMic(){
  const area=$("#asrMicArea");if(!area)return;const m=asrMic,phase=m?.phase||"idle",key=phase+"/"+locale+"/"+(!!asrSnapshot?.source);
  if(area.dataset.state!==key){
    area.dataset.state=key;
    const cancel=`<button type="button" class="outline" id="asrMicDiscard" onclick="discardAsrMic()">${tr(phase==="review"||phase==="uploading"?"Отбросить":"Отменить", "Discard")}</button>`;
    area.innerHTML=phase==="idle"?`<div class="asrActions"><button type="button" class="outline" id="asrMicRecord" onclick="recordAsrMic()">${icon("mic")}${tr("Записать с микрофона","Record microphone")}</button></div><small>${asrMicSupported()?tr("Запись, затем расшифровка. Микрофон не работает в фоне.","Record, then transcribe. No background microphone."):tr("Микрофон недоступен. Выберите WAV.","Microphone unavailable. Choose a WAV.")}</small>`:
      phase==="requesting"?`<small role="status">${tr("Запрашиваем доступ к микрофону…","Waiting for microphone permission…")}</small><div class="asrActions">${cancel}</div>`:
      phase==="recording"||phase==="stopping"?`<div class="asrActions"><span class="asrMicRecording" role="status">${phase==="recording"?tr("● Запись","● Recording"):tr("Завершаем запись…","Finishing recording…")}</span><span id="asrMicElapsed"></span><button type="button" class="outline" id="asrMicStop" onclick="stopAsrMic()" ${phase==="stopping"?"disabled":""}>${icon("square")}${tr("Стоп","Stop")}</button>${cancel}</div>`:
      `<small>${m.reason==="limit"?tr("Достигнут лимит записи. Проверьте WAV.","Recording limit reached. Review the WAV."):tr("Прослушайте запись. При выходе без сохранения она будет отброшена.","Review the recording. Leaving without using it discards it.")} · ${asrTime(m.frames/m.rate)}</small><audio id="asrMicPreview" controls preload="metadata" src="${esc(m.url)}"></audio><div class="asrActions"><button type="button" class="outline" id="asrMicUse" onclick="useAsrMic()">${icon("check")}${tr("Использовать WAV","Use WAV")}</button>${cancel}</div>${asrSnapshot?.source?`<small>${tr("Будет выбрана новая запись. Предыдущий файл и расшифровка сохранятся.","Selects the new recording. The previous file and transcript stay saved.")}</small>`:""}`;
    icons();
  }
  if($("#asrMicRecord"))$("#asrMicRecord").disabled=asrBusy||asrRunning()||!asrMicSupported()||!asrSnapshot?.selectionToken;
  if($("#asrMicUse"))$("#asrMicUse").disabled=phase==="uploading"||asrBusy;
  if($("#asrMicDiscard"))$("#asrMicDiscard").disabled=phase==="uploading"&&asrBusy;
  if(m)asrMicClock(m);
}
async function recordAsrMic(){
  if(!isAsrStudio()||asrMic||asrBusy||asrRunning()||!asrSnapshot?.selectionToken)return;
  if(!asrMicSupported()){setAsrNotice("Microphone unavailable","microphone");return;}
  const m={phase:"requesting",token:asrSnapshot.selectionToken,parts:[],frames:0};++asrFileRevision;asrMic=m;if(asrNotice?.kind==="microphone")setAsrNotice();$("#asrAudio")?.pause();asrSyncModel();
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:{ideal:1}},video:false});
    m.stream=stream;if(!asrMicCurrent(m)){asrMicStopTracks(m);m.stream=null;return;}
    if(!stream.getAudioTracks().some(track=>track.readyState==="live"))throw Error("Microphone unavailable");
    m.wait=setTimeout(()=>asrMicFail(m,"Microphone unavailable"),5000);
    m.context=new AudioContext();m.rate=m.context.sampleRate;
    if(!Number.isSafeInteger(m.rate)||m.rate<8000||m.rate>192000||!m.context.audioWorklet)throw Error("Microphone unavailable");
    for(const track of stream.getAudioTracks())track.onended=()=>asrMicFail(m,"Microphone recording interrupted");
    await m.context.audioWorklet.addModule("/asr-mic-worklet.js");if(!asrMicCurrent(m))return;
    await m.context.resume();if(!asrMicCurrent(m))return;
    clearTimeout(m.wait);m.limit=asrMicLimit(m.rate);m.source=m.context.createMediaStreamSource(stream);m.node=new AudioWorkletNode(m.context,"guppy-mic-capture",{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],processorOptions:{maxFrames:m.limit}});
    const idle=()=>{clearTimeout(m.idle);m.idle=setTimeout(()=>asrMicFail(m,"Microphone recording interrupted"),5000);};
    m.node.port.onmessage=({data})=>{
      if(!asrMicCurrent(m)||!["recording","stopping"].includes(m.phase))return;
      if(data?.type==="pcm"){
        const b=data.data;if(!(b instanceof ArrayBuffer)||!b.byteLength||b.byteLength%2||b.byteLength>8192||m.frames+b.byteLength/2>m.limit)return asrMicFail(m,"Microphone recording interrupted");
        m.parts.push(b);m.frames+=b.byteLength/2;asrMicClock(m);if(m.phase==="recording")idle();return;
      }
      if(data?.type!=="done"||data.frames!==m.frames||!["stop","limit"].includes(data.reason)||(data.reason==="limit"&&m.frames!==m.limit)||(data.reason==="stop"&&m.phase!=="stopping"))return asrMicFail(m,"Microphone recording interrupted");
      asrMicRelease(m);
      try{m.blob=asrMicWav(m);m.parts=[];m.url=URL.createObjectURL(m.blob);m.reason=data.reason;m.phase="review";asrSyncModel();}
      catch(e){asrMicFail(m,e.message==="No microphone audio recorded"?e.message:"Microphone recording interrupted");}
    };
    m.node.onprocessorerror=()=>asrMicFail(m,"Microphone recording interrupted");
    m.phase="recording";m.source.connect(m.node);m.node.connect(m.context.destination);idle();m.deadline=setTimeout(()=>asrMicFail(m,"Microphone recording interrupted"),(m.limit/m.rate+10)*1000);asrSyncModel();
  }catch(e){if(asrMicCurrent(m))asrMicFail(m,["NotAllowedError","PermissionDeniedError","SecurityError"].includes(e.name)?"Microphone permission denied":"Microphone unavailable");}
}
function stopAsrMic(){
  const m=asrMic;if(m?.phase!=="recording")return;m.phase="stopping";clearTimeout(m.idle);clearTimeout(m.deadline);asrMicStopTracks(m);m.node.port.postMessage("stop");m.wait=setTimeout(()=>asrMicFail(m,"Microphone recording interrupted"),2500);asrSyncModel();
}
async function useAsrMic(){
  const m=asrMic;if(m?.phase!=="review"||asrBusy||asrRunning())return;
  if(m.token!==asrSnapshot?.selectionToken)return asrMicFail(m,"Transcription draft changed; retry selection");
  m.phase="uploading";$("#asrMicPreview")?.pause();asrSyncModel();
  try{
    const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(m.blob);});
    if(!asrMicCurrent(m)||m.token!==asrSnapshot?.selectionToken||asrBusy||asrRunning())return;
    const name=tr("Микрофон ","Microphone ")+new Date().toISOString().slice(0,19).replace("T"," ").replaceAll(":","-")+".wav";
    await asrAction("upload",{name,audio,selectionToken:m.token},()=>{if(asrMicCurrent(m))discardAsrMic(false);},"microphone");
  }catch(e){if(asrMicCurrent(m))setAsrNotice("Could not use microphone recording","microphone");}
  finally{if(asrMicCurrent(m)){m.phase="review";asrSyncModel();}}
}
window.addEventListener("pagehide",()=>discardAsrMic(false));
document.addEventListener("visibilitychange",()=>{if(document.hidden&&["requesting","recording","stopping"].includes(asrMic?.phase))asrMicFail(asrMic,"Microphone recording interrupted");});
