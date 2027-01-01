import fs from "node:fs";
import {randomUUID} from "node:crypto";
import {GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {recordingHash as sha,recordingId} from "./asr-source.mjs";

// Four legacy whole-file tools share a persisted selection and exact local
// attempt lifecycle. The SQLite job is a receipt, not a process lock for
// unrelated models/tasks. Never stop another process or infer ownership
// from a source/result or job ID alone.
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const token=value=>sha(Buffer.from(JSON.stringify(value??null)));
const active=job=>["running","cancelling"].includes(job?.state);
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const owners=new Set();
function ownerLive(job,rootIdentity){
  if(job?.ownerRoot!==rootIdentity)return false;
  if(!recordingId(job?.ownerToken)||!Number.isSafeInteger(job.ownerPid)||job.ownerPid<=0)return false;
  if(job.ownerPid===process.pid)return owners.has(job.ownerToken);
  // Probe existence only, never signal/kill an owner. An inaccessible or
  // reused PID is treated conservatively as possibly live.
  try{process.kill(job.ownerPid,0);return true;}catch(error){return error.code!=="ESRCH";}
}
function visibleJob(job){if(!job)return null;const {ownerPid,ownerToken,ownerRoot,...rest}=job;return rest;}
export function fileTaskLifecycle({root,store,lock,configKey,operation,empty,title,saveError,recovery=null,scope=null}){
  // A copied/restored database is not the original runtime owner, even if
  // the old process still exists. Bind the receipt to this physical root;
  // only the digest is stored, never the canonical path.
  const canonical=fs.realpathSync(root),identity=fs.statSync(canonical,{bigint:true}),rootIdentity=sha(Buffer.from(JSON.stringify([canonical,String(identity.dev),String(identity.ino),String(identity.birthtimeNs)])));
  const live=job=>ownerLive(job,rootIdentity);
  const conflict=()=>fault("Audio tool draft changed; retry selection",409);
  const saved=()=>store.config(configKey)??null;
  const update=(prev,patch)=>({...prev??empty(),...patch,operation,revision:randomUUID()});
  let task=null,unsaved=null;
  function writeDraft(next){store.config(configKey,next);if(!same(saved(),next))throw fault(saveError);}
  function verifyRow(kind,item){if(!same(store.read(kind,item.id),item))throw fault(saveError);}
  function writeRows(rows){for(const [kind,item] of rows){if(store.hasMedia(kind,item.id))throw fault(saveError);store.save(kind,item);verifyRow(kind,item);}}
  function observe(prev){
    // Detachment is irreversible once a conflicting selection has been
    // observed, even if an external writer restores identical old JSON.
    if(task&&!same(prev,task.expected))task.detached=true;
    if(unsaved&&!same(prev,unsaved.expected))unsaved=null;
  }
  const fileUnconfirmed=job=>!!recovery&&recovery.fileUnconfirmed(scope,job);
  function recover(){const before=saved(),uncertain=fileUnconfirmed(before?.job);try{store.transaction(()=>{
    const prev=saved();observe(prev);
    if(active(prev?.job)&&!live(prev.job)&&!task&&!unsaved){
      writeDraft(update(prev,{job:{...prev.job,state:"error",error:uncertain&&same(before,prev)?GENERATION_STOP_UNCONFIRMED:title+" interrupted; retry"}}));
    }
  });}catch(e){if(!uncertain)throw e;}}
  const recoveredJob=job=>!task&&active(job)&&fileUnconfirmed(job)?{...job,state:"error",error:GENERATION_STOP_UNCONFIRMED}:job;
  recover();
  function read({recoverDead=true}={}){
    let prev=saved();observe(prev);
    if(recoverDead&&!task&&!unsaved&&active(prev?.job)&&!live(prev.job)){recover();prev=saved();}
    return prev;
  }
  function checkToken(body,prev){
    // Published programmatic callers without a token retain their existing
    // behavior: the exact draft observed at invocation is still CAS checked
    // under BEGIN IMMEDIATE. The bundled GUI always submits its own token.
    if(Object.hasOwn(body??{},"draftToken")&&(typeof body.draftToken!=="string"||body.draftToken!==token(prev)))throw conflict();
  }
  function idle(prev){if(task||active(prev?.job)&&(!unsaved||live(prev.job)))throw fault(title+" in progress",409);}
  function capture(body){const prev=read();checkToken(body,prev);idle(prev);return prev;}
  function commit(prev,patch,{rows=[],guard=()=>{},finalize=()=>{}}={}){
    const next=update(prev,patch);
    store.transaction(()=>{
      const current=saved();observe(current);if(!same(current,prev))throw conflict();idle(current);
      guard();writeRows(rows);writeDraft(next);guard();
      for(const row of rows)verifyRow(...row);if(!same(saved(),next))throw fault(saveError);finalize();
    });unsaved=null;return next;
  }
  function begin(prev,job,guard,{nativeLease=false}={}){
    const owned={...job,ownerPid:process.pid,ownerToken:randomUUID(),ownerRoot:rootIdentity};let lease;
    const run={job:owned,expected:commit(prev,{job:owned},{guard,finalize:()=>{if(nativeLease)lease=recovery.acquire(owned.id,{scope,fileOwnerToken:owned.ownerToken});}}),cancelled:false,detached:false,lease};
    task=run;owners.add(owned.ownerToken);lock.busy=true;return run;
  }
  function assertAttempt(run,checkDraft=true){
    if(run.cancelled)throw fault(title+" cancelled");
    if(checkDraft)observe(saved());
    if(task!==run||run.detached)throw conflict();
  }
  function persistAttempt(run,patch,{rows=[],guard=()=>{},finalize=()=>{}}={}){
    if(task!==run||run.detached)return false;let next;
    const committed=store.transaction(()=>{
      observe(saved());if(run.detached)return false;
      guard();writeRows(rows);next=update(run.expected,patch);writeDraft(next);guard();
      for(const row of rows)verifyRow(...row);if(!same(saved(),next))throw fault(saveError);finalize();return true;
    });
    if(!committed){run.detached=true;return false;}run.expected=next;return true;
  }
  function fail(run,error){
    if(task!==run)return;const failed={...run.job,state:run.cancelled?"cancelled":"error",...(run.cancelled?{}:{error:String(error?.message||error).slice(0,4096)})};
    try{persistAttempt(run,{job:failed});}
    catch{observe(saved());if(!run.detached)unsaved={expected:run.expected,job:{...run.job,state:"error",error:saveError}};}
  }
  function completeNative(run,patch,{rows=[],guard=()=>{},published=()=>{},uncertain=false}={}){
    const finalize=()=>uncertain?recovery.unconfirmed(run.lease):recovery.settle(run.lease);
    const committed=persistAttempt(run,patch,{rows,guard,finalize:()=>{published();finalize();}});if(!committed)store.transaction(finalize);
    if(!uncertain)run.lease=null;return committed;
  }
  function failNative(run,error,uncertain){
    const cancelled=run.cancelled&&!uncertain,failed={...run.job,state:cancelled?"cancelled":"error",...(cancelled?{}:{error:uncertain?GENERATION_STOP_UNCONFIRMED:String(error?.message||error).slice(0,4096)})};
    try{completeNative(run,{job:failed},{uncertain});}catch{recovery.failed(run.lease);observe(saved());if(!run.detached)unsaved={expected:run.expected,job:{...run.job,state:"error",error:GENERATION_STOP_UNCONFIRMED}};}
  }
  function settle(run){owners.delete(run.job.ownerToken);if(task===run){task=null;lock.busy=false;}}
  function cancel(body){
    const prev=read({recoverDead:false});if(!task||body?.id!==task.job.id)throw fault("Unknown "+title.toLowerCase(),409);
    // A caller can cancel only the exact active local request. If another
    // writer replaced its draft, cancel that request locally, never mutate B.
    if(!task.detached)checkToken(body,prev);
    if(!task.cancelled){try{persistAttempt(task,{job:{...task.job,state:"cancelling"}});}finally{task.cancelled=true;task.discard?.();}}
  }
  const localJob=()=>task?{...task.job,state:task.cancelled?"cancelling":"running"}:null;
  function status(){
    const prev=read(),draft=prev??empty();
    return {draft:{...draft,job:visibleJob(unsaved?.job??recoveredJob(draft.job))},draftToken:token(prev),activeJob:visibleJob(localJob()),canCancel:!!task&&!task.cancelled};
  }
  function jobSnapshot(){
    const prev=read({recoverDead:false});
    if(task)return {job:localJob(),resultId:task.detached?null:task.expected.resultId,activeId:task.job.id,activeDraftToken:task.detached?null:token(task.expected)};
    // This server cannot cancel or count somebody else's request. Give
    // Jobs an internal snapshot token so it needn't call a live owner
    // "pending recovery" or trust a stale selection between its reads.
    const otherOwnerDraftToken=!unsaved&&active(prev?.job)&&live(prev.job)?token(prev):null;
    return {job:unsaved?.job??recoveredJob(prev?.job)??null,resultId:prev?.resultId??null,activeId:null,activeDraftToken:null,otherOwnerDraftToken};
  }
  return {capture,commit,begin,assertAttempt,persistAttempt,fail,settle,cancel,status,jobSnapshot,completeNative,failNative};
}
