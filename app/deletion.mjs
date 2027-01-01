import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { samePath } from "./packages.mjs";

// Deletion is a short two-phase transaction. The journal is committed before
// touching names; the SQLite write lock spans staging and the metadata commit.
// A crash can leave two hardlinks or a staged-only inode. Recovery never
// overwrites a recreated name, follows a symlink, or guesses an orphan's owner.
// Stat checks detect observed replacements; they do not make path-based OS
// operations atomic against an adversary changing ancestors simultaneously.
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const voiceId=/^[a-f0-9-]{36}$/;
const isModelID=id=>typeof id==="string"&&/^[a-f0-9]{20}$/.test(id);
const win=process.platform==="win32";
const modelID=file=>createHash("sha256").update(win?file.toLowerCase():file).digest("hex").slice(0,20);
const stageName=(source,id,index)=>path.join(path.dirname(source),`.guppy-delete-${id}-${index}.stage`);
const info=file=>fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
const precise=stat=>Object.fromEntries(["dev","ino","size","mtimeNs","ctimeNs","nlink"].map(k=>[k,String(stat[k])]));
const stable=(stat,identity)=>!!stat&&stat.isFile()&&["dev","ino","size","mtimeNs"].every(k=>String(stat[k])===identity[k]);
const exact=(stat,identity)=>stable(stat,identity)&&String(stat.ctimeNs)===identity.ctimeNs&&String(stat.nlink)===identity.nlink;
const linked=(stat,identity,extra=0)=>stable(stat,identity)&&stat.nlink===BigInt(identity.nlink)+BigInt(extra);
const unsafe=(message,file)=>Error(message+": "+file);
function canonicalParent(file) {
  const dir=path.dirname(file);
  if(!samePath(fs.realpathSync(dir),dir))throw unsafe("Unsafe deletion directory",dir);
}
function regular(file) {
  canonicalParent(file);
  const stat=info(file);
  if(!stat)return undefined;
  if(!stat.isFile()||stat.ino===0n||stat.nlink<1n||!samePath(fs.realpathSync(file),file))throw unsafe("Protected deletion file",file);
  const current=info(file);if(!exact(current,precise(stat)))throw unsafe("Deletion file changed",file);
  return current;
}
function syncDirectory(file) {
  const dir=path.dirname(file);let fd;
  try {fd=fs.openSync(dir,"r");fs.fsyncSync(fd);}
  catch(e){
    // Windows filesystem APIs do not generally allow a directory fsync.
    // The durable SQLite journal still covers process crashes; do not claim
    // power-loss atomicity where the platform cannot flush directory entries.
    if(!win||!["EPERM","EACCES","EISDIR","EINVAL","EBADF","ENOTSUP"].includes(e.code))throw e;
  }finally{if(fd!==undefined)fs.closeSync(fd);}
}
function checkTarget(root,target,opId,index) {
  const {kind,id,source,stage,identity}=target||{};
  if(typeof source!=="string"||!path.isAbsolute(source)||path.normalize(source)!==source||source.includes("\0")||
    !samePath(stageName(source,opId,index),stage)||!identity||
    !["dev","ino","size","mtimeNs","ctimeNs","nlink"].every(k=>typeof identity[k]==="string"&&/^-?\d{1,32}$/.test(identity[k]))||
    BigInt(identity.ino)<=0n||BigInt(identity.nlink)<1n||BigInt(identity.size)<0n)throw Error("Invalid deletion journal target");
  if(kind==="voice") {
    if(!voiceId.test(id)||!samePath(source,path.join(root,"voices",id+".wav")))throw Error("Invalid voice deletion target");
  } else if(kind==="model") {
    if(!isModelID(id)||modelID(source)!==id||path.extname(source).toLowerCase()!==".gguf")throw Error("Invalid model deletion target");
  } else throw Error("Invalid deletion target kind");
}
const rootIdentity=root=>{
  const stat=info(root);
  if(!stat?.isDirectory()||stat.ino===0n||!samePath(fs.realpathSync(root),root))throw Error("Invalid deletion journal or studio path");
  return {dev:String(stat.dev),ino:String(stat.ino)};
};
function validateOperation(root,op) {
  if(!op||!uuid.test(op.id)||!samePath(op.root,root)||JSON.stringify(op.rootIdentity)!==JSON.stringify(rootIdentity(root))||!Array.isArray(op.targets)||op.targets.length<1||op.targets.length>4096)throw Error("Invalid deletion journal or studio path");
  const paths=new Set();
  for(const [index,t] of op.targets.entries()) {
    checkTarget(root,t,op.id,index);
    for(const file of [t.source,t.stage]){const key=win?file.toLowerCase():file;if(paths.has(key))throw Error("Duplicate deletion path");paths.add(key);}
  }
}
function unlinkChecked(file,identity,extra=0) {
  if(!linked(regular(file),identity,extra))throw unsafe("Deletion file changed",file);
  fs.unlinkSync(file);syncDirectory(file);
}
function stageTarget(t) {
  const {source,stage,identity}=t;
  if(regular(stage))throw unsafe("Deletion stage already exists",stage);
  if(!exact(regular(source),identity))throw unsafe("Deletion file changed",source);
  // link() never replaces an existing path. On filesystems without hardlinks,
  // fail safely rather than fall back to an overwrite-capable rename.
  fs.linkSync(source,stage);
  if(!linked(regular(source),identity,1)||!linked(regular(stage),identity,1))throw unsafe("Deletion file changed",source);
  syncDirectory(stage);
  if(!linked(regular(stage),identity,1)||!linked(regular(source),identity,1))throw unsafe("Deletion staging changed",stage);
  unlinkChecked(source,identity,1);
  if(regular(source)||!linked(regular(stage),identity))throw unsafe("Deletion staging changed",stage);
}
function reconcileTarget(t,committed) {
  const {source,stage,identity}=t,src=regular(source),tmp=regular(stage);
  if(committed) {
    if(!tmp) {
      if(src&&stable(src,identity))throw unsafe("Deletion original reappeared",source);
      return;
    }
    if(src||regular(source))throw unsafe("Deletion original reappeared; both names retained",source);
    unlinkChecked(stage,identity);return;
  }
  if(!tmp) {
    if(!linked(src,identity))throw unsafe("Deletion original missing or changed",source);
    return;
  }
  if(src) {
    // Crash between link and unlink: original is still intact. Remove only
    // our exact redundant staging link, never a new file at the old name.
    if(!linked(src,identity,1)||!linked(tmp,identity,1)||!linked(regular(source),identity,1))throw unsafe("Deletion rollback conflict; both names retained",source);
    unlinkChecked(stage,identity,1);return;
  }
  if(!linked(tmp,identity))throw unsafe("Deletion recovery file changed",stage);
  fs.linkSync(stage,source); // exclusive restore, no overwrite of a new source
  if(!linked(regular(source),identity,1)||!linked(regular(stage),identity,1))throw unsafe("Deletion rollback conflict; both names retained",source);
  syncDirectory(source);
  if(!linked(regular(source),identity,1)||!linked(regular(stage),identity,1))throw unsafe("Deletion rollback conflict; both names retained",source);
  unlinkChecked(stage,identity,1);
}

