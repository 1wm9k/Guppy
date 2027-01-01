import {checkLoaded,samePath} from "./packages.mjs";

// Diagnostics never accepts a request-supplied target or follows redirects.
// A DRAMA_URL is handled separately by the manager (external, no probe).
export function loopbackBase(value){
  const match=typeof value==="string"&&/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(value);
  return match&&Number(match[1])<=65535?value:null;
}
const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const backends=new Set(["cpu","cuda","vulkan","hip","rocm","metal","webgpu","sycl"]);
const safeVersion=v=>typeof v==="string"&&/^(?:dev|\d{1,3}\.\d{1,3}\.\d{1,4}(?:-(?:preview|alpha|beta|rc)(?:[.-]?\d{1,4})?)?)$/.test(v)?v:undefined;
const safeGit=v=>typeof v==="string"&&/^(?:[a-f0-9]{7,8}|[a-f0-9]{40})$/.test(v)?v:undefined;
const safeCount=v=>Number.isSafeInteger(v)&&v>=0&&v<=10000?v:undefined;
const diagnosticFault=(code)=>Object.assign(Error("Native diagnostics unavailable"),{diagnosticCode:code});
async function boundedJSON(url,signal,fetchImpl,limit){
  const r=await fetchImpl(url,{method:"GET",headers:{Accept:"application/json"},redirect:"error",signal});
  if(!r.ok){await r.body?.cancel().catch(()=>{});throw diagnosticFault("unavailable");}
  const reader=r.body?.getReader();if(!reader)throw diagnosticFault("malformed");
  const size=Number(r.headers.get("content-length"));
  if(Number.isFinite(size)&&size>limit){await reader.cancel();reader.releaseLock();throw diagnosticFault("malformed");}
  let n=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;if((n+=value.byteLength)>limit){await reader.cancel();throw diagnosticFault("malformed");}chunks.push(value);}}
  finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,n).toString("utf8"));}catch{throw diagnosticFault("malformed");}
}
const hiddenModel=()=>({nativeRegistration:"unknown",nativeLoaded:"unknown",matches:false});
// Only project allowlisted diagnostic facts. `expected.path` is used inside
// the existing exact loaded-entry check; it and raw replies never leave here.
export async function inspectNative({external,base,owns,transitioning,expected,stable},fetchImpl=fetch){
  const unknown=hiddenModel();
  if(external)return {engine:{kind:"external",probe:"external"},...unknown};
  const local=loopbackBase(base),engine={kind:owns?"owned":"stopped",...(local?{base:local}:{})};
  const result=(probe,extra={})=>({engine:{...engine,probe},...unknown,...extra});
  if(!local)return result("unavailable");
  if(transitioning||!stable())return result("transitioning");
  if(!owns)return result("not-running");
  const signal=AbortSignal.timeout(2500);
  try{
    const health=await boundedJSON(local+"/health",signal,fetchImpl,16384);
    if(!stable())return result("transitioning");
    if(!object(health)||typeof health.status!=="string")return result("malformed");
    if(health.status!=="ok")return result("unavailable");
    const version=safeVersion(health.version),git=safeGit(health.git),backend=backends.has(health.backend)?health.backend:undefined;
    const list=await boundedJSON(local+"/v1/models",signal,fetchImpl,262144);
    if(!stable())return result("transitioning");
    if(!object(list)||!Array.isArray(list.data)||list.data.length>10000||list.data.some(m=>!object(m)||typeof m.id!=="string"||!m.id||m.id.length>256))return result("malformed");
    const count=safeCount(health.models);
    if(count!==undefined&&count!==list.data.length)return result("transitioning");
    Object.assign(engine,{...(version?{version}:{}),...(git?{git}:{}),...(backend?{backend}:{}),registeredCount:list.data.length,
      ...(typeof health.ui_management==="boolean"?{management:health.ui_management}:{})});
    if(!expected)return result("ok");
    const entries=list.data.filter(m=>m.id===expected.id);
    if(entries.length>1)return result("malformed");
    if(!entries.length)return result("ok",{nativeRegistration:"unregistered",nativeLoaded:"no"});
    const entry=entries[0];
    if(typeof entry.loaded!=="boolean")return result("malformed");
    const detail={nativeRegistration:"registered",nativeLoaded:entry.loaded?"yes":"no",...(["offline","streaming"].includes(entry.mode)?{sessionMode:entry.mode}:{})};
    if(!entry.loaded)return result("ok",detail);
    // Reject a foreign path before any local filesystem lookup. The existing
    // check then confirms the exact selected canonical file, not an alias.
    if(!samePath(entry.path,expected.path)||entry.path.split(/[\\/]/).includes(".."))return result("mismatch",detail);
    try{checkLoaded(entry,expected);}catch{return result("mismatch",detail);}
    return result("ok",{...detail,matches:true});
  }catch(e){if(!stable())return result("transitioning");return result(e?.diagnosticCode==="malformed"?"malformed":"unavailable");}
}

// Residency alone is not model readiness. Known immutable packages and
// non-TTS tasks require the current per-load receipt; a supported custom
// TTS model stays explicitly integrity-unknown, not falsely SHA-verified.
export function diagnosticReadiness(native,{phase,changing,working,dependencyValid,needsReceipt,verified}){
  const ready=native.engine.probe==="ok"&&native.matches===true&&phase==="ready"&&!changing&&!working&&dependencyValid===true&&(!needsReceipt||verified===true);
  return {ready,...(ready?{}:{reason:native.engine.probe!=="ok"?native.engine.probe:native.nativeLoaded!=="yes"?"not-loaded":!dependencyValid?"dependency":
    needsReceipt&&!verified?"integrity":"not-ready"})};
}

// The command set is deliberately small: native /v1/models includes paths,
// and POST inference/management would bypass the studio's own lock/receipts.
export function diagnosticCommands(guppyBase,engine,platform=process.platform){
  const curl=platform==="win32"?"curl.exe":"curl",local=loopbackBase(guppyBase),native=engine.kind==="owned"&&engine.probe==="ok"?loopbackBase(engine.base):null;
  return [...(local?[{kind:"guppy",command:`${curl} --fail-with-body --max-time 5 ${local}/api/diagnostics`}]:[]),
    ...(native?[{kind:"health",command:`${curl} --fail-with-body --max-time 5 ${native}/health`},{kind:"contract",command:`${curl} --fail-with-body --max-time 5 ${native}/openapi.json`}]:[])];
}
