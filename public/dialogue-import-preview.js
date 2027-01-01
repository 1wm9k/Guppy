// The same review form is used for a local text file and a structured paste.
// The controller owns source/target snapshots, parsing, and guarded writes.
function importPreviewSeparatorName(key){
  return ({
    none:tr("Не разделять","No split"),paragraphs:tr("Пустая строка","Blank line"),triple:tr("Строка ---","Line ---"),
    newline:tr("Каждый перенос строки","Every newline"),pipe:tr("Символ |","Pipe |"),hyphen:tr("Строка -","Line -"),
    custom:tr("Свой разделитель","Custom separator"),configured:tr("Разделители из настроек","Configured separators")
  })[key]||key;
}
function importPreviewError(code){
  switch(code){
    case "unresolved":return tr("Выберите голос или оставьте метку текстом для каждого имени.","Choose a voice or keep the marker as text for each name.");
    case "empty-markers":return tr("Укажите, как обработать метки без текста.","Choose how to handle markers without text.");
    case "no-lines":return tr("Нет реплик для вставки.","No lines to insert.");
    case "separator":return tr("Укажите непустой буквальный разделитель (до 32 символов).","Enter a nonempty literal separator (up to 32 characters).");
    case "comment-prefix":return tr("Укажите непустую метку комментария, отличную от разделителя.","Enter a nonempty comment marker different from the separator.");
    default:return pasteError(code);
  }
}
function dialoguePastePreview(s,notice=""){
  const choices=new Map();let emptyAction,checking=false,invalid=false,parsed;
  modal(tr("Импорт диалога","Import dialogue"),'<div id="dialoguePastePreview"></div>');
  const box=$("#dialoguePastePreview"),options=s.importOptions;
  const source=pasteElement("div",undefined,"importSource"),sourceLabel=pasteElement("strong",s.source.kind==="file"?tr("Файл","File"):tr("Буфер обмена","Clipboard"));
  source.append(sourceLabel);
  if(s.source.kind==="file")source.append(pasteElement("span",s.source.name||""));
  const placement=pasteElement("p",s.start!==s.end
    ?tr("На место выделения в реплике "+(s.index+1)+". Текст до и после него и прежние дубли сохранятся.","At the selection in line "+(s.index+1)+". Text before and after it and previous takes are retained.")
    :tr("В позиции курсора в реплике "+(s.index+1)+". Существующий текст и прежние дубли сохранятся.","At the cursor in line "+(s.index+1)+". Existing text and previous takes are retained."),"importHint");
  const format=pasteElement("section",undefined,"importFormat");
  format.setAttribute("aria-label",tr("Разделение и комментарии","Splitting and comments"));
  const sepField=pasteElement("label",undefined,"importField"),sep=document.createElement("select"),sepTitle=pasteElement("span",tr("Разделитель реплик","Line separator"));
  sep.id="pasteSeparator";sepField.append(sepTitle,sep);
  if(s.detection?.reason==="ambiguous"){
    const placeholder=new Option(tr("Выберите разделитель","Choose a separator"),"");placeholder.disabled=true;sep.append(placeholder);
  }
  for(const key of ["none","hyphen","triple","paragraphs","newline","pipe","custom","configured"])sep.append(new Option(importPreviewSeparatorName(key),key));
  sep.value=s.detection?.reason==="ambiguous"&&!s.importSeparatorChosen?"":options.separator;
  const customField=pasteElement("label",undefined,"importField"),custom=document.createElement("input");
  custom.id="pasteCustomSeparator";custom.type="text";custom.maxLength=DialoguePaste.maxCustom;custom.value=options.custom||"";custom.placeholder="***";
  customField.append(pasteElement("span",tr("Буквальный разделитель","Literal separator")),custom);
  const detected=pasteElement("p",undefined,"importHint");
  let separatorChosen=!!s.importSeparatorChosen;
  const detectionHint=()=>{
    if(separatorChosen)detected.textContent=options.separator==="none"?tr("Текст не будет разделён на отдельные реплики.","Text will not be split into separate lines."):"";
    else if(s.detection?.reason==="confident")detected.textContent=tr("Найден разделитель: ","Detected separator: ")+importPreviewSeparatorName(s.detection.separator);
    else if(s.detection?.reason==="ambiguous")detected.textContent=tr("Возможны разные разделители. Выберите нужный; пока без разделения.","Several separators are possible. Choose one; no split is selected.");
    else detected.textContent=tr("Разделитель не найден. Можно выбрать вручную.","No separator detected. You can choose one manually.");
    detected.hidden=!detected.textContent;
  };
  const commentSettings=pasteElement("div",undefined,"importCommentSettings"),commentCheck=pasteElement("label",undefined,"importCheck"),comments=document.createElement("input");
  comments.id="pasteCommentsEnabled";comments.type="checkbox";comments.checked=!!options.commentsEnabled;
  const commentLabel=pasteElement("span",tr("Пропустить строки-комментарии","Skip comment lines"));
  commentCheck.append(comments,commentLabel);
  const commentField=pasteElement("label",undefined,"importField"),prefix=document.createElement("input");
  prefix.type="text";prefix.id="pasteCommentPrefix";prefix.maxLength=DialoguePaste.maxCustom;prefix.value=options.commentPrefix??"//";prefix.placeholder="//";
  commentField.append(pasteElement("span",tr("Метка комментария","Comment prefix")),prefix);commentSettings.append(commentCheck,commentField);
  const commentsHint=pasteElement("p",tr("Строки, начинающиеся с метки, не попадут в редактор. Текст внутри реплики не меняется.","Lines beginning with the marker will not be inserted. Text inside a line is unchanged."),"importHint");
  commentsHint.id="pasteCommentHint";prefix.setAttribute("aria-describedby",commentsHint.id);
  format.append(sepField,customField,detected,commentSettings,commentsHint);
  const groups=pasteElement("section",undefined,"importVoiceGroups"),groupTitle=pasteElement("h3",tr("Голоса","Voices")),groupList=pasteElement("div",undefined,"importGroupList");
  const retry=pasteElement("button",tr("Проверить голоса","Check voices"),"outline");retry.id="pasteRetryVoices";retry.type="button";retry.hidden=!s.voiceUnavailable;
  groups.append(groupTitle,pasteElement("p",tr("Один выбор для всех одинаковых меток.","One choice for every occurrence of the same marker."),"importHint"),retry,groupList);
  const emptyBox=pasteElement("section",undefined,"importEmpty"),emptyLabel=pasteElement("label",undefined,"importField"),emptySelect=document.createElement("select");
  emptySelect.id="pasteEmptyAction";emptyLabel.append(pasteElement("span",undefined),emptySelect);
  emptySelect.append(new Option(tr("Выберите действие","Choose an action"),""),new Option(tr("Пропустить пустые реплики","Skip empty lines"),"skip"),new Option(tr("Оставить метку текстом","Keep marker as text"),"keep"));
  emptyBox.append(emptyLabel,pasteElement("p",tr("После таких меток нет текста. Выберите явно, что вставить.","These markers have no following text. Explicitly choose what to insert."),"importHint"));
  const result=pasteElement("section",undefined,"importResult"),resultTitle=pasteElement("h3",tr("Предпросмотр","Preview")),list=pasteElement("div",undefined,"pasteParts");
  result.append(resultTitle,list);
  const ignored=document.createElement("details"),ignoredSummary=pasteElement("summary",""),ignoredList=pasteElement("div",undefined,"importRaw");
  ignored.className="importDetails";ignored.id="pasteIgnored";ignored.append(ignoredSummary,ignoredList);
  const showIgnored=()=>{
    if(!ignored.open){ignoredList.textContent="";return;}
    const entries=parsed?.comments||[],shown=entries.slice(0,100).map(c=>c.line+" · "+c.text);
    if(entries.length>100)shown.push(tr("Ещё строк: ","More lines: ")+(entries.length-100)+tr(". Все строки доступны в исходном тексте.",". See all lines in Original text."));
    ignoredList.textContent=shown.join("\n");
  };
  ignored.addEventListener("toggle",showIgnored);
  const rawDetails=document.createElement("details"),rawSummary=pasteElement("summary",tr("Исходный текст","Original text")),raw=pasteElement("pre",undefined,"importRaw");
  rawDetails.className="importDetails";rawDetails.id="pasteRaw";rawDetails.hidden=s.raw.length>DialoguePaste.maxClipboard;rawDetails.append(rawSummary,raw);
  rawDetails.addEventListener("toggle",()=>{if(rawDetails.open)raw.textContent=s.raw;else raw.textContent="";});
  const message=pasteElement("p",undefined,"pasteNotice");message.id="pasteNotice";message.setAttribute("role","status");message.setAttribute("aria-live","polite");
  const actions=pasteElement("div",undefined,"pasteActions"),apply=pasteElement("button",tr("Вставить реплики","Insert lines"),"primary"),plain=pasteElement("button",tr("Обычным текстом","Plain text"),"outline"),cancel=pasteElement("button",tr("Отмена","Cancel"),"outline");
  for(const [button,id] of [[apply,"pasteApply"],[plain,"pastePlain"],[cancel,"pasteCancel"]]){button.id=id;button.type="button";}
  plain.title=tr("Вставить весь исходный текст без обработки","Insert all original text without processing");
  actions.append(message,cancel,plain,apply);
  const columns=pasteElement("div",undefined,"importColumns"),setup=pasteElement("div",undefined,"importSetup"),review=pasteElement("div",undefined,"importReview");
  setup.append(format,groups);review.append(result,emptyBox,ignored,rawDetails);columns.append(setup,review);
  const body=pasteElement("div",undefined,"importBody");body.append(source,placement,columns);box.append(body,actions);

  const compatible=s.inventory.choices.filter(v=>v.compatible),byId=new Map(compatible.map(v=>[v.id,v])),nameCounts=new Map(),groupState=new Map();
  for(const v of s.inventory.choices)nameCounts.set(v.name,(nameCounts.get(v.name)||0)+1);
  function voiceName(v){
    return v.name+(nameCounts.get(v.name)>1?" · "+(v.builtin?tr("Встроенный","Built-in"):tr("Запись","Recording"))+" · "+v.id.slice(-6):"");
  }
  function selectedId(g){
    if(choices.has(g.name))return choices.get(g.name);
    return g.status==="resolved"&&byId.has(g.voiceId)?g.voiceId:undefined;
  }
  const valueFor=id=>id===undefined?"":id===null?"literal":"voice:"+id;
  function mappingRow(g){
    const row=pasteElement("div",undefined,"importGroup"),head=pasteElement("div",undefined,"importGroupHead"),label=pasteElement("strong","{"+g.name+"}"),
      count=pasteElement("small",tr("Реплик: ","Lines: ")+g.count),status=pasteElement("small",undefined,"pasteWarning"),select=document.createElement("select");
    head.append(label,count);row.append(head,status,select);
    select.setAttribute("aria-label",tr("Голос для ","Voice for ")+"{"+g.name+"}");
    select.append(new Option(tr("Выберите голос","Choose a voice"),""),new Option(tr("Оставить метку текстом","Keep marker as text"),"literal"));
    const id=selectedId(g);
    if(typeof id==="string"&&byId.has(id))select.append(new Option(voiceName(byId.get(id)),valueFor(id)));
    select.value=valueFor(id);
    let expanded=false;
    const expand=()=>{
      if(expanded)return;expanded=true;const original=select.value,fragment=document.createDocumentFragment(),known=new Set([...select.options].map(o=>o.value));
      for(const v of compatible){const value=valueFor(v.id);if(!known.has(value))fragment.append(new Option(voiceName(v),value));}
      select.append(fragment);select.value=original;
    };
    select.addEventListener("focus",expand,{once:true});select.addEventListener("pointerdown",expand,{once:true});select.addEventListener("keydown",expand,{once:true});
    select.onchange=()=>{
      if(select.value==="literal")choices.set(g.name,null);
      else if(select.value.startsWith("voice:")&&byId.has(select.value.slice(6)))choices.set(g.name,select.value.slice(6));
      else {choices.delete(g.name);select.value=valueFor(selectedId(g));}
      update();
    };
    groupState.set(g.name,{g,status,select});return row;
  }
  function renderGroups(){
    groupState.clear();groupList.replaceChildren();
    const names=new Set(parsed.groups.map(g=>g.name));
    if(!parsed.error)for(const [name,id] of choices)if(!names.has(name)||id!==null&&!byId.has(id))choices.delete(name);
    groups.hidden=!parsed.groups.length&&!s.voiceUnavailable;
    retry.hidden=!s.voiceUnavailable;
    for(const g of parsed.groups)groupList.append(mappingRow(g));
    emptyBox.hidden=!parsed.emptyCount;
    if(!parsed.emptyCount){emptyAction=undefined;emptySelect.value="";}
    emptyLabel.firstElementChild.textContent=tr("Метки без текста: ","Markers without text: ")+parsed.emptyCount;
    ignored.hidden=!parsed.comments.length;
    ignoredSummary.textContent=tr("Комментарии (не вставляются): ","Comments (not inserted): ")+parsed.comments.length;
    showIgnored();
  }
  function renderParts(){
    const frag=document.createDocumentFragment();let number=0;
    for(const p of parsed.parts){
      const row=pasteElement("article",undefined,"pastePart"),head=pasteElement("div",undefined,"pastePartHead");
      const g=groupState.get(p.name)?.g,id=g?selectedId(g):undefined,empty=p.status==="empty";
      row.classList.toggle("importSkipped",empty&&emptyAction==="skip");
      if(empty&&emptyAction!=="keep"){
        head.append(pasteElement("small",emptyAction==="skip"?tr("Будет пропущена","Will be skipped"):tr("Метка без текста","Marker without text"),"pasteWarning"));
      }else {
        head.append(pasteElement("strong",tr("Реплика ","Line ")+(++number)));
        if(typeof id==="string"&&byId.has(id)&&!empty)head.append(pasteElement("small",voiceName(byId.get(id)),"pasteResolved"));
        else if(p.name!==undefined)head.append(pasteElement("small",empty||id===null?tr("Метка останется текстом","Marker stays in text"):tr("Голос не выбран","Voice not selected"),id===null||empty?"":"pasteWarning"));
      }
      const text=pasteElement("div",typeof id==="string"&&byId.has(id)&&!empty?p.text:p.raw,"pastePartText");
      row.append(head,text);frag.append(row);
    }
    if(!parsed.parts.length)frag.append(pasteElement("p",tr("Нет реплик для предпросмотра.","No lines to preview."),"importHint"));
    list.replaceChildren(frag);
  }
  function syncControls(){
    customField.hidden=options.separator!=="custom";
    commentField.hidden=!options.commentsEnabled;commentsHint.hidden=!options.commentsEnabled;
    for(const el of [sep,custom,comments,prefix,emptySelect,retry,...[...groupState.values()].map(g=>g.select)])el.disabled=checking||invalid;
    apply.setAttribute("aria-busy",String(checking));
    // Keep literal fallback and cancellation available during the cancellable
    // voice checks. Controller exclusively locks the actual guarded write.
    plain.disabled=invalid||DialoguePaste.plainText(s.text,s.start,s.end,s.raw)===null;
  }
  function update(){
    for(const {g,status,select} of groupState.values()){
      const id=selectedId(g);select.value=valueFor(id);
      status.textContent=id===undefined?pasteMarkerStatus(g):id===null?tr("Метка останется текстом","Marker stays in text"):!choices.has(g.name)?tr("Точное имя найдено","Exact name found"):tr("Голос назначен","Voice assigned");
      status.classList.toggle("pasteWarning",id===undefined);status.classList.toggle("importHint",id!==undefined);
    }
    const plan=pastePlan(s,parsed,choices,emptyAction),chooseSeparator=s.detection?.reason==="ambiguous"&&!separatorChosen;
    apply.disabled=checking||invalid||chooseSeparator||!!plan.error;
    if(!checking){
      const incoming=parsed.parts.filter(p=>p.status!=="empty"||emptyAction==="keep").length;
      const incomplete=[...groupState.values()].some(({g})=>selectedId(g)===undefined),emptyPending=parsed.emptyCount&&!emptyAction;
      const summary=chooseSeparator?tr("Выберите разделитель или явно выберите «Не разделять».","Choose a separator or explicitly choose No split."):
        !parsed.error&&incomplete&&emptyPending?tr("Назначьте голоса и выберите действие для пустых меток.","Assign voices and choose an action for empty markers."):
        plan.error?importPreviewError(plan.error):tr("К вставке: ","To insert: ")+incoming+tr(" · Всего в редакторе: "," · Total in editor: ")+(s.count-1+plan.rows.length)+".";
      const changedVoice=!plan.error&&s.explicit&&plan.rows.some(r=>r.kind==="existing"&&r.voiceId&&r.voiceId!==s.explicit);
      message.textContent=[notice,invalid?pasteError("invalid"):summary,changedVoice?tr("Назначенный голос этой реплики изменится. Прежние дубли сохранятся.","This line's assigned voice will change. Previous takes are retained."):""].filter(Boolean).join(" ");
    }
    renderParts();syncControls();
    return plan;
  }
  function refresh(){
    if(checking||invalid)return;
    options.separator=sep.value||"none";options.custom=custom.value;options.commentsEnabled=comments.checked;options.commentPrefix=prefix.value;
    parsed=importParse(s);renderGroups();detectionHint();update();
  }
  sep.onchange=()=>{separatorChosen=true;s.importSeparatorChosen=true;refresh();};
  custom.oninput=refresh;comments.onchange=refresh;prefix.oninput=refresh;
  emptySelect.onchange=()=>{emptyAction=emptySelect.value||undefined;update();};
  const guard=()=>dlg.open&&box.isConnected&&$("#dialoguePastePreview")===box;
  retry.onclick=async()=>{
    if(checking||invalid||!guard())return;
    if(!pasteCurrent(s)){invalid=true;update();return;}
    checking=true;apply.disabled=true;syncControls();message.textContent=tr("Проверяем имена голосов…","Checking voice names…");
    try{await retryDialogueImportVoices(s,guard,msg=>{notice=msg;message.textContent=msg;});}
    finally{if(guard()){checking=false;if(!pasteCurrent(s))invalid=true;update();}}
  };
  cancel.onclick=()=>cancelDialogueImport(s);
  plain.onclick=()=>{if(!plainDialogueImport(s)){invalid=true;update();}};
  apply.onclick=()=>{
    if(checking||invalid||!guard()||s.detection?.reason==="ambiguous"&&!separatorChosen)return;
    if(!pasteCurrent(s)){invalid=true;update();return;}
    const plan=update();if(plan.error)return;
    void confirmDialogueImport(s,plan,{
      guard,onChecking(){checking=true;message.textContent=tr("Проверяем импорт…","Checking import…");update();},
      onNotice(msg){if(guard())message.textContent=msg;},
      onIdle(msg){if(guard()){checking=false;notice=msg||"";if(!pasteCurrent(s))invalid=true;update();}}
    });
  };
  refresh();sep.focus({preventScroll:true});
}
