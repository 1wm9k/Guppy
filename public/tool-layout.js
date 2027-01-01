// Shared presentation. Existing task-specific source ownership, file limits,
// action handlers and inference remain authoritative. VAD/diar playback uses
// the same verified local input and analysis clock, with no server writes.
function toolLayoutSettings(parameters=false){
  return `<div class="asrSection toolSettingsCard"><h2>${parameters?tr("Параметры","Parameters"):tr("Модель и запуск","Model & run")}</h2>`;
}

// An actual PCM16 peak envelope, not a random/simulated visual. Use absolute
// full-scale amplitudes on both channels rather than normalizing each clip
// differently (which would mislead when comparing original and output).
const toolWaveMaxBytes=25*1024*1024,toolWaveBins=256;
function toolPcmOverview(bytes,retainPcm=false){
  if(!(bytes instanceof Uint8Array)||bytes.byteLength<44||bytes.byteLength>toolWaveMaxBytes)throw Error("Invalid waveform WAV");
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const tag=(i,name)=>[...name].every((c,j)=>v.getUint8(i+j)===c.charCodeAt(0));
  if(!tag(0,"RIFF")||!tag(8,"WAVE"))throw Error("Invalid waveform WAV");
  const end=v.getUint32(4,true)+8;if(end<12||end>v.byteLength)throw Error("Invalid waveform WAV");
  let format,pcm,offset=12;
  for(;offset+8<=end;){
    const len=v.getUint32(offset+4,true),at=offset+8,next=at+len+(len%2);
    if(next>end)throw Error("Invalid waveform chunk");
    if(tag(offset,"fmt ")){
      if(format||len<16)throw Error("Invalid waveform format");
      const channels=v.getUint16(at+2,true),rate=v.getUint32(at+4,true),align=v.getUint16(at+12,true);
      if(v.getUint16(at,true)!==1||![1,2].includes(channels)||rate<8000||rate>192000||align!==channels*2||v.getUint16(at+14,true)!==16||v.getUint32(at+8,true)!==rate*align)throw Error("Invalid waveform PCM");
      format={channels,rate,align};
    }else if(tag(offset,"data")){
      if(pcm)throw Error("Invalid waveform data");
      pcm={at,len};
    }
    offset=next;
  }
  if(offset!==end||!format||!pcm||!pcm.len||pcm.len%format.align)throw Error("Invalid waveform frames");
  const frames=pcm.len/format.align,peaks=new Float32Array(Math.min(toolWaveBins,frames));
  for(let bin=0;bin<peaks.length;bin++){
    const start=Math.floor(bin*frames/peaks.length)*format.align+pcm.at,stop=Math.floor((bin+1)*frames/peaks.length)*format.align+pcm.at;
    let peak=0;for(let i=start;i<stop;i+=2)peak=Math.max(peak,Math.abs(v.getInt16(i,true)));
    peaks[bin]=peak/32768;
  }
  return {peaks,frames,rate:format.rate,duration:frames/format.rate,...(retainPcm?{pcm:{bytes:bytes.subarray(pcm.at,pcm.at+pcm.len),channels:format.channels,align:format.align}}:{})};
}
async function fetchToolWave(url,signal,retainPcm=false){
  // Only the exact registered local tool media endpoints that back native
  // players. No arbitrary URL, engine request, generated audio, or write.
  if(!/^\/tool-(inputs|outputs)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.wav$/.test(url))throw Error("Invalid waveform URL");
  const response=await fetch(url,{cache:"no-store",signal,redirect:"error"});
  const size=Number(response.headers.get("content-length"));
  if(!response.ok||response.headers.get("content-type")?.split(";")[0]!=="audio/wav"||!Number.isSafeInteger(size)||size<44||size>toolWaveMaxBytes||!response.body){
    const tooLarge=response.status===200&&response.headers.get("content-type")?.split(";")[0]==="audio/wav"&&Number.isSafeInteger(size)&&size>toolWaveMaxBytes;
    await response.body?.cancel().catch(()=>{});throw Object.assign(Error("Waveform unavailable"),{missing:[404,410].includes(response.status),tooLarge});
  }
  const bytes=new Uint8Array(size),reader=response.body.getReader();let received=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;if(received+value.byteLength>size)throw Error("Invalid waveform length");bytes.set(value,received);received+=value.byteLength;}
    if(received!==size)throw Error("Invalid waveform length");
  }catch(e){try{await reader.cancel();}catch{}throw e;}finally{reader.releaseLock();}
  return toolPcmOverview(bytes,retainPcm);
}
const toolWaveStates=new Map(),toolWaveUnavailable=new WeakSet();
const toolWaveEvents=["loadedmetadata","seeked","timeupdate","play","pause","ended","error"];
let toolWaveObserver,toolWaveQueue=Promise.resolve();
const toolWaveIdentity=state=>state.url===state.audio.getAttribute("src")&&state.owner===state.audio.dataset.source;
const toolWaveCurrent=state=>toolWaveStates.get(state.audio)===state&&state.audio.isConnected&&state.view?.isConnected&&state.view.nextElementSibling===state.audio&&toolWaveIdentity(state);
const toolWaveAvailable=audio=>!audio.hidden&&!audio.error&&!toolWaveUnavailable.has(audio);
function invalidateToolWave(state){
  // Native pause() on an already paused player emits no event. A known
  // missing owner (including an actual download 404) invalidates the
  // visual and any outstanding read immediately, not on the next seek.
  state.invalid=true;state.failed=true;state.abort.abort();state.wave=undefined;state.drawn=undefined;
  if(state.marked){state.playRevision=(state.playRevision||0)+1;stopMarkedClip(state);state.audio.pause();syncMarkedPlayer(state);}
  if(state.view){
    toolWaveObserver?.unobserve(state.view);
    const svg=state.view.querySelector(".toolWaveGraph");svg.toggleAttribute("hidden",true);svg.querySelector(".toolWaveSignal").removeAttribute("d");
    state.view.hidden=state.audio.hidden||toolWaveUnavailable.has(state.audio)||!toolWaveIdentity(state);
    state.view.querySelector(".toolWaveStatus").textContent=tr("Волна недоступна","Waveform unavailable");
  }
}
function syncToolWaveAvailability(audio,unavailable){
  if(!audio)return;
  if(unavailable)toolWaveUnavailable.add(audio);else toolWaveUnavailable.delete(audio);
  const state=toolWaveStates.get(audio);
  if(state&&!toolWaveAvailable(audio))invalidateToolWave(state);
}
function disposeToolWave(state){
  if(state.marked){state.playRevision=(state.playRevision||0)+1;stopMarkedClip(state,false);state.audio.pause();cancelAnimationFrame(state.frame||0);}
  state.abort.abort();state.attributes?.disconnect();state.wave=undefined;state.drawn=undefined;
  for(const event of toolWaveEvents)state.audio.removeEventListener(event,state.update);
  if(state.view){toolWaveObserver?.unobserve(state.view);state.view.remove();}
  toolWaveStates.delete(state.audio);
}
function resetToolWaves(){
  for(const state of toolWaveStates.values())disposeToolWave(state);
  toolWaveObserver?.disconnect();
}
function renderToolWave(state){
  if(toolWaveStates.get(state.audio)!==state)return;
  if(!toolWaveIdentity(state)||!toolWaveAvailable(state.audio))invalidateToolWave(state);
  if(!toolWaveCurrent(state))return;
  const {audio,view,wave}=state,svg=view.querySelector(".toolWaveGraph"),status=view.querySelector(".toolWaveStatus");
  if(audio.hidden||toolWaveUnavailable.has(audio)){view.hidden=true;return;}view.hidden=false;
  if(state.marked)syncMarkedPlayer(state);
  const mismatch=wave&&Number.isFinite(audio.duration)&&Math.abs(audio.duration-wave.duration)>Math.max(.005,1/wave.rate);
  if(state.invalid||state.failed||mismatch){
    svg.toggleAttribute("hidden",true);
    if(state.invalid)status.textContent=tr("Волна недоступна","Waveform unavailable");
    else if(state.tooLarge)status.textContent=state.marked?tr("Для WAV больше 25 МиБ волна и отрывки пока недоступны.","Waveform and excerpts are not yet available for WAV files over 25 MiB.")+(markedDuration(state)>0?tr(" Можно прослушать всю запись."," You can play the full recording."):""):tr("Для WAV больше 25 МиБ волна пока недоступна · используйте плеер.","Waveform is not yet available for WAV files over 25 MiB · use the player.");
    else status.textContent=state.marked?tr("Волна и отрывки недоступны · можно прослушать запись","Waveform and excerpts unavailable · recording playback available"):tr("Волна недоступна · используйте плеер","Waveform unavailable · use the player");
    return;
  }
  if(!wave){svg.toggleAttribute("hidden",true);status.textContent=tr("Подготовка формы сигнала…","Preparing waveform…");return;}
  if(state.drawn!==svg){
    svg.setAttribute("viewBox",`0 0 ${wave.peaks.length} 48`);
    svg.querySelector(".toolWaveAxis").setAttribute("x2",wave.peaks.length);
    svg.querySelector(".toolWaveSignal").setAttribute("d",[...wave.peaks].map((peak,i)=>`M${i+.5} ${24-peak*23}V${24+peak*23}`).join(""));
    state.drawn=svg;
  }
  const at=Math.max(0,Math.min(wave.peaks.length,(state.marked?markedPosition(state):(audio.currentTime||0))*wave.peaks.length/wave.duration));
  const position=svg.querySelector(".toolWavePosition");position.setAttribute("x1",at);position.setAttribute("x2",at);
  svg.toggleAttribute("hidden",false);status.textContent="";
}
async function loadToolWave(state){
  if(state.pending||state.wave||state.failed||state.invalid||!toolWaveCurrent(state)||!toolWaveAvailable(state.audio))return;
  state.pending=true;
  try{const wave=await fetchToolWave(state.url,state.abort.signal,state.marked);if(toolWaveCurrent(state)&&toolWaveAvailable(state.audio)&&!state.invalid&&!state.abort.signal.aborted)state.wave=wave;}
  catch(e){if(!state.abort.signal.aborted){state.failed=true;state.tooLarge=!!e.tooLarge;if(state.marked&&e.missing&&toolWaveCurrent(state)&&toolWaveAvailable(state.audio))state.audio.id==="toolAudio"?toolAudioUnavailable(state.audio):diarAudioUnavailable(state.audio);}}
  finally{state.pending=false;renderToolWave(state);}
}
function queueToolWave(state){
  if(state.queued||state.pending||state.wave||state.failed||state.invalid)return;
  state.queued=true;
  // At most one bounded waveform read/PCM pass at a time; files A/B and
  // two output lanes cannot pile up full recording buffers in memory.
  toolWaveQueue=toolWaveQueue.catch(()=>{}).then(async()=>{
    state.queued=false;if(toolWaveCurrent(state)&&!state.abort.signal.aborted)await loadToolWave(state);
  });
}
function mountToolWaves(root,timeline){
  const audios=new Set(root.querySelectorAll("audio[data-source]"));
  for(const [audio,state] of toolWaveStates){
    if(audios.has(audio)&&toolWaveIdentity(state))continue;
    disposeToolWave(state);
  }
  toolWaveObserver??=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){
      toolWaveObserver.unobserve(entry.target);
      const state=toolWaveStates.get(entry.target.nextElementSibling);
      if(state?.view===entry.target)queueToolWave(state);
    }
  });
  for(const audio of audios){
    const url=audio.getAttribute("src");if(!url)continue;
    let state=toolWaveStates.get(audio);
    // A verified, freshly painted/reselected owner may reuse its old
    // native audio element. Never reuse invalidated peaks in that case.
    if(state?.invalid&&!state.view?.isConnected&&toolWaveAvailable(audio)){disposeToolWave(state);state=undefined;}
    if(!state){
      state={audio,url,owner:audio.dataset.source,abort:new AbortController(),marked:audio.classList.contains("markedToolAudio")};
      // The exact selected source receipt already proves the size. Do not
      // request another whole long WAV just to reject its Content-Length.
      // Native full-recording playback still verifies the actual media.
      if(state.marked&&timeline?.source===state.owner&&Number.isSafeInteger(timeline.sourceSize)&&timeline.sourceSize>toolWaveMaxBytes)state.tooLarge=state.failed=true;
      state.update=()=>renderToolWave(state);
      for(const event of toolWaveEvents)audio.addEventListener(event,state.update);
      state.attributes=new MutationObserver(state.update);
      state.attributes.observe(audio,{attributes:true,attributeFilter:["hidden","src","data-source"]});
      toolWaveStates.set(audio,state);
    }
    if(state.marked)setMarkedTimeline(state,timeline);
    if(state.view?.isConnected){renderToolWave(state);continue;}
    if(state.view)toolWaveObserver.unobserve(state.view);
    const view=document.createElement("div");view.className="toolWaveOverview";
    // Other tools retain their native audio controls and noninteractive
    // waveform. VAD and diarization use the marked player below.
    view.innerHTML=`<svg class="toolWaveGraph" role="img" aria-label="${tr("Форма сигнала · пики PCM16","Waveform · PCM16 peak amplitude")}" preserveAspectRatio="none" hidden><line class="toolWaveAxis" x1="0" y1="24" y2="24"></line><path class="toolWaveSignal"></path><line class="toolWavePosition" y1="0" y2="48"></line></svg><small class="toolWaveStatus"></small>`;
    const label=audio.getAttribute("aria-label")||audio.closest(".asrSource,.separationTrack")?.querySelector("strong")?.textContent;
    const waveLabel=tr("Форма сигнала · пики PCM16","Waveform · PCM16 peak amplitude");
    view.querySelector(".toolWaveGraph").setAttribute("aria-label",label?label+" · "+waveLabel:waveLabel);
    view.querySelector(".toolWaveGraph").setAttribute("title",tr("Абсолютная шкала амплитуды, одинаковая для всех записей","Absolute amplitude scale, shared by all recordings"));
    state.view=view;audio.before(view);if(state.marked)mountMarkedPlayer(state,root);renderToolWave(state);
    if(!state.wave&&!state.failed&&!state.invalid&&!state.pending&&toolWaveAvailable(audio))toolWaveObserver.observe(view);
  }
}

