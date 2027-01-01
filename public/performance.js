let monitor,
  monitorEnd = 0;
// The native task-SSE option belongs only to the exact verified Qwen artifact;
// do not inherit Drama's stream toggle on a different Base or custom model.
function qwenStreamAvailable(info = modelInfo) {
  const item=info?.items?.find(i=>i.id===info.active);
  return info?.streamingAvailable===true && itemProfile(item||info)?.streamTransport==="task_sse";
}
function livePlaybackEnabled(info = modelInfo) {
  if(!info?.tuning?.stream||prefs.live===false||info.external)return false;
  const p=itemProfile(info.items?.find(i=>i.id===info.active)||info);
  return p?.streamTransport==="task_sse"?qwenStreamAvailable(info):!!p?.streaming;
}
function unlockMonitor() {
  if (!livePlaybackEnabled()) return;
  try {
    monitor ??= new AudioContext();
  } catch {
    return;
  }
  monitor.resume().catch(() => {});
}
function qwenStreamError(message) {
  const raw=String(message||"");
  if(raw==="Streaming is not verified for this model artifact")return tr("Потоковый режим не проверен для этого файла модели","Streaming is not verified for this model artifact");
  if(raw==="Native model did not enter streaming mode")return tr("audio.cpp не перешёл в потоковый режим","Native model did not enter streaming mode");
  if(raw==="Task SSE take audio limit exceeded")return tr("Потоковый дубль слишком длинный. Разделите диалог или сократите дубль.","Streaming take is too long. Split the dialogue or shorten the take.");
  const prefix="Native streaming error: ";
  if(raw.startsWith(prefix))return tr("Ошибка потоковой генерации: ",prefix)+raw.slice(prefix.length,prefix.length+350);
  if(locale==="ru"&&/^(Task SSE|Invalid task SSE|Malformed task SSE|Expected task SSE|Invalid streaming WAV|Truncated streaming WAV|Unexpected Qwen streaming audio|Data after task SSE|Event after final task result)/.test(raw))return "Ошибка потока audio.cpp: "+raw.slice(0,200);
  return modelError(localizedError(raw)||raw);
}
// Mark only an interrupted HTTP read as transport loss. Explicit terminal
// native errors and malformed complete responses are not retried.
class JobTakeTransportError extends Error {}
function jobTakeTransport(error){
  if(error instanceof TypeError)return new JobTakeTransportError(tr("Связь с сервером прервана","Connection to the server lost"));
  return error;
}
function preserveTransportMonitor(error,received,muted){
  if(error instanceof JobTakeTransportError){error.monitorReceived=!!received;error.monitorMuted=!!muted;}
  return error;
}
// A stopped job is a terminal result, not a native/model error. Keep its
// owner check in each transport, including ordinary JSON and live recovery.
async function readJobTakeResponse(response,body,qwen=false){
  let part;try{part=await response.json();}catch(e){throw jobTakeTransport(e);}
  if(isStoppedTake(part,body.id))return part;
  if(!response.ok||part?.error)throw Error(qwen?qwenStreamError(part?.error):localizedError(part?.error)||tr("Ошибка сервера","Server error"));
  return part;
}
async function jobTakeJson(body){
  let response;try{response=await fetch("/api/job-take",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});}catch(e){throw jobTakeTransport(e);}
  return readJobTakeResponse(response,body);
}
const rawJobPreviews=new Set();
function syncRawPreviewControls(){
  const bar=page==="speech"&&!isNonTtsStudio()?$("#workspace .bar"):page==="design"?$("#go")?.parentElement:null;
  for(const session of rawJobPreviews){
    if(session.stopping||session.muted)continue;
    const control=session.control;
    control.classList.toggle("liveStop",!bar);control.classList.toggle("rawLiveInline",!!bar);
    if(bar){if(control.parentElement!==bar)bar.prepend(control);}
    else if(control.parentElement!==document.body)document.body.append(control);
  }
}
function stopRawPreview(session){
  session.stopping=true;
  for(const src of session.sources){try{src.stop();}catch{}try{src.disconnect();}catch{}}
  session.sources.clear();try{session.gain.disconnect();}catch{}session.control.remove();
}
function stopJobPreview(id){
  for(const session of rawJobPreviews)if(session.jobId===id&&!session.complete)stopRawPreview(session);
  for(const session of qwenPreviews)if(session.jobId===id&&!session.complete){
    session.stopping=true;session.muted=true;stopQwenSources(session);
  }
  if(qwenPreviews.size)syncQwenMonitor();
}
async function requestTake(body) {
  const qwen=qwenStreamAvailable();
  if (!livePlaybackEnabled() || !monitor || monitor.state !== "running") {
    const result=jobTakeJson(body);
    return qwen&&modelInfo?.tuning?.stream ? result.catch(e=>{if(e instanceof JobTakeTransportError)throw e;throw Error(qwenStreamError(e.message));}) : result;
  }
  let response;
  try {
    response = await fetch("/api/job-take", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, live: true }),
    });
  } catch(e) {
    // A socket can be destroyed before the browser obtains response headers.
    // Only a Qwen live fetch network rejection recovers the existing take;
    // ordinary/raw requests and explicit aborts/HTTP/JSON errors stay failures.
    if(!qwen||!(e instanceof TypeError))throw jobTakeTransport(e);
    return recoverQwenFinal(body,startQwenPreview(monitor,true,body));
  }
  if (!response.headers.get("content-type")?.includes("ndjson")) {
    return readJobTakeResponse(response,body,qwen);
  }
  if(qwen)return listenQwenTake(response,monitor,body);
  const ctx = monitor,
    gain = ctx.createGain();
  gain.connect(ctx.destination);
  gain.gain.value = Number(localStorage.guppyVolume || 1);
  const stop = document.createElement("button");
  stop.className = "outline rawLiveControl";
  stop.textContent = tr("Отключить прослушивание", "Mute preview");
  const session={jobId:body.id,gain,control:stop,sources:new Set(),stopping:false,muted:false,complete:false,received:false};
  stop.onclick=()=>{session.muted=true;gain.disconnect();stop.remove();};
  rawJobPreviews.add(session);
  if(jobPreviewStopping(body.id))stopRawPreview(session);else syncRawPreviewControls();
  const floor=monitorEnd;
  let next = monitorEnd,
    pending = "",
    odd = "",
    take;
  try {
    const reader = response.body
      .pipeThrough(new TextDecoderStream())
      .getReader();
    while (true) {
      const {done,value}=await reader.read().catch(e=>{const error=jobTakeTransport(e);if(error instanceof JobTakeTransportError){preserveTransportMonitor(error,session.received,session.muted||jobPreviewStopping(body.id));stopRawPreview(session);}throw error;});
      if (done) break;
      const rows = (pending + value).split("\n");
      pending = rows.pop();
      for (const row of rows) {
        const part = JSON.parse(row);
        if(isStoppedTake(part,body.id)){stopRawPreview(session);return part;}
        if (part.error) throw Error(part.error);
        if (part.take) {
          take = part.take;
          continue;
        }
        const bytes = odd + atob(part.pcm),
          n = bytes.length >> 1;
        odd = bytes.slice(n * 2);
        if (!n||session.stopping) continue;
        const buffer = ctx.createBuffer(1, n, part.rate),
          channel = buffer.getChannelData(0);
        for (let i = 0; i < n; i++)
          channel[i] =
            (((bytes.charCodeAt(2 * i) | (bytes.charCodeAt(2 * i + 1) << 8)) <<
              16) >>
              16) /
            32768;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(gain);session.sources.add(src);
        src.onended=()=>{session.sources.delete(src);try{src.disconnect();}catch{}};
        if (next < ctx.currentTime || !next) next = ctx.currentTime + 0.65;
        src.start(next);session.received=true;
        next += buffer.duration;
        monitorEnd = next;
      }
    }
    if(!take){
      // A missing terminal, including a truncated tail without a complete
      // row, is transport loss. Complete malformed rows still fail above.
      const error=preserveTransportMonitor(new JobTakeTransportError(tr("Поток прерван","Stream interrupted")),session.received,session.muted||jobPreviewStopping(body.id));
      stopRawPreview(session);throw error;
    }
    session.complete=true;take.monitored=true;
    if(session.stopping)take.monitorMuted=true;
    return take;
  } finally {
    session.complete=true;
    if(session.stopping){
      rawJobPreviews.delete(session);stopRawPreview(session);
      if(monitorEnd===next)monitorEnd=Math.max(ctx.currentTime,floor);
    }else setTimeout(
      () => {
        rawJobPreviews.delete(session);stop.remove();
        gain.disconnect();
      },
      Math.max(0, next - ctx.currentTime) * 1000 + 100,
    );
  }
}
// Qwen task-SSE is translated to validated mono PCM NDJSON by Guppy. Keep a
// single small status/mute control across any overlapping playback tails, and
// leave the existing raw Drama monitor unchanged.
const qwenPreviews=new Set();
let qwenTimelineFloor=0;
function syncQwenMonitor() {
  const active=[...qwenPreviews].at(-1);
  let control=$("#qwenLiveMonitor");
  if(!active){control?.remove();return;}
  if(!control){
    control=document.createElement("div");
    control.id="qwenLiveMonitor";
    control.className="qwenLiveMonitor";
    control.innerHTML=`<small role="status" aria-live="polite" id="qwenLiveStatus"></small><button type="button" class="outline" id="qwenMutePreview">${tr("Отключить звук","Mute preview")}</button>`;
    control.querySelector("button").onclick=muteQwenPreviews;
  }
  // In the speech studio use an actual layout row, never float over Generate,
  // Stop or the previous player on a phone. Keep mute available on other pages.
  const bar=page==="speech"&&!isNonTtsStudio()?$("#workspace .bar"):null;
  control.classList.toggle("qwenLiveInline",!!bar);
  control.classList.toggle("liveStop",!bar);
  if(bar){if(control.parentElement!==bar)bar.prepend(control);}
  else if(control.parentElement!==document.body)document.body.append(control);
  const state=active.stopping?"stopping":active.detached?"detached":active.muted?"muted":active.unavailable?"unavailable":active.received?"audio":"waiting";
  if(control.dataset.state!==state){
    control.dataset.state=state;
    control.querySelector("small").textContent={
      stopping:tr("Остановка запрошена · звук выключен","Stop requested · preview muted"),
      waiting:tr("Ожидаем первый фрагмент аудио…","Waiting for first audio…"),
      audio:tr("Первый фрагмент аудио получен","First audio received"),
      muted:tr("Генерация продолжается без звука","Generating without preview sound"),
      unavailable:tr("Прослушивание недоступно","Live preview unavailable"),
      detached:active.early
        ? tr("Не удалось подключить прослушивание. Ждём готовый дубль…","Preview could not connect. Waiting for the finished take…")
        : tr("Прослушивание прервано. Ждём готовый дубль…","Preview disconnected. Waiting for the finished take…"),
    }[state];
  }
  control.querySelector("button").disabled=[...qwenPreviews].every(p=>p.muted||p.unavailable||p.detached);
}
function stopQwenSources(session) {
  for(const src of session.sources){try{src.stop();}catch{}try{src.disconnect();}catch{}}
  session.sources.clear();
  try{session.gain.disconnect();}catch{}
}
function finishQwenPreview(session) {
  const ownsEnd=monitorEnd===session.next;
  clearTimeout(session.timer);
  // The normal timer runs after the expected tail. Stop any source still
  // pending (for example if the browser suspended its audio clock).
  stopQwenSources(session);
  qwenPreviews.delete(session);
  if(ownsEnd)monitorEnd=Math.max(session.ctx.currentTime,qwenTimelineFloor,...[...qwenPreviews].filter(p=>!p.muted&&!p.unavailable&&!p.detached).map(p=>p.next));
  if(!qwenPreviews.size)qwenTimelineFloor=0;
  syncQwenMonitor();
}
function muteQwenPreviews() {
  const sessions=[...qwenPreviews],floor=qwenTimelineFloor;
  const ownsEnd=sessions.some(p=>!p.detached&&monitorEnd===p.next);
  for(const session of sessions){
    if(session.detached)continue;
    session.muted=true;
    stopQwenSources(session);
    if(session.complete)finishQwenPreview(session);
  }
  if(ownsEnd&&sessions.length)monitorEnd=Math.max(sessions[0].ctx.currentTime,floor);
  syncQwenMonitor();
}
function startQwenPreview(ctx,early=false,body={}) {
  const gain=early?null:ctx.createGain();
  if(gain){gain.connect(ctx.destination);gain.gain.value=Number(localStorage.guppyVolume||1);}
  if(!qwenPreviews.size)qwenTimelineFloor=monitorEnd;
  const session={ctx,gain,jobId:body.id,sources:new Set(),next:monitorEnd,received:false,muted:false,unavailable:false,complete:false,detached:early,early};
  qwenPreviews.add(session);
  if(jobPreviewStopping(body.id)){session.stopping=true;session.muted=true;stopQwenSources(session);}
  syncQwenMonitor();
  return session;
}
async function recoverQwenFinal(body,session) {
  try{
    const final=await jobTakeJson({id:body.id,index:body.index,live:false});
    if(isStoppedTake(final,body.id))return final;
    if(typeof final?.id!=="string")throw Error(tr("Некорректный результат","Invalid take result"));
    final.monitored=session.received&&!session.unavailable;
    final.monitorMuted=session.muted;
    return final;
  }catch(error){if(error instanceof JobTakeTransportError)throw preserveTransportMonitor(error,session.received&&!session.unavailable,session.muted);throw Error(qwenStreamError(error.message));}
  finally{finishQwenPreview(session);}
}
async function listenQwenTake(response,ctx,body) {
  const session=startQwenPreview(ctx,false,body),gain=session.gain;
  let reader,take,pending="",transportLost=false;
  const invalid=()=>Error(tr("Некорректный поток аудио","Invalid audio stream"));
  try{
    reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
    while(true){
      const {done,value}=await reader.read().catch(e=>{transportLost=true;throw e;});
      if(done)break;
      const rows=(pending+value).split("\n");
      pending=rows.pop();
      for(const row of rows){
        if(!row.trim())continue;
        let part;
        try{part=JSON.parse(row);}catch{throw invalid();}
        if(!part||typeof part!=="object"||take)throw invalid();
        if(isStoppedTake(part,body.id)){finishQwenPreview(session);try{await reader.cancel();}catch{}return part;}
        if(part.error)throw Error(qwenStreamError(part.error));
        if(part.take){if(typeof part.take!=="object"||typeof part.take.id!=="string")throw invalid();take=part.take;continue;}
        if(typeof part.pcm!=="string"||part.rate!==24000||part.channels!==1)throw invalid();
        let bytes;
        try{bytes=atob(part.pcm);}catch{throw invalid();}
        if(bytes.length%2)throw invalid();
        const n=bytes.length/2;
        if(!n||session.muted||session.unavailable)continue;
        if(ctx.state!=="running"){
          session.unavailable=true;stopQwenSources(session);syncQwenMonitor();continue;
        }
        const buffer=ctx.createBuffer(1,n,part.rate),channel=buffer.getChannelData(0);
        for(let i=0;i<n;i++)channel[i]=(((bytes.charCodeAt(2*i)|(bytes.charCodeAt(2*i+1)<<8))<<16)>>16)/32768;
        const src=ctx.createBufferSource();
        src.buffer=buffer;
        src.connect(gain);
        session.sources.add(src);
        src.onended=()=>{session.sources.delete(src);try{src.disconnect();}catch{}};
        if(session.next<ctx.currentTime||!session.next)session.next=ctx.currentTime+0.65;
        src.start(session.next);
        session.next+=buffer.duration;
        monitorEnd=session.next;
        if(!session.received){session.received=true;syncQwenMonitor();}
      }
    }
    if(!take){transportLost=true;throw Error(tr("Поток прерван","Stream interrupted"));}
    if(pending.trim())throw invalid();
    session.complete=true;
    // The final player must still autoplay as usual if no live audio was
    // scheduled. Explicit mute is a separate transient user choice.
    take.monitored=session.received&&!session.unavailable;
    take.monitorMuted=session.muted;
    if(session.muted||session.unavailable||!session.received)finishQwenPreview(session);
    else session.timer=setTimeout(()=>finishQwenPreview(session),Math.max(0,session.next-ctx.currentTime)*1000+100);
    return take;
  }catch(e){
    if(!transportLost){
      // A reported terminal error or a malformed complete event is not a
      // detached preview. Fail honestly; do not hide it with another request.
      finishQwenPreview(session);
      try{await reader?.cancel();}catch{}
      throw e;
    }
    // The server can disconnect a slow preview listener while its queued
    // render continues. End this monitor immediately, then await the exact
    // same durable job/index once via the existing ordinary result route.
    const ownsEnd=monitorEnd===session.next;
    session.detached=true;
    stopQwenSources(session);
    if(ownsEnd)monitorEnd=Math.max(ctx.currentTime,qwenTimelineFloor,...[...qwenPreviews].filter(p=>!p.muted&&!p.unavailable&&!p.detached).map(p=>p.next));
    syncQwenMonitor();
    try{await reader?.cancel();}catch{}
    return await recoverQwenFinal(body,session);
  }finally{try{reader?.releaseLock();}catch{}}
}
// The startup checkbox is also part of the full model settings form.
// One unresolved local preference write owns both surfaces through remount;
// only a status accepted from after its HTTP result releases the lock.
let startupPreferenceIntent=null;
const pendingPreferenceText=()=>tr("Сохраняем настройки модели… Дождитесь подтверждения.","Saving model settings… Wait for confirmation.");
function fillModelSettings(values){
  if(typeof values?.auto==="boolean"&&$("#mmAuto"))$("#mmAuto").checked=values.auto;
  if(Number.isInteger(values?.idle)&&$("#mmIdle"))$("#mmIdle").value=values.idle;
  if(typeof values?.backend==="string"&&$("#mmBackend"))$("#mmBackend").value=values.backend;
  if(typeof values?.dir==="string"&&$("#mmDir"))$("#mmDir").value=values.dir;
}
function syncStartupPreference(s=modelInfo){
  const intent=startupPreferenceIntent, command=modelCommandPending(), pending=!!intent||command, toggle=$("#loadOnStartup"),
    engineNotice=$("#startupPreferencePending");
  if(toggle){
    if(intent){
      toggle.checked=typeof intent.patch.auto==="boolean"?intent.patch.auto:!!s?.auto;toggle.disabled=true;toggle.setAttribute("aria-busy","true");
    }else{
      if(typeof s?.auto==="boolean")toggle.checked=s.auto;
      toggle.disabled=command;if(command)toggle.setAttribute("aria-busy","true");else toggle.removeAttribute("aria-busy");
    }
  }
  if(engineNotice){engineNotice.textContent=intent?pendingPreferenceText():command?modelCommandHint():"";engineNotice.hidden=!pending;}
  if(typeof drawModelScan==="function")drawModelScan();
  const save=$("#saveModels"), form=save?.closest(".audioOptions");
  if(!form||!dlg.open)return;
  // A fresh form opened during an earlier write could not be edited. It
  // follows the pending values, then the accepted receipt on unlock.
  // Never rewrite the submitting form's draft after a rejected write.
  if(form.dataset.waitingPreference==="1"){
    fillModelSettings(intent?{...s,...intent.patch}:s);
    if(!intent)delete form.dataset.waitingPreference;
  }
  for(const field of form.querySelectorAll("input,select,button"))field.disabled=pending;
  if(pending)save.setAttribute("aria-busy","true");else save.removeAttribute("aria-busy");
  const notice=$("#mmSettingsPending");
  notice.textContent=intent?pendingPreferenceText():command?modelCommandHint():"";notice.hidden=!pending;
}
function beginModelPreference(patch){
  if(startupPreferenceIntent||modelCommandPending()){syncStartupPreference();return null;}
  const intent={patch,auto:patch.auto};
  startupPreferenceIntent=intent;syncStartupPreference();return intent;
}
function modelPreferenceSettled(intent){
  if(intent&&startupPreferenceIntent===intent&&intent.afterRevision===undefined)
    intent.afterRevision=modelRevision+1;
}
function acceptStartupPreferenceStatus(s,revision){
  if(startupPreferenceIntent?.afterRevision!==undefined&&revision>=startupPreferenceIntent.afterRevision)
    startupPreferenceIntent=null;
  syncStartupPreference(s);
}
async function saveStartupPreference(toggle){
  if(!toggle.isConnected||startupPreferenceIntent||modelCommandPending()){syncStartupPreference();return;}
  const intent=beginModelPreference({auto:toggle.checked});
  if(!intent)return;
  try{await api("model",{action:"startup",auto:intent.auto});}
  catch(e){
    // A late failure is relevant to the current startup control, not an
    // unrelated page or a newer modal. Do not overwrite that dialog/notice.
    if(startupPreferenceIntent===intent&&$("#loadOnStartup")?.isConnected&&!$("#prefEngine")?.hidden&&!dlg.open)
      notify(modelError(e.message));
  }
  finally{
    if(startupPreferenceIntent===intent){
      modelPreferenceSettled(intent);
      try{await refreshModel();}catch{}
    }
  }
}
async function performanceSettings() {
  const el = document.createElement("section");
  el.id = "perf";
  $("#prefEngine").append(el);
  try {
    const s = await api("status"),
      g = s.gpu || {},
      p = s.tuning;
    if (!el.isConnected) return;
    if (!s.external) {
      const row = document.createElement("label");
      row.innerHTML =
        tr(
          "Загружать последнюю модель при запуске",
          "Load last model on startup",
        ) + '<input type="checkbox" id="loadOnStartup">';
      const toggle = row.querySelector("input");
      toggle.onchange=()=>void saveStartupPreference(toggle);
      el.before(row);
      row.insertAdjacentHTML("afterend",'<small id="startupPreferencePending" role="status" hidden></small>');
      syncStartupPreference(modelInfo||s);
    }
    if (!p) return;
    if(s.task === "asr") { el.textContent = tr("TinyASR · локальное распознавание на CPU", "TinyASR · local CPU transcription"); return; }
    if(s.task === "vad") { el.textContent = tr("PulseVAD · локальная детекция речи на CPU", "PulseVAD · local CPU speech detection"); return; }
    const heading = s.task === "tts"
      ? tr("Производительность синтеза", "Synthesis performance")
      : tr("Производительность", "Performance");
    el.innerHTML = "<h2>" + heading + "</h2>";
    if (!s.external && !currentProfile().tuning) {
      const qwen=qwenStreamAvailable(s);
      el.innerHTML += `<label>${tr("Потоки CPU", "CPU threads")}<input type="number" id="cpuCount" min="1" max="128" value="${p.threads}"></label>${qwen?`<label>${tr("Потоковая генерация","Streaming generation")}<input type="checkbox" id="qwenStream"></label><label>${tr("Слушать во время генерации","Listen during generation")}<input type="checkbox" id="qwenListen"></label><small>${tr("В потоке аудио поступает до завершения генерации. Результат сохраняется как обычный WAV; звучание может отличаться от офлайн-режима.","Streaming can deliver audio before generation finishes. The final take is saved as a normal WAV; it may sound different from offline mode.")}</small>`:""}<button class="primary" id="cpuSave">${tr("Применить и перезагрузить", "Apply and reload")}</button>${qwen?'<small id="qwenStreamStatus" aria-live="polite"></small>':""}`;
      if (currentProfile().loraOption) {
        $("#cpuSave").insertAdjacentHTML(
          "beforebegin",
          `<label>LoRA · ${tr("Путь к файлу или папке", "File or directory")}<input type="text" id="loraPath"></label><label>${tr("Сила LoRA", "LoRA scale")}<input type="number" step="0.05" id="loraScale"></label>`,
        );
        $("#loraPath").value = activeItem().lora || "";
        $("#loraScale").value = activeItem().loraScale ?? 1;
      }
      if(qwen){
        const stream=$("#qwenStream"),listen=$("#qwenListen"),save=$("#cpuSave"),cpu=$("#cpuCount"),msg=$("#qwenStreamStatus");
        stream.checked=!!p.stream;
        listen.checked=prefs.live??true;
        const sync=()=>{listen.disabled=stream.disabled||!stream.checked;};
        stream.onchange=sync;
        sync();
        save.onclick=async()=>{
          if(busy)return notify(tr("Дождитесь очереди","Wait for the queue"));
          if(modelInfo?.active!==s.active||!qwenStreamAvailable())return notify(tr("Модель изменилась","Model changed"));
          if(!Number.isInteger(cpu.valueAsNumber)||!cpu.validity.valid)return cpu.focus();
          const enabled=stream.checked,wantListen=listen.checked;
          save.disabled=stream.disabled=cpu.disabled=true;sync();msg.textContent="";
          try{
            await api("model",{action:"tune",id:s.active,tuning:{...p,threads:cpu.valueAsNumber,stream:enabled}});
            if(enabled){prefs.live=wantListen;savePrefs();}
            msg.textContent=tr("Сохранено","Saved");
            await refreshModel();
            if(el.isConnected)settings();
          }catch(e){msg.textContent=qwenStreamError(e.message);}
          finally{save.disabled=stream.disabled=cpu.disabled=false;sync();}
        };
        return;
      }
      $("#cpuSave").onclick = () =>
        changeModel("tune", {
          id: s.active,
          tuning: { ...p, threads: +$("#cpuCount").value },
          ...(currentProfile().loraOption
            ? {
                lora: $("#loraPath").value.trim(),
                loraScale: $("#loraScale").valueAsNumber,
              }
            : {}),
        });
      return;
    }
    if (s.external) {
      el.append(
        tr(
          "Внешний сервер · настройки задаются при запуске",
          "External server · configure at launch",
        ),
      );
      return;
    }
    const check = (id, title) =>
      "<label>" + title + '<input type="checkbox" id="pf_' + id + '"></label>';
    const select = (key, title, start, end) =>
      "<label>" +
      title +
      '<select id="pf_' +
      key +
      '">' +
      Array.from(
        { length: end - start + 1 },
        (_, i) =>
          '<option value="' +
          (i + start) +
          '">' +
          (i + start === -1 ? tr("Авто", "Auto") : i + start) +
          "</option>",
      ).join("") +
      "</select></label>";
    el.insertAdjacentHTML(
      "beforeend",
      "<small>" +
        esc(
          g.name
            ? g.name +
                " · " +
                g.total +
                " MiB · " +
                g.free +
                " MiB " +
                tr("свободно до запуска", "free before load")
            : g.backend || "",
        ) +
        (s.layers != null
          ? "<br>CPU " +
            s.layers +
            " / GPU " +
            (40 - s.layers) +
            " · " +
            esc(g.cpu || "")
          : "") +
        "</small>" +
        select(
          "layers",
          tr("Слои экспертов на CPU", "CPU expert layers"),
          -1,
          40,
        ) +
        "<small>" +
        tr(
          "Меньше слоёв на CPU требует больше видеопамяти. Авто оценивает запас при загрузке.",
          "Fewer CPU layers require more VRAM. Auto estimates available capacity on load.",
        ) +
        "</small>" +
        select("threads", tr("Потоки CPU", "CPU threads"), 1, 128) +
        check("stream", tr("Потоковая генерация", "Streaming generation")) +
        check(
          "live",
          tr("Слушать во время генерации", "Listen during generation"),
        ) +
        "<small>" +
        tr(
          "В потоке кэш подготовки отключён. Если синтез медленнее речи, возможны паузы.",
          "Streaming disables prefill caching. Slow synthesis may cause gaps.",
        ) +
        "</small>" +
        check(
          "cache",
          tr("Кэшировать подготовку дублей", "Reuse take prefill"),
        ) +
        check(
          "reference",
          tr("Кэшировать префикс голоса", "Reuse reference prefix"),
        ) +
        check(
          "overlap",
          tr("Параллельное декодирование", "Overlap codec decoding"),
        ) +
        check("fast", tr("Ускоренный режим CUDA", "CUDA performance mode")) +
        "<small>" +
        tr(
          "Кэш префикса и ускоренный режим могут менять результат при том же seed.",
          "Prefix reuse and CUDA performance mode may change output for the same seed.",
        ) +
        "</small>" +
        '<div class="row"><button class="primary" id="pfApply">' +
        tr("Применить и перезагрузить модель", "Apply and reload model") +
        '</button><button class="outline" id="pfReset">' +
        tr("Сбросить", "Reset") +
        '</button></div><small id="pfStatus"></small>' +
        "<h2>" +
        (s.task === "tts" ? tr("Тест скорости синтеза", "Synthesis speed test") : tr("Тест производительности", "Performance test")) +
        "</h2><small>" +
        tr(
          "Сравнит текущие настройки с другим числом потоков CPU и выберет меньший RTF. Два замера после прогрева. Модель перезагрузится, это займёт несколько минут.",
          "Compares current settings with another CPU thread count and keeps the lower RTF. Two runs after warmup. Reloading may take several minutes.",
        ) +
        '</small><button class="outline" id="pfBench">' +
        tr("Подобрать настройки", "Run benchmark") +
        '</button><small id="pfResults" aria-live="polite"></small>',
    );
    const field = (k) => $("#pf_" + k);
    function toggle() {
      for (const k of ["cache", "reference", "overlap"])
        field(k).disabled = field("stream").checked;
      field("live").disabled = !field("stream").checked;
      field("fast").disabled = g.backend !== "cuda";
    }
    function fill(obj) {
      for (const [k, v] of Object.entries(obj))
        field(k)[typeof v === "boolean" ? "checked" : "value"] = v;
      field("live").checked = prefs.live ?? true;
      toggle();
    }
    fill(p);
    field("stream").onchange = toggle;
    $("#pfReset").onclick = () =>
      fill({
        ...p,
        threads: 8,
        layers: -1,
        cache: true,
        fast: false,
        reference: false,
        stream: false,
        overlap: false,
      });
    const apply = $("#pfApply"),
      bench = $("#pfBench"),
      msg = $("#pfStatus"),
      out = $("#pfResults");
    apply.onclick = async () => {
      const tuning = {};
      for (const k in p)
        tuning[k] =
          typeof p[k] === "boolean" ? field(k).checked : +field(k).value;
      apply.disabled = true;
      try {
        await api("model", { action: "tune", id: s.active, tuning });
        prefs.live = field("live").checked;
        savePrefs();
        msg.textContent = tr("Сохранено", "Saved");
        await refreshModel();
        if (el.isConnected) settings();
      } catch (e) {
        msg.textContent = e.message;
      }
      apply.disabled = false;
    };
    let running = false;
    async function poll(start = false) {
      if (!el.isConnected) return;
      try {
        const { bench: b } = await api("benchmark", start ? {} : undefined);
        if (!el.isConnected) return;
        if (b) {
          out.textContent = [
            b.stage
              ? [
                  null,
                  tr("Прогрев и замер 1/2", "Testing 1/2"),
                  tr("Перезагрузка и замер 2/2", "Reloading and testing 2/2"),
                  tr("Возврат настроек", "Restoring settings"),
                ][b.stage]
              : b.error || "",
            ...b.results.map(
              (r, i) =>
                (b.winner === i ? "✓ " : "") +
                r.tuning.threads +
                " CPU · RTF " +
                r.rtf.toFixed(2),
            ),
          ].join("   ");
          if (running && !b.stage) {
            settings();
            return;
          }
          running = !!b.stage;
        }
        const state = await api("status");
        if (!el.isConnected) return;
        if (
          !running &&
          state.ready &&
          (s.phase !== state.phase ||
            state.layers !== s.layers ||
            state.gpu?.free !== s.gpu?.free)
        ) {
          settings();
          return;
        }
        bench.disabled = running || state.busy || !state.ready || busy;
        apply.disabled =
          running || state.busy || state.phase === "loading" || busy;
        if (!running) msg.textContent = state.error || phases[state.phase];
      } catch (e) {
        out.textContent = e.message;
      }
      if (!start && el.isConnected) setTimeout(poll, 2300);
    }
    bench.onclick = () => {
      bench.disabled = true;
      poll(true);
    };
    poll();
  } catch (e) {
    el.textContent = e.message;
  }
}
