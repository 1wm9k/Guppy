// One registry and one route dispatch for global navigation. File/task
// actions and model loading stay with their existing owners.
const studioRouteIds=["tts","asr"];
const audioRouteIds=["vad","s2s","diar","spk","vc","sep","restore","align"];
const routeGroups=[
  {id:"studio",icon:"audio-lines",label:()=>tr("Студия","Studio"),routes:["tts","asr","design"]},
  {id:"tools",icon:"sliders-horizontal",label:()=>tr("Аудиоинструменты","Audio tools"),short:()=>tr("Инструм.","Tools"),narrow:()=>tr("Инструменты","Audio tools"),routes:audioRouteIds},
  {id:"library",icon:"library",label:()=>tr("Библиотека","Library"),routes:["library","history"]}
];
const navRoutes={
  tts:{page:"speech",task:"tts",icon:"audio-lines",label:()=>tr("Озвучка","Text to speech")},
  asr:{page:"speech",task:"asr",icon:"file-text",label:()=>asrLabel()},
  vad:{page:"speech",task:"tools",operation:"vad",icon:"audio-waveform",label:()=>vadLabel()},
  s2s:{page:"speech",task:"tools",operation:"s2s",icon:"audio-lines",label:()=>isolationLabel()},
  diar:{page:"speech",task:"tools",operation:"diar",icon:"users",label:()=>diarLabel()},
  spk:{page:"speech",task:"tools",operation:"spk",icon:"scan-face",label:()=>similarityLabel()},
  vc:{page:"speech",task:"tools",operation:"vc",icon:"repeat-2",label:()=>conversionLabel()},
  sep:{page:"speech",task:"tools",operation:"sep",icon:"split",label:()=>separationLabel()},
  restore:{page:"speech",task:"tools",operation:"restore",icon:"sparkles",label:()=>restorationLabel()},
  align:{page:"speech",task:"tools",operation:"align",icon:"align-left",label:()=>alignmentLabel()},
  design:{page:"design",icon:"wand-sparkles",label:()=>tr("Создать голос","Create voice")},
  library:{page:"library",icon:"library",label:()=>tr("Голоса","Voices")},
  history:{page:"history",icon:"history",label:()=>tr("История","History")},
  models:{page:"models",icon:"boxes",label:()=>tr("Модели","Models")},
  settings:{page:"settings",icon:"settings",label:()=>tr("Настройки","Settings")},
};
const pages=[...new Set(Object.values(navRoutes).map(route=>route.page))];
const currentRoute=()=>page==="speech"?(studioTask==="tools"?toolOperation:studioTask):page;
const routeTitle=()=>navRoutes[currentRoute()]?.label()||tr("Студия","Studio");
const navMode=()=>innerWidth<=850?"mobile":document.body.classList.contains("compactNav")?"compact":"expanded";
let navExpansion={},navPopupGroup=null,lastVisibleRoute,lastNavMode;
try{
  const saved=JSON.parse(localStorage.getItem("guppyNavGroups")||"{}");
  for(const g of routeGroups)if(typeof saved?.[g.id]==="boolean")navExpansion[g.id]=saved[g.id];
}catch{}
function groupExpanded(group){
  // Session-specific current task is the fallback until the user actually
  // chooses that group's disclosure state. Do not overwrite that choice.
  return navExpansion[group.id]??(group.id==="studio"||group.id==="library"||group.routes.includes(currentRoute()));
}
function routeMarkup(id){
  const route=navRoutes[id];
  // Only the canonical page entry has data-page; tool routes have their
  // own stable identity independent of the shared speech page.
  const legacy=route.page!=="speech"||id==="tts";
  return `<button type="button" class="navRoute" data-route="${id}" ${legacy?`data-page="${route.page}"`:""}>${icon(route.icon)}<span class="navLabel">${route.label()}</span>${id==="library"?'<span id="total"></span>':""}</button>`;
}
function initNavigation(){
  const groups=$("#navGroups");
  groups.innerHTML=routeGroups.map(group=>`<section class="navGroup" data-group="${group.id}">
    <button type="button" class="navGroupToggle" aria-controls="navGroup-${group.id}">${icon(group.icon)}<span class="navGroupLabel"></span><span class="navGroupNarrow"></span><span class="navGroupShort"></span><span class="navArrow">${icon("chevron-right")}</span></button>
    <div class="navGroupList" id="navGroup-${group.id}"><span class="navPopupTitle" aria-hidden="true">${group.label()}</span>${group.routes.map(routeMarkup).join("")}</div></section>`).join("");
  for(const id of ["models","settings"]){
    const button=$(`nav [data-page="${id}"]`);button.dataset.route=id;button.classList.add("navRoute");
    button.innerHTML=icon(navRoutes[id].icon)+'<span class="navLabel"></span>';
  }
  $("nav").addEventListener("click",event=>{
    const route=event.target.closest("[data-route]");
    if(route){navigateRoute(route.dataset.route);return;}
    const toggle=event.target.closest(".navGroupToggle");
    if(toggle)toggleNavGroup(toggle.closest("[data-group]").dataset.group);
  });
  document.addEventListener("pointerdown",event=>{
    if(navPopupGroup&&!event.target.closest(`[data-group="${navPopupGroup}"]`))closeNavPopup(false);
  });
  document.addEventListener("focusin",event=>{
    if(navPopupGroup&&!event.target.closest(`[data-group="${navPopupGroup}"]`))closeNavPopup(false);
    if(navPopupGroup)revealPopupFocus();
    if(navMode()==="expanded"&&event.target.closest("#navGroups"))event.target.scrollIntoView({block:"nearest",inline:"nearest"});
  });
  document.addEventListener("keydown",event=>{
    if(navPopupGroup&&event.key==="Escape"){
      if(document.querySelector("dialog[open]")){closeNavPopup(false);return;}
      event.preventDefault();event.stopPropagation();closeNavPopup(true);
    }
  },true);
  window.addEventListener("resize",()=>{
    if(navPopupGroup)positionNavPopup(true);
    const focused=document.activeElement;
    if(navMode()==="expanded"&&focused?.closest("#navGroups"))focused.scrollIntoView({block:"nearest",inline:"nearest"});
  });
  translateNavRoutes();
}
function translateNavRoutes(){
  $("nav").setAttribute("aria-label",tr("Разделы Guppy","Guppy sections"));
  for(const route of $$("nav [data-route]")){
    const title=navRoutes[route.dataset.route].label();route.querySelector(".navLabel").textContent=title;
    route.title=title;route.setAttribute("aria-label",title);
  }
  for(const group of routeGroups){
    const toggle=$(`[data-group="${group.id}"] .navGroupToggle`),label=group.label();
    toggle.querySelector(".navGroupLabel").textContent=label;
    toggle.querySelector(".navGroupShort").textContent=group.short?.()||label;
    toggle.querySelector(".navGroupNarrow").textContent=group.narrow?.()||label;
    toggle.parentElement.querySelector(".navPopupTitle").textContent=label;
    toggle.title=label;toggle.setAttribute("aria-label",label);
  }
  syncNavigation();icons();
}
function closeNavPopup(restore=false){
  if(!navPopupGroup)return;
  const previous=navPopupGroup;navPopupGroup=null;syncNavigation();
  if(restore)$(`[data-group="${previous}"] .navGroupToggle`)?.focus({preventScroll:true});
}
function revealPopupFocus(){
  const list=navPopupGroup&&$("#navGroup-"+navPopupGroup),focused=document.activeElement;
  if(!list||list.hidden||!list.contains(focused))return;
  // Reveal the focused leaf inside its own scrollport. scrollIntoView()
  // can also move an underlying workspace; direct scrollTop cannot.
  const box=list.getBoundingClientRect(),row=focused.getBoundingClientRect(),top=box.top+list.clientTop+4,bottom=box.top+list.clientTop+list.clientHeight-4;
  if(row.top<top)list.scrollTop-=top-row.top;
  else if(row.bottom>bottom)list.scrollTop+=row.bottom-bottom;
}
function positionNavPopup(reveal=false){
  const group=navPopupGroup&&$(`[data-group="${navPopupGroup}"]`);
  if(!group)return;
  const list=group.querySelector(".navGroupList"),toggle=group.querySelector(".navGroupToggle");
  const mode=navMode(),bounds=toggle.getBoundingClientRect();
  if(mode==="expanded"){closeNavPopup();return;}
  if(mode==="mobile"){list.style.top=Math.ceil($("nav").getBoundingClientRect().bottom+4)+"px";list.style.left="8px";list.style.right="8px";}
  else{
    // Anchor to the actual toggle, clamped within this viewport. Avoid a
    // permanently open overlay on shorter screens.
    const top=Math.max(8,Math.min(bounds.top,innerHeight-Math.min(list.scrollHeight+18,innerHeight-16)-8));
    list.style.top=Math.round(top)+"px";list.style.left=Math.ceil($("nav").getBoundingClientRect().right+4)+"px";list.style.right="auto";
  }
  // Ordinary model/status repaints only reposition; they must never
  // steal manual scrolling. Resize is an explicit reveal request.
  if(reveal)revealPopupFocus();
}
function toggleNavGroup(id){
  const group=routeGroups.find(g=>g.id===id);if(!group)return;
  if(navMode()==="expanded"){
    navExpansion[id]=!groupExpanded(group);
    try{localStorage.setItem("guppyNavGroups",JSON.stringify(navExpansion));}catch{}
    syncNavigation();return;
  }
  if(navPopupGroup===id){closeNavPopup(true);return;}
  navPopupGroup=id;syncNavigation();positionNavPopup();
  const top=$(`[data-group="${id}"] .navGroupList`);
  (top.querySelector('[aria-current="page"]')||top.querySelector("button"))?.focus({preventScroll:true});
  revealPopupFocus();
}
function syncNavigation(){
  if(!$("#navGroups")?.firstElementChild)return;
  const mode=navMode(),compact=mode!=="expanded",active=currentRoute(),resized=mode!==lastNavMode;
  const focusedGroup=resized?document.activeElement?.closest(".navGroupList")?.closest("[data-group]"):null;
  if(!compact)navPopupGroup=null;
  for(const group of routeGroups){
    const parent=$(`[data-group="${group.id}"]`),toggle=parent.querySelector(".navGroupToggle"),list=parent.querySelector(".navGroupList");
    const open=compact?navPopupGroup===group.id:groupExpanded(group),containsCurrent=group.routes.includes(active);
    toggle.classList.toggle("navParentActive",containsCurrent&&(compact||!open));
    const label=group.label(),current=containsCurrent?routeTitle():null;
    toggle.title=containsCurrent?label+" · "+current:label;
    // Keep an explicit accessible name for the compact group and indicate
    // the actual task when it is hidden. Only the leaf is aria-current.
    toggle.setAttribute("aria-label",containsCurrent&&(compact||!open)?label+" · "+current:label);
    toggle.setAttribute("aria-expanded",String(open));
    parent.classList.toggle("navGroupOpen",open);
    list.hidden=!open;list.classList.toggle("navPopup",compact&&open);
    if(!compact||!open){list.style.top="";list.style.left="";list.style.right="";}
  }
  for(const button of $$("nav [data-route]")){
    const selected=button.dataset.route===active;
    button.classList.toggle("selected",selected);
    if(selected&&!button.closest("[hidden]"))button.setAttribute("aria-current","page");else button.removeAttribute("aria-current");
  }
  // Changing compact/mobile mode must not strand keyboard focus on a
  // hidden leaf. Group controls stay mounted and give a stable return.
  if(focusedGroup?.querySelector(".navGroupList").hidden)focusedGroup.querySelector(".navGroupToggle").focus({preventScroll:true});
  lastNavMode=mode;
  const task=$("#mobileNavTask");if(task){task.textContent=routeTitle();task.hidden=page!=="speech";}
  if(navPopupGroup)positionNavPopup();
  // Reveal a newly selected visible child (including restoration from the
  // existing session) without fighting the user's manual scrolling.
  if(!compact&&lastVisibleRoute!==active){const selected=$(`nav [data-route="${active}"]`);if(selected?.offsetParent)selected.scrollIntoView({block:"nearest",inline:"nearest"});}
  lastVisibleRoute=active;
}
function clearStudioNotices(next){
  if(next!=="asr"){asrNotice=undefined;asrSubtitlePending=undefined;}
  if(next!=="tools"){toolNotice=undefined;isolationNotice=undefined;diarNotice=undefined;similarityNotice=undefined;conversionNotice=undefined;separationNotice=undefined;restorationNotice=undefined;alignmentNotice=undefined;}
}
function selectStudioOperation(next){
  if(next===toolOperation)return;
  if(next!=="vad")toolNotice=undefined;if(next!=="s2s")isolationNotice=undefined;
  if(next!=="diar")diarNotice=undefined;if(next!=="spk")similarityNotice=undefined;
  if(next!=="vc")conversionNotice=undefined;if(next!=="sep")separationNotice=undefined;
  if(next!=="restore")restorationNotice=undefined;if(next!=="align")alignmentNotice=undefined;
  toolOperation=next;
}
function navigateRoute(id){
  if(!Object.hasOwn(navRoutes,id))return;
  closeNavPopup(true);
  const route=navRoutes[id];
  if(currentRoute()===id&&(route.task||id==="design"))return;
  // Never assign route/session state before the existing voice draft
  // guard's acknowledgement. A rejected route has no intermediate screen.
  return leaveVoiceDraft(()=>{
    if(route.task){
      clearStudioNotices(route.task);studioTask=route.task;
      if(route.operation)selectStudioOperation(route.operation);
    }
    return show(route.page);
  });
}