// VAD/diarization share a single original-recording player. The native
// media element is retained for full playback; excerpts are exact PCM
// slices played as temporary in-memory WAVs, not timer-stopped seeks.
function markedTimeline(source,result,kind){
  const rate=result?.sample_rate??result?.analysis_sample_rate,frames=result?.analysisFrames;
  const spans=kind==="diar"?result?.speaker_turns:result?.segments;
  const valid=!!source&&result?.sourceId===source.id&&Number.isSafeInteger(rate)&&rate>0&&Number.isSafeInteger(frames)&&frames>0&&Array.isArray(spans);
  const rows=valid?spans.filter(span=>span&&Number.isSafeInteger(span.start_sample)&&Number.isSafeInteger(span.end_sample)&&span.start_sample>=0&&span.end_sample>span.start_sample&&span.end_sample<=frames&&(kind!=="diar"||/^speaker_[0-7]$/.test(span.speaker_id))).map(span=>({start:span.start_sample,end:span.end_sample,speaker:kind==="diar"?span.speaker_id:""})).sort((a,b)=>a.start-b.start||a.end-b.end||a.speaker.localeCompare(b.speaker)).map((row,index)=>({...row,index})):[];
  return {source:source?.id,sourceSize:source?.size,id:valid?result.id:undefined,kind,rate,frames,rows,speakers:[...new Set(rows.map(row=>row.speaker).filter(Boolean))].sort()};
}
const markedTime=(n,decimals=3)=>Number(n).toFixed(decimals)+tr(" с"," s");
const markedPrecision=(row,rate)=>(row.end-row.start)/rate<.001?6:3;
const markedSpanLabel=(row,rate)=>[row.speaker?diarSpeakerLabel(row.speaker):null,markedTime(row.start/rate,markedPrecision(row,rate))+"–"+markedTime(row.end/rate,markedPrecision(row,rate))].filter(Boolean).join(" · ");
function markedIntervalRows(timeline,limit=200){
  return `<div class="vadIntervals markedIntervals" tabindex="-1" aria-label="${tr("Речевые интервалы","Detected intervals")}">${timeline.rows.slice(0,limit).map(row=>markedIntervalRow(row,timeline)).join("")}</div>${timeline.rows.length>limit?`<button type="button" class="outline markedMore">${tr("Показать ещё интервалы","Show more intervals")} · ${timeline.rows.length-limit}</button>`:""}`;
}
function markedIntervalRow(row,timeline){
  return `<button type="button" class="vadInterval ${timeline.kind==="diar"?"diarInterval":""}" data-marked-interval="${row.index}" ${row.speaker?`data-speaker="${row.speaker}"`:""} disabled aria-label="${esc(tr("Прослушать отрывок","Play excerpt")+" · "+markedSpanLabel(row,timeline.rate))}"><span class="markedRowContent"><span class="markedRowPlay">${icon("play")}</span><span class="markedRowPause" hidden>${icon("pause")}</span>${row.speaker?`<b class="diarSpeaker">${diarSpeaker(row.speaker)}</b>`:""}<span class="markedRowTime">${markedTime(row.start/timeline.rate,markedPrecision(row,timeline.rate))}–${markedTime(row.end/timeline.rate,markedPrecision(row,timeline.rate))}</span></span><small>${markedTime((row.end-row.start)/timeline.rate,markedPrecision(row,timeline.rate))}</small></button>`;
}
// Recording title, real metadata and the same original file picker. With
// a recording present, the workspace header already identifies the task.
function markedSourceHeading(source,fileId,label,description,limit){
  const upload=`<label class="asrFile toolUpload ${source?"markedReplace":"toolUploadEmpty"}">${source?"":tr("Аудиофайл","Audio file")}<span class="asrChooseFile">${icon("upload")}${source?tr("Заменить WAV","Replace WAV"):tr("Выбрать WAV","Choose WAV")}<input type="file" id="${fileId}" aria-label="${source?tr("Заменить WAV","Replace WAV"):tr("Выбрать WAV","Choose WAV")}" accept=".wav,audio/wav,audio/x-wav"></span></label>`;
  if(!source)return `<h2>${label}</h2><small>${description}</small>${upload}<small>${limit}</small>`;
  return `<div class="markedSourceHeading"><div class="markedSourceIdentity"><h2 title="${esc(source.name)}">${esc(source.name)}</h2><small>${asrTime(source.duration)} · ${weight(source.size)}</small></div>${upload}<small class="markedSourceLimit">${limit}</small></div>`;
}
function markedResultHeader(title,stats,action){
  return `<div class="markedResultHead"><div><h3>${title}</h3>${stats.length?`<div class="markedResultStats">${stats.map(stat=>`<small>${stat}</small>`).join("")}</div>`:""}</div><button type="button" class="outline markedExport" onclick="${action}()">${icon("download")}${tr("Скачать JSON","Export JSON")}</button></div>`;
}
function markedPcmBounds(wave,row,rate){
  if(!wave?.pcm||!Number.isSafeInteger(rate)||rate<=0)return null;
  // Analysis sample positions use their own clock. Each source sample with a
  // timestamp inside [start,end) is kept; never reinterpret as source frames.
  const start=Math.min(wave.frames,Math.ceil(row.start*wave.rate/rate)),end=Math.min(wave.frames,Math.ceil(row.end*wave.rate/rate));
  return start>=0&&end>start?{start,end}:null;
}
function markedPcmClip(wave,row,rate){
  const bounds=markedPcmBounds(wave,row,rate);if(!bounds)return null;
  const {start,end}=bounds,{bytes,channels,align}=wave.pcm,length=(end-start)*align;
  const header=new Uint8Array(44),h=new DataView(header.buffer),tag=(at,text)=>[...text].forEach((c,i)=>h.setUint8(at+i,c.charCodeAt(0)));
  tag(0,"RIFF");h.setUint32(4,36+length,true);tag(8,"WAVE");tag(12,"fmt ");h.setUint32(16,16,true);h.setUint16(20,1,true);h.setUint16(22,channels,true);h.setUint32(24,wave.rate,true);h.setUint32(28,wave.rate*align,true);h.setUint16(32,align,true);h.setUint16(34,16,true);tag(36,"data");h.setUint32(40,length,true);
  return {start:start/wave.rate,end:end/wave.rate,blob:new Blob([header,bytes.subarray(start*align,end*align)],{type:"audio/wav"})};
}
function markedPosition(state){return state.clip?state.clip.start+(state.clip.audio.currentTime||0):(state.audio.currentTime||0);}
function markedDuration(state){const d=state.audio.duration;return Number.isFinite(d)&&d>0?d:0;}
function markedCurrent(state){return toolWaveCurrent(state)&&toolWaveAvailable(state.audio)&&!state.invalid;}
function markedClockMatches(state){
  const t=state.timeline,w=state.wave,d=markedDuration(state);
  return !!t?.id&&!!w?.pcm&&d>0&&Math.abs(d-w.duration)<=Math.max(.005,1/w.rate)&&Math.abs(w.duration-t.frames/t.rate)<=Math.max(.005,2/t.rate,1/w.rate);
}
function markedCanClip(state,row){return markedCurrent(state)&&markedClockMatches(state)&&!!row&&!!markedPcmBounds(state.wave,row,state.timeline.rate);}
function stopMarkedClip(state,keepPosition=true){
  const clip=state.clip;if(!clip)return;
  state.clip=null;state.playRevision=(state.playRevision||0)+1;
  const position=clip.start+(clip.audio.currentTime||0);
  clip.audio.pause();for(const event of toolWaveEvents)clip.audio.removeEventListener(event,clip.update);
  clip.audio.removeEventListener("ended",clip.ended);clip.audio.removeEventListener("error",clip.error);clip.audio.removeAttribute("src");clip.audio.load();URL.revokeObjectURL(clip.url);
  if(keepPosition&&!state.audio.error&&Number.isFinite(state.audio.duration))state.audio.currentTime=Math.max(0,Math.min(position,state.audio.duration));
}
function setMarkedTimeline(state,timeline){
  const next=timeline?.source===state.owner?timeline:undefined;
  const prior=state.timeline;
  if(prior&&(prior.id!==next?.id||prior.kind!==next?.kind||prior.source!==next?.source||prior.rate!==next?.rate||prior.frames!==next?.frames||prior.rows.length!==next?.rows.length||prior.rows.some((row,i)=>row.start!==next.rows[i].start||row.end!==next.rows[i].end||row.speaker!==next.rows[i].speaker))){
    stopMarkedClip(state);state.selected=undefined;state.playError="";
  }
  state.timeline=next;
}
function markedSeek(state,time){
  if(!markedCurrent(state)||!markedDuration(state)||!Number.isFinite(time))return;
  stopMarkedClip(state);state.selected=undefined;state.playError="";
  state.audio.currentTime=Math.max(0,Math.min(time,state.audio.duration));renderToolWave(state);
}
function markedPlayError(state,player){
  if(!markedCurrent(state)||(player!==state.audio&&player!==state.clip?.audio))return;
  if(player===state.clip?.audio)stopMarkedClip(state);
  state.playError=tr("Не удалось воспроизвести аудио. Повторите действие.","Could not play audio. Try again.");renderToolWave(state);
}
function markedPlay(state,player){
  const revision=state.playRevision=(state.playRevision||0)+1;
  player.play().catch(()=>{if(state.playRevision===revision)markedPlayError(state,player);});
}
function markedPlayRecording(state){
  if(!markedCurrent(state)||!markedDuration(state))return;
  stopMarkedClip(state);state.selected=undefined;state.playError="";
  if(state.audio.ended||state.audio.currentTime>=state.audio.duration)state.audio.currentTime=0;
  markedPlay(state,state.audio);renderToolWave(state);
}
function markedToggle(state){
  if(!markedCurrent(state)||!markedDuration(state))return;
  const player=state.clip?.audio||state.audio;
  if(!player.paused){state.playRevision=(state.playRevision||0)+1;player.pause();renderToolWave(state);return;}
  if(state.clip){state.playError="";markedPlay(state,player);renderToolWave(state);}
  else markedPlayRecording(state);
}
function playMarkedInterval(state,index){
  const row=state.timeline?.rows[index];if(!markedCanClip(state,row))return;
  const excerpt=markedPcmClip(state.wave,row,state.timeline.rate);if(!excerpt)return;
  stopMarkedClip(state);state.audio.pause();state.audio.currentTime=excerpt.start;state.selected=index;state.playError="";
  const url=URL.createObjectURL(excerpt.blob),audio=new Audio(url);
  const clip={...excerpt,blob:undefined,url,audio,index};state.clip=clip;
  clip.update=()=>{if(state.clip===clip&&markedCurrent(state))renderToolWave(state);};
  clip.ended=()=>{if(state.clip!==clip||!markedCurrent(state))return;stopMarkedClip(state,false);state.audio.currentTime=excerpt.end;renderToolWave(state);};
  for(const event of toolWaveEvents)audio.addEventListener(event,clip.update);
  clip.error=()=>markedPlayError(state,audio);audio.addEventListener("error",clip.error);audio.addEventListener("ended",clip.ended);markedPlay(state,audio);renderToolWave(state);
}
// The single transport controls its current scope. An explicit exit from
// an excerpt keeps the current cursor and continues only if it was playing.
function exitMarkedInterval(state){
  if(!markedCurrent(state)||!state.clip)return;
  const playing=!state.clip.audio.paused;
  stopMarkedClip(state);state.selected=undefined;state.playError="";
  if(playing)markedPlay(state,state.audio);
  renderToolWave(state);
}
function toggleMarkedInterval(state,index){
  if(!markedCanClip(state,state.timeline?.rows[index]))return;
  if(state.clip?.index===index)markedToggle(state);else playMarkedInterval(state,index);
}
// The waveform itself is the accessible scrubber. Region hit targets on
// VAD and labeled speaker lanes are pointer shortcuts to the same precise
// row actions. No second scrubber or separate playback clock.
function mountMarkedPlayer(state,root){
  const {view,timeline}=state,graph=view.querySelector(".toolWaveGraph"),status=view.querySelector(".toolWaveStatus");
  view.classList.add("markedToolPlayer");
  const frame=document.createElement("div");frame.className="markedFrame";frame.dataset.kind=timeline?.kind||"vad";
  if(timeline?.speakers.length)frame.classList.add("hasSpeakers");
  if(timeline?.rows.length)frame.classList.add("hasMarks");
  const tracks=document.createElement("div");tracks.className="markedTracks";
  const axis=document.createElement("div");axis.className="markedAxis";axis.setAttribute("aria-hidden","true");axis.innerHTML="<div><span>0:00</span><span></span><span></span></div>";
  const plot=document.createElement("div");plot.className="markedPlot markedSeek";plot.setAttribute("role","slider");plot.setAttribute("aria-label",tr("Позиция в записи","Position in recording"));plot.setAttribute("aria-valuemin","0");plot.setAttribute("aria-valuemax","0");plot.setAttribute("aria-valuenow","0");plot.setAttribute("aria-disabled","true");plot.tabIndex=-1;plot.append(graph);
  graph.removeAttribute("role");graph.removeAttribute("title");graph.setAttribute("aria-hidden","true");
  const marks=document.createElement("div");marks.className="markedRegions";marks.setAttribute("aria-hidden","true");plot.append(marks);
  const selection=document.createElement("i");selection.className="markedSelection";selection.hidden=true;selection.setAttribute("aria-hidden","true");plot.append(selection);
  tracks.append(plot);
  const lanes=document.createElement("div");lanes.className="markedLanes";lanes.setAttribute("aria-hidden","true");tracks.append(lanes);
  const cursor=document.createElement("i");cursor.className="markedCursor";cursor.setAttribute("aria-hidden","true");tracks.append(cursor);
  frame.append(tracks,axis);
  function regions(parent,rows){
    const frag=document.createDocumentFragment(),duration=state.timeline.frames/state.timeline.rate;
    for(const row of rows){
      const region=document.createElement("i");region.className="markedRegion";region.dataset.markedRegion=String(row.index);if(row.speaker)region.dataset.speaker=row.speaker;
      region.style.left=100*row.start/state.timeline.rate/duration+"%";region.style.width=100*(row.end-row.start)/state.timeline.rate/duration+"%";
      region.title=tr("Прослушать отрывок","Play excerpt")+" · "+markedSpanLabel(row,state.timeline.rate);frag.append(region);
    }
    parent.append(frag);
  }
  if(timeline?.rows.length){
    if(timeline.kind==="vad")regions(marks,timeline.rows);
    for(const speaker of timeline.speakers){
      const lane=document.createElement("div");lane.className="diarLane markedLane";lane.dataset.speaker=speaker;
      const label=document.createElement("span");label.className="diarSpeaker";label.textContent=diarSpeaker(speaker);label.title=diarSpeakerLabel(speaker);
      const track=document.createElement("div");track.className="markedLaneTrack";regions(track,timeline.rows.filter(row=>row.speaker===speaker));lane.append(label,track);lanes.append(lane);
    }
  }
  const pointerTime=(event,element)=>{const rect=element.getBoundingClientRect();return rect.width>0?(event.clientX-rect.left)/rect.width*markedDuration(state):0;};
  const isTouchTap=(event,start,element)=>{
    const rect=element.getBoundingClientRect();
    return event.pointerType==="touch"&&Math.abs(event.clientX-start.x)<=6&&Math.abs(event.clientY-start.y)<=6&&event.clientX>=rect.left&&event.clientX<=rect.right&&event.clientY>=rect.top&&event.clientY<=rect.bottom;
  };
  function performMarkedAction(event,element){
    if(!markedCurrent(state))return;
    const region=event.target.closest("[data-marked-region]");
    if(region){toggleMarkedInterval(state,Number(region.dataset.markedRegion));return;}
    markedSeek(state,pointerTime(event,element));
  }
  let pointer,dragged=false,skipTouchClick=false;
  plot.addEventListener("pointerdown",event=>{
    if(!markedCurrent(state)||!markedDuration(state)||!event.isPrimary||event.button!==0)return;
    pointer={id:event.pointerId,x:event.clientX,y:event.clientY};dragged=false;skipTouchClick=false;
  });
  plot.addEventListener("pointermove",event=>{
    if(pointer?.id!==event.pointerId||!markedCurrent(state))return;
    // A pre-threshold press released outside the plot has no pointerup
    // here. Ordinary hover must never inherit that abandoned gesture.
    if(!(event.buttons&1)){pointer=null;dragged=false;return;}
    if(!dragged){
      const dx=Math.abs(event.clientX-pointer.x),dy=Math.abs(event.clientY-pointer.y);
      if(dx<6||dx<=dy)return;
      dragged=true;try{plot.setPointerCapture(event.pointerId);}catch{}
    }
    if(event.cancelable)event.preventDefault();markedSeek(state,pointerTime(event,plot));
  });
  plot.addEventListener("pointerleave",event=>{if(pointer?.id===event.pointerId&&!dragged){pointer=null;if(event.pointerType==="touch")skipTouchClick=true;}});
  plot.addEventListener("pointerup",event=>{
    if(pointer?.id!==event.pointerId)return;const start=pointer;pointer=null;
    if(event.pointerType==="touch")skipTouchClick=true;
    if(dragged)markedSeek(state,pointerTime(event,plot));
    // Touch can deliver a new down/up but no compatibility click after a
    // drag. Handle that trusted tap once; suppress only its duplicate click.
    else if(isTouchTap(event,start,plot))performMarkedAction(event,plot);
  });
  plot.addEventListener("pointercancel",event=>{pointer=null;dragged=false;if(event.pointerType==="touch")skipTouchClick=true;});
  // Touch first implicitly captures the hit region; transferring that
  // capture to the plot bubbles a child lostpointercapture. Only loss of
  // the plot's own capture cancels its pending gesture.
  plot.addEventListener("lostpointercapture",event=>{if(event.target===plot&&pointer?.id===event.pointerId){pointer=null;dragged=false;if(event.pointerType==="touch")skipTouchClick=true;}});
  plot.addEventListener("click",event=>{
    if(dragged||skipTouchClick){dragged=false;skipTouchClick=false;return;}
    performMarkedAction(event,plot);
  });
  for(const track of lanes.querySelectorAll(".markedLaneTrack")){
    // Speaker lanes are tap/point targets, not a second draggable slider.
    let touch,skipClick=false;
    track.addEventListener("pointerdown",event=>{
      skipClick=false;
      if(event.pointerType==="touch"&&event.isPrimary&&event.button===0&&markedCurrent(state))touch={id:event.pointerId,x:event.clientX,y:event.clientY};
      else touch=null;
    });
    track.addEventListener("pointerup",event=>{
      if(touch?.id!==event.pointerId)return;const start=touch;touch=null;skipClick=true;
      if(isTouchTap(event,start,track))performMarkedAction(event,track);
    });
    track.addEventListener("pointercancel",()=>{touch=null;skipClick=true;});
    track.addEventListener("click",event=>{if(skipClick){skipClick=false;return;}performMarkedAction(event,track);});
  }
  plot.addEventListener("keydown",event=>{
    if(!markedCurrent(state)||!markedDuration(state))return;
    const duration=markedDuration(state),step=Math.max(.01,Math.min(1,duration/100)),position=markedPosition(state);
    const targets={Home:0,End:duration,ArrowLeft:position-step,ArrowDown:position-step,ArrowRight:position+step,ArrowUp:position+step,PageDown:position-Math.max(1,duration/10),PageUp:position+Math.max(1,duration/10)};
    if(!Object.hasOwn(targets,event.key))return;const target=targets[event.key];event.preventDefault();markedSeek(state,target);
  });
  const controls=document.createElement("div");controls.className="markedControls";
  controls.innerHTML=`<button type="button" class="markedPlay playBtn" disabled><span class="markedPlayIcon">${icon("play")}</span><span class="markedPauseIcon" hidden>${icon("pause")}</span></button><span class="markedClock"></span><div class="markedScope"><span class="markedScopeLabel" role="status"></span><button type="button" class="markedWhole" hidden><span class="markedClipText"><span class="markedClipMode"></span><span class="markedClipTime"></span></span>${icon("x")}</button></div>`;
  const help=document.createElement("small");help.className="markedHint";help.id=state.audio.id+"-wave-hint";help.setAttribute("role","status");plot.setAttribute("aria-describedby",help.id);
  const error=document.createElement("small");error.className="asrError markedPlaybackError";error.setAttribute("role","status");
  const retry=document.createElement("button");retry.className="outline markedRetry";retry.type="button";retry.hidden=true;retry.textContent=tr("Повторить загрузку волны","Retry waveform");
  view.replaceChildren(frame,controls,status,retry,help,error);
  const main=controls.querySelector(".markedPlay"),scope=controls.querySelector(".markedScope"),scopeLabel=controls.querySelector(".markedScopeLabel"),whole=controls.querySelector(".markedWhole");
  main.onclick=()=>markedToggle(state);whole.onclick=()=>exitMarkedInterval(state);
  retry.onclick=()=>{if(markedCurrent(state)&&state.failed&&!state.tooLarge&&!state.pending){state.failed=false;queueToolWave(state);renderToolWave(state);}};
  const list=root.querySelector(".markedIntervals"),more=root.querySelector(".markedMore");
  if(list)list.onclick=event=>{const row=event.target.closest("button[data-marked-interval]");if(row&&!row.disabled)toggleMarkedInterval(state,Number(row.dataset.markedInterval));};
  if(more)more.onclick=()=>{if(!toolWaveCurrent(state)||!list?.isConnected)return;const start=list.children.length;list.insertAdjacentHTML("beforeend",timeline.rows.slice(start,start+200).map(row=>markedIntervalRow(row,timeline)).join(""));const remaining=timeline.rows.length-list.children.length;if(remaining)more.textContent=tr("Показать ещё интервалы","Show more intervals")+" · "+remaining;else more.remove();syncMarkedPlayer(state);icons();const next=list.children[start];if(next&&!next.disabled)next.focus();else list.focus();};
  state.markedUI={frame,tracks,plot,axis,marks,lanes,selection,cursor,controls,main,scope,scopeLabel,whole,help,error,retry,list};
  state.regionDuration=undefined;state.lastMarkedCan=undefined;state.listCan=undefined;state.listLength=undefined;
}
function syncMarkedPlayer(state){
  const ui=state.markedUI;if(!ui||!state.view?.isConnected)return;
  const {audio,clip}=state,ready=markedCurrent(state)&&markedDuration(state)>0,can=ready&&markedClockMatches(state);
  const duration=markedDuration(state),position=Math.max(0,Math.min(markedPosition(state),duration)),playing=ready&&!(clip?.audio||audio).paused;
  const t=state.timeline,selected=state.selected;
  const label=playing?(clip?tr("Пауза отрывка","Pause excerpt"):tr("Пауза записи","Pause recording")):(clip?tr("Продолжить отрывок","Resume excerpt"):tr("Воспроизвести запись","Play recording"));
  ui.main.disabled=!ready;ui.main.title=label;ui.main.setAttribute("aria-label",label);ui.main.querySelector(".markedPlayIcon").hidden=playing;ui.main.querySelector(".markedPauseIcon").hidden=!playing;
  const returnFocus=!clip&&ready&&document.activeElement===ui.whole;
  ui.whole.hidden=!clip;ui.whole.disabled=!ready;if(returnFocus)ui.main.focus({preventScroll:true});
  const exitLabel=playing?tr("Закончить отрывок и продолжить запись","Exit excerpt and continue recording"):tr("Закончить отрывок, остаться на паузе","Exit excerpt, stay paused");
  ui.scope.classList.toggle("isExcerpt",!!clip);ui.scopeLabel.hidden=!!clip;
  const clipRow=clip?t.rows[clip.index]:null;
  if(clipRow){
    const decimals=markedPrecision(clipRow,t.rate),mode=tr("Отрывок","Excerpt")+(clipRow.speaker?" "+diarSpeaker(clipRow.speaker):""),range=(clipRow.start/t.rate).toFixed(decimals)+"–"+(clipRow.end/t.rate).toFixed(decimals)+tr(" с"," s");
    const modeEl=ui.whole.querySelector(".markedClipMode"),rangeEl=ui.whole.querySelector(".markedClipTime");
    if(modeEl.textContent!==mode)modeEl.textContent=mode;if(rangeEl.textContent!==range)rangeEl.textContent=range;
    ui.whole.title=exitLabel;ui.whole.setAttribute("aria-label",exitLabel+" · "+markedSpanLabel(clipRow,t.rate));
  }else if(ui.scopeLabel.textContent!==tr("Вся запись","Full recording"))ui.scopeLabel.textContent=tr("Вся запись","Full recording");
  ui.plot.tabIndex=ready?0:-1;ui.plot.setAttribute("aria-disabled",String(!ready));ui.plot.setAttribute("aria-valuemax",String(duration));ui.plot.setAttribute("aria-valuenow",String(Math.min(duration,+position.toFixed(6))));ui.plot.setAttribute("aria-valuetext",markedTime(position)+" / "+markedTime(duration));
  const clock=ui.controls.querySelector(".markedClock");clock.textContent=asrTime(position)+" / "+asrTime(duration);
  ui.cursor.style.left=100*(duration?position/duration:0)+"%";
  const labels=ui.axis.querySelectorAll(":scope > div > span");labels[0].textContent=asrTime(0);labels[1].textContent=asrTime(duration/2);labels[2].textContent=asrTime(duration);
  if(t?.rows.length&&duration&&state.regionDuration!==duration){
    state.regionDuration=duration;
    for(const region of ui.tracks.querySelectorAll("[data-marked-region]")){
      const row=t.rows[Number(region.dataset.markedRegion)];region.style.left=100*Math.min(duration,row.start/t.rate)/duration+"%";region.style.width=100*Math.max(0,Math.min(duration,row.end/t.rate)-Math.min(duration,row.start/t.rate))/duration+"%";
    }
  }
  ui.frame.classList.toggle("markedPlayable",!!can);ui.frame.classList.toggle("markedReady",!!ready);
  if(state.lastMarkedSelection!==selected||state.lastMarkedPlaying!==playing||state.lastMarkedCan!==can||state.lastMarkedClip!==clip?.index){
    state.lastMarkedSelection=selected;state.lastMarkedPlaying=playing;state.lastMarkedCan=can;state.lastMarkedClip=clip?.index;
    for(const region of ui.tracks.querySelectorAll("[data-marked-region]")){
      const index=Number(region.dataset.markedRegion),active=clip?.index===index;
      region.classList.toggle("selected",selected!==undefined&&index===selected);
      region.classList.toggle("playing",active&&playing);
      region.title=(active?(playing?tr("Пауза отрывка","Pause excerpt"):tr("Продолжить отрывок","Resume excerpt")):tr("Прослушать отрывок","Play excerpt"))+" · "+markedSpanLabel(t.rows[index],t.rate);
    }
    const row=can&&selected!==undefined?t.rows[selected]:null;
    ui.selection.hidden=!row;
    if(row){
      if(row.speaker)ui.selection.dataset.speaker=row.speaker;else delete ui.selection.dataset.speaker;
      ui.selection.style.left=100*Math.min(duration,row.start/t.rate)/duration+"%";
      ui.selection.style.width=100*Math.max(0,Math.min(duration,row.end/t.rate)-Math.min(duration,row.start/t.rate))/duration+"%";
    }
  }
  if(ui.list&&(state.listCan!==can||state.listSelected!==selected||state.listLength!==ui.list.children.length||state.listPlaying!==playing||state.listClip!==clip?.index||state.listLarge!==state.tooLarge)){
    state.listCan=can;state.listSelected=selected;state.listLength=ui.list.children.length;state.listPlaying=playing;state.listClip=clip?.index;state.listLarge=state.tooLarge;
    for(const button of ui.list.querySelectorAll("[data-marked-interval]")){
      const index=Number(button.dataset.markedInterval),active=clip?.index===index,paused=!(active&&playing);
      button.disabled=!can||!markedPcmBounds(state.wave,t.rows[index],t.rate);button.classList.toggle("selected",index===selected);
      button.querySelector(".markedRowPlay").hidden=!paused;button.querySelector(".markedRowPause").hidden=paused;
      if(index===selected)button.setAttribute("aria-current","true");else button.removeAttribute("aria-current");
      button.setAttribute("aria-label",(state.tooLarge?tr("Отрывок недоступен","Excerpt unavailable"):active?(playing?tr("Пауза отрывка","Pause excerpt"):tr("Продолжить отрывок","Resume excerpt")):tr("Прослушать отрывок","Play excerpt"))+" · "+markedSpanLabel(t.rows[index],t.rate));
    }
  }
  ui.retry.hidden=!state.failed||state.tooLarge||state.invalid||!ready;
  const hint=state.tooLarge?(ready?tr("Нажмите шкалу или используйте стрелки для перемотки.","Click the timeline or use arrow keys to seek."):""):t?.rows.length?(can?(t.kind==="diar"?tr("Нажмите дорожку для отрывка · волну для перемотки.","Select a speaker turn to play · waveform to seek."):tr("Нажмите речь для отрывка · вне речи или перетаскиванием — перемотка.","Select speech to play · gaps or drag to seek.")):state.wave&&duration?tr("Временные метки не соответствуют длительности записи.","Interval timings do not match the recording duration."):""):ready?tr("Нажмите или перетащите курсор на волне.","Click or drag on the waveform to seek."):"";
  if(ui.help.textContent!==hint)ui.help.textContent=hint;
  if(ui.error.textContent!==(state.playError||""))ui.error.textContent=state.playError||"";
  if(playing&&!state.frame)state.frame=requestAnimationFrame(()=>{state.frame=0;if(markedCurrent(state))renderToolWave(state);});
  else if(!playing&&state.frame){cancelAnimationFrame(state.frame);state.frame=0;}
}
