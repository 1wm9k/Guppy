function pasteRules(){return DialoguePaste.preferences(prefs.dialoguePaste);}
function pasteInventory(references=voices,projection=false){
  const profile=currentProfile(),item=modelInfo?.items?.find(i=>i.id===modelInfo.active);
  const context=!!modelInfo&&(!!item||!!modelInfo.external)&&activeModelTask()==="tts"&&!modelInfo.changing&&(!modelInfo.target||modelInfo.target===modelInfo.active);
  const library=[...references,...stockVoices()].filter(v=>typeof v.id==="string"&&typeof v.name==="string");
  const choices=library.map(v=>{
    const hasTranscript=projection&&!v.builtin?v.hasTranscript:!!v.text?.trim();
    // Compatibility only needs transcript presence, never the words.
    return {id:v.id,name:v.name,builtin:!!v.builtin,hasTranscript,compatible:context&&(v.builtin?Object.hasOwn(profile.speakers||{},v.id):
      !!profile.reference&&!profile.inlineDesign&&profile.adapter!=="plain"&&!needsReferenceText({text:hasTranscript?"present":""},profile,sampling)&&
      !(profile.cosyCrossClone&&!wavOnly(profile,sampling)&&!hasTranscript))};
  });
  return {profile,choices,key:JSON.stringify([profile.key,modelInfo?.active,modelInfo?.target,modelInfo?.external,modelInfo?.changing,choices.slice().sort((a,b)=>a.id.localeCompare(b.id))])};
}
// Only a structured import that may contain a marker needs a library read. The existing
// startup cache may be stale after another tab renames/adds/removes a voice.
let dialoguePasteRead=0;
async function readPasteVoices(full=false){
  const response=await fetch(full?"/api/data":"/api/voice-library",{cache:"no-store",signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw Error("Voice library unavailable");
  const data=await response.json();
  if(!Array.isArray(data.voices)||data.voices.some(v=>!v||typeof v.id!=="string"||typeof v.name!=="string"||(full?v.text!=null&&typeof v.text!=="string":typeof v.hasTranscript!=="boolean"))||new Set(data.voices.map(v=>v.id)).size!==data.voices.length)throw Error("Invalid voice library");
  if(!full&&(typeof data.revision!=="string"||! /^[a-f0-9]{64}$/.test(data.revision)))throw Error("Invalid voice library revision");
  return full?data.voices:data;
}
function pasteNeedsVoiceRefresh(s,plan){
  const cached=pasteInventory().choices;
  return plan.rows.some(r=>{
    const selected=s.inventory.choices.find(v=>v.id===r.voiceId&&!v.builtin);
    return !!selected&&!cached.some(v=>!v.builtin&&v.id===selected.id&&v.name===selected.name&&v.hasTranscript===selected.hasTranscript);
  });
}
async function readPasteRecords(s,plan,guard){
  if(!pasteNeedsVoiceRefresh(s,plan))return "ready";
  let records;
  try{records=await readPasteVoices(true);}catch{return guard()?"unavailable":"stale";}
  if(!guard())return "stale";
  const latest=pasteInventory(records);
  if(latest.key!==s.inventory.key){s.inventory=latest;s.referenceLibrary=undefined;return "changed";}
  // Only for a newly selected/changed reference do we need its real record
  // for the existing UI. Reuse the established route; never modify takes.
  s.referenceLibrary=records;return "ready";
}
function pasteVoiceNotice(){return tr("Не удалось проверить библиотеку голосов. Повторите проверку или вставьте обычным текстом.","Could not check the voice library. Try again or paste as plain text.");}
function pasteVoiceChanged(){return tr("Библиотека голосов изменилась. Проверьте имена и назначения заново.","The voice library changed. Review the names and assignments again.");}
function pasteExplicitVoice(line,profile){
  if(profile.speakers){const speaker=assignment(line,profile).speaker;if(Object.hasOwn(profile.speakers,speaker))return speaker;if(profile.adapter==="hybrid")return line.voice||"";return "";}
  return profile.reference?line.voice||"":"";
}
function pasteAssign(line,id,profile){
  if(!id)return;
  if(profile.speakers){
    if(profile.adapter==="hybrid"&&!Object.hasOwn(profile.speakers,id)){line.voice=id;setAssignment(line,{speaker:""},profile);}
    else setAssignment(line,{speaker:id},profile);
  }else if(profile.reference)line.voice=id;
}
function pasteSnapshot(a,index,raw,inventory,rules,source){
  const line=lines[index];return {a,index,raw,project,lines,line,text:a.value,start:a.selectionStart,end:a.selectionEnd,inventory,rules,source,count:lines.length,read:dialoguePasteRead,localKey:inventory.key,
    voice:line.voice||"",assignments:structuredClone(line.assignments||{}),explicit:pasteExplicitVoice(line,inventory.profile),
    identity:JSON.stringify([line.uid,line.text,line.voice,line.assignments])};
}
function pasteOwnerCurrent(s){
  return s.read===dialoguePasteRead&&project===s.project&&lines===s.lines&&lines.length===s.count&&lines[s.index]===s.line&&JSON.stringify([s.line.uid,s.line.text,s.line.voice,s.line.assignments])===s.identity;
}
function pasteCurrent(s,selection=false){
  try{return pasteOwnerCurrent(s)&&page==="speech"&&!isNonTtsStudio()&&s.a.isConnected&&s.a.value===s.text&&
    active===s.index&&s.a.selectionStart===s.start&&s.a.selectionEnd===s.end&&
    (!selection||(!dlg.open&&(s.source.kind==="file"||document.activeElement===s.a)))&&pasteInventory().key===s.localKey;}catch{return false;}
}
function pasteError(code){
  if(code==="lines")return tr("Не помещается: максимум 80 реплик в редакторе.","Does not fit: the editor allows up to 80 lines.");
  if(code==="text")return tr("Не помещается: максимум 4000 символов в реплике.","Does not fit: up to 4000 characters per line.");
  if(code==="clipboard")return tr("Исходный текст слишком большой. Разделите его на части.","Source text is too large. Split it into smaller portions.");
  if(code==="unresolved")return tr("Выберите голос или явно оставьте каждую неразрешённую метку текстом.","Choose a voice or explicitly keep each unresolved marker as text.");
  if(code==="empty-markers")return tr("Укажите, пропустить пустые метки или оставить их текстом.","Choose whether to skip empty markers or keep them as text.");
  if(code==="no-lines")return tr("Нет реплик для импорта.","There are no lines to import.");
  if(code==="separator")return tr("Укажите допустимый буквальный разделитель.","Choose a valid literal separator.");
  if(code==="comment-prefix")return tr("У маркера комментария и разделителя конфликт или пустое значение.","The comment marker is empty or conflicts with the separator.");
  if(code==="encoding")return tr("Файл должен быть текстом в UTF-8 без двоичных данных.","Use a UTF-8 text file without binary data.");
  if(code==="style")return tr("Референс несовместим с сохранённым стилем реплики в Ultimate Clone. Вставьте обычный текст или измените стиль.","The reference conflicts with the line's saved style in Ultimate Clone. Paste as plain text or change the style.");
  return tr("Редактор или голоса изменились. Импортируйте текст снова.","The editor or voices changed. Import again.");
}
function pastePlan(s,parsed,choices,emptyAction){
  const materialized=DialoguePaste.importMaterialize(parsed,choices,emptyAction);
  if(materialized.error)return materialized;
  const parts=materialized.parts;
  for(const p of parts)if(p.voiceId&&!s.inventory.choices.some(v=>v.id===p.voiceId&&v.compatible))return {error:"invalid"};
  const plan=DialoguePaste.insertion(s.text,s.start,s.end,parts,lines.length),profile=s.inventory.profile;
  if(!plan.error&&profile.ultimateClone&&cloneModeEnabled(profile)&&String(instruction(s.line,profile)||"").trim()&&plan.rows.some(r=>r.kind==="existing"&&r.voiceId))return {error:"style"};
  return plan;
}
function pasteRows(s,plan,detached=false){
  const profile=s.inventory.profile;
  return plan.rows.map(r=>{
    const line=r.kind==="existing"?(detached?structuredClone(s.line):s.line):r.kind==="suffix"?{uid:crypto.randomUUID(),voice:s.voice,assignments:structuredClone(s.assignments)}:{uid:crypto.randomUUID(),voice:""};
    if(r.kind==="import"&&!r.voiceId){
      // Untagged new utterances retain an explicitly selected speaker,
      // rather than the Add-line alternating/automatic voice heuristic.
      if(s.explicit)pasteAssign(line,s.explicit,profile);
      if(profile.inlineDesign&&s.assignments[profile.key]?.instruction)setAssignment(line,{instruction:s.assignments[profile.key].instruction},profile);
    }
    line.text=r.text;if(r.voiceId)pasteAssign(line,r.voiceId,profile);return line;
  });
}
function applyDialoguePaste(s,plan,prepared){
  if(plan.error||!(prepared?pasteOwnerCurrent(s):pasteCurrent(s)))return false;
  if(s.referenceLibrary){
    // Keep the labels/reference metadata of newly assigned voices accurate
    // in this tab as well. Cancellation/plain paste never changes the cache.
    voices=s.referenceLibrary;
    $("#total").textContent=voices.length+stockVoices().length;
  }
  const rows=prepared||pasteRows(s,plan);
  if(prepared){
    // The guarded commit used a detached clone. Keep the actual original
    // line identity and any newer queue/take metadata, applying only the
    // exact committed text and voice assignment fields to it.
    const index=plan.rows.findIndex(r=>r.kind==="existing"),saved=rows[index];
    s.line.text=saved.text;
    if(plan.rows[index].voiceId){
      if(Object.hasOwn(saved,"voice"))s.line.voice=saved.voice;
      if(Object.hasOwn(saved,"assignments"))s.line.assignments=saved.assignments;
    }
    rows[index]=s.line;
  }
  lines.splice(s.index,1,...rows);active=s.index+plan.first;
  if(prepared)project.lines=lines;else persist();
  turns();const field=$$("#turns textarea")[active];field?.focus();field?.setSelectionRange(field.value.length,field.value.length);return true;
}
function pasteElement(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
function pasteMarkerStatus(part){
  return part.status==="unverified"?tr("Имя голоса не проверено","Voice name not verified"):
    part.status==="duplicate"?tr("Несколько голосов с таким именем","More than one voice has this name"):
    part.status==="incompatible"?tr("Голос недоступен для текущей модели или режима","Voice is unavailable for the current model or mode"):
    part.status==="empty"?tr("После метки нет текста","No text follows the marker"):tr("Имя голоса не найдено","Voice name not found");
}
function importParse(s){
  const parsed=DialoguePaste.importParse(s.raw,s.importOptions,s.rules,s.inventory.choices);
  if(s.voiceUnavailable){
    for(const part of parsed.parts)if(part.status!=="plain"&&part.status!=="empty"){part.status="unverified";delete part.voiceId;}
    for(const group of parsed.groups){group.status="unverified";delete group.voiceId;}
  }
  return parsed;
}
function unverifiedPaste(s){
  s.inventory={...s.inventory,choices:[],key:null};s.referenceLibrary=undefined;s.voiceRevision=undefined;s.voiceUnavailable=true;
}
function setPasteLibrary(s,library){
  s.inventory=pasteInventory(library.voices,true);s.voiceRevision=library.revision;s.voiceUnavailable=false;s.referenceLibrary=undefined;
}
function pasteSaving(){
  modal(tr("Импорт диалога","Import dialogue"),`<p id="pasteSaving" role="status">${tr("Сохраняем реплики…","Saving lines…")}</p>`);
  const box=$("#pasteSaving"),close=dlg.querySelector("header button"),oldCancel=dlg.oncancel,oldClick=dlg.onclick;
  close.disabled=true;dlg.oncancel=e=>e.preventDefault();dlg.onclick=null;
  return {box,release(){dlg.oncancel=oldCancel;dlg.onclick=oldClick;close.disabled=false;}};
}
async function commitNamedPaste(s,plan,guard,onIdle){
  let lock,rows;
  const status=await storage.commitDialoguePaste(s.project,s.voiceRevision,guard,()=>{
    rows=pasteRows(s,plan,true);
    const next=structuredClone({...s.project,lines:[...lines.slice(0,s.index),...rows,...lines.slice(s.index+1)]});
    // Lock only the actual in-flight guarded write, not ordinary pastes or
    // the cancellable library reads.
    lock=pasteSaving();return next;
  },()=>{
    lock.release();dlg.close();
    if(!applyDialoguePaste(s,plan,rows))throw Error("Editor changed while saving dialogue");
  });
  if(status==="ready")return;
  if(!lock){if(guard())onIdle(status);return;}
  lock.release();
  if(status==="voice-changed"){
    // The DB transaction refused the stale names before changing ANY row.
    // Re-read for a fresh preview, not for automatic replay.
    lock.box.textContent=pasteVoiceChanged();
    let library;try{library=await readPasteVoices();}catch{}
    if(!dlg.open||!lock.box.isConnected)return;
    if(!pasteCurrent(s)){dlg.close();notify(pasteError("invalid"));return;}
    if(library){setPasteLibrary(s,library);dialoguePastePreview(s,pasteVoiceChanged());}
    else {unverifiedPaste(s);dialoguePastePreview(s,pasteVoiceChanged()+" "+pasteVoiceNotice());}
    return;
  }
  // The result of a broken request can be uncertain. Do not retry an
  // already-committed paste or allow old drafts to overwrite it.
  modal(tr("Импорт диалога","Import dialogue"),`<p role="status">${tr("Не удалось подтвердить сохранение. Обновите страницу перед повторной вставкой. Исходный файл или буфер обмена не изменён.","Could not confirm the save. Reload before trying again. The source file or clipboard is unchanged.")}</p>`);
}
// Modal rendering is shared by file and clipboard imports. The controller
// owns every source snapshot, async guard and the authoritative state write.
function cancelDialogueImport(s){
  if(dlg.open)dlg.close();
  if(pasteOwnerCurrent(s)&&s.a.isConnected){s.a.focus();s.a.setSelectionRange(s.start,s.end);}
}
function plainDialogueImport(s){
  if(!pasteCurrent(s)||DialoguePaste.plainText(s.text,s.start,s.end,s.raw)===null)return false;
  dlg.close();s.a.focus();s.a.setRangeText(s.raw.replace(/\r\n?/g,"\n"),s.start,s.end,"end");s.a.dispatchEvent(new Event("input",{bubbles:true}));return true;
}
async function retryDialogueImportVoices(s,guard,onNotice){
  if(!guard()||!pasteCurrent(s))return;
  try{
    const library=await readPasteVoices();
    if(!guard()||!pasteCurrent(s))return;
    setPasteLibrary(s,library);dialoguePastePreview(s,pasteVoiceChanged());
  }catch{if(guard())onNotice(pasteVoiceNotice());}
}
async function confirmDialogueImport(s,plan,{guard,onChecking,onNotice,onIdle}){
  if(!guard()||!pasteCurrent(s)||plan.error){onIdle(pasteError("invalid"));return;}
  onChecking();
  const valid=()=>guard()&&pasteCurrent(s);
  // Only marker-stripping assignments need the authoritative library
  // revision. Literal choices never depend on an unavailable library.
  const mapped=plan.rows.some(r=>r.voiceId);
  if(mapped){
    onNotice(tr("Проверяем имена голосов…","Checking voice names…"));
    let library;
    try{library=await readPasteVoices();}catch{if(guard())onIdle(pasteVoiceNotice());return;}
    if(!valid()){if(guard())onIdle(pasteError("invalid"));return;}
    const latest=pasteInventory(library.voices,true);
    if(latest.key!==s.inventory.key){
      setPasteLibrary(s,library);dialoguePastePreview(s,pasteVoiceChanged());return;
    }
    s.voiceRevision=library.revision;
    const status=await readPasteRecords(s,plan,valid);
    if(!valid()||status==="stale"){if(guard())onIdle(pasteError("invalid"));return;}
    if(status==="changed"){
      // A newer full /api/data may disagree with the minimal snapshot.
      // Refresh once before re-previewing; final write still checks revision.
      try{library=await readPasteVoices();}catch{if(valid()){unverifiedPaste(s);dialoguePastePreview(s,pasteVoiceNotice());}return;}
      if(!valid())return;
      setPasteLibrary(s,library);dialoguePastePreview(s,pasteVoiceChanged());return;
    }
    if(status==="unavailable"){onIdle(pasteVoiceNotice());return;}
  }else{
    s.voiceRevision=undefined;s.referenceLibrary=undefined;
  }
  // Existing guarded storage protocol supplies workspace CAS for all
  // confirmed imports and voice revision only when a marker is stripped.
  await commitNamedPaste(s,plan,valid,()=>onIdle(pasteError("invalid")));
}
async function prepareDialogueImport(s){
  s.detection=DialoguePaste.detect(s.raw,s.rules,{file:s.source.kind==="file"});
  s.importOptions={...DialoguePaste.importOptions(s.rules),separator:s.detection.separator};
  // Later manual separator/custom changes can reveal a marker anywhere in
  // the source. Never resolve from stale local reference metadata. Plain
  // inputs without possible markers make no voice-library HTTP requests.
  if(/\{[^{}\r\n]+\}/.test(s.raw)&&s.raw.length<=DialoguePaste.maxClipboard){
    let library;
    try{library=await readPasteVoices();}catch{
      if(!pasteCurrent(s,true))return;
      unverifiedPaste(s);dialoguePastePreview(s,pasteVoiceNotice());return;
    }
    if(!pasteCurrent(s,true))return;
    setPasteLibrary(s,library);
  }
  if(pasteCurrent(s,true))dialoguePastePreview(s);
}
function handleDialoguePaste(event,a,index){
  if(page!=="speech"||isNonTtsStudio()||dlg.open||a.readOnly||event.defaultPrevented)return;
  ++dialoguePasteRead; // even a new ordinary paste supersedes a pending one
  const rules=pasteRules();if(!rules.enabled)return;
  const raw=event.clipboardData?.getData("text/plain");if(typeof raw!=="string"||!raw)return;
  const detection=DialoguePaste.detect(raw,rules);if(!detection.trigger)return;
  let inventory;try{inventory=pasteInventory();}catch{return;}
  event.preventDefault();
  const s=pasteSnapshot(a,index,raw,inventory,rules,{kind:"clipboard"});
  void prepareDialogueImport(s);
}
function dialogueFileError(s,message){
  if(!pasteCurrent(s,true))return;
  modal(tr("Импорт диалога","Import dialogue"),'<p id="dialogueFileError" role="alert"></p>');
  $("#dialogueFileError").textContent=message;
}
function beginDialogueFileImport(){
  if(page!=="speech"||isNonTtsStudio()||dlg.open)return;
  const index=active,a=$$("#turns textarea")[index];if(!a||a.readOnly)return;
  let inventory;try{inventory=pasteInventory();}catch{return;}
  ++dialoguePasteRead;
  // The actual active row, selection, text, voice, model and workspace
  // identity are captured BEFORE opening the asynchronous OS chooser.
  const s=pasteSnapshot(a,index,"",inventory,pasteRules(),{kind:"file",name:""});
  const input=document.createElement("input");input.type="file";input.accept=".txt,.md,text/plain,text/markdown";input.hidden=true;
  const cleanup=()=>input.remove();
  input.addEventListener("cancel",cleanup,{once:true});
  input.addEventListener("change",async()=>{
    const file=input.files?.[0];cleanup();if(!file||!pasteCurrent(s,true))return;
    if(!/\.(?:txt|md)$/i.test(file.name)){dialogueFileError(s,tr("Выберите файл .txt или .md.","Choose a .txt or .md file."));return;}
    // Bounded before arrayBuffer; UTF-8 can occupy up to 4 bytes per code
    // point. The decoded UTF-16 length is separately checked by the parser.
    if(file.size>DialoguePaste.maxClipboard*4+3){dialogueFileError(s,pasteError("clipboard"));return;}
    let raw;
    try{raw=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());}
    catch{dialogueFileError(s,pasteError("encoding"));return;}
    if(!pasteCurrent(s,true))return;
    if(raw.length>DialoguePaste.maxClipboard){dialogueFileError(s,pasteError("clipboard"));return;}
    if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)){dialogueFileError(s,pasteError("encoding"));return;}
    s.raw=raw;s.source.name=file.name;
    void prepareDialogueImport(s);
  },{once:true});
  document.body.append(input);input.click();
}
function openPasteRules(){settingsSection="prefUI";show("settings");$("#dialoguePastePrefs")?.scrollIntoView({block:"start"});}
function dialoguePasteSettings(){
  const box=$("#prefUI"),panel=pasteElement("div",undefined,"dialoguePastePrefs");panel.id="dialoguePastePrefs";
  panel.append(pasteElement("h2",tr("Вставка диалога","Dialogue paste")),pasteElement("p",tr("Ctrl+V открывает предпросмотр структурированного текста. Разделитель можно изменить перед импортом; точные метки {Имя голоса} назначаются всей группе реплик.","Ctrl+V previews structured text. Change the separator before import; exact {Voice name} markers apply to the whole group of lines.")));
  const fields={};
  function check(key,label){const row=document.createElement("label"),input=document.createElement("input");input.type="checkbox";input.id="pasteRule-"+key;fields[key]=input;row.append(pasteElement("span",label),input);panel.append(row);}
  check("enabled",tr("Предпросмотр при вставке диалога","Preview dialogue on paste"));check("paragraphs",tr("Пустая строка между абзацами","Blank line between paragraphs"));
  check("triple",tr("Отдельная строка: ---","Standalone line: ---"));check("newline",tr("Каждый перенос строки (\\n)","Every newline (\\n)"));check("pipe",tr("Символ |","Pipe |"));check("hyphen",tr("Отдельная строка: -","Standalone line: -"));check("customEnabled",tr("Свой разделитель","Custom separator"));
  const field=document.createElement("input");field.type="text";field.maxLength=DialoguePaste.maxCustom;field.id="pasteRule-custom";field.placeholder=tr("Например: ***","Example: ***");field.setAttribute("aria-label",tr("Свой буквальный разделитель","Custom literal separator"));panel.append(field,pasteElement("small",tr("Выбранные разделители используются для подсказок и комбинации из настроек. Отдельные строки - и --- обнаруживаются автоматически. Обычный текст вставляется как раньше.","Selected separators guide detection and the configured combination. Standalone - and --- lines are detected automatically. Ordinary text pastes as before.")));
  check("commentsEnabled",tr("Не озвучивать строки-комментарии при импорте","Ignore comment lines during import"));
  const comment=document.createElement("input");comment.type="text";comment.maxLength=DialoguePaste.maxCustom;comment.id="pasteRule-commentPrefix";comment.setAttribute("aria-label",tr("Маркер начала комментария","Comment line prefix"));panel.append(comment,pasteElement("small",tr("Только в начале строки (например, //), после пробелов. Встроенные ссылки и слова не удаляются. В предпросмотре можно отключить.","Only at the start of a line (for example, //), after whitespace. Inline links and text remain. You can turn this off in the preview.")));
  box.append(panel);let rules=pasteRules();field.value=rules.custom;comment.value=rules.commentPrefix;
  function sync(){for(const [key,input] of Object.entries(fields)){input.checked=rules[key];input.disabled=key!=="enabled"&&key!=="commentsEnabled"&&(!rules.enabled||key==="customEnabled"&&!DialoguePaste.validCustom(field.value));}field.disabled=!rules.enabled;comment.disabled=!rules.commentsEnabled;}
  function save(){prefs.dialoguePaste=rules;savePrefs();sync();}
  for(const [key,input] of Object.entries(fields))input.onchange=()=>{rules=DialoguePaste.preferences({...rules,[key]:input.checked,custom:field.value});save();};
  field.oninput=()=>{rules=DialoguePaste.preferences({...rules,custom:field.value});save();};
  comment.oninput=()=>{const valid=DialoguePaste.validCommentPrefix(comment.value);comment.setAttribute("aria-invalid",String(!valid));if(valid){rules=DialoguePaste.preferences({...rules,commentPrefix:comment.value});save();}};
  comment.onblur=()=>{if(!DialoguePaste.validCommentPrefix(comment.value)){comment.value=rules.commentPrefix;comment.removeAttribute("aria-invalid");}};sync();
}
