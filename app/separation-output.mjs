import fs from "node:fs";
import path from "node:path";
import {recordingId as idOK,recordingHash as sha,recordingPath} from "./asr-source.mjs";
import {riffMaxBytes,hashDescriptor,writeAll} from "./long-wav.mjs";
const fault=()=>Error("Could not save speech separation state"),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const maxBytes=riffMaxBytes,limit=64,maxJournal=65536;
export const separationOutputJournal="separationOutputReceipts";
const decimal=v=>typeof v==="string"&&/^\d{1,32}$/.test(v);
const keys=(value,names)=>!!value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===names.length&&names.every(k=>Object.hasOwn(value,k));
const dirMark=st=>({dev:String(st.dev),ino:String(st.ino),born:String(st.birthtimeNs)});
const fileMark=st=>({...dirMark(st),size:String(st.size),mtime:String(st.mtimeNs),ctime:String(st.ctimeNs),links:String(st.nlink)});
const validDir=x=>keys(x,["dev","ino","born"])&&decimal(x.dev)&&decimal(x.ino)&&BigInt(x.ino)>0n&&decimal(x.born);
const validFile=x=>keys(x,["dev","ino","born","size","mtime","ctime","links"])&&validDir({dev:x.dev,ino:x.ino,born:x.born})&&decimal(x.size)&&BigInt(x.size)>0n&&BigInt(x.size)<=BigInt(maxBytes)&&decimal(x.mtime)&&decimal(x.ctime)&&x.links==="1";
function valid(r){return keys(r,["version","ownerPid","ownerToken","jobId","id","root","dir","file","sha"])&&r.version===1&&Number.isSafeInteger(r.ownerPid)&&r.ownerPid>0&&r.ownerPid<=0x7fffffff&&idOK(r.ownerToken)&&idOK(r.jobId)&&idOK(r.id)&&validDir(r.root)&&validDir(r.dir)&&validFile(r.file)&&typeof r.sha==="string"&&/^[a-f0-9]{64}$/.test(r.sha);}
function receipts(store){const list=store.readSeparationOutputReceipts()??[];if(!Array.isArray(list)||list.length>limit||JSON.stringify(list).length>maxJournal||!list.every(valid)||new Set(list.map(r=>r.id)).size!==list.length)throw fault();return list;}
export function ensureSeparationCapacity(store){if(receipts(store).length>limit-2)throw fault();}
function writeReceipts(store,list){store.config(separationOutputJournal,list);if(!same(store.readSeparationOutputReceipts(),list))throw fault();}
function assertDir(dir,mark){const st=fs.lstatSync(dir,{bigint:true});if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(dir)!==dir||!same(dirMark(st),mark))throw fault();}
function assertFile(file,mark){const st=fs.lstatSync(file,{bigint:true});if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(file)!==file||!same(fileMark(st),mark))throw fault();}
function outputPath(root,r){assertDir(root,r.root);assertDir(path.join(root,"tool-outputs"),r.dir);return recordingPath(root,r.id,"tool-outputs");}
export function verifySeparationOutput(root,r){
  if(!valid(r))throw fault();const file=outputPath(root,r);assertFile(file,r.file);const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
  try{const before=fs.fstatSync(fd,{bigint:true});if(!before.isFile()||!same(fileMark(before),r.file))throw fault();const digest=hashDescriptor(fd,Number(r.file.size));
    if(!same(fileMark(fs.fstatSync(fd,{bigint:true})),r.file)||digest!==r.sha)throw fault();assertFile(file,r.file);outputPath(root,r);
  }finally{fs.closeSync(fd);}
}
function clearReceipt(root,store,r){try{
  if(!valid(r)||store.hasMedia("tool-outputs",r.id))return false;
  const file=outputPath(root,r);if(!fs.lstatSync(file,{throwIfNoEntry:false,bigint:true}))return true;
  verifySeparationOutput(root,r);outputPath(root,r);assertFile(file,r.file);if(store.hasMedia("tool-outputs",r.id))return false;fs.unlinkSync(file);return true;
}catch{return false;}}
// Recovery only for exact committed descriptor receipts, never a scan or
// a guessed path. A live process and an ambiguous/replaced/hardlinked file
// are retained. The final row commit atomically consumes both receipts.
export function recoverSeparationOutputs(root,store,isLive){try{store.transaction(()=>{const list=receipts(store),keep=[];for(const r of list){if(isLive(r)||!clearReceipt(root,store,r))keep.push(r);}if(keep.length!==list.length)writeReceipts(store,keep);});}catch{}}
export function discardSeparationOutputs(root,store,owned){try{store.transaction(()=>{const list=receipts(store),discarded=new Set();for(const r of owned){const saved=list.find(x=>x.id===r.id);if(saved&&!same(saved,r))continue;if(clearReceipt(root,store,r))discarded.add(r.id);}if(discarded.size)writeReceipts(store,list.filter(r=>!discarded.has(r.id)));});}catch{}}
export function createSeparationOutput(root,store,job,id,bytes,stage){
  const owner=stage?stage.verify(bytes,{hash:true}):null,size=owner?owner.size:bytes?.length,digest=owner?owner.sha:Buffer.isBuffer(bytes)?sha(bytes):null;
  if(!idOK(id)||!idOK(job?.id)||!idOK(job?.ownerToken)||job.ownerPid!==process.pid||!digest||!Number.isSafeInteger(size)||size<=0||size>maxBytes)throw fault();
  const prior=receipts(store);if(prior.length>=limit||prior.some(r=>r.id===id)||store.hasMedia("tool-outputs",id))throw fault();
  const dir=path.join(root,"tool-outputs"),rootIdentity=dirMark(fs.lstatSync(root,{bigint:true})),dirIdentity=dirMark(fs.lstatSync(dir,{bigint:true}));if(!validDir(rootIdentity)||!validDir(dirIdentity))throw fault();assertDir(root,rootIdentity);assertDir(dir,dirIdentity);
  const file=recordingPath(root,id,"tool-outputs"),fd=fs.openSync(file,"wx",0o600);let receipt,error;
  try{if(owner){const buf=Buffer.allocUnsafe(Math.min(size,256*1024));for(let off=0;off<size;){stage.verify(owner);const n=fs.readSync(owner.fd,buf,0,Math.min(buf.length,size-off),off);if(n<=0)throw fault();writeAll(fd,buf.subarray(0,n),off);off+=n;}stage.verify(owner);}else fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}catch(e){error=e;}
  finally{try{const st=fs.fstatSync(fd,{bigint:true});if(!st.isFile())throw fault();receipt={version:1,ownerPid:job.ownerPid,ownerToken:job.ownerToken,jobId:job.id,id,root:rootIdentity,dir:dirIdentity,file:fileMark(st),sha:digest};}catch(e){error??=e;}try{fs.closeSync(fd);}catch(e){error??=e;}}
  // On partial writes retain only if ownership cannot be established; a
  // captured fd gives a separate exact short-file receipt for cleanup.
  if(error){if(receipt&&receipt.file.links==="1"){try{assertDir(root,receipt.root);assertDir(dir,receipt.dir);assertFile(file,receipt.file);if(!store.hasMedia("tool-outputs",id))fs.unlinkSync(file);}catch{}}throw fault();}
  try{
    verifySeparationOutput(root,receipt);
    // Journal synchronously before any publication/next stage. A crash
    // before receipt commit leaves an ambiguous file, not deletable by guess.
    store.transaction(()=>{const list=receipts(store);if(list.length>=limit||list.some(r=>r.id===id)||store.hasMedia("tool-outputs",id))throw fault();verifySeparationOutput(root,receipt);writeReceipts(store,[...list,receipt]);});return receipt;
  }catch(e){discardSeparationOutputs(root,store,[receipt]);throw fault();}
}
// Caller is already in its metadata writer transaction. The new result,
// both metadata owners, and deletion of the two staging receipts commit
// together or all roll back. Never drop another attempt's journal entries.
export function consumeSeparationOutputs(store,owned){if(owned.length!==2||owned[0].id===owned[1].id)throw fault();const list=receipts(store);if(owned.some(r=>!same(list.find(x=>x.id===r.id),r)||!store.hasMedia("tool-outputs",r.id)))throw fault();writeReceipts(store,list.filter(r=>!owned.some(x=>x.id===r.id)));}