export function deletionIdentity(file) {
  const initial=info(file);
  if(!initial?.isFile())throw unsafe("Protected deletion file",file);
  const canonical=fs.realpathSync(file),stat=regular(canonical),expected=precise(initial);
  if(!exact(stat,expected))throw unsafe("Deletion file changed",file);
  return expected;
}
export function deletionManager(root,store) {
  const canonical=fs.realpathSync(root),warnings=new Map();
  const warning=(id,state,error,target)=>({id,state,message:String(error?.message||error),source:target?.source,stage:target?.stage});
  function reconcile(id) {
    const result=store.transaction(()=>{
      const row=store.deletionOperation(id);if(!row)return [];
      const {state,operation:op}=row,problems=[];
      try{if(row.id!==op.id)throw Error("Deletion journal ID changed");validateOperation(canonical,op);}
      catch(e){return [warning(id,state,e)];}
      for(const t of [...op.targets].reverse())try{reconcileTarget(t,state==="committed");}
      catch(e){problems.push(warning(id,state,e,t));}
      if(!problems.length)store.finishDeletion(id);
      return problems;
    });
    if(result.length)warnings.set(id,result);else warnings.delete(id);
    return result;
  }
  function safeReconcile(id,state) {
    try{return reconcile(id);}catch(e){const result=[warning(id,state,e)];warnings.set(id,result);return result;}
  }
  function prepare(targets) {
    if(!Array.isArray(targets)||targets.length>4096)throw Error("Invalid deletion targets");
    const id=randomUUID(),op={id,root:canonical,rootIdentity:rootIdentity(canonical),targets:targets.map((target,index)=>{
      // Allow the explicitly selected studio root itself to resolve through a
      // symlink, but never a symlinked target file/voice subdirectory.
      const original=path.resolve(target.source),initial=info(original);
      if(!initial?.isFile())throw unsafe("Protected deletion file",original);
      const source=fs.realpathSync(original);
      if(target.kind==="model"&&!samePath(original,source))throw unsafe("Protected deletion file",original);
      const stat=regular(source);
      if(!stat||!exact(stat,precise(initial))||(target.expected&&!exact(stat,target.expected)))throw unsafe("Deletion file changed",source);
      return {kind:target.kind,id:target.id,source,stage:stageName(source,id,index),identity:precise(stat)};
    })};
    validateOperation(canonical,op);return op;
  }
  function run(targets,{validate=()=>{},commit}) {
    if(!Array.isArray(targets))throw Error("Invalid deletion targets");
    const noPending=()=>{if(store.deletionOperations().length)throw Error("Deletion recovery pending");};
    if(!targets.length){store.transaction(()=>{noPending();validate();commit();});return {warnings:[]};}
    const op=prepare(targets);
    // The intent and exclusivity decision are one durable write transaction.
    // A second instance cannot insert its own operation in the pre-stage gap.
    // Revalidate metadata and observed file identities before creating intent.
    store.transaction(()=>{
      noPending();validateOperation(canonical,op);validate();
      for(const t of op.targets)if(!exact(regular(t.source),t.identity)||regular(t.stage))throw unsafe("Deletion file changed",t.source);
      store.beginDeletion(op);
    });
    try {
      store.transaction(()=>{
        const row=store.deletionOperation(op.id);
        if(row?.state!=="pending"||JSON.stringify(row.operation)!==JSON.stringify(op))throw Error("Deletion journal changed");
        validateOperation(canonical,op);validate();
        for(const target of op.targets)stageTarget(target);
        commit(); // configuration + exact voice rows + journal state, atomically
        store.commitDeletion(op.id);
      });
    }catch(e){
      // Inspect the durable outcome instead of blindly rolling back a possibly
      // committed transaction. If reconciliation itself fails, keep the journal
      // and staged data intact for the next recovery attempt.
      let row;
      try{row=store.deletionOperation(op.id);}catch(check){warnings.set(op.id,[warning(op.id,"unknown",check)]);throw Error(e.message+"; Deletion recovery pending");}
      const problems=safeReconcile(op.id,row?.state||"pending");
      if(row?.state==="committed")return {warnings:problems};
      if(problems.length)throw Error(e.message+"; Deletion recovery pending");
      throw e;
    }
    // Postcommit cleanup failure is not a failed logical deletion. The exact
    // staged files stay in the journal and are retried safely on restart.
    return {warnings:safeReconcile(op.id,"committed")};
  }
  return {
    run,
    recover(){for(const row of store.deletionOperations())safeReconcile(row.id,row.state);return [...warnings.values()].flat();},
    warnings(){const ids=new Set(store.deletionOperations().map(row=>row.id));for(const id of warnings.keys())if(!ids.has(id))warnings.delete(id);return [...warnings.values()].flat();},
    pending(){return store.deletionOperations().length>0;},
  };
}
