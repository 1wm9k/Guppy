import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {recordingId as idOK,recordingHash as sha,recordingPath,readRecording,maxRecordingBytes,isolatedLineage,needsIsolationSourceReceipt,isolationSourceReceipt} from "./asr-source.mjs";
import {uploadedWav} from "./asr.mjs";
import {generationRecovery} from "./tts/generation-recovery.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {openCheckedWav,verifyCheckedWav,receiveWav} from "./long-wav.mjs";
import {longAudioStage,nativeResourceBudget,nativeLongFetch,readStagedNativeAudio,stagedAudioOwner,drainNativeResponse,nativeDiscardWatchdog} from "./long-audio-stage.mjs";
// The single-output physical WAV journal is shared with restoration. Its
// entries own an exact inode and job token, never a result inferred by name.
import {createRestorationOutput as createOutput,verifyRestorationOutput as verifyOutput,consumeRestorationOutputs as consumeOutputs,discardRestorationOutputs as discardOutputs,ensureRestorationCapacity as ensureCapacity} from "./restoration-output.mjs";
import {isolatorProfile} from "./model-profiles.mjs";
import {fileTaskLifecycle} from "./file-task-lifecycle.mjs";

// A second explicitly supported audio-tool operation. Source/result IDs and
// drafts are separate from VAD even though original storage is shared.
const kinds={inputs:"tool-inputs",results:"tool-results",outputs:"tool-outputs"};
const configKey="toolDraft:isolation",operation="voice-isolation";
// Compatibility path for bounded JSON callers. These are transport choices,
// not file admission limits: longer recordings use the verified local path.
const outputRate=48000,legacySeconds=120,frameMargin=4800;
const long=item=>item.size>maxRecordingBytes||item.duration>legacySeconds;
const geometry={rate:outputRate,channels:1,lanes:1,accumulatorBytes:16};
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const finite=n=>typeof n==="number"&&Number.isFinite(n);
function known(store,kind,id){
  if(!idOK(id))throw fault("Unknown voice isolation recording",404);
  try{const item=store.read(kind,id);if(item.id===id&&item.operation===operation)return item;}catch{}
  throw fault("Unknown voice isolation recording",404);
}
// Do not accept native file paths, named stems, text or arbitrary artifacts.
// This profile returns precisely one PCM16 mono WAV at 48 kHz. Validate its
// actual bytes and declared geometry, and bound duration relative to input.
export function isolatedAudio(raw,duration){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||!finite(duration)||duration<=0)throw fault("Invalid voice isolation response");
  if(["text","words","segments","speaker_turns","named_audio_outputs","artifacts","custom_schema_output"].some(k=>raw[k]!==undefined))throw fault("Unexpected voice isolation output");
  let parsed;try{parsed=uploadedWav(raw.audio);}catch{throw fault("Invalid isolated WAV");}
  if(parsed.rate!==outputRate||parsed.channels!==1||raw.sample_rate!==undefined&&raw.sample_rate!==parsed.rate||raw.channels!==undefined&&raw.channels!==parsed.channels)throw fault("Invalid isolated audio format");
  const frames=Math.round(parsed.duration*outputRate),expected=Math.round(duration*outputRate);
  if(Math.abs(frames-expected)>frameMargin)throw fault("Unexpected isolated audio length");
  const timing={};if(raw.timing&&typeof raw.timing==="object"&&!Array.isArray(raw.timing))for(const k of ["wall_ms","audio_duration_ms","rtf","ttft_ms"])if(finite(raw.timing[k])&&raw.timing[k]>=0)timing[k]=raw.timing[k];
  return {...parsed,...(raw.sample_rate!==undefined?{sample_rate:raw.sample_rate}:{}),...(raw.channels!==undefined?{native_channels:raw.channels}:{}),...(Object.keys(timing).length?{timing}:{})};
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function writeExclusive(root,item,kind,bytes){
  const fd=fs.openSync(recordingPath(root,item.id,kind),"wx",0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
export function isolationStudio({root,store,models,base,lock,fetchImpl=fetch,recovery=generationRecovery(store),longFetchImpl=nativeLongFetch}){
  const canonical=fs.realpathSync(root);for(const kind of [kinds.inputs,kinds.outputs])fs.mkdirSync(path.join(canonical,kind),{recursive:true});
  const source=id=>known(store,kinds.inputs,id),result=id=>known(store,kinds.results,id),output=id=>known(store,kinds.outputs,id);
  const life=fileTaskLifecycle({root:canonical,store,lock,configKey,operation,empty:()=>({operation,sourceId:null,resultId:null,job:null}),title:"Voice isolation",recovery,scope:"s2s",saveError:"Could not save voice isolation state"});
  const checked=item=>{if(!same(source(item.id),item))throw fault("Recording changed; choose the original file again");return readRecording(canonical,item,kinds.inputs);};
  function checkedResult(id){
    const row=result(id),original=source(row.sourceId),out=output(id);
    if(!same(row.output,out)||needsIsolationSourceReceipt(row,original,out)&&!isolatedLineage(out,row,original))throw fault("Isolated recording unavailable",404);
    return row;
  }
  function status(){const snapshot=life.status(),{draft}=snapshot;let selected=null,unavailable=false;
    if(draft.resultId){
      // A detached/corrupt modern lineage cannot provide a result player
      // or handoff. Keep the draft usable for replacing the source.
      result(draft.resultId);try{const r=checkedResult(draft.resultId);if(r.sourceId!==draft.sourceId)throw Error();selected=r;}catch{unavailable=true;}
    }
    return {...snapshot,source:draft.sourceId?source(draft.sourceId):null,result:selected,...(unavailable?{resultUnavailable:true}:{}),
      recent:store.list(kinds.results,40,operation).flatMap(x=>{try{const r=checkedResult(x.id);return [{id:r.id,time:r.time,sourceName:r.sourceName,duration:r.output.duration}];}catch{return [];}})};}
  function upload(b){
    const prev=life.capture(b);const {bytes,rate,channels,duration}=uploadedWav(b.audio,{durationLimit:Infinity});
    const filename=typeof b.name==="string"?b.name.replace(/[\\/\u0000-\u001f]/g,"_").slice(0,200).trim():"";
    const item={id:randomUUID(),operation,name:filename||"Recording.wav",time:Date.now(),size:bytes.length,sha:sha(bytes),rate,channels,duration};
    writeExclusive(canonical,item,kinds.inputs,bytes);
    // If metadata cannot commit, retain the unregistered original rather than
    // deleting a path another process may have recreated.
    life.commit(prev,{sourceId:item.id,resultId:null,job:null},{rows:[[kinds.inputs,item]],guard:()=>readRecording(canonical,item,kinds.inputs)});return status();
  }
  async function uploadWav(b,req,{contentLength,canCommit=()=>{}}={}){
    const prev=life.capture(b),check=()=>{canCommit();if(!same(life.capture(b),prev))throw fault("Audio tool draft changed; retry selection",409);};
    let received;try{
      received=await receiveWav(canonical,store,kinds.inputs,operation,b.name,req,{check,contentLength});
      life.commit(prev,{sourceId:received.item.id,resultId:null,job:null},{rows:[[kinds.inputs,received.item]],guard:()=>{canCommit();received.guard(false);}});
      received.complete();return status();
    }finally{received?.close();}
  }
  function select(b){const prev=life.capture(b),selected=checkedResult(b.id),input=source(selected.sourceId);life.commit(prev,{sourceId:selected.sourceId,resultId:selected.id,job:null},{guard:()=>{if(!same(checkedResult(selected.id),selected)||!same(source(input.id),input))throw fault("Recording changed; choose the original file again");}});return status();}
  const ready=key=>typeof key==="string"&&/^[a-f0-9]{20}$/.test(key)&&models.active()===key&&models.canIsolateVoice();
  function start(b){
    const prev=life.capture(b);if(lock.busy||lock.queued())throw fault("Busy",409);
    if(!b||Object.keys(b).some(k=>!["modelKey","sourceId","draftToken"].includes(k)))throw fault("Unsupported voice isolation option");
    if(!ready(b.modelKey))throw fault("Select and load a voice isolation model",409);
    if(!prev?.sourceId||prev.sourceId!==b.sourceId)throw fault("Choose a recording first");
    if(recovery.blocked())throw fault(GENERATION_STOP_UNCONFIRMED,409);
    const input=source(prev.sourceId),opened=openCheckedWav(canonical,input,kinds.inputs,{singleLink:true});
    let handed=false;try{
      ensureCapacity(store);nativeResourceBudget(canonical,opened.audio,geometry);
      const bytes=long(input)?null:checked(input);
      const job={id:randomUUID(),state:"running",time:Date.now(),sourceId:input.id,modelKey:b.modelKey};
      const run=life.begin(prev,job,()=>{if(!ready(job.modelKey))throw fault("Voice isolation model changed",409);if(!same(source(input.id),input))throw fault("Recording changed; choose the original file again");opened.check();},{nativeLease:true});
      handed=true;void finish(run,input,opened,bytes);return status();
    }catch(error){if(!handed)opened.close();throw error;}
  }
  async function finish(run,original,opened,bytes){
    const {job}=run,staged=[],watchdog=nativeDiscardWatchdog();let stage,input,sent=false,eof=false,published=false;
    const ensure=(checkDraft=true)=>{life.assertAttempt(run,checkDraft);if(!ready(job.modelKey))throw fault("Voice isolation model changed",409);
      if(!same(source(original.id),original))throw fault("Recording changed; choose the original file again");opened.check();if(input)stage.verify(input);};
    try{
      ensure();const budget=nativeResourceBudget(canonical,opened.audio,geometry);stage=longAudioStage(canonical);
      if(!bytes)input=await stage.input(opened,ensure);
      ensure();
      const request=bytes?{audio_base64:bytes.toString("base64"),options:{}}:{audio:input.file,options:{}},payload={model:models.engineId(),request};
      run.discard=watchdog.discard;sent=true;
      const response=bytes?await fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal:watchdog.signal}):
        await longFetchImpl(base,payload,{signal:watchdog.signal});
      const stream={onDiscard:watchdog.discard,onProgress:watchdog.progress,onComplete:()=>{eof=true;watchdog.complete();}};
      if(!response.ok){await drainNativeResponse(response,stream);throw fault("Voice isolation failed");}
      const {raw,outputs}=await readStagedNativeAudio(response,stage,{maxFiles:1,maxAudioBytes:budget.maxAudioBytes,check:ensure,...stream});
      ensure();
      if(!raw||typeof raw!=="object"||Array.isArray(raw)||outputs.length!==1||Object.keys(raw).some(k=>!["audio","sample_rate","channels","timing"].includes(k))||
         raw.sample_rate!==undefined&&raw.sample_rate!==outputRate||raw.channels!==undefined&&raw.channels!==1)throw fault("Invalid voice isolation response");
      const samples=opened.audio.frames*outputRate/opened.audio.rate,o=stagedAudioOwner(stage,outputs,raw.audio,{rate:outputRate,channels:1,frames:samples});
      if(o.audio.frames<Math.floor(samples)||o.audio.frames>Math.ceil(samples))throw fault("Unexpected isolated audio length");
      const id=randomUUID(),time=Date.now(),media={id,operation,time,size:o.size,sha:o.sha,rate:outputRate,channels:1,duration:o.audio.duration};
      const timing={};if(raw.timing&&typeof raw.timing==="object"&&!Array.isArray(raw.timing))for(const k of ["wall_ms","audio_duration_ms","rtf","ttft_ms"])if(finite(raw.timing[k])&&raw.timing[k]>=0)timing[k]=raw.timing[k];
      const completed={id,task:"s2s",operation,family:isolatorProfile.family,variant:isolatorProfile.variant,modelKey:job.modelKey,sourceId:original.id,sourceName:original.name,
        sourceReceipt:isolationSourceReceipt(original),time,output:media,...(raw.sample_rate!==undefined?{sample_rate:outputRate}:{}),...(raw.channels!==undefined?{channels:1}:{}),...(Object.keys(timing).length?{timing}:{})};
      if(!isolatedLineage(media,completed,original))throw fault("Invalid voice isolation response");
      await verifyCheckedWav(opened,{check:ensure});if(input)stage.verify(input,{hash:true});ensure();
      staged.push(createOutput(canonical,store,job,id,o,stage));
      published=life.completeNative(run,{resultId:id,job:{...job,state:"ready"}},{rows:[[kinds.outputs,media],[kinds.results,completed]],guard:()=>{ensure(false);verifyOutput(canonical,staged[0]);stage.verify(o);},published:()=>consumeOutputs(store,staged)});
    }catch(error){
      const reason=["Voice isolation failed","Voice isolation model changed","Invalid long audio response","Invalid voice isolation response","Unexpected isolated audio length","Recording changed; choose the original file again","Not enough disk space for the recording and result","Not enough available RAM for the native long audio operation"].includes(error.message)?error:fault("Could not save voice isolation state");
      life.failNative(run,reason,sent&&!eof);
    }finally{
      watchdog.close();run.discard=undefined;if(!published&&staged.length)discardOutputs(canonical,store,staged);opened.close();
      const cleanup=stage?.close({retainInput:sent&&!eof&&input});if(cleanup&&run.lease)recovery.retainCleanup(run.lease,cleanup);
      life.settle(run);
    }
  }
  function exactOutput(id,expected){
    const item=output(id),record=result(id),receipt=isolatedLineage(item,record,source(record.sourceId));
    if(!receipt||expected&&(receipt.sha!==expected.sha||receipt.originalId!==expected.originalId))throw fault("Isolated recording unavailable",404);return item;
  }
  async function checkedFile(kind,id,expected){
    const lookup=()=>kind===kinds.inputs?source(id):exactOutput(id,expected);let opened;
    try{const item=store.transaction(lookup);opened=openCheckedWav(canonical,item,kind,{singleLink:true,...(kind===kinds.outputs&&result(id).sourceReceipt?{outputRate,outputChannels:1}:{})});
      await verifyCheckedWav(opened);if(!same(item,store.transaction(lookup)))throw Error();opened.check();return opened;
    }catch{opened?.close();throw fault(kind===kinds.outputs?"Isolated recording unavailable":"Recording changed; choose the original file again",404);}
  }
  function cancel(b){life.cancel(b);return status();}
  function outputBytes(id,expected){
    return readRecording(canonical,exactOutput(id,expected),kinds.outputs);
  }
  return {status,jobSnapshot:life.jobSnapshot,upload,uploadWav,sourceFile:id=>checkedFile(kinds.inputs,id),outputFile:(id,expected)=>checkedFile(kinds.outputs,id,expected),select,start,cancel,sourceBytes:id=>readRecording(canonical,source(id),kinds.inputs),outputBytes};
}
