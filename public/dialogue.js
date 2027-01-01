const selectedLines = new Set();
const lineTake = (l) => takes.find((t) => t.id === l.chosen);
const outdated = (l, t) =>
  t &&
  (speechText(t.lines[0].text).trim() !== speechText(l.text).trim() ||
    t.lines[0].voice !== assigned(l) ||
    (t.lines[0].instruct || "") !== instruction(l).trim() ||
    t.family !== family() ||
    (t.modelKey && t.modelKey !== modelInfo?.active));
const gapOf = (l) => l.gap ?? 300;
// A row's direct download is the exact currently selected saved take, not
// the configurable export pipeline or a fallback to any other recording.
const validLineWav = (line,take) => !!take && typeof take.id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(take.id) && line.chosen === take.id && Array.isArray(line.recordings) && line.recordings.includes(take.id) && take.lines?.length===1;
const lineWavUnavailableText = () => tr("Выбранный WAV недоступен", "Selected WAV unavailable");
function lineWavRow(row) {
  const i=$$("#turns .turn").indexOf(row);
  return i>=0&&lines[i]&&project.editing ? {line:lines[i],i} : null;
}
function syncLineDownload(row,line,take) {
  const clip=row.querySelector(".clip"),wave=clip?.querySelector(".wave"),audio=wave?.querySelector("audio");
  if(!clip)return;
  const valid=validLineWav(line,take)&&wave?.dataset.take===take.id&&row.dataset.current===take.id;
  let button=wave?.querySelector(".lineDownload"),notice=clip.querySelector(".lineDownloadNotice");
  if(valid&&!button){
    wave.insertAdjacentHTML("beforeend",`<button type="button" class="lineDownload">${icon("download")}</button>`);
    button=wave.querySelector(".lineDownload");button.onclick=()=>void downloadLineWav(button);
    const update=()=>{const current=lineWavRow(row);if(current&&wave.isConnected&&current.line.chosen===wave.dataset.take)syncLineDownload(row,current.line,lineTake(current.line));};
    audio.addEventListener("error",()=>{if(audio.error?.code===1)return;wave.dataset.wavMissing="1";update();});
    audio.addEventListener("loadedmetadata",()=>{delete wave.dataset.wavMissing;update();});
  }else if(!valid&&button){button.remove();button=null;}
  const missing=!!line.chosen&&(!valid||wave.dataset.wavMissing==="1"||wave.dataset.wavDownloadMissing==="1"||!!audio.error&&audio.error.code!==1);
  if(button){
    const message=missing?lineWavUnavailableText():outdated(line,take)?tr("Скачать WAV · устаревший сохранённый дубль", "Download WAV · outdated saved take"):tr("Скачать WAV выбранного дубля", "Download selected take WAV");
    button.title=message;button.setAttribute("aria-label",message);
    button.disabled=missing||wave.dataset.wavDownloading==="1";
    button.setAttribute("aria-busy",String(wave.dataset.wavDownloading==="1"));
  }
  if(missing){
    if(!notice){notice=document.createElement("small");notice.className="lineDownloadNotice";notice.setAttribute("role","status");clip.append(notice);}
    notice.textContent=lineWavUnavailableText();
  }else notice?.remove();
}
async function downloadLineWav(button) {
  const wave=button.closest(".wave"),row=button.closest(".turn"),current=lineWavRow(row),take=current&&lineTake(current.line);
  if(button.disabled||!current||!validLineWav(current.line,take)||wave.dataset.take!==take.id||row.dataset.current!==take.id)return;
  // Capture identity and the filename at the click; an intervening selection
  // must not change the requested bytes or mark another take unavailable.
  const focused=document.activeElement===button,id=take.id,number=current.line.recordings.indexOf(id)+1,name=`Guppy-line-${current.i+1}-take-${number}-${id.slice(0,8)}.wav`;
  wave.dataset.wavDownloading="1";syncLineDownload(row,current.line,take);
  let unavailable=false;
  const refresh=()=>{const state=lineWavRow(row);if(state&&wave.isConnected&&state.line.chosen===id)syncLineDownload(row,state.line,lineTake(state.line));};
  try{
    // One protected owner-checked GET. Never use /api/export, audio processing
    // settings or a second range/open that could select another file.
    const response=await fetch("/takes/"+id+".wav",{cache:"no-store"});
    if(!response.ok){unavailable=response.status===404||response.status===410;throw Error();}
    if(!response.headers.get("content-type")?.startsWith("audio/wav")){unavailable=true;throw Error();}
    const blob=await response.blob(),header=new Uint8Array(await blob.slice(0,12).arrayBuffer()),tag=String.fromCharCode(...header.slice(0,4)),kind=String.fromCharCode(...header.slice(8,12));
    if(blob.size<44||!['RIFF','RF64'].includes(tag)||kind!=="WAVE"){unavailable=true;throw Error();}
    const url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }catch{
    if(unavailable)wave.dataset.wavDownloadMissing="1";
    notify(unavailable?lineWavUnavailableText():tr("Не удалось скачать WAV. Повторите попытку.","Could not download WAV. Retry."));
  }finally{delete wave.dataset.wavDownloading;refresh();if(focused&&button.isConnected&&!button.disabled&&document.activeElement===document.body)button.focus({preventScroll:true});}
}
function editCheck(i) {
  return `<input type="checkbox" class="pickLine" aria-label="${tr("Выбрать реплику", "Select line")} ${i + 1}" ${selectedLines.has(lines[i]) ? "checked" : ""} onchange="selectLine(${i},this.checked)">`;
}
function selectLine(i, on) {
  if (on) selectedLines.add(lines[i]);
  else selectedLines.delete(lines[i]);
  editSummary();
  goState();
}
function editSummary() {
  const target = $("#editSummary");
  if (!target) return;
  const group = lines.filter((l) => speechText(l.text).trim() || l.chosen);
  const done = group.filter((l) => {
    const t = lineTake(l);
    return t && !outdated(l, t);
  }).length;
  target.textContent = selectedLines.size
    ? tr("Выбрано ", "Selected ") + selectedLines.size
    : tr("Готово ", "Ready ") + done + " / " + group.length;
  $("#clearPick").hidden = !selectedLines.size;
}
function toggleEdit() {
  project.editing = !project.editing;
  selectedLines.clear();
  persist();
  show("speech");
}
function editProgress() {
  const queue = pending().filter((j) => j.p === project && j.tracks);
  $$(".turn").forEach((el, i) => {
    const l = lines[i];
    const job = queue.find((j) =>
      j.tracks
        .slice(Math.floor(Math.max(0, j.index - 1) / j.copies))
        .includes(l),
    );
    el.classList.toggle("processing", !!job);
    const status = el.querySelector(".lineStatus");
    if (status)
      status.textContent = job
        ? job.tracks[Math.floor(Math.max(0, job.index - 1) / job.copies)] === l
          ? jobStatus(job)
          : tr("В очереди", "Queued")
        : "";
  });
}
function updateStale(i) {
  if (!project.editing) return;
  stopMix();
  const row = $$(".turn")[i],take=lineTake(lines[i]),badge=row.querySelector(".stale");
  if (badge) badge.hidden = !outdated(lines[i],take);
  syncLineDownload(row,lines[i],take);
  editSummary();
}
function refreshEdit(index) {
  if (!$("#editBar")) return;
  for (const l of selectedLines)
    if (!lines.includes(l)) selectedLines.delete(l);
  const enabled = !!project.editing;
  if (index == null) {
    $("#editBar").classList.toggle("on", enabled);
    $("#editBar").innerHTML =
      `<button id="editSwitch" aria-pressed="${enabled}" onclick="toggleEdit()">${icon("list-music")}${tr("Монтаж", "Edit dialogue")}</button>` +
      (enabled
        ? `<small id="editSummary"></small><button id="clearPick" title="${tr("Снять выделение", "Clear selection")}" onclick="selectedLines.clear();turns()">${icon("x")}</button>
      <span class="grow"></span>
      <button id="mixPlay" onclick="mixDialogue()">${icon("play")}${tr("Слушать всё", "Play all")}</button>
      <button id="mixExport" onclick="mixDialogue(true)">${icon("download")}${tr("Экспорт", "Export")}</button>`
        : "");
  }
  if (!enabled) return;
  stopMix();
  const rows = $$(".turn");
  for (const [i, l] of lines.entries()) {
    if (index != null && index !== i) continue;
    const row = rows[i],
      t = lineTake(l),
      stale = outdated(l, t);
    const tools = row.querySelector(".lineTools");
    tools.innerHTML =
      `<small class="lineStatus"></small>` +
      (t
        ? `
      <small class="stale" ${stale ? "" : "hidden"}>${tr("Устарел", "Outdated")}</small>
      <button class="versions" onclick="versions(${i})">${icon("history")}${tr("Дубль ", "Take ")}${l.recordings.indexOf(l.chosen) + 1} / ${l.recordings.length}</button>
      <button class="pinTake" aria-pressed="${!!l.pinned}" title="${l.pinned ? tr("Открепить", "Unpin") : tr("Закрепить при перегенерации", "Keep this take on regeneration")}" onclick="pinLine(${i})">${icon("pin")}</button>`
        : "");
    if (index != null && row.dataset.current === (t?.id || "")) {syncLineDownload(row,l,t);continue;}
    row.dataset.current = t?.id || "";
    clearWaves(row);
    row.querySelector(".clip")?.remove();
    row.insertAdjacentHTML(
      "beforeend",
      `<div class="clip">${t ? wave(t) : ""}${i < lines.length - 1 ? `<label class="pause">${icon("timer")}${tr("Пауза", "Pause")} <input type="number" min="0" max="10000" step="50" value="${gapOf(l)}" onchange="setGap(${i},this)">${tr("мс", "ms")}</label>` : ""}</div>`,
    );
    syncLineDownload(row,l,t);
  }
  editSummary();
  if (index == null) goState();
  editProgress();
  initWaves();
  icons();
}
function setGap(i, el) {
  el.value = lines[i].gap = Math.round(
    Math.min(10000, Math.max(0, el.valueAsNumber || 0)),
  );
  stopMix();
  persist();
}
function pinLine(i) {
  lines[i].pinned = !lines[i].pinned;
  persist();
  refreshEdit(i);
}
function versions(i) {
  const l = lines[i];
  modal(
    tr("Дубли реплики ", "Line takes · ") + (i + 1),
    l.recordings
      .map((id, k) => {
        const t = takes.find((t) => t.id === id);
        if (!t) return "";
        return `<div class="version"><div class="row"><button aria-pressed="${id === l.chosen}" onclick="pickVersion(${i},${k})">${icon(id === l.chosen ? "circle-check" : "circle")}${tr("Дубль ", "Take ")}${k + 1}</button><small>${outdated(l, t) ? tr("Устарел", "Outdated") : ""}</small><span class="grow"></span><button title="${tr("Экспорт", "Export")}" onclick="clearWaves(dlg);exportTake('${t.id}')">${icon("download")}</button></div><small>${esc(t.lines[0].text)}</small>${wave(t)}</div>`;
      })
      .reverse()
      .join(""),
  );
  initWaves();
}
function pickVersion(i, k) {
  lines[i].chosen = lines[i].recordings[k];
  persist();
  dlg.close();
  refreshEdit(i);
}
// A Play All session owns one immutable rendered snapshot and one HTMLAudio
// clock. Row wave projections are presentation only: no row audio.currentTime,
// selected take, workspace cursor or saved editor state is ever changed.
let mixUrl,mixRequest,mixPlayback;
function clearMixProjection(w,token){
  if(!w?.mixProjection||token&&w.mixProjection.token!==token)return;
  delete w.mixProjection;delete w.dataset.mixState;w.classList.remove("mixCurrent");w.redraw?.();
}
function clearMixRows(session){if(session)for(const entry of session.snapshot)clearMixProjection(entry.wave,session.token);}
function exactMixRow(session,entry,owners){
  const {line,uid,id,row,wave,gap}=entry;
  return project===session.owner&&page==="speech"&&project.editing&&line.uid===uid&&line.chosen===id&&gapOf(line)===gap&&wave?.isConnected&&row?.isConnected&&row.dataset.current===id&&wave.dataset.take===id&&(owners?owners.get(row):lineWavRow(row)?.line)===line;
}
function mixFrame(timeline,time){return Math.max(0,Math.min(timeline.frames,Number.isFinite(time)?Math.round(time*timeline.rate):0));}
function syncMixTimeline(w){
  const session=mixPlayback;if(!session||session.wave!==w||!session.projectRows)return;
  const frame=mixFrame(session.timeline,session.audio.currentTime),rate=session.timeline.rate;
  const owners=new Map($$("#turns .turn").map((row,i)=>[row,lines[i]]));
  for(const segment of session.timeline.segments){
    const entry=session.snapshot[segment.index],rowWave=entry.wave;
    if(!exactMixRow(session,entry,owners)){clearMixProjection(rowWave,session.token);continue;}
    const local=Math.max(0,Math.min(segment.end-segment.start,frame-segment.start)),state=frame>=segment.start&&frame<segment.end?"current":frame>=segment.end?"played":"future";
    const old=rowWave.mixProjection;if(old?.token===session.token&&old.frame===local&&rowWave.dataset.mixState===state)continue;
    rowWave.mixProjection={token:session.token,frame:local,time:local/rate,duration:(segment.end-segment.start)/rate,active:state==="current",rowNumber:entry.rowNumber};
    rowWave.dataset.mixState=state;rowWave.classList.toggle("mixCurrent",state==="current");rowWave.redraw?.();
  }
}
// Prefer the user's latest explicit playback interaction. Row playback/scrub
// is independent: pause/detach the montage projection (or cancel preparation)
// without moving any row audio. Global resume or seek projects again.
function detachMixProjection(){const session=mixPlayback;if(!session)return;session.projectRows=false;session.audio.pause();clearMixRows(session);}
function mixWaveInteraction(w,play,seek){
  if(!play&&seek==null)return;
  const session=mixPlayback;
  if(session?.wave===w){session.projectRows=true;if(seek!=null)for(const a of $$("audio"))if(a!==session.audio&&!a.paused)a.pause();}
  else if(w.closest("#turns .clip")){if(mixRequest&&!session)stopMix();else if(session)detachMixProjection();}
}
function stopMix(){
  const request=mixRequest;mixRequest=null;if(request){request.controller.abort();if(request.btn?.isConnected)request.btn.disabled=false;}
  const session=mixPlayback;mixPlayback=null;if(session){session.projectRows=false;clearMixRows(session);}
  if($("#mixWave")){clearWaves($("#player"));$("#player").replaceChildren();}
  if(mixUrl){peaksCache.delete(mixUrl);URL.revokeObjectURL(mixUrl);mixUrl=null;}
}
// Exact, bounded timeline geometry from the SAME response WAV. Check its
// canonical PCM header and length before displaying any segment boundary.
async function readMixTimeline(response,blob,snapshot){
  const raw=response.headers.get("X-Guppy-Dialogue-Timeline");if(!raw||raw.length>8192||!response.headers.get("content-type")?.startsWith("audio/wav"))throw Error("Invalid dialogue timeline");
  let value;try{value=JSON.parse(raw);}catch{throw Error("Invalid dialogue timeline");}
  if(!value||Object.keys(value).length!==5||value.version!==1||!Number.isInteger(value.rate)||value.rate<8000||value.rate>192000||![1,2].includes(value.channels)||!Number.isSafeInteger(value.frames)||value.frames<1||!Array.isArray(value.segments)||!value.segments.length||value.segments.length>snapshot.length||blob.size!==44+value.frames*value.channels*2||blob.size>256*1024*1024+44)throw Error("Invalid dialogue timeline");
  let previous=-1,position=0;const segments=value.segments.map((row,i)=>{
    if(!Array.isArray(row)||row.length!==4||!row.every(Number.isSafeInteger))throw Error("Invalid dialogue segment");
    const [index,start,end,gapEnd]=row;if(index<=previous||index<0||index>=snapshot.length||start!==position||end<=start||gapEnd<end||gapEnd>value.frames||gapEnd-end!==(i===value.segments.length-1?0:Math.round(value.rate*snapshot[index].gap/1000)))throw Error("Invalid dialogue segment");
    previous=index;position=gapEnd;return Object.freeze({index,rowNumber:snapshot[index].rowNumber,start,end,gapEnd});
  });
  if(position!==value.frames)throw Error("Invalid dialogue duration");
  const bytes=new Uint8Array(await blob.slice(0,44).arrayBuffer()),header=new DataView(bytes.buffer),tag=(a,b)=>String.fromCharCode(...bytes.slice(a,b)),pcmBytes=value.frames*value.channels*2;
  if(tag(0,4)!=="RIFF"||tag(8,16)!=="WAVEfmt "||tag(36,40)!=="data"||header.getUint32(4,true)!==blob.size-8||header.getUint32(16,true)!==16||header.getUint16(20,true)!==1||header.getUint16(22,true)!==value.channels||header.getUint32(24,true)!==value.rate||header.getUint32(28,true)!==value.rate*value.channels*2||header.getUint16(32,true)!==value.channels*2||header.getUint16(34,true)!==16||header.getUint32(40,true)!==pcmBytes)throw Error("Invalid dialogue WAV");
  return Object.freeze({rate:value.rate,channels:value.channels,frames:value.frames,segments:Object.freeze(segments)});
}
async function mixDialogue(download=false){
  const group=lines.filter(l=>speechText(l.text).trim()||l.chosen);
  if(download){
    // Existing export behavior and settings are deliberately unchanged.
    if(!group.length||group.some(l=>!lineTake(l)))return notify(tr("Сначала озвучьте все реплики","Render all lines first"));
    exportTake(null,group.map(l=>({id:l.chosen,gap:gapOf(l)})));
    if(group.some(l=>outdated(l,lineTake(l))))$("#listenExport").insertAdjacentHTML("beforebegin",`<small class="stale">${tr("Экспорт включает устаревшие дубли","Export includes outdated takes")}</small>`);
    return;
  }
  const owner=project,rows=$$("#turns .turn"),snapshot=[],numbers=group.map(line=>lines.indexOf(line)+1);
  for(const line of group){const t=lineTake(line),index=lines.indexOf(line),row=rows[index],wave=row?.querySelector(".clip .wave");
    if(!validLineWav(line,t)||!wave||row.dataset.current!==t.id||wave.dataset.take!==t.id)continue;
    snapshot.push(Object.freeze({line,uid:line.uid,id:t.id,gap:gapOf(line),rowNumber:index+1,row,wave,stale:outdated(line,t)}));
  }
  if(!snapshot.length){stopMix();return notify(tr("Нет доступных озвученных реплик","No playable dialogue lines"));}
  Object.freeze(snapshot);stopMix();
  const btn=$("#mixPlay"),request={controller:new AbortController(),btn,owner,snapshot};mixRequest=request;btn.disabled=true;
  const current=()=>mixRequest===request&&!request.controller.signal.aborted&&project===owner&&page==="speech"&&project.editing;
  try{
    const r=await fetch("/api/dialogue-mix",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({parts:snapshot.map(x=>({id:x.id,gap:x.gap}))}),signal:request.controller.signal});
    if(!r.ok){const error=await r.json().catch(()=>({}));if(error.error==="No playable dialogue lines")throw Error("No playable dialogue lines");throw Error();}
    const blob=await r.blob();if(!current())return;const timeline=await readMixTimeline(r,blob,snapshot);if(!current())return;
    if(!snapshot.every(entry=>exactMixRow({owner},entry)))return;
    mixUrl=URL.createObjectURL(blob);
    $("#player").innerHTML=`<div class="row" id="mixWave">${wave({id:"mix"}).replace("/takes/mix.wav",mixUrl)}<button title="${tr("Закрыть","Close")}" onclick="stopMix()">${icon("x")}</button></div>`;
    const mixWave=$("#mixWave .wave"),audio=mixWave.querySelector("audio"),session={token:Symbol(),owner,snapshot,timeline,wave:mixWave,audio,projectRows:true};mixPlayback=session;mixWave.mixTimeline=timeline;
    audio.addEventListener("loadedmetadata",()=>{if(mixPlayback!==session)return;if(!Number.isFinite(audio.duration)||Math.abs(audio.duration-timeline.frames/timeline.rate)>Math.max(0.001,1/timeline.rate)){stopMix();notify(tr("Не удалось воспроизвести диалог","Cannot play this dialogue"));}});
    audio.addEventListener("error",()=>{if(mixPlayback!==session||audio.error?.code===1)return;stopMix();notify(tr("Не удалось воспроизвести диалог","Cannot play this dialogue"));});
    initWaves();icons();syncMixTimeline(mixWave);
    const included=new Set(timeline.segments.map(seg=>seg.rowNumber)),skipped=numbers.filter(n=>!included.has(n));
    if(skipped.length)notify(tr("Пропущены недоступные реплики: ","Skipped unavailable lines: ")+skipped.slice(0,8).join(", ")+(skipped.length>8?" +"+(skipped.length-8):""));
    else if(timeline.segments.some(seg=>snapshot[seg.index].stale))notify(tr("В диалоге есть устаревшие дубли","Dialogue includes outdated takes"));
    await audio.play();
  }catch(error){
    if(current()&&error.name!=="AbortError"){
      stopMix();notify(error.message==="No playable dialogue lines"?tr("Нет доступных озвученных реплик","No playable dialogue lines"):tr("Не удалось воспроизвести диалог","Cannot play this dialogue"));
    }
  }finally{if(mixRequest===request){mixRequest=null;if(btn.isConnected)btn.disabled=false;}}
}
document.addEventListener("play",e=>{
  if(e.target.tagName!=="AUDIO")return;
  const session=mixPlayback;if(session){if(e.target===session.audio)session.projectRows=true;else detachMixProjection();}
  else if(mixRequest)stopMix();
  for(const a of $$("audio"))if(a!==e.target&&!a.paused)a.pause();
},true);
