// The server cannot bootstrap a fresh editable document while the verified
// backup is staged. This small standalone view still permits explicit Cancel.
const pendingRu=navigator.language.startsWith("ru"),pt=(a,b)=>pendingRu?a:b,pq=id=>document.getElementById(id);
pq("pendingTitle").textContent=pt("Обновление Guppy","Guppy update");pq("pendingCancel").textContent=pt("Отменить обновление","Cancel update");pq("pendingCheck").textContent=pt("Проверить состояние","Check status");
let pendingTimer;
async function pendingStatus(cancel=false){clearTimeout(pendingTimer);pq("pendingCancel").disabled=true;
  try{const r=await fetch("/api/update/"+(cancel?"cancel":"status"),cancel?{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"}:{cache:"no-store"});if(!r.ok)throw Error();const s=await r.json();if(s.phase==="idle"){location.reload();return;}
    pq("pendingMessage").textContent=s.phase==="prepared"?pt("Обновление проверено, данные сохранены. Закройте все вкладки и окно сервера Guppy. Затем откройте START.bat или start.sh.","Update verified and data backed up. Close all Guppy tabs and the server window, then open START.bat or start.sh."):pt("Подготовка обновления ещё выполняется. Дождитесь завершения или отмените.","Update preparation is in progress. Wait for completion or cancel.");
    pq("pendingBackup").textContent=s.prepared?.dataBackup||"";pq("pendingCancel").disabled=s.phase==="cancelling";if(s.phase!=="prepared")pendingTimer=setTimeout(pendingStatus,1500);
  }catch{pq("pendingMessage").textContent=pt("Состояние недоступно. Проверьте сервер и повторите.","Update status unavailable. Check the server and retry.");pq("pendingCancel").disabled=false;}}
pq("pendingCancel").onclick=()=>void pendingStatus(true);pq("pendingCheck").onclick=()=>void pendingStatus();void pendingStatus();
