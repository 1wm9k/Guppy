import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {riffMaxBytes,inspectWavDescriptor,hashDescriptor,verifyCheckedWav,writeAll,removeOwnedDescriptor,requireDisk} from "./long-wav.mjs";

const fault=message=>Object.assign(Error(message),{status:409});
const invalid=()=>Object.assign(Error("Invalid long audio response"),{status:400});
const mark=st=>({dev:st.dev,ino:st.ino,birthtimeNs:st.birthtimeNs});
const sameDir=(a,b)=>a?.dev===b?.dev&&a?.ino===b?.ino&&a?.birthtimeNs===b?.birthtimeNs;
const revision=(a,b)=>a?.isFile()&&b?.isFile()&&["dev","ino","birthtimeNs","size","mtimeNs","ctimeNs","nlink"].every(k=>a[k]===b[k]);
// Native internal windows bound graph work, not the full output/accumulator
// arrays or its JSON/base64 serialization. Budget against actual available
// RAM and cgroup limit when present; not against a fixed time or WAV size.
export function availableNativeMemory(){
  let available=os.freemem();const constrained=process.availableMemory?.();if(Number.isFinite(constrained))available=Math.min(available,constrained);
  if(process.platform==="linux")try{const max=fs.readFileSync("/sys/fs/cgroup/memory.max","utf8").trim(),used=fs.readFileSync("/sys/fs/cgroup/memory.current","utf8").trim();if(/^\d+$/.test(max)&&/^\d+$/.test(used)){const remaining=BigInt(max)-BigInt(used);available=Math.min(available,Number(remaining>0n?remaining:0n));}}catch{}
  return available;
}
export function nativeResourceBudget(root,audio,{rate,channels,lanes,accumulatorBytes}){
  const frames=Math.max(1,Math.round(audio.frames*rate/audio.rate)),fileBytes=44+(frames+1)*channels*2;
  if(fileBytes>riffMaxBytes)throw fault("Result exceeds the standard RIFF WAV format; split the recording explicitly");
  const outputBytes=fileBytes*lanes,base64Bytes=Math.ceil(outputBytes/3)*4;
  // PCM decode/resample, native output and accumulators, and conservative
  // overlapping PCM/base64/string/HTTP allocations in the pinned server.
  const estimate=audio.frames*audio.channels*8+frames*channels*8+frames*accumulatorBytes+outputBytes*3+base64Bytes*5;
  const available=availableNativeMemory();
  if(!Number.isFinite(estimate)||estimate>available*0.8)throw fault("Not enough available RAM for the native long audio operation");
  // Input copy, returned private stage, and final immutable WAVs coexist
  // during publication. Real free disk is checked before work starts.
  requireDisk(root,audio.size+2*outputBytes);return {frames,maxAudioBytes:fileBytes,estimate,available};
}
// Private exact-descriptor stage; not a media owner. Never feed an arbitrary
// user path to the native engine. Normal finish, cancellation and failure
// unlink only verified private paths. A crash may retain an unregistered
// staging directory for inspection, never a partial published WAV/result.
export function longAudioStage(root){
  const rootMark=mark(fs.lstatSync(root,{bigint:true})),dir=fs.mkdtempSync(path.join(root,".audio-run-"));let closed=false;
  const dirMark=mark(fs.lstatSync(dir,{bigint:true})),files=[];
  const verifyDir=()=>{const r=fs.lstatSync(root,{bigint:true}),d=fs.lstatSync(dir,{bigint:true});if(!r.isDirectory()||!d.isDirectory()||r.isSymbolicLink()||d.isSymbolicLink()||fs.realpathSync(root)!==root||fs.realpathSync(dir)!==dir||!sameDir(r,rootMark)||!sameDir(d,dirMark))throw fault("Could not save long audio stage");};
  try{fs.chmodSync(dir,0o700);verifyDir();}catch(e){try{fs.rmdirSync(dir);}catch{}throw e;}
  function create(name){if(closed)throw fault("Could not save long audio stage");verifyDir();const file=path.join(dir,name),fd=fs.openSync(file,"wx+",0o600),initial=fs.fstatSync(fd,{bigint:true});const owner={file,fd,mark:initial,sealed:false};files.push(owner);return owner;}
  function seal(owner,sha,size){verifyDir();fs.fsyncSync(owner.fd);const st=fs.fstatSync(owner.fd,{bigint:true});if(!st.isFile()||st.nlink!==1n||st.size!==BigInt(size)||fs.realpathSync(owner.file)!==owner.file||!revision(st,fs.lstatSync(owner.file,{bigint:true})))throw fault("Could not save long audio stage");owner.mark=st;owner.sha=sha;owner.size=size;owner.sealed=true;return owner;}
  function verify(owner,{hash=false}={}){if(closed)throw fault("Could not save long audio stage");verifyDir();if(!owner.sealed||!revision(fs.fstatSync(owner.fd,{bigint:true}),owner.mark)||!revision(fs.lstatSync(owner.file,{bigint:true}),owner.mark)||fs.realpathSync(owner.file)!==owner.file||hash&&hashDescriptor(owner.fd,owner.size)!==owner.sha)throw fault("Recording changed; choose the original file again");return owner;}
  async function input(opened,check){const owner=create("input.wav");await verifyCheckedWav(opened,{check,copyFd:owner.fd});seal(owner,opened.item.sha,opened.item.size);verify(owner,{hash:true});return owner;}
  async function normalized(opened,expectedFrames,writer,check){
    const owner=create("analysis.wav"),maxBytes=44+(expectedFrames+2)*2;if(maxBytes>riffMaxBytes)throw fault("Normalized recording exceeds the standard RIFF WAV format");
    await writer(owner.fd,check);const size=Number(fs.fstatSync(owner.fd,{bigint:true}).size),audio=inspectWavDescriptor(owner.fd,size);
    if(audio.rate!==16000||audio.channels!==1||audio.dataOffset!==44||audio.size!==44+audio.dataBytes||Math.abs(audio.frames-expectedFrames)>2||size>maxBytes)throw invalid();
    check();seal(owner,hashDescriptor(owner.fd,size),size);owner.audio=audio;verify(owner,{hash:true});opened.check();return owner;
  }
  function audio(index,expect){const owner=create(`output-${index}.wav`),hash=createHash("sha256");let size=0,carry="",finished=false;
    function decode(text,final=false){if(finished||typeof text!=="string"||!/^[A-Za-z0-9+/=]*$/.test(text))throw invalid();const joined=carry+text;let count=final?joined.length:joined.length-joined.length%4;
      if(!final){const padding=joined.indexOf("=");if(padding>=0)count=Math.min(count,padding-padding%4);}
      if(final&&count%4||(!final&&joined.length-count>4))throw invalid();const head=joined.slice(0,count);carry=joined.slice(count);
      if(head){const bytes=Buffer.from(head,"base64");if(bytes.toString("base64")!==head||size+bytes.length>expect)throw invalid();writeAll(owner.fd,bytes,size);hash.update(bytes);size+=bytes.length;}
      if(final){if(carry||!size)throw invalid();finished=true;seal(owner,hash.digest("hex"),size);verify(owner);owner.audio=inspectWavDescriptor(owner.fd,size);return owner;}
    }
    return {write:part=>decode(part),finish:()=>decode("",true)};
  }
  // The native engine may still be reading its private input after a
  // transport failure. Close Guppy's descriptors without unlinking that
  // exact input. Only the matching explicit engine-idle ACK can clean it
  // in this process. A hard crash retains an unregistered private stage,
  // never guesses an owner or publishes it as media.
  function close({retainInput=false}={}){if(closed)return;let retained;
    for(const f of files){try{verifyDir();const st=fs.fstatSync(f.fd,{bigint:true});if(!f.sealed&&sameDir(st,f.mark)&&st.isFile()&&st.nlink===1n)f.mark=st;}catch{}try{fs.closeSync(f.fd);}catch{}
      if(retainInput===f||retainInput===true&&path.basename(f.file)==="input.wav"){retained=f;continue;}
      try{verifyDir();removeOwnedDescriptor(f.file,f.mark);}catch{}}
    const cleanup=()=>{try{verifyDir();if(retained)removeOwnedDescriptor(retained.file,retained.mark);if(fs.readdirSync(dir).length===0)fs.rmdirSync(dir);}catch{}};
    closed=true;if(!retained){cleanup();return;}return cleanup;
  }
  return {input,normalized,audio,verify,close};
}
// The pinned /run writes PCM16 WAVs as simple JSON base64 string values named
// "audio". Stream only those strings to disk; ordinary metadata JSON is
// retained under an explicit small bound. JSON syntax/allowed fields, exact
// lane count, base64 canonical form, WAV geometry/hash are all checked before
// publication. No regex scans an entire large result and no huge JSON string.
export async function readStagedNativeAudio(response,stage,{maxFiles,maxAudioBytes,check=()=>{},onDiscard=()=>{},onProgress=()=>{},onComplete=()=>{}}){
  const reader=response.body?.getReader();if(!reader)throw fault(GENERATION_STOP_UNCONFIRMED);const decoder=new TextDecoder("utf-8",{fatal:true});let metadata="",state="normal",stringStart=0,escaped=false,keyCandidate=false,audioNext=false,sink=null,index=0;const outputs=[];
  const add=s=>{metadata+=s;if(metadata.length>256*1024)throw invalid();};
  function consume(text){for(let i=0;i<text.length;){
    if(state==="audio"){const stop=text.indexOf('"',i);if(stop<0){sink.write(text.slice(i));return;}sink.write(text.slice(i,stop));const file=sink.finish();outputs.push(file);add(JSON.stringify({guppyStage:index-1}));sink=null;state="normal";i=stop+1;continue;}
    const ch=text[i++];if(state==="string"){add(ch);if(escaped){escaped=false;continue;}if(ch==="\\"){escaped=true;continue;}if(ch==='"'){let name;try{name=JSON.parse(metadata.slice(stringStart));}catch{throw invalid();}keyCandidate=name==="audio";state="normal";}continue;}
    if(/\s/.test(ch)){add(ch);continue;}
    if(audioNext){audioNext=false;if(ch==='"'){if(index>=maxFiles)throw invalid();sink=stage.audio(index++,maxAudioBytes);state="audio";continue;}}
    if(ch===":"&&keyCandidate){audioNext=true;keyCandidate=false;add(ch);continue;}
    keyCandidate=false;if(ch==='"'){stringStart=metadata.length;state="string";}add(ch);
  }}
  await consumeNativeBody(response,reader,{check,consume(value){for(let off=0;off<value.byteLength;off+=65536){check();consume(decoder.decode(value.subarray(off,off+65536),{stream:true}));}},onDiscard,onProgress,onComplete});
  consume(decoder.decode());check();if(state!=="normal"||sink)throw invalid();let raw;try{raw=JSON.parse(metadata);}catch{throw invalid();}return {raw,outputs};
}
// Distinguish application rejection from transport completion. Once a
// native producer owns a request, Cancel or parsing failure stops all
// staging/decoding but must never cancel the response reader. Discard its
// remaining chunks in bounded memory until genuine EOF. A broken transport
// is not EOF and cannot release the durable native-ownership receipt.
async function consumeNativeBody(response,reader,{check=()=>{},consume=()=>{},onDiscard=()=>{},onProgress=()=>{},onComplete=()=>{}}={}){
  let rejected;
  const reject=e=>{if(!rejected){rejected=e;onDiscard();}};
  try{
    for(;;){
      if(!rejected)try{check();}catch(e){reject(e);}
      let part;try{part=await reader.read();}catch{throw fault(GENERATION_STOP_UNCONFIRMED);}
      if(part.done)break;onProgress();
      if(!rejected)try{check();consume(part.value);}catch(e){reject(e);}
    }
    if(response.complete&&response.complete()!==true)throw fault(GENERATION_STOP_UNCONFIRMED);
    onComplete();if(rejected)throw rejected;
  }finally{reader.releaseLock();}
}
// The native returns text/timestamps/intervals as JSON. This is metadata,
// not sampled audio. Hold only a resource-bounded response and stop parsing
// on rejection/cancel, but still drain genuine native EOF.
export async function readNativeMetadata(response,maxBytes,options){
  const reader=response.body?.getReader();if(!reader)throw fault(GENERATION_STOP_UNCONFIRMED);
  let length=0,constraints=[],block,used=0;const bad=()=>Object.assign(Error("Native result metadata exceeds available memory"),{status:409});
  await consumeNativeBody(response,reader,{...options,consume(value){length+=value.byteLength;if(length>maxBytes)throw bad();for(let at=0;at<value.byteLength;){if(!block)block=Buffer.allocUnsafe(Math.min(64*1024,maxBytes));const n=Math.min(block.length-used,value.byteLength-at);block.set(value.subarray(at,at+n),used);at+=n;used+=n;if(used===block.length){constraints.push(block);block=undefined;used=0;}}},onDiscard(){constraints=[];block=undefined;options.onDiscard?.();}});
  if(block&&used)constraints.push(block.subarray(0,used));
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(constraints,length)));}catch{throw invalid();}
}
export async function drainNativeResponse(response,options){
  const reader=response.body?.getReader();if(!reader)throw fault(GENERATION_STOP_UNCONFIRMED);
  options.onDiscard();await consumeNativeBody(response,reader,options);
}
// Only a discarded/cancelled request with *no transport progress* receives
// an idle watchdog; normal long inference has no time/duration cap. Expiry
// interrupts Guppy's transport, not the native computation, and requires
// the same durable uncertainty/explicit engine-idle recovery as disconnect.
export function nativeDiscardWatchdog({idleMs=300000}={}){
  const controller=new AbortController();let timer,discarding=false;
  const arm=()=>{clearTimeout(timer);if(discarding&&!controller.signal.aborted){timer=setTimeout(()=>controller.abort(),idleMs);timer.unref?.();}};
  return {signal:controller.signal,discard(){discarding=true;arm();},progress(){if(discarding)arm();},complete(){discarding=false;clearTimeout(timer);},close(){discarding=false;clearTimeout(timer);}};
}
export function stagedAudioOwner(stage,outputs,marker,{rate,channels,frames}){
  if(!marker||typeof marker!=="object"||Array.isArray(marker)||Object.keys(marker).length!==1||!Number.isSafeInteger(marker.guppyStage)||marker.guppyStage<0||marker.guppyStage>=outputs.length)throw invalid();
  const owner=outputs[marker.guppyStage];stage.verify(owner,{hash:true});const a=owner.audio;
  if(a.rate!==rate||a.channels!==channels||a.dataOffset!==44||a.size!==44+a.dataBytes||Math.abs(a.frames-frames)>1)throw invalid();return owner;
}

