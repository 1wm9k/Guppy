import fs from "node:fs";
import path from "node:path";
import {createHash,randomUUID} from "node:crypto";
import {setImmediate as yieldIO} from "node:timers/promises";
import {recordingPath,maxRecordingBytes,standardRiffBytes} from "./asr-source.mjs";

// Standard RIFF WAV has a uint32 outer chunk length. RF64 is not supported
// by the pinned PCM16 parser. This is a format limit, not a duration policy.
export const riffMaxBytes=standardRiffBytes;
export const longAudioOperation=op=>op==="speech-separation"||op==="audio-restoration"||op==="voice-isolation"||op==="forced-alignment"||op==="voice-conversion";
// Scoped to file-backed tasks whose long transport has been implemented.
export const longWavOwner=(item,kind)=>kind==="asr-inputs"||kind==="tool-inputs"&&(longAudioOperation(item?.operation)||["speech-detection","speaker-diarization"].includes(item?.operation))||kind==="tool-outputs"&&longAudioOperation(item?.operation);
export const recordingSizeLimit=(item,kind)=>longWavOwner(item,kind)?riffMaxBytes:maxRecordingBytes;
const flags=fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0),block=256*1024;
const changed=()=>Object.assign(Error("Recording changed; choose the original file again"),{status:409});
const invalid=()=>Object.assign(Error("Choose a valid PCM16 WAV recording"),{status:400});
const same=(a,b)=>a?.isFile()&&b?.isFile()&&["dev","ino","birthtimeNs","size","mtimeNs","ctimeNs","nlink"].every(k=>a[k]===b[k]);
const identity=(a,b)=>a?.isFile()&&b?.isFile()&&["dev","ino","birthtimeNs","nlink"].every(k=>a[k]===b[k]);
function exact(fd,n,position){const buf=Buffer.alloc(n);for(let off=0;off<n;){const got=fs.readSync(fd,buf,off,n-off,position+off);if(got<=0)throw changed();off+=got;}return buf;}
export function inspectWavDescriptor(fd,size){
  if(!Number.isSafeInteger(size)||size<44||size>riffMaxBytes)throw invalid();
  const h=exact(fd,12,0);if(h.toString("ascii",0,4)!=="RIFF"||h.toString("ascii",8,12)!=="WAVE"||h.readUInt32LE(4)!==size-8)throw invalid();
  let fmt,data;
  for(let offset=12;offset<size;){if(offset+8>size)throw invalid();const h=exact(fd,8,offset),key=h.toString("ascii",0,4),len=h.readUInt32LE(4),start=offset+8,end=start+len,next=end+(len%2);if(next>size)throw invalid();
    if(key==="fmt "){if(fmt||len<16)throw invalid();fmt=exact(fd,16,start);}
    else if(key==="data"){if(data||!len)throw invalid();data={offset:start,bytes:len};}
    offset=next;
  }
  if(!fmt||!data||fmt.readUInt16LE(0)!==1||fmt.readUInt16LE(14)!==16)throw invalid();const channels=fmt.readUInt16LE(2),rate=fmt.readUInt32LE(4);
  if(![1,2].includes(channels)||rate<8000||rate>192000||fmt.readUInt16LE(12)!==channels*2||fmt.readUInt32LE(8)!==rate*channels*2||data.bytes%(channels*2))throw invalid();
  const frames=data.bytes/(channels*2);return {size,rate,channels,frames,duration:frames/rate,dataOffset:data.offset,dataBytes:data.bytes};
}
export function openCheckedWav(root,item,kind,{singleLink=false,outputRate,outputChannels}={}){
  let fd,file,before;
  try{
    if(!Number.isSafeInteger(item?.size)||item.size<=0||item.size>recordingSizeLimit(item,kind)||typeof item.sha!=="string"||!/^[a-f0-9]{64}$/.test(item.sha))throw changed();
    file=recordingPath(root,item.id,kind);before=fs.lstatSync(file,{bigint:true});if(!before.isFile()||before.isSymbolicLink()||before.size!==BigInt(item.size)||singleLink&&(before.nlink!==1n||before.ino===0n))throw changed();
    fd=fs.openSync(file,flags);const check=()=>{if(!same(fs.fstatSync(fd,{bigint:true}),before)||!same(fs.lstatSync(file,{bigint:true}),before)||fs.realpathSync(file)!==file)throw changed();};check();
    const audio=inspectWavDescriptor(fd,item.size);if(audio.rate!==item.rate||audio.channels!==item.channels||audio.duration!==item.duration||item.frames!==undefined&&audio.frames!==item.frames)throw changed();
    if(outputRate!==undefined&&(audio.rate!==outputRate||audio.channels!==outputChannels||audio.dataOffset!==44||audio.size!==44+audio.dataBytes))throw changed();check();
    let closed=false;return {fd,file,item,audio,check,close(){if(!closed){closed=true;fs.closeSync(fd);}}};
  }catch{if(fd!==undefined)try{fs.closeSync(fd);}catch{}throw changed();}
}
// All hash/transfer operations use the existing descriptor and bounded
// buffers, not a Buffer of the entire recording. Async copy/hash yields to
// the server so a long check can observe a cancelled/detached request.
export function hashDescriptor(fd,size){const hash=createHash("sha256"),buf=Buffer.allocUnsafe(Math.min(size,block));for(let off=0;off<size;){const n=fs.readSync(fd,buf,0,Math.min(buf.length,size-off),off);if(n<=0)throw changed();hash.update(buf.subarray(0,n));off+=n;}return hash.digest("hex");}
export function verifyCheckedWavSync(opened){opened.check();if(hashDescriptor(opened.fd,opened.item.size)!==opened.item.sha)throw changed();opened.check();return opened.audio;}
export async function verifyCheckedWav(opened,{check=()=>{},copyFd}={}){
  const hash=createHash("sha256"),buf=Buffer.allocUnsafe(Math.min(opened.item.size,block));let yielded=0;
  for(let off=0;off<opened.item.size;){check();opened.check();const n=fs.readSync(opened.fd,buf,0,Math.min(buf.length,opened.item.size-off),off);if(n<=0)throw changed();const part=buf.subarray(0,n);hash.update(part);if(copyFd!==undefined)writeAll(copyFd,part,off);off+=n;if((yielded+=n)>=4*1024*1024){yielded=0;await yieldIO();}}
  check();opened.check();if(hash.digest("hex")!==opened.item.sha)throw changed();return opened.audio;
}
export function writeAll(fd,bytes,position=null){for(let off=0;off<bytes.length;){const n=fs.writeSync(fd,bytes,off,bytes.length-off,position===null?null:position+off);if(n<=0)throw Error("Could not save audio file");off+=n;}}
export function containsSignal(fd,audio){const buf=Buffer.allocUnsafe(Math.min(block,audio.dataBytes));for(let off=0;off<audio.dataBytes;){const n=fs.readSync(fd,buf,0,Math.min(buf.length,audio.dataBytes-off),audio.dataOffset+off);if(n<=0)throw changed();if(buf.subarray(0,n).some(x=>x!==0))return true;off+=n;}return false;}
export function removeOwnedDescriptor(file,mark,{allowPartial=false}={}){try{const st=fs.lstatSync(file,{bigint:true});if(st.isSymbolicLink()||st.nlink!==1n||!(allowPartial?identity(st,mark):same(st,mark))||fs.realpathSync(file)!==file)return false;fs.unlinkSync(file);return true;}catch{return false;}}
const availableDisk=dir=>{try{const s=fs.statfsSync(dir,{bigint:true});return s.bavail*s.bsize;}catch{return null;}};
export function requireDisk(dir,bytes){const free=availableDisk(dir);if(free!==null&&free<BigInt(bytes))throw Object.assign(Error("Not enough disk space for the recording and result"),{status:409});}
// Browser's binary body is streamed into one exclusively created, initially
// unregistered input. A draft/row CAS owned by the caller is the only means
// of publishing it. Ordinary cancellation/rejection removes only that exact
// inode, never a substituted path or a committed input.
export async function receiveWav(root,store,kind,operation,name,request,{check=()=>{},validate=()=>{},contentLength}={}){
  if(contentLength!==undefined&&(!Number.isSafeInteger(contentLength)||contentLength<44||contentLength>riffMaxBytes))throw invalid();
  const id=randomUUID(),file=recordingPath(root,id,kind);if(contentLength!==undefined)requireDisk(path.dirname(file),contentLength);
  let fd,mark,published=false,bytes=0;
  try{
    check();fd=fs.openSync(file,"wx+",0o600);mark=fs.fstatSync(fd,{bigint:true});const hash=createHash("sha256");
    for await(const chunk of request){check();if(request.aborted)throw changed();if(!Buffer.isBuffer(chunk)||bytes+chunk.length>riffMaxBytes||contentLength!==undefined&&bytes+chunk.length>contentLength)throw invalid();writeAll(fd,chunk,bytes);hash.update(chunk);bytes+=chunk.length;}
    if(request.aborted||contentLength!==undefined&&bytes!==contentLength)throw changed();fs.fsyncSync(fd);mark=fs.fstatSync(fd,{bigint:true});if(!mark.isFile()||mark.nlink!==1n||mark.size!==BigInt(bytes)||fs.realpathSync(file)!==file||!same(fs.lstatSync(file,{bigint:true}),mark))throw changed();
    const audio=inspectWavDescriptor(fd,bytes);validate(fd,audio);if(!same(fs.fstatSync(fd,{bigint:true}),mark)||!same(fs.lstatSync(file,{bigint:true}),mark))throw changed();
    const item={id,...(operation?{operation}:{}),name:(typeof name==="string"?name.replace(/[\\/\u0000-\u001f]/g,"_").slice(0,200).trim():"")||"Recording.wav",time:Date.now(),size:bytes,sha:hash.digest("hex"),rate:audio.rate,channels:audio.channels,duration:audio.duration};
    if(hashDescriptor(fd,bytes)!==item.sha)throw changed();
    const guard=(verifySelection=true)=>{if(verifySelection)check();if(!same(fs.fstatSync(fd,{bigint:true}),mark)||!same(fs.lstatSync(file,{bigint:true}),mark)||fs.realpathSync(file)!==file)throw changed();};
    return {item,guard,complete(){published=true;},close(){try{fs.closeSync(fd);}catch{}fd=undefined;if(!published)try{if(!store.hasMedia(kind,id))removeOwnedDescriptor(file,mark);}catch{}}};
  }catch(e){if(fd!==undefined){try{const current=fs.fstatSync(fd,{bigint:true});if(identity(current,mark))mark=current;}catch{}try{fs.closeSync(fd);}catch{}}if(mark)try{if(!store.hasMedia(kind,id))removeOwnedDescriptor(file,mark);}catch{}throw e.code==="ENOSPC"?Object.assign(Error("Not enough disk space for the recording and result"),{status:409}):e;}
}
