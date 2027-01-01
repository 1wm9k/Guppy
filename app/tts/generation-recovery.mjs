import {randomUUID} from "node:crypto";
import {recordingId} from "../asr-source.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "./stop-generation.mjs";
// One durable exact native-request lease, shared across processes opening the
// same database. It records ownership, NOT native process exit or idle state.
// A dead Guppy PID says nothing about an external (or orphaned managed) run.
export const generationRecoveryKey="generationStopRecovery";
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),kinds=["external","managed","unknown"],fileScopes=["sep","restore","asr","vad","diar","s2s","vc","align"],fileDraftKey={sep:"toolDraft:separation",restore:"toolDraft:restoration",asr:"asrDraft",vad:"toolDraft:vad",diar:"toolDraft:diar",s2s:"toolDraft:isolation",vc:"toolDraft:conversion",align:"toolDraft:alignment"};
const owners=new Set();
const fault=()=>Object.assign(Error(GENERATION_STOP_UNCONFIRMED),{status:409});
function alive(pid){if(!Number.isSafeInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code!=="ESRCH";}}
function valid(r){return !!r&&typeof r==="object"&&!Array.isArray(r)&&r.version===1&&recordingId(r.id)&&(recordingId(r.jobId)||r.jobId===null)&&kinds.includes(r.kind)&&["active","unconfirmed"].includes(r.state)&&Number.isSafeInteger(r.time)&&r.time>=0&&Number.isSafeInteger(r.ownerPid)&&r.ownerPid>0&&r.ownerPid<=0x7fffffff&&recordingId(r.ownerToken)&&(r.scope===undefined&&r.fileOwnerToken===undefined||fileScopes.includes(r.scope)&&recordingId(r.fileOwnerToken));}
export function generationRecovery(store,{external=false}={}){
  const ownerToken=randomUUID(),ownerPid=process.pid,kind=external?"external":"managed";owners.add(ownerToken);
  let forced=null,invalid=null;const retained=new Map();
  const mine=r=>r?.ownerPid===ownerPid&&r?.ownerToken===ownerToken;
  const ownerLive=r=>r?.ownerPid===ownerPid?owners.has(r.ownerToken):alive(r?.ownerPid);
  const receipt=(jobId,k=kind,state="active")=>({version:1,id:randomUUID(),jobId:recordingId(jobId)?jobId:null,kind:kinds.includes(k)?k:"unknown",state,time:Date.now(),ownerPid,ownerToken});
  function read(){const r=store.readGenerationRecovery();if(r===null)return null;if(!valid(r))throw fault();return r;}
  function write(r){store.config(generationRecoveryKey,r);if(!same(read(),r))throw fault();}
  function obstruction(){
    // Never auto-clear on PID exit or /health. Convert *owner* death to
    // unconfirmed native settlement. An active foreign owner is retained.
    let r;try{r=read();invalid=null;}catch{invalid??=receipt(null,"unknown","unconfirmed");return invalid;}
    if(forced)return forced;
    if(!r)return null;
    if(r.state==="unconfirmed")return r;
    if(mine(r))return null;
    if(ownerLive(r))return r;
    try{let next;store.transaction(()=>{const current=read();if(!same(current,r))return;next={...r,state:"unconfirmed"};write(next);});if(next)return next;forced={...r,state:"unconfirmed"};return forced;}
    catch{forced={...r,state:"unconfirmed"};return forced;}
  }
  function publicState(){const r=obstruction();return r?{id:r.id,kind:r.kind,jobId:r.jobId,time:r.time,...(r.scope?{scope:r.scope}:{}),...(r.state==="active"?{active:true}:{})}:null;}
  // Before any queued take: called in the same writer transaction as the
  // exact job marker. Reject a second process without issuing a native call.
  function acquire(jobId,fileOwner){
    if(!recordingId(jobId)||forced||invalid||read())throw fault();
    if(fileOwner!==undefined&&(!fileScopes.includes(fileOwner?.scope)||!recordingId(fileOwner.fileOwnerToken)))throw fault();
    const r={...receipt(jobId),...(fileOwner?{scope:fileOwner.scope,fileOwnerToken:fileOwner.fileOwnerToken}:{})};write(r);return r;
  }
  // An actual request's complete result/receipt and clearing the active lease
  // are committed atomically. No polling of model metadata can replace this.
  function settle(r){if(!mine(r)||r.state!=="active"||!same(read(),r))throw fault();write(null);}
  // If accepted stop lost the terminal transport, keep a durable gate. Must
  // be invoked in the SAME transaction as recording the old job error.
  function unconfirmed(r){if(!mine(r)||!same(read(),r))throw fault();const next={...r,state:"unconfirmed"};write(next);return next;}
  // If even SQLite refuses publishing the recovery receipt, keep the in-
  // process gate and the old active lease untouched for startup detection.
  function failed(r){forced=r?{...r,state:"unconfirmed"}:receipt(null,kind,"unconfirmed");}
  // Legacy persisted running+stop from releases that did not have a lease
  // has no settlement receipt. Prepare this before model init/auto-load.
  function noteLegacy(job){
    if(!recordingId(job?.id))throw fault();
    try{let durable=false;store.transaction(()=>{
      // A different Guppy process may have completed the row after startup's
      // unfinished snapshot. Do not invent a new barrier for a stale row.
      if(!same(store.readJob(job.id),job))return;
      const existing=read();if(existing){if(existing.scope)return;if(existing.state==="unconfirmed"||existing.jobId===job.id){durable=true;return;}forced=receipt(job.id,kind,"unconfirmed");return;}
      write(receipt(job.id,kind,"unconfirmed"));durable=true;
    });return durable;}catch{try{if(read()?.scope)return false;}catch{}failed(receipt(job.id,kind,"unconfirmed"));return false;}
  }
  function startup(){obstruction();for(const j of store.unfinished())if(j.state==="running"&&(j.nativeInFlight||j.stop&&!j.generationProtocol&&!store.jobHasCompleteReceipts(j)))noteLegacy(j);}
  function foreignLive(jobId){try{const r=read();return !!r&&r.state==="active"&&!r.scope&&!mine(r)&&ownerLive(r)&&r.jobId===jobId;}catch{return false;}}
  function matchesFileJob(r,scope,job){return r?.scope===scope&&!!job&&r.jobId===job.id&&r.ownerPid===job.ownerPid&&r.fileOwnerToken===job.ownerToken;}
  function fileActive(scope,job){try{const r=read();return !!r&&r.state==="active"&&ownerLive(r)&&matchesFileJob(r,scope,job);}catch{return false;}}
  function fileUnconfirmed(scope,job){const r=obstruction();return !!r&&r.state==="unconfirmed"&&matchesFileJob(r,scope,job);}
  function retainCleanup(r,cleanup){const shown=obstruction();if(typeof cleanup==="function"&&mine(r)&&shown&&same(shown,{...r,state:"unconfirmed"}))retained.set(r.id,cleanup);}
  function acknowledge(body){
    if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).length!==2||!recordingId(body.id)||body.confirm!==true)throw fault();
    const shown=obstruction();if(!shown||shown.id!==body.id||shown.state==="active")throw fault();
    // An explicit operator acknowledgement is required. It does NOT prove
    // server idleness. If the record changed, or another owner is active,
    // fail; the caller must refresh and obtain fresh user acknowledgement.
    store.transaction(()=>{
      let r;try{r=read();}catch{if(!invalid||invalid.id!==shown.id)throw fault();}
      if(r&&r.id!==shown.id||r?.state==="active"&&!mine(r)&&ownerLive(r))throw fault();
      // A failed terminal SQLite write may have left the original running
      // row even though this process already exposed an uncertainty barrier.
      // Retire that exact unresolved job together with acknowledging its
      // receipt, preserving every committed take. Never replay it at startup.
      if(shown.scope&&(!r||!same({...r,state:"unconfirmed"},shown)))throw fault();
      if(shown.scope){
        const key=fileDraftKey[shown.scope],draft=store.config(key);
        if(matchesFileJob(shown,shown.scope,draft?.job)&&["running","cancelling"].includes(draft.job.state)){
          const next={...draft,revision:randomUUID(),job:{...draft.job,state:"error",error:GENERATION_STOP_UNCONFIRMED}};store.config(key,next);if(!same(store.config(key),next))throw fault();
        }
      }else if(shown.jobId){const j=store.readJob(shown.jobId);if(j?.state==="running"){
        if(j.nativeInFlight!==shown.id&&!(j.stop&&!j.generationProtocol))throw fault();
        store.saveJob({...j,state:"error",error:GENERATION_STOP_UNCONFIRMED,nativeInFlight:null},true);
      }}
      write(null);
    });forced=null;invalid=null;
    const cleanup=retained.get(shown.id);retained.delete(shown.id);try{cleanup?.();}catch{}
    // If an older speech row was obscured while a file request owned the
    // sole lease, expose it now rather than silently acknowledge its job.
    if(shown.scope)startup();
    return {recovered:true};
  }
  return {kind,acquire,settle,unconfirmed,failed,noteLegacy,startup,foreignLive,fileActive,fileUnconfirmed,retainCleanup,status:publicState,blocked:()=>!!obstruction(),acknowledge};
}
