// The only remote origin of application updates is the owner's public
// GitHub release. Model catalogs, private repos, user URLs and authentication
// are intentionally unrelated. Fetch injection is for deterministic tests.
import fs from "node:fs";
import path from "node:path";
import {stableVersion,isNewer,maxArchive,sha256,installedRelease,releaseArchive,planUpdate,acquireUpdateLock,requireNoOtherServers,dataBackupReceiptAsync,stageUpdate,pendingUpdate,cancelPreparedUpdate,updateEditors} from "./update-core.mjs";
export const releasesPage="https://github.com/1wm9k/Guppy/releases";
export const releaseAPI="https://api.github.com/repos/1wm9k/Guppy/releases/latest";
const assetName="Guppy-x64.zip",day=24*60*60*1000,manualDelay=30*1000,metaLimit=512*1024;
const token=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const digest=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const fault=(code,message,status=409)=>Object.assign(Error(message),{code,status});
function shape(body,fields){if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!fields.includes(k)))throw fault("invalid","Invalid update request",400);}
// Official release v1.4.3 used this exact heading. Never interpret a random
// 64-character hash elsewhere in release notes, or a hash for another asset.
function noteDigest(body){if(typeof body!=="string")return null;const matches=[...body.matchAll(/(?:^|\n)[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?SHA-256 for Guppy-x64\.zip(?:\*\*)?[ \t]*:?[ \t]*\r?\n(?:[ \t]*\r?\n)?[ \t]*`?([a-f0-9]{64})`?[ \t]*(?=\r?\n|$)/gi)];return matches.length===1?matches[0][1].toLowerCase():null;}
export function officialRelease(raw,current){
  if(!raw||raw.draft!==false||raw.prerelease!==false||!stableVersion(raw.tag_name))return null;
  const tag=raw.tag_name,version=tag.replace(/^v/,""),html=releasesPage+"/tag/"+tag;if(raw.html_url!==html||!isNewer(version,current))return null;
  const base={version,tag,page:html,verified:false,reason:"asset"};
  const assets=Array.isArray(raw.assets)?raw.assets.filter(a=>a?.name===assetName):[];if(assets.length!==1)return base;
  const a=assets[0],url=releasesPage+"/download/"+tag+"/"+assetName;
  if(a.state!=="uploaded"||a.browser_download_url!==url||!Number.isSafeInteger(a.size)||a.size<=0||a.size>maxArchive)return base;
  const note=noteDigest(raw.body);let sha;
  if(a.digest!==undefined&&a.digest!==null){const m=typeof a.digest==="string"&&/^sha256:([a-f0-9]{64})$/i.exec(a.digest);if(!m||note&&note!==m[1].toLowerCase())return {...base,reason:"checksum"};sha=m[1].toLowerCase();}
  else sha=note;
  if(!digest(sha))return {...base,reason:"checksum"};
  return {...base,verified:true,reason:null,size:a.size,sha256:sha,url};
}
function validCached(release,current){
  if(!release||!isNewer(release.version,current)||!stableVersion(release.tag)||release.tag.replace(/^v/,"")!==release.version||release.page!==releasesPage+"/tag/"+release.tag)return null;
  if(release.verified===true&&digest(release.sha256)&&Number.isSafeInteger(release.size)&&release.size>0&&release.size<=maxArchive&&release.url===releasesPage+"/download/"+release.tag+"/"+assetName)return {...release};
  return {version:release.version,tag:release.tag,page:release.page,verified:false,reason:release.reason==="checksum"?"checksum":"asset"};
}
async function bounded(response,max,expected){const len=response.headers.get("content-length");if(len!==null&&(!/^\d+$/.test(len)||Number(len)>max||expected!==undefined&&Number(len)!==expected))throw fault("asset","Release size mismatch");const reader=response.body?.getReader();if(!reader)throw fault("network","Release response unavailable");const chunks=[];let total=0;try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>max||expected!==undefined&&total>expected){await reader.cancel();throw fault("asset","Release too large");}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}if(expected!==undefined&&total!==expected)throw fault("asset","Release size mismatch");return Buffer.concat(chunks,total);}
function signalFor(signal,time){return signal?AbortSignal.any([signal,AbortSignal.timeout(time)]):AbortSignal.timeout(time);}
export async function fetchOfficialRelease(current,{fetchImpl=fetch,signal}={}){
  let response;try{response=await fetchImpl(releaseAPI,{headers:{Accept:"application/vnd.github+json","User-Agent":"Guppy-update-check"},redirect:"manual",credentials:"omit",cache:"no-store",signal:signalFor(signal,15000)});}catch{throw fault("network","Official release check unavailable");}
  if(response.status===404){await response.body?.cancel().catch(()=>{});return null;}
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw fault([403,429].includes(response.status)?"rate-limit":"network","Official release check unavailable");}
  let raw;try{raw=JSON.parse((await bounded(response,metaLimit)).toString("utf8"));}catch{throw fault("network","Official release metadata unavailable");}if(!raw||typeof raw!=="object"||typeof raw.tag_name!=="string"||typeof raw.draft!=="boolean"||typeof raw.prerelease!=="boolean"||raw.html_url!==releasesPage+"/tag/"+raw.tag_name||!Array.isArray(raw.assets))throw fault("network","Official release metadata unavailable");return officialRelease(raw,current);
}
function validDownloadURL(url,original){if(url===original)return true;let u;try{u=new URL(url);}catch{return false;}return u.protocol==="https:"&&!u.port&&!u.username&&!u.password&&!u.hash&&["release-assets.githubusercontent.com","objects.githubusercontent.com","github-releases.githubusercontent.com"].includes(u.hostname)&&u.pathname.startsWith("/")&&u.pathname.length>1;}
export async function downloadOfficial(release,{fetchImpl=fetch,signal}={}){if(!release?.verified||!digest(release.sha256)||!Number.isSafeInteger(release.size)||release.size<=0||release.size>maxArchive||!stableVersion(release.tag)||release.tag.replace(/^v/,"")!==release.version||release.url!==releasesPage+"/download/"+release.tag+"/"+assetName)throw fault("checksum","Official verified release unavailable");
  let url=release.url;const timeout=signalFor(signal,180000);
  for(let n=0;n<5;n++){
    if(!validDownloadURL(url,release.url))throw fault("asset","Unexpected official release redirect");let r;try{r=await fetchImpl(url,{headers:{Accept:"application/octet-stream","User-Agent":"Guppy-update"},redirect:"manual",credentials:"omit",cache:"no-store",signal:timeout});}catch{throw fault("network","Official release download unavailable");}
    if([301,302,303,307,308].includes(r.status)){const location=r.headers.get("location");await r.body?.cancel().catch(()=>{});try{url=new URL(location,url).href;}catch{throw fault("asset","Unexpected official release redirect");}continue;}
    if(!r.ok||r.status!==200||r.headers.get("content-type")&&!/^(application\/(?:zip|octet-stream|x-zip-compressed))\b/i.test(r.headers.get("content-type"))||r.headers.get("content-encoding")&&!/^identity$/i.test(r.headers.get("content-encoding"))){await r.body?.cancel().catch(()=>{});throw fault("asset","Official release download unavailable");}
    const bytes=await bounded(r,maxArchive,release.size);if(sha256(bytes)!==release.sha256)throw fault("checksum","Official release checksum mismatch");return bytes;
  }throw fault("asset","Too many official release redirects");
}
export function updaterService({projectRoot,dataRoot,store,lease,idle,backup,fetchImpl=fetch,now=()=>Date.now(),auto=false}){
  const version=JSON.parse(fs.readFileSync(path.join(projectRoot,"app/package.json"),"utf8")).version;
  const cancelledRequests=new Set();let checkTask,preparation,prepared=null,preparedRequest=null,install=false,editors;
  try{const owned=installedRelease(projectRoot);install=!!lease&&!!owned&&owned.manifest.version===version;prepared=pendingUpdate(projectRoot);if(install)editors=updateEditors(projectRoot,lease.token);}catch{/* Ambiguous, modified, or source install: manual official release only. */}
  const prefs=()=>{const p=store.config("appUpdatePreferences")||{};return {never:p.never===true,dismissed:stableVersion(p.dismissed)?p.dismissed:null};};
  const safeTime=v=>Number.isSafeInteger(v)&&v>0&&v<=now()+60000?v:0;
  const cache=()=>{const p=store.config("appUpdateCheck")||{};return {checkedAt:safeTime(p.checkedAt),manualAt:safeTime(p.manualAt),release:validCached(p.release,version),error:["network","rate-limit"].includes(p.error)?p.error:null};};
  function write(key,value){store.transaction(()=>{store.config(key,value);if(JSON.stringify(store.config(key))!==JSON.stringify(value))throw fault("save","Could not save update state",500);});}
  const frozen=()=>!!preparation||!!prepared;
  function status(){const p=prefs(),c=cache(),release=c.release;let staleTabs=false;try{staleTabs=!!editors?.list().some(x=>x.epoch!==lease.token);}catch{/* Tracking errors block prepare. */}return {staleTabs,current:version,official:releasesPage,portable:install,auto:install&&auto,release:release?{version:release.version,page:release.page,verified:release.verified,reason:release.reason,...(release.verified?{size:release.size}:{})}:null,checkedAt:c.checkedAt||null,error:c.error,never:p.never,dismissed:p.dismissed,notify:!!release&&!p.never&&p.dismissed!==release.version&&!frozen(),phase:prepared?"prepared":preparation?preparation.cancelled?"cancelling":"preparing":"idle",...(prepared?{prepared:{version:prepared.version,dataBackup:prepared.data.backup}}:{})};}
  function register(id,browser=false){if(!install||id===undefined&&!browser)return;if(!token(id)||!editors)throw fault("tabs","Could not safely register the editor");editors.register(id);}
  function leave(id){if(install&&token(id)&&editors)editors.leave(id);}
  function touch(body){shape(body,["tab","rejoin"]);if(!token(body.tab)||body.rejoin!==undefined&&body.rejoin!==true)throw fault("invalid","Invalid editor token",400);if(!install)return {missing:false,phase:"idle"};
    if(!editors)throw fault("tabs","Could not safely register the editor");
    let missing=!editors.register(body.tab,true);
    // An explicitly retired document can unexpectedly resume. Rejoin only
    // after that still-open document receives the missing-token response;
    // a delayed heartbeat from a closed document cannot recreate its file.
    if(missing&&body.rejoin){editors.register(body.tab);missing=false;if(frozen())cancel({});}
    return {missing,phase:prepared?"prepared":preparation?preparation.cancelled?"cancelling":"preparing":"idle"};
  }
  function recoverTabs(body){shape(body,["tab","stale","confirmed"]);if(!install||!editors||!token(body.tab)||frozen())throw fault("tabs","Close other Guppy tabs first");
    let lock;try{lock=acquireUpdateLock(projectRoot);requireNoOtherServers(lock.dir,lease.token);if(!Object.hasOwn(body,"stale")&&!Object.hasOwn(body,"confirmed"))return editors.recovery(body.tab);
      if(body.confirmed!==true||!Array.isArray(body.stale)||body.stale.length>2048||!body.stale.every(token))throw fault("invalid","Invalid editor recovery confirmation",400);
      editors.recover(body.tab,body.stale);return status();
    }catch(e){if(e.code==="invalid")throw e;throw fault("tabs","Editor tracking changed; close other Guppy tabs first");}finally{lock?.release();}
  }
  async function check(manual=false){if(frozen()||!manual&&(!install||!auto||prefs().never))return status();const c=cache(),previous=manual?c.manualAt:c.checkedAt,elapsed=now()-previous;if(previous&&elapsed>=0&&elapsed<(manual?manualDelay:day))return status();if(checkTask)return checkTask;
    checkTask=(async()=>{const at=now();let release,error=null;try{release=await fetchOfficialRelease(version,{fetchImpl});}catch(e){error=e.code==="rate-limit"?e.code:"network";release=c.release;}if(!frozen())write("appUpdateCheck",{checkedAt:at,manualAt:manual?at:c.manualAt,release:release||null,error});return status();})().finally(()=>{checkTask=null;});return checkTask;
  }
  function preference(body){shape(body,["never","dismissed"]);if(frozen())throw fault("busy","Update prepared; cancel or restart first");const old=prefs(),next={...old};if(Object.hasOwn(body,"never")){if(typeof body.never!=="boolean")throw fault("invalid","Invalid update preference",400);next.never=body.never;}
    if(Object.hasOwn(body,"dismissed")){if(body.dismissed!==cache().release?.version)throw fault("invalid","Release changed; check again");next.dismissed=body.dismissed;}write("appUpdatePreferences",next);return status();}
  function assertIdle(id){try{const all=editors.list();if(!token(id)||all.length!==1||all[0].id!==id||all[0].epoch!==lease.token)throw Error();}catch{throw fault("tabs","Close other Guppy tabs first");}if(!idle())throw fault("busy","Finish pending operations and recovery before updating");}
  async function prepare(body){shape(body,["version","tab","clean","requestId"]);if(!token(body.requestId))throw fault("invalid","Invalid update request",400);if(cancelledRequests.has(body.requestId))throw fault("cancelled","Update preparation cancelled");if(!install)throw fault("manual","Use the official manual update for this install");if(frozen()||checkTask)throw fault("busy","Another update action is in progress");if(body.clean!==true||!stableVersion(body.version)||!isNewer(body.version,version))throw fault("dirty","Save all drafts and check for a newer release first");const expected=cache().release;if(!expected?.verified||expected.version!==body.version)throw fault("changed","Official release changed; check again");assertIdle(body.tab);
    const controller=new AbortController(),attempt={controller,cancelled:false,requestId:body.requestId};preparation=attempt;let lock;
    const current=()=>{if(attempt.cancelled)throw fault("cancelled","Update preparation cancelled");assertIdle(body.tab);};
    try{lock=acquireUpdateLock(projectRoot);requireNoOtherServers(lock.dir,lease.token);current();
      const at=now(),release=await fetchOfficialRelease(version,{fetchImpl,signal:controller.signal});current();write("appUpdateCheck",{checkedAt:at,manualAt:at,release:release||null,error:null});
      if(!release||release.version!==body.version||release.sha256!==expected.sha256||release.size!==expected.size||release.url!==expected.url)throw fault("changed","Official release changed; check again");if(!release.verified)throw fault(release.reason||"checksum","Official verified release unavailable; use manual update");
      const bytes=await downloadOfficial(release,{fetchImpl,signal:controller.signal});current();
      try{planUpdate(projectRoot,releaseArchive(bytes,release.version));}catch{throw fault("manual","Release or installed files require a manual update");}
      let receipt;try{const location=await backup();current();receipt=await dataBackupReceiptAsync(dataRoot,location,{check:()=>{if(attempt.cancelled)throw fault("cancelled","Update preparation cancelled");}});}catch(e){if(e.code==="cancelled"||e.code==="busy"||e.code==="tabs")throw e;throw fault("backup","Could not create or verify the pre-update data backup");}
      current();requireNoOtherServers(lock.dir,lease.token);prepared=stageUpdate(projectRoot,lock,bytes,release,receipt);preparedRequest=body.requestId;return status();
    }catch(e){if(attempt.cancelled)throw fault("cancelled","Update preparation cancelled");if(e.code&&["busy","tabs","dirty","changed","checksum","asset","network","rate-limit","manual","backup","save","cancelled"].includes(e.code))throw e;throw fault("manual","Update preparation unavailable; use the official manual update");}
    finally{try{lock?.release();}finally{preparation=null;}}
  }
  function rememberCancelled(id){if(!token(id))return;cancelledRequests.add(id);if(cancelledRequests.size>128)cancelledRequests.delete(cancelledRequests.values().next().value);}
  function cancel(body={}){shape(body,["requestId"]);const id=body.requestId;if(id!==undefined&&!token(id))throw fault("invalid","Invalid update cancellation",400);rememberCancelled(id);
    if(preparation){if(id===undefined||id===preparation.requestId){rememberCancelled(preparation.requestId);preparation.cancelled=true;preparation.controller.abort();}return status();}
    if(prepared){if(id!==undefined&&preparedRequest!==null&&id!==preparedRequest)return status();rememberCancelled(preparedRequest);const lock=acquireUpdateLock(projectRoot);try{cancelPreparedUpdate(projectRoot,lock);prepared=null;preparedRequest=null;}finally{lock.release();}}
    return status();}
  return {status,check,preference,prepare,cancel,register,leave,touch,recoverTabs,frozen,tracking:()=>install};
}
