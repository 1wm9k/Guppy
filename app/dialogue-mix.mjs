import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {spawn} from "node:child_process";
import {recordingId} from "./asr-source.mjs";
import {turnAudio,pcmWave} from "./performance.mjs";

// Play All is a read-only immutable snapshot, separate from export settings.
export const dialogueMixLimit=256*1024*1024;
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const tooLarge=()=>fault("Dialogue too large",413);
const sameRevision=(a,b)=>a.isFile()&&b.isFile()&&["dev","ino","size","mtimeNs","ctimeNs","nlink"].every(k=>a[k]===b[k]);
const samePath=(a,b)=>path.relative(a,b)==="";
const abortCheck=signal=>signal?.throwIfAborted();
function validateParts(parts){
  if(!Array.isArray(parts)||!parts.length||parts.length>80||parts.some(part=>!part||typeof part!=="object"||Array.isArray(part)||Object.keys(part).length!==2||!recordingId(part.id)||!Number.isInteger(part.gap)||part.gap<0||part.gap>10000))throw fault("Invalid dialogue mix");
}
// Read the registered owner through an already-open regular descriptor. No
// path-based FFmpeg read or duration estimate of a missing/replaced source.
async function snapshotTake(root,store,id,remaining,signal){
  let handle;
  try{
    abortCheck(signal);const item=store.read("takes",id);if(item?.id!==id||item.lines?.length!==1)return null;
    const owner=JSON.stringify(item),dir=path.join(root,"takes"),file=path.join(dir,id+".wav");
    const checkDir=async()=>{const stat=await fsp.lstat(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||!samePath(dir,await fsp.realpath(dir)))throw Error("Unsafe take directory");};
    await checkDir();const before=await fsp.lstat(file,{bigint:true});if(!before.isFile()||before.isSymbolicLink()||before.size<44n)return null;
    if(before.size>BigInt(remaining))throw tooLarge();
    const noFollow=process.platform==="win32"?0:(fs.constants.O_NOFOLLOW||0),nonblock=process.platform==="win32"?0:(fs.constants.O_NONBLOCK||0);
    handle=await fsp.open(file,fs.constants.O_RDONLY|noFollow|nonblock);
    const opened=await handle.stat({bigint:true});if(!sameRevision(before,opened))return null;
    const bytes=Buffer.allocUnsafe(Number(opened.size));
    for(let offset=0;offset<bytes.length;){abortCheck(signal);const {bytesRead}=await handle.read(bytes,offset,Math.min(1024*1024,bytes.length-offset),offset);if(!bytesRead)return null;offset+=bytesRead;}
    abortCheck(signal);await checkDir();if(!sameRevision(opened,await handle.stat({bigint:true}))||!sameRevision(opened,await fsp.lstat(file,{bigint:true}))||JSON.stringify(store.read("takes",id))!==owner)return null;
    return {...turnAudio(bytes),size:bytes.length};
  }catch(e){if(signal?.aborted)throw signal.reason;if(e?.status===413)throw e;return null;}
  finally{await handle?.close().catch(()=>{});}
}
// Same FFmpeg PCM conversion as old playback, but consume captured bytes
// and count its actual output frames (including resampling rounding).
async function resample(part,rate,channels,ffmpeg,limit,signal){
  if(part.rate===rate&&part.channels===channels){if(part.pcm.length>limit)throw tooLarge();return part.pcm;}
  abortCheck(signal);
  return new Promise((resolve,reject)=>{
    const child=spawn(ffmpeg,["-nostdin","-v","error","-f","wav","-i","pipe:0","-map","0:a:0","-ar",String(rate),"-ac",String(channels),"-f","s16le","pipe:1"],{stdio:["pipe","pipe","pipe"],windowsHide:true});
    const chunks=[];let total=0,error;
    function stop(e){if(!error)error=e;try{child.kill();}catch{}}
    const onAbort=()=>stop(signal.reason||Error("Dialogue cancelled"));
    const timer=setTimeout(()=>stop(fault("Dialogue conversion timed out")),90000);
    child.once("error",()=>{error??=fault("FFmpeg unavailable for dialogue playback");});
    child.stdin.on("error",()=>stop(fault("Could not convert dialogue audio")));
    child.stderr.resume();
    child.stdout.on("data",chunk=>{if(error)return;total+=chunk.length;if(total>limit){stop(tooLarge());return;}chunks.push(chunk);});
    child.once("close",code=>{clearTimeout(timer);signal?.removeEventListener("abort",onAbort);if(error||code!==0)return reject(error||fault("Could not convert dialogue audio"));if(!total||total%(channels*2))return reject(fault("Invalid mixed dialogue audio"));resolve(Buffer.concat(chunks,total));});
    signal?.addEventListener("abort",onAbort,{once:true});if(signal?.aborted){onAbort();return;}
    child.stdin.end(pcmWave(part.pcm,part.rate,part.channels));
  });
}
export async function buildDialogueMix({root,store,parts,ffmpeg="ffmpeg",signal,limit=dialogueMixLimit}){
  validateParts(parts);abortCheck(signal);root=await fsp.realpath(root);
  const captured=[],cache=new Map();let inputBytes=0;
  for(const [index,entry] of parts.entries()){
    abortCheck(signal);
    let source=cache.get(entry.id);if(!cache.has(entry.id)){source=await snapshotTake(root,store,entry.id,limit-inputBytes,signal);cache.set(entry.id,source);}
    if(!source)continue;inputBytes+=source.size;if(inputBytes>limit)throw tooLarge();captured.push({index,gap:entry.gap,source});
  }
  if(!captured.length)throw fault("No playable dialogue lines",404);
  cache.clear();const rate=Math.max(...captured.map(x=>x.source.rate)),channels=Math.max(...captured.map(x=>x.source.channels));
  let total=0;const blocks=[],segments=[];
  for(const [i,entry] of captured.entries()){
    abortCheck(signal);
    // Omitted rows add no false interval; include the gap after an available
    // row only if another available row follows.
    const gapFrames=i<captured.length-1?Math.round(rate*entry.gap/1000):0,gapBytes=gapFrames*channels*2;
    if(total+gapBytes>=limit)throw tooLarge();
    const pcm=await resample(entry.source,rate,channels,ffmpeg,limit-total-gapBytes,signal);entry.source=null;
    const start=total/(channels*2),end=start+pcm.length/(channels*2),gapEnd=end+gapFrames;
    total+=pcm.length+gapBytes;if(total>limit)throw tooLarge();segments.push([entry.index,start,end,gapEnd]);blocks.push(pcm);if(gapBytes)blocks.push(Buffer.alloc(gapBytes));
  }
  abortCheck(signal);const frames=total/(channels*2),timeline={version:1,rate,channels,frames,segments};
  return {wav:pcmWave(Buffer.concat(blocks,total),rate,channels),timeline};
}