// Native task is a single local offline request. The HTTP client must not
// impose the generic fetch client's fixed response-header timeout while a
// long model is still computing. No retries, redirects or cancellation of
// an in-flight native inference; cancellation discards only its result.
export async function nativeLongFetch(base,body,{signal}={}){
  const {request}=await import("node:http"),{Readable}=await import("node:stream");
  const url=new URL(base+"/v1/tasks/run");
  if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||url.pathname!=="/v1/tasks/run"||url.username||url.password||url.search||url.hash)throw fault("Native long audio requires a locally managed engine");
  const payload=Buffer.from(JSON.stringify(body));
  return new Promise((resolve,reject)=>{
    const req=request(url,{method:"POST",headers:{"Content-Type":"application/json","Content-Length":payload.length},agent:false,timeout:0,signal},res=>{
      resolve({ok:res.statusCode>=200&&res.statusCode<300,body:Readable.toWeb(res,{strategy:{highWaterMark:256*1024,size:chunk=>chunk.byteLength}}),complete:()=>res.complete&&!res.aborted});
    });req.on("error",reject);req.end(payload);
  });
}
export function parseLongNative(stage,decoded,geometry,lanes){
  const {raw,outputs}=decoded,fields=(x,keys)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.includes(k));
  let owners;const rate=geometry.rate,channels=geometry.channels;
  if(lanes){
    if(!fields(raw,["named_audio_outputs","timing"])||!Array.isArray(raw.named_audio_outputs)||raw.named_audio_outputs.length!==lanes.length||outputs.length!==lanes.length)throw invalid();
    const found=new Map();for(const x of raw.named_audio_outputs){if(!fields(x,["id","audio","sample_rate","channels"])||!lanes.includes(x.id)||found.has(x.id)||x.sample_rate!==rate||x.channels!==channels)throw invalid();found.set(x.id,stagedAudioOwner(stage,outputs,x.audio,geometry));}
    owners=lanes.map(lane=>found.get(lane));if(new Set(owners).size!==lanes.length||owners.some(x=>x.audio.frames!==owners[0].audio.frames))throw invalid();
  }else{
    if(!fields(raw,["audio","sample_rate","channels","timing"])||outputs.length!==1||raw.sample_rate!==rate||raw.channels!==channels)throw invalid();
    owners=[stagedAudioOwner(stage,outputs,raw.audio,geometry)];
  }
  const timing={};if(raw.timing!==undefined&&raw.timing!==null){if(!raw.timing||typeof raw.timing!=="object"||Array.isArray(raw.timing))throw invalid();if(typeof raw.timing.wall_ms==="number"&&Number.isFinite(raw.timing.wall_ms)&&raw.timing.wall_ms>=0)timing.wall_ms=raw.timing.wall_ms;}
  return {owners,...(Object.keys(timing).length?{timing}:{})};
}
