import {generationRecovery} from "./tts/generation-recovery.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {openCheckedWav,verifyCheckedWav,receiveWav} from "./long-wav.mjs";
import {longAudioStage,nativeLongFetch,readNativeMetadata,drainNativeResponse,nativeDiscardWatchdog} from "./long-audio-stage.mjs";
import {analysisResourceBudget,normalizeLongWav} from "./long-analysis.mjs";
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {recordingId as idOK,recordingHash as sha,recordingPath,readRecording,maxRecordingBytes} from "./asr-source.mjs";
import {uploadedWav} from "./asr.mjs";
import {turnAudio,pcmWave} from "./performance.mjs";
import {pulseVadProfile,diarProfile} from "./model-profiles.mjs";
import {fileTaskLifecycle} from "./file-task-lifecycle.mjs";

// A specific verified task, not a generic arbitrary engine-option interface.
const kinds={inputs:"tool-inputs",results:"tool-results"};
export const diarMaxSeconds=120;
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const rate=16000,maxFrames=rate*600,maxSpans=20000;
const integer=n=>Number.isSafeInteger(n)&&n>=0,finite=n=>typeof n==="number"&&Number.isFinite(n);
function known(store,kind,id){
  if(!idOK(id))throw fault("Unknown audio tool recording",404);
  try{const item=store.read(kind,id);if(item.id===id)return item;}catch{}
  throw fault("Unknown audio tool recording",404);
}
// Retain the original bytes. Only this bounded in-memory analysis input is
// converted to 16 kHz mono. Raw PCM avoids non-seekable WAV header issues.
export async function normalizeVadWav(bytes,ffmpeg="ffmpeg"){
  const wav=turnAudio(bytes),sourceFrames=wav.pcm.length/(2*wav.channels);
  if(wav.rate===rate&&wav.channels===1){if(sourceFrames>maxFrames)throw fault("Recording must be at most 10 minutes");return {wav:pcmWave(wav.pcm,rate),frames:sourceFrames};}
  const expected=Math.round(sourceFrames*rate/wav.rate),limit=2*Math.min(maxFrames,expected+2);
  if(expected<1||expected>maxFrames)throw fault("Invalid recording duration");
  const pcm=await new Promise((resolve,reject)=>{
    const child=spawn(ffmpeg,["-v","error","-nostdin","-f","wav","-i","pipe:0","-map","0:a:0","-ac","1","-ar",String(rate),"-f","s16le","-acodec","pcm_s16le","pipe:1"],{stdio:["pipe","pipe","pipe"],windowsHide:true});
    const chunks=[];let total=0,error;
    function stop(e){if(!error)error=e;child.kill();}
    const timer=setTimeout(()=>stop(fault("Audio conversion timed out")),60000);
    child.once("error",()=>{error=fault("FFmpeg unavailable; choose a 16 kHz mono WAV or repair runtime");});
    child.stdin.on("error",()=>stop(fault("Could not convert audio to 16 kHz mono")));
    child.stdout.on("data",chunk=>{if(error)return;total+=chunk.length;if(total>limit){stop(fault("Unexpected converted audio length"));return;}chunks.push(chunk);});
    child.stderr.on("data",()=>{});
    child.once("close",code=>{clearTimeout(timer);if(error||code!==0)return reject(error||fault("Could not convert audio to 16 kHz mono"));resolve(Buffer.concat(chunks,total));});
    child.stdin.end(bytes);
  });
  const frames=pcm.length/2;
  if(!Number.isInteger(frames)||frames<1||frames>maxFrames||Math.abs(frames-expected)>2)throw fault("Unexpected converted audio length");
  return {wav:pcmWave(pcm,rate),frames};
}
// Pinned PulseVAD generic task omits sample_rate even on real nonempty
// segments. Its fixed 16 kHz documented analysis clock is independently
// verified by normalizeVadWav. Do not fabricate a native sample_rate field.
export function vadDetails(raw,frames,{long=false}={}){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||!integer(frames)||!frames||!long&&frames>maxFrames)throw fault("Invalid speech detection response");
  if(["text","audio","words","speaker_turns","named_audio_outputs","artifacts","custom_schema_output"].some(k=>raw[k]!==undefined))throw fault("Unexpected speech detection output");
  if(raw.timing!==undefined&&raw.timing!==null&&(typeof raw.timing!=="object"||Array.isArray(raw.timing)))throw fault("Invalid speech detection response");
  const out={};
  if(raw.sample_rate!==undefined){if(raw.sample_rate!==rate)throw fault("Invalid speech detection sample rate");out.sample_rate=raw.sample_rate;}
  if(raw.segments!==undefined){
    if(!Array.isArray(raw.segments)||raw.segments.length>(long?frames:maxSpans))throw fault("Invalid speech segments");
    let last=0;
    out.segments=raw.segments.map(span=>{
      if(!span||!integer(span.start_sample)||!integer(span.end_sample)||span.start_sample<last||span.end_sample<=span.start_sample||span.end_sample>frames||span.text!==undefined)throw fault("Invalid speech segments");
      const row={start_sample:span.start_sample,end_sample:span.end_sample};
      if(span.confidence!==undefined){if(!finite(span.confidence)||span.confidence<0||span.confidence>1)throw fault("Invalid speech segments");row.confidence=span.confidence;}
      last=span.end_sample;return row;
    });
  } else if(!Object.hasOwn(raw,"timing"))throw fault("Invalid speech detection response");
  if(raw.timing&&typeof raw.timing==="object"){
    const t={};for(const k of ["wall_ms","audio_duration_ms","rtf","ttft_ms"])if(finite(raw.timing[k])&&raw.timing[k]>=0)t[k]=raw.timing[k];if(Object.keys(t).length)out.timing=t;
  }
  return out;
}
// Different speakers can overlap. Keep the native anonymous speaker IDs and
// sample offsets; never turn them into personal identities or stem audio.
export function diarDetails(raw,frames,{long=false}={}){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||!integer(frames)||!frames||!long&&frames>rate*diarMaxSeconds)throw fault("Invalid speaker diarization response");
  if(raw.text!==undefined&&raw.text!==""||["audio","words","segments","named_audio_outputs","artifacts","custom_schema_output"].some(k=>raw[k]!==undefined))throw fault("Unexpected speaker diarization output");
  if(raw.timing!==undefined&&raw.timing!==null&&(typeof raw.timing!=="object"||Array.isArray(raw.timing)))throw fault("Invalid speaker diarization response");
  const out={};if(raw.sample_rate!==undefined){if(raw.sample_rate!==rate)throw fault("Invalid speaker diarization sample rate");out.sample_rate=raw.sample_rate;}
  if(raw.speaker_turns!==undefined){
    if(!Array.isArray(raw.speaker_turns)||raw.speaker_turns.length>(long?frames*8:maxSpans))throw fault("Invalid speaker turns");
    out.speaker_turns=raw.speaker_turns.map(turn=>{
      if(!turn||typeof turn.speaker_id!=="string"||!/^speaker_[0-7]$/.test(turn.speaker_id)||!integer(turn.start_sample)||!integer(turn.end_sample)||turn.end_sample<=turn.start_sample||turn.end_sample>frames||turn.text!==undefined&&turn.text!=="")throw fault("Invalid speaker turns");
      const row={speaker_id:turn.speaker_id,start_sample:turn.start_sample,end_sample:turn.end_sample};
      if(turn.confidence!==undefined){if(!finite(turn.confidence)||turn.confidence<0||turn.confidence>1)throw fault("Invalid speaker turns");row.confidence=turn.confidence;}
      return row;
    });
  }else if(!Object.hasOwn(raw,"timing"))throw fault("Invalid speaker diarization response");
  if(raw.timing&&typeof raw.timing==="object"){
    const t={};for(const k of ["wall_ms","audio_duration_ms","rtf","ttft_ms"])if(finite(raw.timing[k])&&raw.timing[k]>=0)t[k]=raw.timing[k];if(Object.keys(t).length)out.timing=t;
  }
  return out;
}
async function readJson(response,label="speech detection"){
  const reader=response.body?.getReader();if(!reader)throw fault("Invalid "+label+" response");
  const chunks=[];let total=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;if((total+=value.byteLength)>8*1024*1024){await reader.cancel();throw fault(label[0].toUpperCase()+label.slice(1)+" response is too large");}chunks.push(value);}}
  finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,total).toString("utf8"));}catch{throw fault("Invalid "+label+" response");}
}
export function toolStudio({root,store,models,base,lock,ffmpeg=()=>"ffmpeg",fetchImpl=fetch,normalize=normalizeVadWav,kind="vad",recovery=generationRecovery(store),longFetchImpl=fetchImpl===fetch?nativeLongFetch:((base,body,{signal}={})=>fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal}))}){
  if(!["vad","diar"].includes(kind))throw fault("Unknown audio tool operation");
  const diar=kind==="diar",profile=diar?diarProfile:pulseVadProfile,operation=diar?"speaker-diarization":"speech-detection",configKey=diar?"toolDraft:diar":"toolDraft:vad",label=diar?"speaker diarization":"speech detection",title=label[0].toUpperCase()+label.slice(1),frameLimit=diar?diarMaxSeconds*rate:maxFrames;
  const saveError="Could not save "+label+" state";
  const canonical=fs.realpathSync(root),dir=path.join(canonical,kinds.inputs);fs.mkdirSync(dir,{recursive:true});
  const inputPath=id=>recordingPath(canonical,id,kinds.inputs),source=id=>{const x=known(store,kinds.inputs,id);if(diar?x.operation!==operation:Object.hasOwn(x,"operation")&&x.operation!==operation)throw fault("Unknown audio tool recording",404);return x;},result=id=>{const x=known(store,kinds.results,id);if(x.operation!==operation)throw fault("Unknown audio tool result",404);return x;};
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const life=fileTaskLifecycle({root:canonical,store,lock,configKey,operation,empty:()=>({operation,sourceId:null,resultId:null,job:null}),title,saveError,recovery,scope:kind});
  const checked=item=>{if(!same(source(item.id),item))throw fault("Recording changed; choose the original file again");return readRecording(canonical,item,kinds.inputs);};
  function status(){const snapshot=life.status(),{draft}=snapshot;return {...snapshot,source:draft.sourceId?source(draft.sourceId):null,result:draft.resultId?result(draft.resultId):null,
    recent:store.list(kinds.results,40,operation).map(x=>({id:x.id,time:x.time,sourceName:x.sourceName,count:(diar?x.speaker_turns:x.segments)?.length||0,...(diar?{speakers:new Set((x.speaker_turns||[]).map(t=>t.speaker_id)).size}:{})}))};}
  function upload(b){
    const prev=life.capture(b);const {bytes,rate,channels,duration}=uploadedWav(b.audio,{durationLimit:Infinity});
    const filename=typeof b.name==="string"?b.name.replace(/[\\/\u0000-\u001f]/g,"_").slice(0,200).trim():"";
    const item={id:randomUUID(),...(diar?{operation}:{}),name:filename||"Recording.wav",time:Date.now(),size:bytes.length,sha:sha(bytes),rate,channels,duration};
    const file=inputPath(item.id),fd=fs.openSync(file,"wx",0o600);
    try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    // Preserve unregistered originals even if metadata publication fails.
    // Never delete a replacement path after another process recreated it.
    life.commit(prev,{sourceId:item.id,resultId:null,job:null},{rows:[[kinds.inputs,item]],guard:()=>readRecording(canonical,item,kinds.inputs)});
    return status();
  }
  const extended=item=>item.size>maxRecordingBytes||item.duration*rate>frameLimit;
  async function uploadWav(b,req,{contentLength,canCommit=()=>{}}={}){
    if(!b||Object.keys(b).some(k=>!["name","draftToken"].includes(k))||typeof b.draftToken!=="string")throw fault("Audio tool draft changed; retry selection",409);
    const prev=life.capture(b),check=()=>{canCommit();life.capture(b);};let incoming;
    try{incoming=await receiveWav(canonical,store,kinds.inputs,operation,b.name,req,{check,contentLength});
      life.commit(prev,{sourceId:incoming.item.id,resultId:null,job:null},{rows:[[kinds.inputs,incoming.item]],guard:()=>{canCommit();incoming.guard(false);}});incoming.complete();return status();
    }finally{incoming?.close();}
  }
  function select(b){const prev=life.capture(b),selected=result(b.id),input=source(selected.sourceId);life.commit(prev,{sourceId:selected.sourceId,resultId:selected.id,job:null},{guard:()=>{if(!same(result(selected.id),selected)||!same(source(input.id),input))throw fault("Recording changed; choose the original file again");}});return status();}
  const ready=key=>typeof key==="string"&&/^[a-f0-9]{20}$/.test(key)&&models.active()===key&&(diar?models.canDiarize():models.canDetectSpeech());
  function start(b){
    const prev=life.capture(b);if(lock.busy||lock.queued())throw fault("Busy",409);
    if(!b||Object.keys(b).some(k=>!["modelKey","sourceId","draftToken"].includes(k)))throw fault("Unsupported "+label+" option");
    if(!ready(b.modelKey))throw fault("Select and load a "+label+" model",409);
    if(!prev?.sourceId||prev.sourceId!==b.sourceId)throw fault("Choose a recording first");
    if(recovery.blocked())throw fault(GENERATION_STOP_UNCONFIRMED,409);
    const input=source(prev.sourceId),long=extended(input),job={id:randomUUID(),state:"running",time:Date.now(),sourceId:input.id,modelKey:b.modelKey};
    let bytes;if(long){const opened=openCheckedWav(canonical,input,kinds.inputs);try{analysisResourceBudget(canonical,opened.audio,{kind,normalize:true});}finally{opened.close();}}else bytes=checked(input);
    const run=life.begin(prev,job,()=>{if(!ready(job.modelKey))throw fault(title+" model changed",409);if(long){if(!same(source(input.id),input))throw fault("Recording changed; choose the original file again");}else checked(input);},{nativeLease:long});
    if(long)void finishLong(run,input);else void finish(run,input,bytes);return status();
  }
  async function finish(run,input,bytes){
    const {job}=run;
    const ensure=(checkDraft=true)=>{life.assertAttempt(run,checkDraft);if(!ready(job.modelKey))throw fault(title+" model changed",409);checked(input);};
    try{
      ensure();const normalized=await normalize(bytes,ffmpeg()),actualInput=turnAudio(normalized.wav);
      if(actualInput.rate!==rate||actualInput.channels!==1||actualInput.pcm.length/2!==normalized.frames||normalized.frames>frameLimit)throw fault("Invalid normalized "+label+" input");
      ensure();
      const response=await fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:models.engineId(),request:{audio_base64:normalized.wav.toString("base64"),options:{}}}),signal:AbortSignal.timeout(600000)});
      const raw=await readJson(response,label);if(!response.ok)throw fault(typeof raw?.error?.message==="string"?raw.error.message.slice(0,4096):title+" failed");
      ensure();
      const details=(diar?diarDetails:vadDetails)(raw,normalized.frames),out={id:randomUUID(),task:kind,operation,family:profile.family,variant:profile.variant,modelKey:job.modelKey,sourceId:input.id,sourceName:input.name,time:Date.now(),analysisFrames:normalized.frames,analysis_sample_rate:actualInput.rate,timestamp_rate_source:details.sample_rate===undefined?"normalized-input":"native",...details};
      life.persistAttempt(run,{resultId:out.id,job:{...job,state:"ready"}},{rows:[[kinds.results,out]],guard:()=>ensure(false)});
    }catch(error){life.fail(run,error);}
    finally{life.settle(run);}
  }
  async function finishLong(run,input){
    const {job}=run,watchdog=nativeDiscardWatchdog();let opened,stage,nativeInput,requestSent=false,nativeComplete=false;
    const ensure=(checkDraft=true)=>{life.assertAttempt(run,checkDraft);if(!ready(job.modelKey))throw fault(title+" model changed",409);if(!same(source(input.id),input))throw fault("Recording changed; choose the original file again");opened?.check();if(nativeInput)stage.verify(nativeInput);};
    try{
      ensure();opened=openCheckedWav(canonical,input,kinds.inputs);const budget=analysisResourceBudget(canonical,opened.audio,{kind,normalize:true});
      stage=longAudioStage(canonical);nativeInput=await normalizeLongWav(stage,opened,ffmpeg(),ensure);ensure();
      requestSent=true;run.discard=watchdog.discard;const response=await longFetchImpl(base,{model:models.engineId(),request:{audio:nativeInput.file,options:{}}},{signal:watchdog.signal});
      const stream={onDiscard:watchdog.discard,onProgress:watchdog.progress,onComplete:()=>{nativeComplete=true;watchdog.complete();}};
      if(!response.ok){await drainNativeResponse(response,stream);throw fault(title+" failed");}
      const raw=await readNativeMetadata(response,budget.metadataBytes,{...stream,check:ensure});ensure();const frames=nativeInput.audio.frames;
      const details=(diar?diarDetails:vadDetails)(raw,frames,{long:true}),out={id:randomUUID(),task:kind,operation,family:profile.family,variant:profile.variant,modelKey:job.modelKey,sourceId:input.id,sourceName:input.name,time:Date.now(),analysisFrames:frames,analysis_sample_rate:rate,timestamp_rate_source:details.sample_rate===undefined?"normalized-input":"native",...details};
      await verifyCheckedWav(opened,{check:ensure});stage.verify(nativeInput,{hash:true});ensure();
      life.completeNative(run,{resultId:out.id,job:{...job,state:"ready"}},{rows:[[kinds.results,out]],guard:()=>ensure(false)});
    }catch(error){if(run.lease)life.failNative(run,error,requestSent&&!nativeComplete);}
    finally{watchdog.close();run.discard=undefined;opened?.close();const cleanup=stage?.close({retainInput:requestSent&&!nativeComplete?nativeInput:false});if(cleanup&&run.lease)recovery.retainCleanup(run.lease,cleanup);life.settle(run);}
  }
  async function sourceFile(id){
    let opened;try{const item=store.transaction(()=>source(id));opened=openCheckedWav(canonical,item,kinds.inputs);await verifyCheckedWav(opened);if(!same(store.transaction(()=>source(id)),item))throw Error();opened.check();return opened;}
    catch{opened?.close();throw fault("Recording changed; choose the original file again",404);}
  }
  function cancel(b){life.cancel(b);return status();}
  return {status,jobSnapshot:life.jobSnapshot,upload,uploadWav,sourceFile,select,start,cancel,sourceBytes:id=>readRecording(canonical,diar?source(id):known(store,kinds.inputs,id),kinds.inputs)};
}
