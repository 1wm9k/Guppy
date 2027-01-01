import fs from "node:fs";
import path from "node:path";
import {recordingId as idOK,recordingHash as sha,maxRecordingBytes} from "./asr-source.mjs";
const fault=message=>Error(message),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const fileRevision=(a,b)=>a?.isFile()&&b?.isFile()&&a.ino===b.ino&&a.dev===b.dev&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
export function ownedFile(file,receipt){const now=fs.lstatSync(file,{bigint:true});if(now.isSymbolicLink()||!fileRevision(now,receipt)||fs.realpathSync(file)!==file)throw fault("Voice conversion recording changed");}
export function removeOwned(file,receipt){try{ownedFile(file,receipt);fs.unlinkSync(file);}catch{}}
// Bind ownership to the file descriptor, not a path snapshot after close.
export function exclusive(file,bytes){
  const fd=fs.openSync(file,"wx",0o600);let receipt,error;
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}catch(e){error=e;}
  finally{try{receipt=fs.fstatSync(fd,{bigint:true});}catch(e){error??=e;}try{fs.closeSync(fd);}catch(e){error??=e;}}
  if(error){if(receipt)removeOwned(file,receipt);throw error;}
  ownedFile(file,receipt);return receipt;
}
// This small, private journal is independent of the editable job draft. A
// detached attempt still owns its staged copy. Only fixed generated names
// can be reconstructed, not arbitrary paths. No directory scan/recursive
// deletion, and no removal based on a filename or a PID alone.
export const conversionTargetJournal="conversionTargetReceipts";
const limit=64,maxJournal=65536,activeTargets=new Set();let exitHook=false;
const decimal=v=>typeof v==="string"&&/^\d{1,32}$/.test(v);
const keys=(value,names)=>!!value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).length===names.length&&names.every(k=>Object.hasOwn(value,k));
function directoryMark(st){return {dev:String(st.dev),ino:String(st.ino),born:String(st.birthtimeNs)};}
function fileMark(st){return {...directoryMark(st),size:String(st.size),mtime:String(st.mtimeNs),ctime:String(st.ctimeNs),links:String(st.nlink)};}
function directoryValid(mark){return keys(mark,["dev","ino","born"])&&decimal(mark.dev)&&decimal(mark.ino)&&BigInt(mark.ino)>0n&&decimal(mark.born);}
function fileValid(mark){return keys(mark,["dev","ino","born","size","mtime","ctime","links"])&&directoryValid({dev:mark.dev,ino:mark.ino,born:mark.born})&&decimal(mark.size)&&BigInt(mark.size)>0n&&BigInt(mark.size)<=BigInt(maxRecordingBytes)&&decimal(mark.mtime)&&decimal(mark.ctime)&&mark.links==="1";}
function valid(r){return keys(r,["version","ownerPid","ownerToken","jobId","root","dir","file","sha"])&&r.version===1&&Number.isSafeInteger(r.ownerPid)&&r.ownerPid>0&&r.ownerPid<=0x7fffffff&&idOK(r.ownerToken)&&idOK(r.jobId)&&directoryValid(r.root)&&directoryValid(r.dir)&&fileValid(r.file)&&typeof r.sha==="string"&&/^[a-f0-9]{64}$/.test(r.sha);}
function receipts(store){const list=store.readConversionTargetReceipts()??[];if(!Array.isArray(list)||list.length>limit||JSON.stringify(list).length>maxJournal||!list.every(valid)||new Set(list.map(r=>r.ownerToken)).size!==list.length)throw fault("Could not save voice conversion state");return list;}
function writeReceipts(store,list){store.config(conversionTargetJournal,list);if(!same(store.readConversionTargetReceipts(),list))throw fault("Could not save voice conversion state");}
const stageDirectory=(root,token)=>path.join(root,".conversion-target-"+token);
function assertDir(dir,mark){const st=fs.lstatSync(dir,{bigint:true});if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync(dir)!==dir||!same(directoryMark(st),mark))throw fault("Voice conversion reference changed");}
function assertFile(file,mark){const st=fs.lstatSync(file,{bigint:true});if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(file)!==file||!same(fileMark(st),mark))throw fault("Voice conversion reference changed");}
function assertDigest(file,receipt){
  assertFile(file,receipt.file);const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
  try{const before=fs.fstatSync(fd,{bigint:true});if(!before.isFile()||!same(fileMark(before),receipt.file))throw fault("Voice conversion reference changed");const bytes=Buffer.alloc(Number(receipt.file.size));
    for(let offset=0;offset<bytes.length;){const n=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(n<=0)throw fault("Voice conversion reference changed");offset+=n;}
    if(!same(fileMark(fs.fstatSync(fd,{bigint:true})),receipt.file)||sha(bytes)!==receipt.sha)throw fault("Voice conversion reference changed");assertFile(file,receipt.file);
  }finally{fs.closeSync(fd);}
}
// Return true only if the owned target is already gone or was removed. An
// unrelated replacement, hard link, unsafe parent, or ambiguous receipt is
// retained. Remove an empty directory only if its own identity still matches.
function clearReceipt(root,r){try{
  if(!valid(r))return false;assertDir(root,r.root);const dir=stageDirectory(root,r.ownerToken),file=path.join(dir,"target.wav");
  if(!fs.lstatSync(dir,{throwIfNoEntry:false,bigint:true}))return true;assertDir(dir,r.dir);
  if(fs.lstatSync(file,{throwIfNoEntry:false,bigint:true})){
    assertDigest(file,r);assertDir(root,r.root);assertDir(dir,r.dir);assertFile(file,r.file);fs.unlinkSync(file);
  }
  // No need to remove unrelated entries if someone added them to the directory.
  try{assertDir(root,r.root);assertDir(dir,r.dir);if(!fs.readdirSync(dir).length)fs.rmdirSync(dir);}catch{}
  return true;
}catch{return false;}}
function forgetReceipt(store,r){try{store.transaction(()=>{const list=receipts(store),match=list.find(x=>x.ownerToken===r.ownerToken);if(same(match,r))writeReceipts(store,list.filter(x=>x.ownerToken!==r.ownerToken));});}catch{}}
export function recoverConversionTargets(root,store,isLive){
  // A malformed/corrupt journal is not permission to remove anything, and
  // must not prevent unrelated Studio workflows from starting.
  try{store.transaction(()=>{const list=receipts(store),keep=[];for(const r of list){if(isLive(r)||!clearReceipt(root,r))keep.push(r);}if(keep.length!==list.length)writeReceipts(store,keep);});}catch{}
}
function rememberExit(clear){activeTargets.add(clear);if(!exitHook){exitHook=true;process.once("exit",()=>{for(const cleanup of activeTargets)try{cleanup();}catch{}});}}
export function privateTarget(root,store,job,bytes){
  if(!idOK(job?.id)||!idOK(job?.ownerToken)||job.ownerPid!==process.pid||!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>maxRecordingBytes)throw fault("Could not save voice conversion state");
  // Check journal bounds before allocating another copy. Later append is CAS
  // under the SQLite writer transaction, so concurrent jobs cannot overwrite it.
  const prior=receipts(store);if(prior.length>=limit||prior.some(r=>r.ownerToken===job.ownerToken))throw fault("Could not save voice conversion state");
  const rootMark=directoryMark(fs.lstatSync(root,{bigint:true})),dir=stageDirectory(root,job.ownerToken),file=path.join(dir,"target.wav");if(!directoryValid(rootMark))throw fault("Could not save voice conversion state");assertDir(root,rootMark);
  fs.mkdirSync(dir,{mode:0o700});const dirMark=directoryMark(fs.lstatSync(dir,{bigint:true}));let receipt;
  const clear=()=>{activeTargets.delete(clear);if(receipt){if(clearReceipt(root,receipt))forgetReceipt(store,receipt);}else try{assertDir(root,rootMark);assertDir(dir,dirMark);if(!fs.readdirSync(dir).length)fs.rmdirSync(dir);}catch{}};
  try{
    assertDir(root,rootMark);assertDir(dir,dirMark);const opened=exclusive(file,bytes);receipt={version:1,ownerPid:job.ownerPid,ownerToken:job.ownerToken,jobId:job.id,root:rootMark,dir:dirMark,file:fileMark(opened),sha:sha(bytes)};
    if(!valid(receipt)){removeOwned(file,opened);receipt=undefined;throw fault("Could not save voice conversion state");}
    rememberExit(clear);
    // The full exact receipt must commit before the native process sees the
    // path. On a crash before that point, an unproven partial path is retained
    // rather than guessed/deleted on restart.
    store.transaction(()=>{const list=receipts(store);if(list.length>=limit||list.some(r=>r.ownerToken===job.ownerToken))throw fault("Could not save voice conversion state");assertDir(root,rootMark);assertDir(dir,dirMark);assertFile(file,receipt.file);writeReceipts(store,[...list,receipt]);});
    return {file,verify:()=>{assertDir(root,rootMark);assertDir(dir,dirMark);assertFile(file,receipt.file);},clear};
  }catch(e){clear();throw e;}
}
