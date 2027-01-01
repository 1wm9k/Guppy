// Fixed official release UI: only check metadata automatically. Preparing a
// verified archive requires an explicit user action and a clean, idle tab.
let appUpdateState=null,appUpdateBusy=false,appUpdateMessage="",appUpdateDialog=null,appUpdatePoll,appUpdateRequest=null,appUpdateIntent=null,appUpdateCancelEpoch=0,appUpdateCancelRunning=false,appUpdateCancelFailed=false;
const updateReleasePage="https://github.com/1wm9k/Guppy/releases";
const updateVersionOK=v=>typeof v==="string"&&/^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})$/.test(v);
function updateError(code){
  const messages={
    network:["Не удалось связаться с официальными релизами GitHub. Проверьте соединение и повторите.","Could not reach official GitHub releases. Check the connection and retry."],
    "rate-limit":["GitHub временно ограничил запросы. Повторите проверку позже.","GitHub temporarily limited requests. Check again later."],
    checksum:["Не удалось подтвердить SHA-256 официального архива. Автообновление недоступно.","Could not confirm the official archive SHA-256. Automatic installation is unavailable."],
    asset:["Официальный архив отсутствует или не соответствует ожидаемому формату.","Official archive is missing or does not match the expected format."],
    manual:["Для этого архива или установки нужен ручной способ обновления. Откройте официальный релиз.","This archive or installation requires a manual update. Open the official release."],
    dirty:["Сначала сохраните черновики и дождитесь подтверждения записи данных.","Save drafts and wait for data to be acknowledged first."],
    busy:["Дождитесь завершения генерации, загрузки модели, обработки аудио или восстановления.","Wait for generation, model loading, audio tasks or recovery to finish."],
    tabs:["Сохраните правки и закройте остальные вкладки и копии Guppy. Если все уже закрыты, перезапустите Guppy и подтвердите закрытые вкладки.","Save changes and close all other Guppy tabs and instances. If all are already closed, restart Guppy and confirm closed tabs."],
    "tabs-live":["Другая вкладка Guppy ещё открыта. Сохраните изменения и закройте её; затем повторите.","Another Guppy tab is still open. Save changes and close it, then retry."],
    "tabs-recovered":["Закрытые вкладки подтверждены. Теперь можно повторить подготовку обновления.","Closed tabs confirmed. You can now retry update preparation."],
    backup:["Не удалось создать или проверить резервную копию данных. Обновление не подготовлено.","Could not create or verify the data backup. Update was not prepared."],
    changed:["Официальный релиз изменился. Проверьте обновления снова.","The official release changed. Check for updates again."],
    save:["Не удалось сохранить состояние обновления.","Could not save update state."],
    cancelled:["Подготовка отменена. Данные не изменены.","Preparation cancelled. Data was not changed."],
    invalid:["Запрос обновления устарел. Повторите проверку.","Update request is stale. Check again."]
  };
  return tr(...(messages[code]||messages.manual));
}
async function updateRequest(action,body){const r=await fetch("/api/update/"+action,body===undefined?{cache:"no-store"}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});let data;try{data=await r.json();}catch{throw Object.assign(Error("network"),{code:"network"});}if(!r.ok)throw Object.assign(Error(data.code||"manual"),{code:data.code||"manual"});return data;}
function acceptUpdateState(s){if(!s||!updateVersionOK(s.current)||s.official!==updateReleasePage||!["idle","preparing","prepared","cancelling"].includes(s.phase))return;
  if(s.release&&(!updateVersionOK(s.release.version)||![updateReleasePage+"/tag/v"+s.release.version,updateReleasePage+"/tag/"+s.release.version].includes(s.release.page)))s={...s,release:null,notify:false};
  appUpdateState=s;paintUpdateBanner();paintUpdateSettings();
  if(s.phase!=="idle")showUpdateProgress(s);else if(appUpdateDialog?.isConnected&&!appUpdateBusy&&!appUpdateRequest&&!appUpdateCancelRunning)closeUpdateProgress();
}
function updateButtonsBusy(value){appUpdateBusy=value;paintUpdateBanner();paintUpdateSettings();}
function openUpdateSettings(){return leaveVoiceDraft(()=>{settingsSection="prefUpdate";show("settings");});}
function paintUpdateBanner(){
  const s=appUpdateState;let banner=$("#updateBanner");
  if(!s?.notify||!s.release){if(banner)banner.hidden=true;return;}
  if(!banner){banner=document.createElement("div");banner.id="updateBanner";banner.setAttribute("aria-label",tr("Обновление Guppy","Guppy update"));$("main > header").insertAdjacentElement("afterend",banner);}
  banner.hidden=false;const markup=JSON.stringify([locale,s.release.version,appUpdateBusy]);if(banner.dataset.mark===markup)return;banner.dataset.mark=markup;
  banner.innerHTML=`<span>${icon("arrow-up-circle")}<strong>${tr("Доступна Guppy ","Guppy ")}${esc(s.release.version)}${tr(""," available")}</strong></span><div class="updateBannerActions"><button type="button" class="outline" id="updateDetails">${tr("Подробнее","Details")}</button><button type="button" id="updateNever" ${appUpdateBusy?"disabled":""}>${tr("Не напоминать","Don't remind")}</button><button type="button" id="updateDismiss" title="${tr("Скрыть это обновление","Dismiss this version")}" aria-label="${tr("Скрыть это обновление","Dismiss this version")}" ${appUpdateBusy?"disabled":""}>${icon("x")}</button></div>`;
  $("#updateDetails").onclick=openUpdateSettings;$("#updateNever").onclick=()=>void updatePreference({never:true});$("#updateDismiss").onclick=()=>void updatePreference({dismissed:s.release.version});icons();
}
function updateStatusText(s){
  if(!s)return tr("Загрузка…","Loading…");
  if(s.phase==="prepared")return tr("Обновление проверено и готово к установке после перезапуска.","Update verified and ready to install on the next launch.");
  if(s.phase!=="idle")return tr("Подготовка обновления…","Preparing update…");
  if(s.release)return tr("Доступна версия ","Version available: ")+s.release.version;
  if(s.error)return updateError(s.error);
  return s.checkedAt?tr("Новых стабильных версий нет.","No newer stable version."):tr("Проверка обновлений ещё не выполнялась.","Updates have not been checked yet.");
}
function paintUpdateSettings(){
  const root=$("#prefUpdate");if(!root)return;
  const s=appUpdateState,focus=root.contains(document.activeElement)?document.activeElement.id:null,r=s?.release,canPrepare=!!r?.verified&&s.portable&&s.phase==="idle";
  const mark=JSON.stringify([locale,s,appUpdateBusy,appUpdateMessage]);if(root.dataset.mark===mark)return;root.dataset.mark=mark;
  root.innerHTML=`<h2>${tr("Обновления","Updates")}</h2><p>${tr("Только официальные стабильные релизы 1wm9k/Guppy. Guppy не загружает и не устанавливает обновления без вашего действия.","Only official stable 1wm9k/Guppy releases. Guppy never downloads or installs updates without your action.")}</p>
    <div class="updateVersion"><small>${tr("Текущая версия","Current version")}</small><strong>${esc(s?.current||"—")}</strong></div>
    <output id="updateStateText" role="status">${esc(updateStatusText(s))}</output>
    ${s?.error&&r?`<small class="updateNote">${esc(updateError(s.error))}</small>`:""}
    ${r&&!r.verified?`<small class="updateNote">${esc(updateError(r.reason||"checksum"))}</small>`:""}
    ${s&&!s.portable?`<small class="updateNote">${tr("Эта установка не поддерживает автоматическую замену файлов. Используйте официальный архив.","This installation cannot safely replace files automatically. Use the official archive.")}</small>`:""}
    <label class="updatePref"><span>${tr("Напоминать о новых версиях","Remind me about new versions")}</span><input id="updateReminder" type="checkbox" ${s&&!s.never?"checked":""} ${!s||appUpdateBusy?"disabled":""}></label>
    <div class="updateSettingsActions"><button id="updateCheck" type="button" class="outline" ${appUpdateBusy||s?.phase!=="idle"?"disabled":""}>${icon("refresh-cw")}${tr("Проверить обновления","Check for updates")}</button>
    ${canPrepare?`<button id="updatePrepare" type="button" class="primary" ${appUpdateBusy?"disabled":""}>${icon("download")}${tr("Подготовить обновление","Prepare update")}</button>`:""}
    <a href="${esc(r?.page||updateReleasePage)}" target="_blank" rel="noopener noreferrer">${tr("Официальные релизы","Official releases")}</a></div>
    ${canPrepare?`<small>${tr("Архив будет проверен, а база данных и WAV сохранены в резервную копию. Закройте Guppy и запустите START.bat или start.sh. Веса, runtime и пользовательские файлы не заменяются.","The archive will be verified and the database and WAVs backed up. Close Guppy and launch START.bat or start.sh. Models, runtime and user files are not replaced.")} ${Number.isSafeInteger(r.size)?esc((r.size/1024/1024).toFixed(2)+" MB"):""}</small>`:""}
    ${canPrepare&&s.staleTabs?`<div class="updateSettingsActions"><button id="updateRecoverTabs" type="button" class="outline" ${appUpdateBusy?"disabled":""}>${tr("Подтвердить закрытые вкладки","Confirm closed tabs")}</button><small class="updateNote">${tr("Записи вкладок сохраняются после перезапуска, чтобы не потерять черновики.","Tab registrations survive restarts to protect unsaved drafts.")}</small></div>`:""}
    <output id="updateActionMessage" class="updateNote" role="status">${esc(appUpdateMessage)}</output>`;
  $("#updateCheck").onclick=()=>void checkAppUpdate(true);$("#updateReminder").onchange=e=>void updatePreference({never:!e.target.checked});
  if($("#updatePrepare"))$("#updatePrepare").onclick=()=>void prepareAppUpdate();
  if($("#updateRecoverTabs"))$("#updateRecoverTabs").onclick=()=>void confirmClosedUpdateTabs();
  icons();if(focus)root.querySelector("#"+focus)?.focus({preventScroll:true});
}
async function refreshUpdateStatus(){
  const epoch=appUpdateCancelEpoch,intent=appUpdateIntent,request=appUpdateRequest,box=appUpdateDialog,owns=()=>epoch===appUpdateCancelEpoch&&intent===appUpdateIntent&&request===appUpdateRequest&&box===appUpdateDialog&&!appUpdateCancelRunning;
  try{const s=await updateRequest("status");if(owns())acceptUpdateState(s);}catch{if(owns()&&!appUpdateState){appUpdateMessage=updateError("network");paintUpdateSettings();}}
}
function updateEditorPhase(phase){if(phase==="idle"&&appUpdateState?.phase==="prepared"&&!appUpdateIntent&&!appUpdateRequest&&!appUpdateBusy)void refreshUpdateStatus();}
async function confirmClosedUpdateTabs(){
  if(appUpdateBusy||appUpdateIntent||dlg.open)return;appUpdateMessage="";updateButtonsBusy(true);
  try{
    await storage.refreshUpdateEditor();const tab=storage.updateTab,proof=await updateRequest("tabs",{tab}),open=await storage.updateKnownOpenTabs(),root=$("#prefUpdate");
    if(!root?.isConnected||root.hidden||dlg.open)return;
    if(proof.live||!Array.isArray(proof.stale)||!proof.stale.length||open?.some(id=>id!==tab&&proof.stale.includes(id)))throw Object.assign(Error("tabs-live"),{code:"tabs-live"});
    // A previous process may have crashed after registering editors. A
    // missing heartbeat is not evidence that they closed. Let the owner
    // recover only after an explicit all-browser/all-window confirmation;
    // a known same-browser live document still prevents recovery.
    modal(tr("Подтвердить закрытые вкладки","Confirm closed tabs"),`<p>${tr("Сохранились записи вкладок из предыдущего запуска Guppy. Сначала сохраните или явно отбросьте черновики и закройте ВСЕ остальные вкладки Guppy, включая другие окна и браузеры. Не подтверждайте, пока где-то открыта вкладка с несохранёнными изменениями.","Guppy remembers tabs from an earlier run. Save or explicitly discard drafts and close ALL other Guppy tabs, including other windows and browsers. Do not confirm while any tab has unsaved changes.")}</p><p class="updateNote">${tr("Подтверждение удаляет только записи закрытых вкладок. Данные не удаляются, обновление не запускается.","Confirmation clears only closed-tab registrations. No user data is removed and no update is started.")}</p><div class="row"><button id="updateRecoveryCancel" class="outline">${tr("Отмена","Cancel")}</button><button id="updateRecoveryConfirm" class="primary">${tr("Сохранил и закрыл остальные","Saved and closed all others")}</button></div>`);
    const owner=currentModalOwner();$("#updateRecoveryCancel").onclick=()=>{if(ownsModal(owner))dlg.close();};$("#updateRecoveryConfirm").onclick=async()=>{
      if(!ownsModal(owner)||appUpdateBusy)return;updateButtonsBusy(true);$("#updateRecoveryConfirm").disabled=true;
      try{const again=await storage.updateKnownOpenTabs();if(again?.some(id=>id!==tab&&proof.stale.includes(id)))throw Object.assign(Error("tabs-live"),{code:"tabs-live"});if(!ownsModal(owner))return;
        const s=await updateRequest("tabs",{tab,stale:proof.stale,confirmed:true});if(ownsModal(owner))dlg.close();acceptUpdateState(s);appUpdateMessage=updateError("tabs-recovered");
      }catch(e){if(ownsModal(owner))dlg.close();appUpdateMessage=updateError(e.code||"tabs");}
      finally{updateButtonsBusy(false);}
    };
  }catch(e){appUpdateMessage=updateError(e.code||"tabs");}
  finally{updateButtonsBusy(false);}
}
function mountUpdateSettings(){paintUpdateSettings();if(!appUpdateState)void refreshUpdateStatus();}
async function checkAppUpdate(manual=false){
  if(appUpdateBusy)return;appUpdateMessage="";updateButtonsBusy(true);
  try{acceptUpdateState(await updateRequest("check",{manual}));}
  catch(e){if(manual)appUpdateMessage=updateError(e.code||"network");}
  finally{updateButtonsBusy(false);}
}
async function updatePreference(body){if(appUpdateBusy)return;appUpdateMessage="";updateButtonsBusy(true);
  try{acceptUpdateState(await updateRequest("preferences",body));}
  catch(e){appUpdateMessage=updateError(e.code);notify(appUpdateMessage);}
  finally{updateButtonsBusy(false);}
}
async function startAppUpdates(){await refreshUpdateStatus();if(appUpdateState?.auto&&!appUpdateState.never){void checkAppUpdate(false);setInterval(()=>{if(appUpdateState?.auto&&!appUpdateState.never&&!document.hidden)void checkAppUpdate(false);},60*60*1000);}}
function updateLocalClean(){
  const alignDirty=!!alignmentEdit?.sourceId&&!!alignmentSnapshot&&(alignmentEdit.text!==(alignmentSnapshot.draft.text||"")||alignmentEdit.language!==(alignmentSnapshot.draft.language||""));
  return storage.updateClean()&&!needsVoiceDraftLeave()&&!voiceModalSaving()&&!dlg.open&&!asrEdits.size&&!asrMic&&!alignDirty&&!backupPending&&!locked()&&!asrBusy&&!toolBusy&&!isolationBusy&&!diarBusy&&!similarityBusy&&!similarityReading&&!conversionBusy&&!conversionReading&&!separationBusy&&!separationReading&&!restorationBusy&&!restorationReading&&!alignmentBusy&&!alignmentReading;
}
function closeUpdateProgress(){clearTimeout(appUpdatePoll);if(appUpdateDialog){appUpdateDialog.close();appUpdateDialog.remove();appUpdateDialog=null;}}
function showUpdateProgress(s,message=""){
  let box=appUpdateDialog;if(!box){box=document.createElement("dialog");box.id="updateProgressDialog";box.setAttribute("aria-labelledby","updateProgressTitle");box.addEventListener("cancel",e=>e.preventDefault());document.body.append(box);appUpdateDialog=box;box.showModal();}
  const wasCancelled=appUpdateIntent?.cancelled||appUpdateCancelRunning||appUpdateCancelFailed,prepared=s?.phase==="prepared"&&!wasCancelled,cancelling=s?.phase==="cancelling"||wasCancelled,mark=JSON.stringify([locale,prepared,cancelling,s?.phase,s?.prepared,message,appUpdateCancelRunning,appUpdateCancelFailed]);if(box.dataset.mark===mark)return;box.dataset.mark=mark;
  box.innerHTML=`<h2 id="updateProgressTitle">${prepared?tr("Обновление готово","Update ready"):tr("Подготовка обновления","Preparing update")}</h2>
  <p role="status">${prepared?tr("Резервная копия создана. Закройте вкладки Guppy и окно, в котором запущен сервер. Затем снова откройте START.bat или start.sh. Обновление будет установлено только после остановки всех копий Guppy.","Backup completed. Close Guppy tabs and the server window, then open START.bat or start.sh again. Installation only happens when all Guppy instances are stopped."):cancelling?tr("Отменяем подготовку. Дождитесь окончания безопасной операции.","Cancelling preparation. Wait for the safe operation to finish."):tr("Проверяем официальный архив и создаём резервную копию данных. Не закрывайте сервер, пока подготовка не завершена.","Verifying the official archive and creating a data backup. Keep the server running until preparation finishes.")}</p>
  ${prepared&&s?.prepared?.dataBackup?`<small class="backupLocation">${esc(s.prepared.dataBackup)}</small>`:""}${message?`<p class="updateNote" role="alert">${esc(message)}</p>`:""}
  <div class="row"><button id="updateCancel" type="button" class="outline" ${cancelling&&!appUpdateCancelFailed?"disabled":""}>${tr("Отменить обновление","Cancel update")}</button><button id="updateLocalStatus" type="button" class="outline" ${appUpdateCancelRunning?"disabled":""}>${tr("Проверить состояние","Check status")}</button></div>`;
  $("#updateCancel").onclick=()=>void cancelAppUpdate();$("#updateLocalStatus").onclick=()=>void pollUpdateProgress();
}
function finishUpdateCancel(){appUpdateIntent=null;appUpdateRequest=null;appUpdateCancelRunning=false;appUpdateCancelFailed=false;closeUpdateProgress();appUpdateMessage=updateError("cancelled");updateButtonsBusy(false);}
async function pollUpdateProgress(){
  clearTimeout(appUpdatePoll);if(appUpdateCancelRunning)return;const box=appUpdateDialog,intent=appUpdateIntent,requestId=appUpdateRequest,epoch=appUpdateCancelEpoch,owns=()=>box===appUpdateDialog&&intent===appUpdateIntent&&requestId===appUpdateRequest&&epoch===appUpdateCancelEpoch;
  try{const s=await updateRequest("status");if(!owns())return;if(s.phase==="idle"&&(intent?.cancelled||appUpdateCancelFailed)){acceptUpdateState(s);finishUpdateCancel();return;}
    acceptUpdateState(s);if(s.phase==="idle"&&!requestId){appUpdateIntent=null;appUpdateRequest=null;closeUpdateProgress();updateButtonsBusy(false);}else if(s.phase==="cancelling"||s.phase==="preparing"||requestId&&!intent?.cancelled)appUpdatePoll=setTimeout(pollUpdateProgress,1500);
    else if(intent?.cancelled&&s.phase==="prepared"){appUpdateCancelFailed=true;showUpdateProgress(s,updateError("network"));}
  }catch{if(owns()&&box){if(intent?.cancelled||appUpdateCancelFailed)appUpdateCancelFailed=true;showUpdateProgress(appUpdateState,updateError("network"));}}
}
async function cancelAppUpdate(){
  if(appUpdateCancelRunning)return;clearTimeout(appUpdatePoll);const box=appUpdateDialog,intent=appUpdateIntent,requestId=appUpdateRequest,epoch=++appUpdateCancelEpoch,owns=()=>box===appUpdateDialog&&intent===appUpdateIntent&&requestId===appUpdateRequest&&epoch===appUpdateCancelEpoch;
  if(intent)intent.cancelled=true;appUpdateCancelRunning=true;appUpdateCancelFailed=false;updateButtonsBusy(true);showUpdateProgress({phase:"cancelling"});
  try{const s=await updateRequest("cancel",requestId?{requestId}:{});if(!owns())return;appUpdateCancelRunning=false;acceptUpdateState(s);if(s.phase==="idle")finishUpdateCancel();else appUpdatePoll=setTimeout(pollUpdateProgress,500);}
  catch(e){if(owns()){appUpdateCancelRunning=false;appUpdateCancelFailed=true;showUpdateProgress({phase:"cancelling"},updateError(e.code||"network"));}}
}
async function prepareAppUpdate(){
  if(appUpdateBusy||appUpdateRequest||appUpdateIntent||!appUpdateState?.release?.verified||!appUpdateState.portable)return;const version=appUpdateState.release.version,root=$("#prefUpdate"),intent={cancelled:false},owns=()=>appUpdateIntent===intent;appUpdateIntent=intent;appUpdateMessage="";updateButtonsBusy(true);
  try{await storage.flush();await storage.refreshUpdateEditor();if(!owns())return;if(!root?.isConnected||root.hidden||appUpdateState.release?.version!==version||!updateLocalClean())throw Object.assign(Error("dirty"),{code:"dirty"});
    // A non-dismissible local dialog prevents fresh edits after the
    // acknowledgement, while the backend freezes mutations and checks the
    // complete persisted backup. Only explicit Cancel or stopped restart.
    const requestId=crypto.randomUUID();appUpdateRequest=requestId;
    showUpdateProgress({phase:"preparing"});
    const s=await updateRequest("prepare",{version,tab:storage.updateTab,clean:true,requestId});if(!owns()||intent.cancelled||appUpdateRequest!==requestId)return;appUpdateRequest=null;acceptUpdateState(s);
    if(s.phase==="idle")closeUpdateProgress();
  }catch(e){if(!owns()||intent.cancelled)return;appUpdateRequest=null;appUpdateMessage=updateError(e.code||"network");
    if(appUpdateDialog){try{const s=await updateRequest("status");if(!owns()||intent.cancelled)return;acceptUpdateState(s);if(s.phase==="idle")closeUpdateProgress();else showUpdateProgress(s,appUpdateMessage);}catch{if(owns()&&!intent.cancelled)showUpdateProgress(appUpdateState,appUpdateMessage);}}
  }finally{if(owns()&&!intent.cancelled){appUpdateIntent=null;updateButtonsBusy(false);}}
}
