// History's Takes view is unchanged; Files is a bounded, read-only view
// over registered physical WAV owners. Do not cache copies of these files.
let historyMode="takes",mediaFilter="all",mediaCursor=null,mediaRevision=0,mediaFetch,mediaTimer,mediaPlayer,mediaVoiceFetch,mediaActionRevision=0;
const mediaRows=new Map();
const mediaVoiceMutationRevision=new Map();
const mediaActive=()=>page==="history"&&historyMode==="files"&&!!$("#mediaLibraryScroll");
const mediaRoles=()=>({take:tr("Дубль","Take"),preview:tr("Проба голоса","Voice preview"),reference:tr("Референс голоса","Voice reference"),original:tr("Оригинал","Original"),derived:tr("Обработанная запись","Derived recording")});
const mediaTasks=()=>({tts:tr("Озвучка","Text to speech"),voice:tr("Голоса","Voices"),asr:asrLabel(),vad:vadLabel(),s2s:isolationLabel(),diar:diarLabel(),spk:similarityLabel(),vc:conversionLabel(),sep:separationLabel(),restore:restorationLabel(),align:alignmentLabel(),tools:toolLabel()});
const mediaKinds=()=>({all:tr("Все файлы","All files"),takes:tr("Дубли","Takes"),voices:tr("Голоса","Voices"),asr:asrLabel(),tools:tr("Инструменты","Audio tools")});
const mediaKey=item=>item.kind+"/"+item.id;
const mediaURL=item=>"/"+item.kind+"/"+item.id+".wav";
const mediaUnavailableText=()=>tr("Запись недоступна","Recording unavailable");
const mediaLabel=item=>item.name||mediaRoles()[item.role]||tr("Запись","Recording");
function historyModeBar(){return `<div class="historyModes" role="group" aria-label="${tr("Вид истории","History view")}"><button type="button" aria-pressed="${historyMode==="takes"}" onclick="switchHistoryMode('takes')">${icon("history")}${tr("Дубли","Takes")}</button><button type="button" aria-pressed="${historyMode==="files"}" onclick="switchHistoryMode('files')">${icon("folder-open")}${tr("Аудиофайлы","Audio files")}</button></div>`;}
function switchHistoryMode(next){
  if(page!=="history"||!["takes","files"].includes(next)||next===historyMode)return;
  historyMode=next;show("history");
}
function stopMediaPlayer(){
  if(!mediaPlayer)return;
  const {audio,row}=mediaPlayer;mediaPlayer=null;
  audio.pause();audio.removeAttribute("src");audio.load();audio.remove();
  row.querySelector("[data-media-action=play]")?.setAttribute("aria-expanded","false");
}
function abandonMediaVoice(){++mediaActionRevision;const pending=mediaVoiceFetch;mediaVoiceFetch=undefined;pending?.controller.abort();pending?.clear();}
function stopMediaLibrary(){
  abandonMediaVoice();++mediaRevision;clearTimeout(mediaTimer);mediaFetch?.abort();mediaFetch=undefined;stopMediaPlayer();mediaRows.clear();mediaCursor=null;
}
function mediaLibraryPage(q){
  const search=$("#query");
  const hint=tr("Название файла или текст","File name or text");
  search.type="search";search.placeholder=hint;search.setAttribute("aria-label",hint);search.maxLength=200;
  if(!$("#mediaLibraryScroll")){
    ws.innerHTML=`<div id="mediaLibraryScroll" class="scroll full"><section class="history mediaLibrary" aria-label="${tr("Аудиофайлы","Audio files")}">
      <div class="historySearch mediaLibraryHead">${historyModeBar()}<label class="search">${icon("search")}</label>
      <div class="mediaFilters"><select id="mediaFilter" aria-label="${tr("Тип файла","File type")}">${Object.entries(mediaKinds()).map(([k,v])=>`<option value="${k}" ${k===mediaFilter?"selected":""}>${esc(v)}</option>`).join("")}</select><button id="mediaRefresh" type="button" title="${tr("Обновить список","Refresh list")}">${icon("refresh-cw")}${tr("Обновить","Refresh")}</button></div></div>
      <output id="mediaListStatus" class="mediaListStatus" aria-live="polite"></output><div id="mediaFiles"></div><button id="mediaMore" type="button" hidden>${tr("Показать ещё","Show more")}</button></section></div>`;
    $("#mediaLibraryScroll .search").append(search);
    $("#mediaFilter").onchange=e=>{mediaFilter=e.target.value;mediaReset(false);};
    $("#mediaRefresh").onclick=()=>mediaReset(false);
    $("#mediaMore").onclick=()=>loadMediaFiles(mediaRevision,mediaCursor);
    $("#mediaFiles").onclick=mediaLibraryClick;
    mediaReset(false);icons();return;
  }
  mediaReset(true);
}
function mediaReset(debounce){
  abandonMediaVoice();++mediaRevision;const rev=mediaRevision;clearTimeout(mediaTimer);mediaFetch?.abort();mediaFetch=undefined;stopMediaPlayer();mediaRows.clear();mediaCursor=null;
  $("#mediaFiles").replaceChildren();$("#mediaMore").hidden=true;$("#mediaMore").disabled=false;
  $("#mediaListStatus").textContent=tr("Загрузка…","Loading…");$("#mediaLibraryScroll").scrollTop=0;
  if(debounce)mediaTimer=setTimeout(()=>loadMediaFiles(rev,null),180);else void loadMediaFiles(rev,null);
}
function validMediaRow(item){
  return item&&["voices","takes","asr-inputs","tool-inputs","tool-outputs"].includes(item.kind)&&typeof item.id==="string"&&/^[a-f0-9-]{36}$/.test(item.id)&&["unchecked","unavailable"].includes(item.state);
}
function mediaDate(time){
  if(!Number.isFinite(time)||!time)return "";
  const d=new Date(time);return Number.isNaN(+d)?"":d.toLocaleString(locale,{dateStyle:"medium",timeStyle:"short"});
}
function mediaDuration(n){return Number.isFinite(n)&&n>=0?n<60?n.toLocaleString(locale,{maximumFractionDigits:2})+tr(" с"," s"):clockTime(n):"";}
const mediaVoiceId=id=>typeof id==="string"&&/^[a-f0-9-]{36}$/.test(id);
function mediaVoiceLinks(item){
  if(!["voices","takes"].includes(item.kind)||!Array.isArray(item.linkedVoices)||item.linkedVoices.length>80)return [];
  const seen=new Set();return item.linkedVoices.filter(v=>v&&mediaVoiceId(v.id)&&typeof v.name==="string"&&(!seen.has(v.id)&&seen.add(v.id))&&(item.kind!=="voices"||v.id===item.id));
}
function mediaVoiceButton(item){
  const links=mediaVoiceLinks(item);if(!links.length)return "";
  const text=links.length===1?tr("Открыть карточку голоса","Open voice card"):tr("Выбрать исходный голос","Choose source voice");
  return `<button type="button" data-media-action="voice" aria-label="${text}" title="${text}">${icon("user-round")}${links.length===1?tr("Голос","Voice"):tr("Голоса","Voices")}</button>`;
}
function mediaCard(item){
  const converted=item.role==="derived"&&item.task==="vc",role=item.role==="derived"&&item.task==="sep"?(separationLanes.includes(item.lane)?separationLaneLabel(item.lane):tr("Разделённая запись","Separated recording")):converted?tr("Преобразованная запись","Converted recording"):item.role==="derived"&&item.task==="restore"?tr("Восстановленная запись","Restored recording"):mediaRoles()[item.role]||tr("Запись","Recording"),task=mediaTasks()[item.task]||toolLabel(),disabled=item.state==="unavailable"?"disabled":"";
  const detail=[mediaDuration(item.duration),item.size>0?weight(item.size):"",mediaDate(item.time)].filter(Boolean).join(" · ");
  const linked=item.linkedResult&&["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(item.linkedResult.task)&&/^[a-f0-9-]{36}$/.test(item.linkedResult.id);
  const transcript=item.linkedTranscription?.task==="asr"&&/^[a-f0-9-]{36}$/.test(item.linkedTranscription.id);
  return `<article class="card mediaFile" data-media-key="${esc(mediaKey(item))}">
    <div class="mediaFileRow"><div class="mediaFileInfo"><small>${esc(role)} · ${esc(task)}</small><strong>${esc(mediaLabel(item))}</strong>${item.detail?`<small class="mediaDetail">${esc((converted?tr("Референс: ","Target: "):"")+item.detail)}</small>`:""}${detail?`<small>${esc(detail)}</small>`:""}</div>
    <div class="mediaFileActions"><button type="button" data-media-action="play" aria-expanded="false" aria-label="${tr("Воспроизвести","Play")}" title="${tr("Воспроизвести","Play")}" ${disabled}>${icon("play")}</button><button type="button" data-media-action="download" aria-label="${tr("Скачать WAV","Download WAV")}" title="${tr("Скачать WAV","Download WAV")}" ${disabled}>${icon("download")}<span>WAV</span></button>
    ${linked?`<button type="button" data-media-action="result" aria-label="${item.role==="derived"?tr("Открыть связанный результат","Open linked result"):tr("Открыть последний результат","Open latest linked result")}" title="${item.role==="derived"?tr("Открыть связанный результат","Open linked result"):tr("Открыть последний результат","Open latest linked result")}">${icon("arrow-up-right")}${transcript?tr("Очистка","Isolation"):tr("Результат","Result")}</button>`:""}
    ${transcript?`<button type="button" data-media-action="transcript" aria-label="${tr("Открыть расшифровку очищенной записи","Open cleaned recording transcript")}" title="${tr("Открыть расшифровку очищенной записи","Open cleaned recording transcript")}">${icon("file-text")}${tr("Расшифровка","Transcript")}</button>`:""}
    ${mediaVoiceButton(item)}
    ${item.kind==="takes"?`<button type="button" data-media-action="take" aria-label="${tr("В редактор","Open in editor")}" title="${tr("В редактор","Open in editor")}">${icon("arrow-up-right")}${tr("В редактор","Editor")}</button>`:""}</div></div>
    <output class="mediaFileNotice" role="status" ${disabled?"":"hidden"}>${disabled?mediaUnavailableText():""}</output></article>`;
}
async function loadMediaFiles(rev,cursor){
  if(!mediaActive()||rev!==mediaRevision||mediaFetch)return;
  const controller=new AbortController();mediaFetch=controller;
  const more=$("#mediaMore"),status=$("#mediaListStatus");more.disabled=true;
  const query=new URLSearchParams({filter:mediaFilter,q:$("#query").value.slice(0,200),limit:"24"});if(cursor)query.set("cursor",cursor);
  try{
    const response=await fetch("/api/media-library?"+query,{signal:controller.signal});
    if(!response.ok)throw Error();
    const payload=await response.json();
    if(!mediaActive()||rev!==mediaRevision||controller.signal.aborted)return;
    if(!Array.isArray(payload.items)||payload.items.length>24||payload.nextCursor!==null&&typeof payload.nextCursor!=="string"||payload.items.some(x=>!validMediaRow(x)))throw Error();
    const fresh=payload.items.filter(item=>!mediaRows.has(mediaKey(item)));
    for(const item of fresh)mediaRows.set(mediaKey(item),item);
    $("#mediaFiles").insertAdjacentHTML("beforeend",fresh.map(mediaCard).join(""));
    mediaCursor=payload.nextCursor;more.hidden=!mediaCursor;
    status.textContent=mediaRows.size?"":tr("Нет аудиофайлов","No audio files");
    icons();
  }catch(error){
    if(!mediaActive()||rev!==mediaRevision||controller.signal.aborted)return;
    status.textContent=tr("Не удалось загрузить список. Обновите его.","Could not load the list. Refresh to retry.");
    more.hidden=!cursor;
  }finally{if(mediaFetch===controller){mediaFetch=undefined;more.disabled=false;}}
}
function mediaNotice(row,message,unavailable=false){
  if(!row.isConnected)return;
  const box=row.querySelector(".mediaFileNotice");box.textContent=message;box.hidden=!message;
  if(unavailable){
    const item=mediaRows.get(row.dataset.mediaKey);if(item)item.state="unavailable";
    for(const b of row.querySelectorAll("[data-media-action=play],[data-media-action=download]"))b.disabled=true;
    if(mediaPlayer?.row===row)stopMediaPlayer();
  }
}
function playMedia(row,item){
  if(item.state==="unavailable")return;
  if(mediaPlayer?.row===row){
    const a=mediaPlayer.audio;if(a.paused)a.play().catch(()=>{});else a.pause();return;
  }
  stopMediaPlayer();
  const audio=new Audio();audio.controls=true;audio.preload="none";audio.className="mediaAudio";audio.setAttribute("aria-label",mediaLabel(item));
  mediaPlayer={audio,row};row.append(audio);
  row.querySelector("[data-media-action=play]").setAttribute("aria-expanded","true");
  audio.addEventListener("error",()=>{if(mediaPlayer?.audio===audio&&audio.error?.code!==1)mediaNotice(row,mediaUnavailableText(),true);});
  audio.src=mediaURL(item)+"?play="+Date.now();audio.play().catch(()=>{});
}
function mediaFilename(item){
  const name=mediaLabel(item).replace(/[\\/<>:"|?*\u0000-\u001f]/g,"_").replace(/\.[Ww][Aa][Vv]$/,"").slice(0,120).trim()||"Guppy";
  const suffix=item.role==="derived"?(item.task==="sep"?(separationLanes.includes(item.lane)?"-track-"+separationLaneNumber(item.lane):"-separated"):item.task==="vc"?"-converted":item.task==="restore"?"-restored":"-isolated"):"";
  return name+suffix+".wav";
}
async function downloadMedia(row,item,button){
  if(item.state==="unavailable"||button.disabled)return;
  button.disabled=true;const rev=mediaRevision;
  try{
    // One-byte protected read catches missing files/typed SHA drift. The
    // browser then streams the original WAV via the same protected route,
    // instead of buffering a potentially long take or converting it.
    const response=await fetch(mediaURL(item),{headers:{Range:"bytes=0-0"},cache:"no-store"});
    if(response.body)await response.body.cancel().catch(()=>{});
    if(!response.ok||!response.headers.get("content-type")?.startsWith("audio/wav"))throw Error();
    if(rev!==mediaRevision||!row.isConnected)return;
    const link=document.createElement("a");link.href=mediaURL(item)+"?download="+Date.now();link.download=mediaFilename(item);document.body.append(link);link.click();link.remove();
  }catch{if(rev===mediaRevision&&row.isConnected)mediaNotice(row,mediaUnavailableText(),true);}
  finally{if(row.isConnected&&rev===mediaRevision&&item.state!=="unavailable")button.disabled=false;}
}
function openMediaResult(row,linked){
  const states={asr:[asrBusy||asrRunning(),asrAction],vad:[toolBusy||toolRunning(),toolAction],s2s:[isolationBusy||isolationRunning(),isolationAction],diar:[diarBusy||diarRunning(),diarAction],spk:[similarityBusy||similarityReading||similarityRunning(),similarityAction],vc:[conversionBusy||conversionRunning(),conversionAction],sep:[separationBusy||separationRunning(),separationAction],restore:[restorationBusy||restorationReading||restorationRunning(),restorationAction],align:[alignmentBusy||alignmentReading||alignmentRunning(),alignmentAction]};
  const entry=Object.hasOwn(states,linked?.task)?states[linked.task]:null;
  if(!entry||! /^[a-f0-9-]{36}$/.test(linked.id))return;
  if(entry[0]){mediaNotice(row,tr("Дождитесь завершения операции","Wait for the current operation"));return;}
  // An old asynchronous file chooser must not overwrite this explicitly
  // selected result after returning from History.
  if(linked.task==="asr"){++asrFileRevision;studioTask="asr";}else{
    if(linked.task==="vad")++toolFileRevision;else if(linked.task==="s2s")++isolationFileRevision;else if(linked.task==="diar")++diarFileRevision;else if(linked.task==="vc"){++conversionFileRevision;conversionReading=false;}else if(linked.task==="sep"){++separationFileRevision;separationReading=false;}else if(linked.task==="restore"){++restorationFileRevision;restorationReading=false;}else if(linked.task==="align"){++alignmentFileRevision;alignmentReading=false;}else ++similarityFileRevision;
    studioTask="tools";toolOperation=linked.task;
  }
  show("speech");if(linked.task==="vc")void selectConversionFromLibrary(linked.id);else if(linked.task==="sep")void selectSeparationFromLibrary(linked.id);else if(linked.task==="restore")void selectRestorationFromLibrary(linked.id);else if(linked.task==="align")void selectAlignmentFromLibrary(linked.id);else if(["vad","s2s","diar","spk"].includes(linked.task))void selectFileToolFromLibrary(linked.task,linked.id);else void entry[1]("select",{id:linked.id});
}
// Only the latest explicit card action owns its asynchronous metadata read.
// A route/search refresh, newer action or replacement/closed dialog cancels
// the view intent even if the HTTP server has already produced a response.
function mediaVoiceActionLive(row,item,rev,intent,generation,owner){
  return mediaActive()&&row.isConnected&&mediaRows.get(row.dataset.mediaKey)===item&&rev===mediaRevision&&intent===mediaActionRevision&&generation===modalGeneration&&currentModalOwner()===owner&&(!document.querySelector("dialog[open]")||owner!==null&&document.querySelector("dialog[open]")===dlg);
}
function paintMediaVoiceButton(row,item){
  const previous=row.querySelector('[data-media-action="voice"]'),html=mediaVoiceButton(item);
  if(previous){if(html)previous.outerHTML=html;else previous.remove();}
  else if(html)row.querySelector(".mediaFileActions").insertAdjacentHTML("beforeend",html);
  icons();
}
function mediaVoiceChanged(voice,removed){
  // An acknowledged edit/delete in the actual voice dialog should update
  // just these visible cards, not reset History or stop an unrelated player.
  if(!mediaActive())return;
  for(const item of mediaRows.values()){
    const links=mediaVoiceLinks(item),linked=links.find(v=>v.id===voice.id);if(!linked)continue;
    const row=$(`[data-media-key="${mediaKey(item)}"]`);if(!row)continue;
    if(removed){item.linkedVoices=links.filter(v=>v.id!==voice.id);paintMediaVoiceButton(row,item);
      if(item.kind==="voices")mediaNotice(row,mediaUnavailableText(),true);
    }else{
      linked.name=voice.name;
      if(item.kind==="voices"){item.name=voice.name;row.querySelector(".mediaFileInfo strong").textContent=mediaLabel(item);}
    }
  }
}
function mediaVoiceAcknowledged(voice,removed){
  // The actual same-tab write receipt supersedes earlier reads of this
  // exact voice, even after the original modal has closed or been replaced.
  const id=voice.id;mediaVoiceMutationRevision.set(id,(mediaVoiceMutationRevision.get(id)||0)+1);
  if(mediaVoiceFetch?.voiceId===id)abandonMediaVoice();
  mediaVoiceChanged(voice,removed);
  if(!removed||!dlg.open)return;
  const choice=$$(".mediaVoiceChoices [data-media-voice]").find(button=>button.dataset.mediaVoice===id);
  if(choice){const focused=document.activeElement===choice;choice.remove();
    const notice=$("#mediaVoicePickerNotice");if(notice)notice.textContent=tr("Исходный голос удалён.","Source voice was deleted.");
    if(focused)($('[data-media-voice]:not(:disabled)')||$("dialog[open] header button"))?.focus({preventScroll:true});
  }
}
async function openMediaVoice(row,item,id,button,owner=null){
  if(button.disabled||!mediaVoiceLinks(item).some(v=>v.id===id)||currentModalOwner()!==owner)return;
  abandonMediaVoice();const controller=new AbortController();
  const rev=mediaRevision,intent=mediaActionRevision,generation=modalGeneration,mutation=mediaVoiceMutationRevision.get(id)||0,cacheOwner=get(id);
  const live=()=>mediaVoiceActionLive(row,item,rev,intent,generation,owner)&&!controller.signal.aborted&&
    (mediaVoiceMutationRevision.get(id)||0)===mutation&&get(id)===cacheOwner&&mediaVoiceLinks(item).some(v=>v.id===id);
  const box=owner!==null?$("#mediaVoicePickerNotice"):row.querySelector(".mediaFileNotice"),checking=tr("Проверяем голос…","Checking voice…");
  const notice=message=>{
    if(owner!==null){if(ownsModal(owner)&&box?.isConnected)box.textContent=message;}
    else mediaNotice(row,message);
    if(box?.isConnected)box.mediaVoiceNoticeOwner=controller;
  };
  let cleared=false;
  const request={controller,voiceId:id,clear(){
    if(cleared)return;cleared=true;
    if(button.isConnected&&rev===mediaRevision)button.disabled=false;
    if(box?.isConnected&&box.mediaVoiceNoticeOwner===controller){
      delete box.mediaVoiceNoticeOwner;
      if(box.textContent===checking){if(owner!==null)box.textContent="";else mediaNotice(row,item.state==="unavailable"?mediaUnavailableText():"");}
    }
  }};
  mediaVoiceFetch=request;button.disabled=true;notice(checking);
  try{
    const query=new URLSearchParams({kind:item.kind,id:item.id,voice:id});
    const response=await fetch("/api/media-library/voice?"+query,{cache:"no-store",signal:controller.signal});
    if(!live())return;
    if(response.status===404){
      item.linkedVoices=mediaVoiceLinks(item).filter(v=>v.id!==id);paintMediaVoiceButton(row,item);
      const message=tr("Исходный голос недоступен. Обновите список.","Source voice unavailable. Refresh the list.");
      if(owner!==null&&ownsModal(owner)){button.remove();notice(message);($('[data-media-voice]:not(:disabled)')||$("dialog[open] header button"))?.focus({preventScroll:true});}
      if(item.kind==="voices")mediaNotice(row,message,true);else mediaNotice(row,message);
      if(owner===null&&document.activeElement===document.body)(row.querySelector("button:not(:disabled)")||$("#mediaRefresh"))?.focus({preventScroll:true});
      return;
    }
    if(!response.ok)throw Error();
    const {voice}=await response.json();if(!live())return;
    if(!voice||voice.id!==id||typeof voice.name!=="string"||voice.builtin===true)throw Error();
    const index=voices.findIndex(v=>v.id===id);
    // Replace only this freshly verified voice, never the tab's entire
    // project/take/library cache from a delayed asynchronous response.
    if(index<0)voices.push(voice);else voices[index]=voice;
    $("#total").textContent=voices.length+stockVoices().length;
    mediaVoiceChanged(voice,false);mediaNotice(row,item.state==="unavailable"?mediaUnavailableText():"");stopMediaPlayer();
    // Keep the initiating element available for native dialog focus return.
    if(owner===null){button.disabled=false;button.focus({preventScroll:true});}
    openVoice(id);const cardOwner=currentModalOwner();
    if(owner!==null)$("#editVoice input")?.focus({preventScroll:true});
    dlg.addEventListener("close",()=>{
      if(dlg.open||modalGeneration!==cardOwner||rev!==mediaRevision||!mediaActive()||!row.isConnected)return;
      if(document.activeElement!==document.body&&!dlg.contains(document.activeElement)&&!row.contains(document.activeElement))return;
      const target=row.querySelector('[data-media-action="voice"]:not(:disabled)')||row.querySelector('button:not(:disabled)')||$("#mediaRefresh");target?.focus({preventScroll:true});
    },{once:true});
  }catch{if(live())notice(tr("Не удалось открыть карточку голоса. Повторите попытку.","Could not open the voice card. Retry."));}
  finally{if(mediaVoiceFetch===request)mediaVoiceFetch=undefined;request.clear();}
}
function chooseMediaVoice(row,item,button){
  const links=mediaVoiceLinks(item);if(!links.length)return;
  if(links.length===1)return void openMediaVoice(row,item,links[0].id,button);
  const sameName=v=>links.some(other=>other.id!==v.id&&other.name===v.name);
  modal(tr("Исходные голоса","Source voices"),`<div class="modelMenu mediaVoiceChoices"><small>${tr("Выберите голос, использованный в этом дубле.","Choose a voice used in this take.")}</small>${links.map(v=>`<button type="button" data-media-voice="${esc(v.id)}">${icon("user-round")}<span>${esc(v.name||tr("Голос","Voice"))}${sameName(v)?`<small>${esc(v.id)}</small>`:""}</span>${icon("arrow-up-right")}</button>`).join("")}<output id="mediaVoicePickerNotice" role="status"></output></div>`);
  const owner=currentModalOwner();$(".mediaVoiceChoices").onclick=e=>{const target=e.target.closest("[data-media-voice]");if(target)void openMediaVoice(row,item,target.dataset.mediaVoice,target,owner);};
}
async function openMediaTake(row,item,button){
  if(button.disabled)return;button.disabled=true;const rev=mediaRevision,intent=mediaActionRevision,generation=modalGeneration;
  const live=()=>mediaVoiceActionLive(row,item,rev,intent,generation,null);
  try{
    if(!takes.some(t=>t.id===item.id)){
      const data=await api("data");if(!live())return;
      const take=data.takes?.find(t=>t.id===item.id);
      if(!take)throw Error();
      if(!takes.some(t=>t.id===item.id))takes.unshift(take);
    }
    if(live())await restore(item.id);
  }catch{if(live())mediaNotice(row,tr("Не удалось открыть дубль","Could not open the take"));}
  finally{if(row.isConnected&&rev===mediaRevision)button.disabled=false;}
}
function mediaLibraryClick(event){
  const button=event.target.closest("[data-media-action]"),row=button?.closest(".mediaFile"),item=mediaRows.get(row?.dataset.mediaKey);
  if(!item||button.disabled)return;
  abandonMediaVoice();
  switch(button.dataset.mediaAction){
    case "play":playMedia(row,item);break;
    case "download":void downloadMedia(row,item,button);break;
    case "result":openMediaResult(row,item.linkedResult);break;
    case "transcript":openMediaResult(row,item.linkedTranscription);break;
    case "take":void openMediaTake(row,item,button);break;
    case "voice":chooseMediaVoice(row,item,button);break;
  }
}
