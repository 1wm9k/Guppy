// A single visible settings session; ordinary status polling is independent.
// A settings repaint can keep an already checked snapshot, but never probes
// again unless the user re-enters this tab or explicitly refreshes.
let diagnosticsView=null;
function stopDiagnostics(){diagnosticsView?.controller?.abort();diagnosticsView=null;}
function diagnosticLabel(value){
  const labels={ready:["Готово","Ready"],required:["Требуется установка","Setup required"],checking:["Проверка","Checking"],busy:["Занято","Busy"],
    owned:["Локальный, управляется Guppy","Local, managed by Guppy"],stopped:["Не запущен","Stopped"],external:["Внешнее подключение (без проверки)","External connection (not probed)"],
    ok:["Есть связь","Reachable"],"not-running":["Не запущен","Not running"],unavailable:["Нет связи","Unavailable"],transitioning:["Состояние меняется","Transitioning"],malformed:["Некорректный ответ","Invalid response"],mismatch:["Отвечает · модель не совпадает","Reachable · model mismatch"],
    registered:["Да","Yes"],unregistered:["Нет","No"],yes:["Да","Yes"],no:["Нет","No"],unknown:["Неизвестно","Unknown"],
    verified:["Проверена (SHA-256)","Verified (SHA-256)"],unchecked:["Не проверена","Unchecked"],invalid:["Нарушена","Invalid"],
    select:["Нет модели","No model"],idle:["Ожидание","Idle"],paused:["Приостановлено","Paused"],download:["Загрузка файлов","Downloading"],loading:["Загрузка модели","Loading"],error:["Ошибка","Error"],
    offline:["Офлайн","Offline"],streaming:["Потоковый","Streaming"],tts:["Озвучка","Synthesis"],asr:["Расшифровка","Transcription"],vad:["Речевая активность","Speech detection"],s2s:["Очистка голоса","Voice isolation"],diar:["Разделение говорящих","Diarization"],spk:["Сравнение голосов","Voice similarity"],align:["Сопоставление текста","Align text"],
    "not-loaded":["Модель не загружена","Model not loaded"],"not-ready":["Модель не готова","Model not ready"],dependency:["Зависимость не подтверждена","Dependency not confirmed"],integrity:["Целостность не подтверждена","Integrity not confirmed"]};
  const label=Object.hasOwn(labels,value)?labels[value]:labels.unknown;return tr(label[0],label[1]);
}
// Two models can legitimately share native s2s. Label this verified
// family's workspace accurately without changing the native task in JSON.
function diagnosticTaskLabel(selected){
  if(selected?.task==="s2s"&&selected.family==="overtone"&&selected.variant==="Small")return tr("Восстановление аудио","Audio restoration");
  return diagnosticLabel(selected?.task);
}
function diagnosticNode(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
function diagnosticRow(rows,label,value,mono=false){
  rows.append(diagnosticNode("dt",label),diagnosticNode("dd",value??diagnosticLabel("unknown"),mono?"diagnosticMono":""));
}
function diagnosticCard(container,title){const card=diagnosticNode("article",undefined,"diagnosticCard"),rows=diagnosticNode("dl",undefined,"diagnosticRows");card.append(diagnosticNode("h3",title),rows);container.append(card);return rows;}
function diagnosticsCurrent(view){return diagnosticsView===view&&view.el.isConnected&&!view.el.hidden;}
async function diagnosticCopy(view,value){
  try{await navigator.clipboard.writeText(value);if(diagnosticsCurrent(view))view.notice.textContent=tr("Скопировано","Copied");}
  catch{if(diagnosticsCurrent(view))view.notice.textContent=tr("Буфер обмена недоступен. Команду можно выделить вручную.","Clipboard unavailable. You can select a command manually.");}
}
function diagnosticRender(view,snapshot){
  view.snapshot=snapshot;view.content.replaceChildren();view.copy.disabled=!snapshot;
  if(!snapshot)return;
  const {guppy:g,engine:e,selected:s}=snapshot;
  view.checked.textContent=tr("Проверено: ","Checked: ")+new Date(snapshot.checkedAt).toLocaleTimeString(locale)+" · "+tr("снимок состояния","snapshot");
  const app=diagnosticCard(view.content,"Guppy");
  diagnosticRow(app,tr("Локальный адрес","Local address"),g.base,true);
  diagnosticRow(app,tr("Компоненты","Setup"),g.setupOverride?tr("Указаны вручную","Provided runtime"):diagnosticLabel(g.setup));
  diagnosticRow(app,tr("Задания / в очереди","Tasks / queued"),`${g.tasks} / ${g.queued}`);
  diagnosticRow(app,tr("Выполнение","Activity"),g.backingUp?tr("Резервная копия","Backing up"):g.busy?diagnosticLabel("busy"):tr("Нет активной операции","No active operation"));
  diagnosticRow(app,tr("Восстановление","Recovery"),g.recoveryPending?tr("Требуется","Pending"):tr("Не требуется","Not needed"));
  const engine=diagnosticCard(view.content,"audio.cpp");
  diagnosticRow(engine,tr("Режим","Mode"),diagnosticLabel(e.kind));
  if(e.base)diagnosticRow(engine,e.kind==="stopped"?tr("Настроенный адрес","Configured address"):tr("Локальный адрес","Local address"),e.base,true);
  diagnosticRow(engine,tr("Связь","Connection"),diagnosticLabel(e.probe));
  if(e.version||e.git)diagnosticRow(engine,tr("Версия","Version"),[e.version,e.git].filter(Boolean).join(" · "),true);
  if(e.backend)diagnosticRow(engine,tr("Бэкенд","Backend"),e.backend);
  if(e.registeredCount!==undefined)diagnosticRow(engine,tr("Моделей зарегистрировано","Registered models"),String(e.registeredCount));
  if(s){
    diagnosticRow(engine,tr("Выбранная модель","Selected model"),[s.name,s.variant].filter(Boolean).join(" · "));
    if(s.nativeId)diagnosticRow(engine,tr("ID модели API","API model ID"),s.nativeId,true);
    diagnosticRow(engine,tr("Задача","Task"),diagnosticTaskLabel(s));
    diagnosticRow(engine,tr("Состояние Guppy","Guppy model state"),diagnosticLabel(s.phase));
    diagnosticRow(engine,tr("Зарегистрирована","Registered"),diagnosticLabel(s.nativeRegistration));
    diagnosticRow(engine,tr("Загружена","Loaded"),diagnosticLabel(s.nativeLoaded));
    if(s.sessionMode)diagnosticRow(engine,tr("Режим сессии","Session mode"),diagnosticLabel(s.sessionMode));
    diagnosticRow(engine,tr("Целостность модели","Model integrity"),s.integrity==="unknown"?tr("Нет закреплённого SHA-256","No pinned SHA-256"):diagnosticLabel(s.integrity));
    diagnosticRow(engine,tr("Модель готова","Model ready"),s.ready?diagnosticLabel("yes"):diagnosticLabel("no")+(s.reason?" · "+diagnosticLabel(s.reason):""));
  }else if(e.kind!=="external")diagnosticRow(engine,tr("Выбранная модель","Selected model"),e.probe==="transitioning"?diagnosticLabel("unknown"):diagnosticLabel("select"));
  const details=diagnosticNode("details",undefined,"diagnosticCommands");details.append(diagnosticNode("summary",tr("Команды для локальной проверки","Local check commands")));
  const labels={guppy:tr("Снимок Guppy","Guppy snapshot"),health:tr("Состояние audio.cpp","audio.cpp health"),contract:tr("Контракт API","API contract")};
  for(const entry of snapshot.commands){
    const group=diagnosticNode("div",undefined,"diagnosticCommand"),code=diagnosticNode("code",entry.command,"diagnosticMono"),button=diagnosticNode("button",tr("Копировать","Copy"),"outline");
    button.setAttribute("aria-label",tr("Копировать: ","Copy: ")+labels[entry.kind]);button.onclick=()=>diagnosticCopy(view,entry.command);group.append(diagnosticNode("small",labels[entry.kind]),code,button);details.append(group);
  }
  view.content.append(details,diagnosticNode("small",tr("Только локальная проверка. Команды не загружают модели и не запускают генерацию. Не открывайте эти порты наружу.","Local checks only. These commands do not load models or run generation. Keep the ports on loopback.")));
}
async function refreshDiagnostics(view){
  if(!diagnosticsCurrent(view)||view.controller)return;
  const controller=new AbortController();view.controller=controller;
  diagnosticRender(view,null);view.checked.textContent=tr("Проверяем…","Checking…");view.notice.textContent="";view.refresh.disabled=true;
  try{
    const r=await fetch("/api/diagnostics",{cache:"no-store",signal:controller.signal});if(!r.ok)throw Error("Unavailable");
    const snapshot=await r.json();if(!diagnosticsCurrent(view)||view.controller!==controller)return;
    if(snapshot.schema!==1||!snapshot.guppy||!snapshot.engine||!Array.isArray(snapshot.commands)||!Number.isFinite(snapshot.checkedAt))throw Error("Invalid snapshot");
    diagnosticRender(view,snapshot);
  }catch{if(diagnosticsCurrent(view)&&view.controller===controller){diagnosticRender(view,null);view.checked.textContent=tr("Не удалось проверить состояние. Повторите попытку.","Could not check status. Try again.");}}
  finally{if(view.controller===controller){view.controller=null;if(diagnosticsCurrent(view))view.refresh.disabled=false;}}
}
function mountDiagnostics(el){
  if(diagnosticsView?.el===el)return;
  const previous=diagnosticsView;previous?.controller?.abort();
  const view={el,controller:null,snapshot:null};diagnosticsView=view;
  const head=diagnosticNode("div",undefined,"diagnosticHead"),title=diagnosticNode("h2",tr("API и диагностика","API & diagnostics"));
  view.refresh=diagnosticNode("button",tr("Обновить","Refresh"),"outline");view.refresh.id="diagnosticRefresh";view.refresh.onclick=()=>refreshDiagnostics(view);
  view.checked=diagnosticNode("p",tr("Нажмите «Обновить» для проверки.","Select Refresh to check."),"diagnosticChecked");view.checked.id="diagnosticChecked";view.checked.setAttribute("role","status");
  view.content=diagnosticNode("div",undefined,"diagnosticContent");view.content.id="diagnosticContent";
  view.copy=diagnosticNode("button",tr("Копировать диагностику","Copy diagnostics"),"outline");view.copy.id="diagnosticCopy";view.copy.disabled=true;
  view.copy.onclick=()=>{if(view.snapshot)diagnosticCopy(view,JSON.stringify(view.snapshot,null,2));};
  view.notice=diagnosticNode("small",undefined,"diagnosticNotice");view.notice.setAttribute("role","status");
  const actions=diagnosticNode("div",undefined,"diagnosticActions");actions.append(view.refresh,view.copy);head.append(title,actions);
  el.replaceChildren(head,view.checked,view.notice,view.content);
  if(previous?.snapshot)diagnosticRender(view,previous.snapshot);
  else if(!previous)void refreshDiagnostics(view);
}
