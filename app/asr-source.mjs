import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
// Standard RIFF outer chunk length, not an application size policy.
export const standardRiffBytes=0xffffffff+8;
export const maxRecordingBytes=25*1024*1024;
export const recordingId=id=>typeof id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
export const recordingHash=bytes=>createHash("sha256").update(bytes).digest("hex");
const fault=(message,status=400)=>Object.assign(Error(message),{status});
export function recordingPath(root,id,kind="asr-inputs"){
  if(!["asr-inputs","tool-inputs","tool-outputs"].includes(kind))throw fault("Unknown recording kind",404);
  if(!recordingId(id))throw fault("Unknown transcript recording",404);
  const dir=path.join(fs.realpathSync(root),kind),stat=fs.lstatSync(dir);
  if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(dir)!==dir)throw fault("Unsafe transcription storage");
  return path.join(dir,id+".wav");
}
// Hash the already-open regular file before handing these exact bytes to the
// recognizer or backup writer. A renamed, replaced or corrupted source fails.
export function readRecording(root,item,kind="asr-inputs"){
  const changed=()=>fault("Recording changed; choose the original file again");
  let file,before;try{file=recordingPath(root,item.id,kind);before=fs.lstatSync(file);}catch{throw changed();}
  if(!before.isFile()||before.isSymbolicLink()||before.size!==item.size||item.size>maxRecordingBytes)throw changed();
  let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));}catch{throw changed();}
  try{
    const opened=fs.fstatSync(fd),same=x=>x.dev===before.dev&&x.ino===before.ino&&x.size===before.size&&x.mtimeMs===before.mtimeMs&&x.ctimeMs===before.ctimeMs;
    if(!opened.isFile()||!same(opened))throw changed();
    const bytes=Buffer.alloc(item.size);
    for(let offset=0;offset<bytes.length;){const n=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(n<=0)throw changed();offset+=n;}
    if(!same(fs.fstatSync(fd))||!same(fs.lstatSync(file))||fs.realpathSync(file)!==file||bytes.length!==item.size||recordingHash(bytes)!==item.sha)throw changed();
    return bytes;
  }catch{throw changed();}finally{fs.closeSync(fd);}
}

// ASR references a registered physical owner. Older drafts/results without
// a kind refer only to their own original ASR input, never to another kind.
export function asrSourceKind(record){
  const kind=record&&Object.hasOwn(record,"sourceKind")?record.sourceKind:"asr-inputs";
  return ["asr-inputs","tool-outputs"].includes(kind)?kind:null;
}
// New canonical outputs are exactly one 44-byte PCM16 mono header + frames.
function isolationFrames(item){const frames=(item.size-44)/2;return Number.isSafeInteger(frames)&&frames>0&&item.duration===frames/48000?frames:null;}
export const isolationSourceReceipt=({id,sha,size,rate,channels,duration})=>({id,sha,size,rate,channels,duration});
// Legacy results never carried a source digest. Require the exact new
// receipt for every new or formerly inadmissible recording; never infer one.
export function needsIsolationSourceReceipt(result,original,output=result?.output){
  return result?.sourceReceipt!==undefined||original?.size>maxRecordingBytes||original?.duration>120||output?.size>maxRecordingBytes||output?.duration>120.1;
}
export function isolationReceiptValid(r){
  return !!r&&typeof r==="object"&&!Array.isArray(r)&&Object.keys(r).length===6&&
    recordingId(r.originalId)&&typeof r.sha==="string"&&/^[a-f0-9]{64}$/.test(r.sha)&&
    Number.isSafeInteger(r.size)&&r.size>0&&r.size<=standardRiffBytes&&
    r.rate===48000&&r.channels===1&&typeof r.duration==="number"&&Number.isFinite(r.duration)&&r.duration>0&&(r.duration<=120.1&&r.size<=maxRecordingBytes||isolationFrames(r)!==null);
}
export function asrOwner(record){
  const kind=asrSourceKind(record);
  if(!kind||!recordingId(record?.sourceId))return null;
  if(kind==="tool-outputs"?!isolationReceiptValid(record.sourceReceipt):record.sourceReceipt!=null)return null;
  return {kind,id:record.sourceId};
}
// Metadata-only lineage used by ASR, backup snapshots, Library and Jobs.
// A derived output is an independent physical owner, but its isolation
// result must identify the exact registered output receipt and original
// metadata owner. The original itself need not still be playable.
export function isolatedLineage(output,result,original){
  if(!recordingId(output?.id)||output.operation!=="voice-isolation"||
      result?.id!==output.id||result.task!=="s2s"||result.operation!=="voice-isolation"||
      !recordingId(result.sourceId)||original?.id!==result.sourceId||original.operation!=="voice-isolation"||
      JSON.stringify(result.output)!==JSON.stringify(output))return null;
  const receipt={originalId:result.sourceId,sha:output.sha,size:output.size,rate:output.rate,channels:output.channels,duration:output.duration};
  if(needsIsolationSourceReceipt(result,original,output)){
    const src=isolationSourceReceipt(original),frames=Math.round(src.duration*src.rate),out=isolationFrames(output);
    if(JSON.stringify(result.sourceReceipt)!==JSON.stringify(src)||result.sourceName!==original.name||
       result.family!=="voice_isolator"||result.variant!=="Realtime"||typeof result.modelKey!=="string"||!/^[a-f0-9]{20}$/.test(result.modelKey)||
       original.time===undefined||output.time!==result.time||!Number.isSafeInteger(frames)||frames<=0||frames/src.rate!==src.duration||
       !Number.isInteger(src.rate)||src.rate<8000||src.rate>192000||![1,2].includes(src.channels)||!Number.isSafeInteger(src.size)||
       src.size<44+frames*src.channels*2||src.size>standardRiffBytes||typeof src.sha!=="string"||!/^[a-f0-9]{64}$/.test(src.sha)||
       out===null||out<Math.floor(frames*48000/src.rate)||out>Math.ceil(frames*48000/src.rate))return null;
  }
  return isolationReceiptValid(receipt)?receipt:null;
}
export function matchesIsolationReceipt(record,receipt){
  const own=asrOwner(record);
  if(!own||own.kind!=="tool-outputs"||!isolationReceiptValid(receipt))return false;
  return ["originalId","sha","size","rate","channels","duration"].every(k=>record.sourceReceipt[k]===receipt[k]);
}
