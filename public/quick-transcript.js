// Optional import helper. It never switches models, starts a download or
// invokes save/preview, and the same original File remains the reference.
function quickTranscriptMessage(reason){
  const messages={
    "external-runtime":tr("Нужен проверенный локальный движок Guppy.","Requires Guppy's verified local runtime."),
    "runtime-required":tr("Нужен проверенный аудиодвижок с CLI.","Requires the verified audio runtime with CLI."),
    "tinyasr-missing":tr("Установите TinyASR в разделе Модели.","Install TinyASR in Models."),
    "tinyasr-invalid":tr("Проверьте или восстановите TinyASR в Моделях.","Verify or repair TinyASR in Models."),
    busy:tr("Дождитесь завершения текущей задачи.","Wait for the current task to finish."),
    recovery:tr("Сначала завершите восстановление в Настройках → Данные.","Complete recovery in Settings → Data first."),
    "generation-recovery":tr("Подтвердите завершение предыдущей генерации в Студии или Операциях.","Confirm the previous generation ended in Studio or Jobs first."),
    "cleanup-required":tr("Не удалось подтвердить остановку или очистку. Задачи движка заблокированы.","Could not confirm termination or cleanup. Engine actions are blocked."),
    memory:tr("Недостаточно свободной оперативной памяти.","Not enough free RAM."),
    "Choose a PCM16 WAV up to 30 seconds and 25 MB":tr("Для распознавания нужен PCM16 WAV до 30 секунд и 25 МБ. Можно ввести текст вручную.","Transcription requires a PCM16 WAV up to 30 seconds and 25 MB. You can enter text manually."),
    "Quick transcript files changed":tr("Файлы модели или движка изменились. Проверьте установку.","Model or runtime files changed. Check the installation."),
    "Quick transcript runtime unavailable":tr("Проверенный CLI недоступен.","Verified CLI unavailable."),
    "Quick transcript timed out":tr("Распознавание заняло слишком много времени.","Transcription timed out."),
    "Quick transcript invalid result":tr("Некорректный или слишком длинный текст. Введите его вручную.","Invalid or too-long transcript. Enter it manually."),
    "Quick transcript cleanup failed":tr("Не удалось очистить временные файлы. Текст не получен.","Temporary file cleanup failed. No transcript returned."),
    "Quick transcript cancelled":tr("Распознавание отменено.","Transcription cancelled."),
    "Reference WAV changed; transcribe again":tr("Запись изменилась. Распознайте её снова или введите текст вручную.","The recording changed. Transcribe it again or enter the words manually."),
  };
  if(typeof reason==="string"&&reason.startsWith("Quick transcript unavailable: "))reason=reason.slice("Quick transcript unavailable: ".length);
  return Object.hasOwn(messages,reason)?messages[reason]:tr("Не удалось распознать запись. Текст можно ввести вручную.","Could not transcribe the recording. You can enter the words manually.");
}
async function quickAudioHash(bytes){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");}
function quickBase64(bytes){
  const a=new Uint8Array(bytes);if(typeof a.toBase64==="function")return a.toBase64();
  const parts=[];for(let i=0;i<a.length;i+=32768)parts.push(String.fromCharCode(...a.subarray(i,i+32768)));return btoa(parts.join(""));
}
function mountQuickTranscript(form){
  const file=form.elements.wav,words=form.elements.words;if(!file||!words)return;
  const wrap=document.createElement("div");wrap.className="quickTranscript";
  wrap.innerHTML=`<div class="quickTranscriptRow"><button type="button" class="outline quickTranscriptRun">${icon("file-text")}${tr("Распознать WAV","Transcribe WAV")}</button><select class="quickTranscriptLanguage" aria-label="${tr("Язык записи","Recording language")}"><option value="ru">${tr("Русский","Russian")}</option><option value="en">${tr("Английский","English")}</option><option value="uk">${tr("Украинский","Ukrainian")}</option></select><button type="button" class="outline quickTranscriptCancel" hidden>${tr("Отмена","Cancel")}</button></div><small class="quickTranscriptStatus" role="status" aria-live="polite"></small>`;
  words.closest("label").after(wrap);
  const run=wrap.querySelector(".quickTranscriptRun"),language=wrap.querySelector("select"),cancel=wrap.querySelector(".quickTranscriptCancel"),note=wrap.querySelector(".quickTranscriptStatus");
  language.value=locale==="ru"?"ru":"en";
  let availability=null,operation=null,edit=0,applying=false,applied=null,stale=false,read=0,lastStatusKey="",sawGenerationBarrier=false,notice="";
  const say=text=>{notice=text;note.textContent=text;};
  const generationPending=()=>typeof generationRecoveryBlocked==="function"&&generationRecoveryBlocked();
  function modelStatusKey(){return JSON.stringify([generationPending(),!!modelInfo?.busy,!!modelInfo?.changing,!!modelInfo?.verification,modelInfo?.items?.filter(i=>i.family==="tinyasr").map(i=>[i.id,i.integrity]),!!modelInfo?.external]);}
  function paint(){
    const running=!!operation,submitting=form.dataset.submitting==="1",busy=!!modelInfo?.busy||!!modelInfo?.changing||!!modelInfo?.verification;
    const blocked=generationPending();
    run.disabled=blocked||running||submitting||!file.files[0]||!availability?.available||busy;
    language.disabled=submitting;cancel.hidden=!running;cancel.disabled=!running;
    note.textContent=blocked?quickTranscriptMessage("generation-recovery"):notice||(availability&&!availability.available?quickTranscriptMessage(availability.reason):busy&&!running?quickTranscriptMessage("busy"):"");
    if(form.elements.sample)syncVoicePreviewForm(form);
  }
  async function checkStatus(){
    const id=++read;try{const r=await fetch("/api/voice-transcript",{cache:"no-store",signal:AbortSignal.timeout(3000)});if(!r.ok)throw Error();const value=await r.json();if(typeof value.available!=="boolean")throw Error();if(form.isConnected&&id===read){availability=value;paint();}}
    catch{if(form.isConnected&&id===read){availability={available:false,reason:"runtime-required"};paint();}}
  }
  form.quickTranscriptRefresh=()=>{
    const barrier=generationPending();if(sawGenerationBarrier&&!barrier){availability=null;read++;}sawGenerationBarrier=barrier;
    const key=modelStatusKey();if(key!==lastStatusKey){lastStatusKey=key;if(!operation)void checkStatus();}paint();
  };
  function stop(message){if(!operation)return;operation.controller.abort();say(message||quickTranscriptMessage("Quick transcript cancelled"));}
  function setWords(value){applying=true;try{words.value=value;words.dispatchEvent(new Event("input",{bubbles:true}));}finally{applying=false;}}
  words.addEventListener("input",()=>{if(applying)return;edit++;if(operation)stop(quickTranscriptMessage("Quick transcript cancelled"));});
  file.addEventListener("change",()=>{
    edit++;say("");stop(tr("Запись изменилась. Распознавание отменено.","Recording changed. Transcription cancelled."));
    if(applied&&file.files[0]!==applied.file){
      // Remove only untouched machine-filled text. A person's edits are
      // retained, but require an explicit same-reference review before save.
      if(words.value===applied.text&&edit===applied.edit+1){setWords("");stale=false;say(tr("Запись изменилась. Расшифруйте новую запись.","Recording changed. Transcribe the new recording."));}
      else{stale=true;say(tr("Запись изменилась. Проверьте соответствие текста новой записи.","Recording changed. Check that the text matches the new recording."));}
      applied=null;
    }
    if(stale)say(tr("Запись изменилась. Проверьте соответствие текста новой записи.","Recording changed. Check that the text matches the new recording."));
    void checkStatus();paint();
  });
  language.addEventListener("change",()=>{edit++;stop(tr("Язык изменился. Распознавание отменено.","Language changed. Transcription cancelled."));paint();});
  cancel.onclick=()=>stop();
  run.onclick=async()=>{
    if(operation||run.disabled)return;
    const selected=file.files[0],spoken=language.value,initial=words.value,sequence=edit;
    if(initial.trim()&&!(await ask(tr("Заменить текущую расшифровку результатом TinyASR?","Replace the current transcript with TinyASR's result?"),tr("Распознать","Transcribe"),false)))return;
    if(!form.isConnected||operation||generationPending()||form.dataset.submitting==="1"||file.files[0]!==selected||language.value!==spoken||edit!==sequence||words.value!==initial)return;
    if(!selected||!selected.size||selected.size>25000000){say(quickTranscriptMessage("Choose a PCM16 WAV up to 30 seconds and 25 MB"));return;}
    const current={controller:new AbortController()},signal=current.controller.signal;operation=current;
    const submits=[...form.querySelectorAll("button")].filter(b=>b.type==="submit").map(b=>[b,b.disabled]);for(const [b] of submits)b.disabled=true;
    form.dataset.quickTranscribing="1";say(tr("Распознаём запись на CPU…","Transcribing on CPU…"));paint();
    // Avoid late application if this modal or inline form is replaced.
    const observer=new MutationObserver(()=>{if(!form.isConnected)current.controller.abort();});observer.observe(document.body,{childList:true,subtree:true});
    const valid=()=>!signal.aborted&&!generationPending()&&form.isConnected&&operation===current&&file.files[0]===selected&&language.value===spoken&&edit===sequence&&words.value===initial;
    try{
      const bytes=await selected.arrayBuffer(),sha=await quickAudioHash(bytes);if(!valid())return;
      const r=await fetch("/api/voice-transcript",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({audio:quickBase64(bytes),language:spoken}),signal});
      const data=await r.json();if(!valid())return;if(!r.ok)throw Error(data.error||"Quick transcript failed");
      if(typeof data.text!=="string"||data.text.length>4000||data.sourceSha!==sha||data.language!==spoken)throw Error("Quick transcript invalid result");
      if(!data.text.trim()){say(tr("Речь не обнаружена. Текущий текст сохранён.","No speech detected. The current text was kept."));return;}
      setWords(data.text);applied={file:selected,sha,text:data.text,edit};stale=false;
      say(tr("Расшифровка готова.","Transcript ready."));
    }catch(e){if(valid())say(quickTranscriptMessage(e.message));}
    finally{observer.disconnect();if(operation===current){operation=null;delete form.dataset.quickTranscribing;if(form.isConnected){for(const [b,disabled] of submits)b.disabled=disabled;paint();}}}
  };
  // The actual submission bytes must match the automatically transcribed
  // recording. Manual imports without a quick receipt remain untouched.
  form.quickTranscriptReceipt=async(wav,base64)=>{
    if(file.files[0]!==wav)throw Error(quickTranscriptMessage("Reference WAV changed; transcribe again"));
    if(stale&&words.value.trim()){
      const text=words.value,sequence=edit;
      if(!(await ask(tr("Запись изменилась. Подтверждаете, что текст соответствует новой записи?","The recording changed. Does the text match the new recording?"),tr("Продолжить","Continue"),false)))return {cancelled:true};
      if(!form.isConnected||file.files[0]!==wav||words.value!==text||sequence!==edit)throw Error(quickTranscriptMessage("Reference WAV changed; transcribe again"));
      stale=false;
    }
    if(!applied)return {};
    const receipt=applied,raw=atob(base64),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    const sha=await quickAudioHash(bytes);
    if(!form.isConnected||file.files[0]!==wav||applied!==receipt||receipt.file!==wav||sha!==receipt.sha)throw Error(quickTranscriptMessage("Reference WAV changed; transcribe again"));
    return {referenceSha:sha};
  };
  form.quickTranscriptRefresh();icons();
}
