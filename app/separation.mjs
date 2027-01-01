import {generationRecovery} from "./tts/generation-recovery.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {maxRecordingBytes} from "./asr-source.mjs";
import {openCheckedWav,verifyCheckedWav,verifyCheckedWavSync,receiveWav,containsSignal} from "./long-wav.mjs";
import {longAudioStage,nativeResourceBudget,readStagedNativeAudio,parseLongNative,nativeLongFetch,drainNativeResponse,nativeDiscardWatchdog} from "./long-audio-stage.mjs";
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {recordingId as idOK,recordingHash as sha,recordingPath,readRecording} from "./asr-source.mjs";
import {separationInput,separatedAudio,readSeparationResponse,separationOptions,separationLanes,separationOutputWav,separationMin,separationMax,validSeparationSource,separationLongOptions} from "./separation-audio.mjs";
import {separationOperation as operation,separationFamily as family,separationVariant as variant,separationReceipt,separationSource,separationLineage} from "./separation-lineage.mjs";
import {exclusive,ownedFile,removeOwned} from "./conversion-target.mjs";
import {createSeparationOutput,verifySeparationOutput,discardSeparationOutputs,recoverSeparationOutputs,consumeSeparationOutputs,ensureSeparationCapacity} from "./separation-output.mjs";
const kinds={inputs:"tool-inputs",results:"tool-results",outputs:"tool-outputs"},configKey="toolDraft:separation";
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),token=saved=>sha(Buffer.from(JSON.stringify(saved??null)));
const activeState=job=>["running","cancelling"].includes(job?.state);
const conflict=()=>fault("Speech separation draft changed; retry selection",409);
const empty=()=>({operation,sourceId:null,resultId:null,job:null});
function strict(body,keys){if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))throw fault("Unsupported speech separation option");}
function alive(pid){if(!Number.isSafeInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code!=="ESRCH";}}
const localOwners=new Set();
const ownerLive=job=>job?.ownerPid===process.pid?idOK(job.ownerToken)&&localOwners.has(job.ownerToken):alive(job?.ownerPid);
const safeErrors=new Set([GENERATION_STOP_UNCONFIRMED,
  "Choose a valid PCM16 WAV recording","Recording is too short for the native separation sample rate","Recording is shorter than one native Overtone analysis window","Not enough disk space for the recording and result","Result exceeds the standard RIFF WAV format; split the recording explicitly","Not enough available RAM for the native long audio operation","Could not save long audio stage","Invalid long audio response","Native long audio requires a locally managed engine","Native audio request interrupted; check server before retrying","Backup in progress","Setup required",
  "Speech separation failed","Speech separation draft changed; retry selection","Unsupported speech separation option","Could not save speech separation state","Unknown separation recording","Unknown speech separation","Choose a recording first","Busy","Select and load a speech separation model","Speech separation in progress","Speech separation interrupted; retry","Speech separation model changed","Speech separation cancelled","Recording changed; choose the original file again","Separated tracks unavailable","Choose a valid PCM16 WAV file up to 25 MB","Speech separation requires a recording from 0.5 to 6 seconds","Choose a recording containing speech, not silence","Invalid separation WAV","Expected exactly two separation tracks","Invalid separation response","Invalid separation track","Unexpected separation track format or length","Separation response is too large",
]);
const safeError=message=>typeof message==="string"&&safeErrors.has(message)?message:"Speech separation failed";
const publicMethod=fn=>(...args)=>{try{return fn(...args);}catch(e){throw fault(safeError(e?.message),[400,404,409,500,503].includes(e?.status)?e.status:400);}};
function known(store,kind,id){if(!idOK(id))throw fault("Unknown separation recording",404);try{const item=store.read(kind,id);if(item.id===id&&item.operation===operation)return item;}catch{}throw fault("Unknown separation recording",404);}
export function separationStudio({root,store,models,base,lock,fetchImpl=fetch,recovery=generationRecovery(store),longFetchImpl=fetchImpl===fetch?nativeLongFetch:((base,body,{signal}={})=>fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal}))}){
  const canonical=fs.realpathSync(root);for(const kind of [kinds.inputs,kinds.outputs])fs.mkdirSync(path.join(canonical,kind),{recursive:true});
  const source=id=>known(store,kinds.inputs,id),result=id=>known(store,kinds.results,id),output=id=>known(store,kinds.outputs,id);
  const saved=()=>store.config(configKey)??null;let run=null;
  const checkToken=(b,prev)=>{if(typeof b.draftToken!=="string"||b.draftToken!==token(prev))throw conflict();};
  const update=(prev,patch)=>({...prev??empty(),...patch,revision:randomUUID()});
  function writeDraft(next){store.config(configKey,next);if(!same(saved(),next))throw fault("Could not save speech separation state");}
  function writeRow(kind,item){if(store.hasMedia(kind,item.id))throw fault("Could not save speech separation state");store.save(kind,item);if(!same(store.read(kind,item.id),item))throw fault("Could not save speech separation state");}
  function ready(key){return typeof key==="string"&&/^[a-f0-9]{20}$/.test(key)&&models.active()===key&&models.canSeparateSpeech();}
  function readSource(item){try{if(!same(source(item.id),item)||!separationSource(item))throw Error();const bytes=readRecording(canonical,item,kinds.inputs),audio=separationInput(bytes.toString("base64"));if(audio.rate!==item.rate||audio.channels!==item.channels||audio.duration!==item.duration)throw Error();return audio;}catch{throw fault("Recording changed; choose the original file again");}}
  function verifyResult(item){try{const original=source(item.sourceId),outputs=Array.isArray(item.outputs)&&item.outputs.length===2?item.outputs.map(o=>output(o.id)):[];if(!separationLineage(item,original,outputs))throw Error();return {original,outputs};}catch{throw fault("Separated tracks unavailable",404);}}
  function present(item,kind){try{if(!separationReceipt(item))return false;const file=recordingPath(canonical,item.id,kind),st=fs.lstatSync(file);return st.isFile()&&!st.isSymbolicLink()&&st.size===item.size&&fs.realpathSync(file)===file;}catch{return false;}}
  const fileUnconfirmed=job=>recovery.fileUnconfirmed("sep",job);
  const visibleJob=job=>!run&&activeState(job)&&fileUnconfirmed(job)?{...job,state:"error",error:GENERATION_STOP_UNCONFIRMED}:job;
  function recover(){recoverSeparationOutputs(canonical,store,ownerLive);const prev=saved(),uncertain=fileUnconfirmed(prev?.job);try{store.transaction(()=>{const current=saved();if(activeState(current?.job)&&!ownerLive(current.job))writeDraft(update(current,{job:{...current.job,state:"error",error:uncertain&&same(current,prev)?GENERATION_STOP_UNCONFIRMED:"Speech separation interrupted; retry"}}));});}catch(e){if(!uncertain)throw e;}}
  recover();
  // Observing a competing draft permanently detaches the run, including ABA
  // restoration of byte-identical old JSON. Never infer ownership from job ID.
  function observe(prev){if(run&&!same(prev,run.expected))run.detached=true;}
  function status(){let prev=saved();observe(prev);if(!run&&activeState(prev?.job)&&!ownerLive(prev.job)){recover();prev=saved();}const draft=prev??empty();let original=null,selected=null,sourceUnavailable=false,resultUnavailable=false;
    const outputUnavailable=Object.fromEntries(separationLanes.map(lane=>[lane,false]));
    if(draft.sourceId)try{original=source(draft.sourceId);if(!separationSource(original))throw Error();sourceUnavailable=!present(original,kinds.inputs);}catch{original=null;sourceUnavailable=true;}
    if(draft.resultId)try{selected=result(draft.resultId);if(selected.sourceId!==draft.sourceId)throw Error();const checked=verifyResult(selected);for(const item of checked.outputs)outputUnavailable[item.lane]=!present(item,kinds.outputs);}catch{selected=null;resultUnavailable=true;for(const lane of separationLanes)outputUnavailable[lane]=true;}
    const shown=visibleJob(draft.job),job=shown?Object.fromEntries(Object.entries(shown).filter(([k])=>["id","state","time","sourceId","modelKey"].includes(k))):null;if(job&&shown.state==="error")job.error=safeError(shown.error);
    const recent=store.list(kinds.results,40,operation).filter(x=>idOK(x?.id)&&x.operation===operation).flatMap(x=>{try{verifyResult(x);return [{id:x.id,time:x.time,sourceName:x.sourceName,duration:x.outputs[0].duration}];}catch{return [];}});
    return {draft:{operation,sourceId:draft.sourceId??null,resultId:draft.resultId??null,job},draftToken:token(prev),source:original,result:selected,sourceUnavailable,resultUnavailable,outputUnavailable,recent};
  }
  function idle(prev){if(run||activeState(prev?.job))throw fault("Speech separation in progress",409);}
  function change(b,keys,fn){strict(b,keys);store.transaction(()=>{const prev=saved();checkToken(b,prev);idle(prev);writeDraft(fn(prev));});return status();}
  function upload(b){strict(b,["name","audio","draftToken"]);const before=saved();checkToken(b,before);idle(before);
    const {bytes,rate,channels,duration}=separationInput(b.audio),name=typeof b.name==="string"?b.name.replace(/[\\/\u0000-\u001f]/g,"_").slice(0,200).trim():"";
    const item={id:randomUUID(),operation,name:name||"Recording.wav",time:Date.now(),size:bytes.length,sha:sha(bytes),rate,channels,duration},file=recordingPath(canonical,item.id,kinds.inputs),receipt=exclusive(file,bytes);
    try{return change(b,["name","audio","draftToken"],prev=>{ownedFile(file,receipt);readRecording(canonical,item,kinds.inputs);writeRow(kinds.inputs,item);ownedFile(file,receipt);return update(prev,{sourceId:item.id,resultId:null,job:null});});}
    catch(e){try{if(!store.hasMedia(kinds.inputs,item.id))removeOwned(file,receipt);}catch{}throw e;}
  }
  const extended=item=>item.size>maxRecordingBytes||item.duration>separationMax||item.duration<separationMin;
  function validateInput(fd,audio){if(!validSeparationSource(audio))throw fault("Recording is too short for the native separation sample rate");if(!containsSignal(fd,audio))throw fault("Choose a recording containing speech, not silence");}
  async function uploadWav(b,req,{contentLength,canCommit=()=>{}}={}){
    strict(b,["name","draftToken"]);const check=()=>{canCommit();const prev=saved();checkToken(b,prev);idle(prev);};check();
    let received;try{received=await receiveWav(canonical,store,kinds.inputs,operation,b.name,req,{check,contentLength,validate:validateInput});
      const next=change(b,["name","draftToken"],prev=>{received.guard();writeRow(kinds.inputs,received.item);received.guard();return update(prev,{sourceId:received.item.id,resultId:null,job:null});});received.complete();return next;
    }catch(e){throw fault(safeError(e?.message),e?.status||400);}finally{received?.close();}
  }
  function select(b){return change(b,["id","draftToken"],prev=>{const selected=result(b.id);verifyResult(selected);return update(prev,{sourceId:selected.sourceId,resultId:selected.id,job:null});});}
  function start(b){strict(b,["modelKey","sourceId","draftToken"]);if(lock.busy||lock.queued())throw fault("Busy",409);if(recovery.blocked())throw fault(GENERATION_STOP_UNCONFIRMED,409);let original,audio,attempt;
    store.transaction(()=>{const prev=saved();checkToken(b,prev);idle(prev);if(!ready(b.modelKey))throw fault("Select and load a speech separation model",409);
      if(!prev?.sourceId||prev.sourceId!==b.sourceId)throw fault("Choose a recording first");ensureSeparationCapacity(store);original=source(prev.sourceId);if(extended(original)){if(!separationSource(original))throw fault("Recording changed; choose the original file again");const opened=openCheckedWav(canonical,original,kinds.inputs,{});try{validateInput(opened.fd,opened.audio);nativeResourceBudget(canonical,opened.audio,{rate:16000,channels:1,lanes:2,accumulatorBytes:8});}finally{opened.close();}}else audio=readSource(original);
      const job={id:randomUUID(),state:"running",time:Date.now(),sourceId:original.id,modelKey:b.modelKey,ownerPid:process.pid,ownerToken:randomUUID()};attempt={job,cancelled:false,detached:false,expected:update(prev,{job})};if(!audio)attempt.lease=recovery.acquire(job.id,{scope:"sep",fileOwnerToken:job.ownerToken});writeDraft(attempt.expected);
    });run=attempt;localOwners.add(attempt.job.ownerToken);lock.busy=true;if(audio)void finish(attempt,original,audio);else void finishLong(attempt,original);return status();
  }
  function persistAttempt(attempt,patch,{rows=[],guard=()=>{},staged=[],finalize=()=>{}}={}){
    if(attempt.detached)return false;let next;const committed=store.transaction(()=>{if(!same(saved(),attempt.expected))return false;guard();for(const [kind,item] of rows)writeRow(kind,item);next=update(attempt.expected,patch);writeDraft(next);guard();if(!same(saved(),next))throw fault("Could not save speech separation state");if(staged.length)consumeSeparationOutputs(store,staged);finalize();return true;});
    if(!committed){attempt.detached=true;return false;}attempt.expected=next;return true;
  }
  async function finish(attempt,original,audio){const {job}=attempt,staged=[];let published=false;
    const ensure=(checkDraft=true)=>{if(attempt.cancelled)throw fault("Speech separation cancelled");if(checkDraft)observe(saved());if(attempt.detached)throw conflict();if(run!==attempt||!ready(job.modelKey))throw fault("Speech separation model changed",409);readSource(original);};
    try{ensure();const response=await fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:models.engineId(),request:{audio_base64:audio.bytes.toString("base64"),options:separationOptions}}),signal:AbortSignal.timeout(600000)});
      const raw=await readSeparationResponse(response);if(!response.ok)throw fault("Speech separation failed");ensure();const parsed=separatedAudio(raw,audio),id=randomUUID(),time=Date.now();
      const outputs=parsed.outputs.map(o=>({id:randomUUID(),operation,resultId:id,lane:o.id,time,size:o.bytes.length,sha:sha(o.bytes),rate:o.rate,channels:o.channels,duration:o.duration}));
      const record={id,task:"sep",operation,family,variant,modelKey:job.modelKey,sourceId:original.id,sourceName:original.name,sourceReceipt:separationReceipt(original),options:separationOptions,time,outputs,...(parsed.timing?{timing:parsed.timing}:{})};
      if(!separationLineage(record,original,outputs))throw fault("Invalid separation response");
      // Validate both native WAVs before allocation. Each is independently
      // staged, journaled and verified; no partial owner may be registered.
      for(let i=0;i<2;i++){ensure();staged.push(createSeparationOutput(canonical,store,job,outputs[i].id,parsed.outputs[i].bytes));}
      published=persistAttempt(attempt,{resultId:id,job:{...job,state:"ready"}},{rows:[...outputs.map(item=>[kinds.outputs,item]),[kinds.results,record]],staged,guard:()=>{ensure(false);for(let i=0;i<2;i++){verifySeparationOutput(canonical,staged[i]);readRecording(canonical,outputs[i],kinds.outputs);}}});
    }catch(error){if(run===attempt){const failed={...job,state:attempt.cancelled?"cancelled":"error",...(attempt.cancelled?{}:{error:safeError(error?.message)})};try{persistAttempt(attempt,{job:failed});}catch{}}}
    finally{localOwners.delete(job.ownerToken);if(!published&&staged.length)discardSeparationOutputs(canonical,store,staged);if(run===attempt){run=null;lock.busy=false;}}
  }
  async function finishLong(attempt,original){const {job}=attempt,staged=[];let published=false,opened,stage,input,requestSent=false,nativeComplete=false,receipt=attempt.lease;const watchdog=nativeDiscardWatchdog();
    const ensure=(checkDraft=true)=>{if(attempt.cancelled)throw fault("Speech separation cancelled");if(checkDraft)observe(saved());if(attempt.detached)throw conflict();if(run!==attempt||!ready(job.modelKey))throw fault("Speech separation model changed",409);if(!same(source(original.id),original))throw fault("Recording changed; choose the original file again");opened?.check();if(input)stage.verify(input);};
    try{
      ensure();opened=openCheckedWav(canonical,original,kinds.inputs,{});validateInput(opened.fd,opened.audio);
      const budget=nativeResourceBudget(canonical,opened.audio,{rate:16000,channels:1,lanes:2,accumulatorBytes:8});stage=longAudioStage(canonical);input=await stage.input(opened,ensure);ensure();
      requestSent=true;attempt.discard=watchdog.discard;const response=await longFetchImpl(base,{model:models.engineId(),request:{audio:input.file,options:separationLongOptions}},{signal:watchdog.signal});
      const stream={onDiscard:watchdog.discard,onProgress:watchdog.progress,onComplete:()=>{nativeComplete=true;watchdog.complete();}};
      if(!response.ok){await drainNativeResponse(response,stream);throw fault("Speech separation failed");}
      const decoded=await readStagedNativeAudio(response,stage,{maxFiles:2,maxAudioBytes:budget.maxAudioBytes,check:ensure,...stream});ensure();
      const parsed=parseLongNative(stage,decoded,{rate:16000,channels:1,frames:opened.audio.frames*16000/opened.audio.rate},separationLanes),id=randomUUID(),time=Date.now();
      await verifyCheckedWav(opened,{check:ensure});stage.verify(input,{hash:true});ensure();
      const outputs=parsed.owners.map((o,i)=>({id:randomUUID(),operation,resultId:id,lane:separationLanes[i],time,size:o.size,sha:o.sha,rate:o.audio.rate,channels:o.audio.channels,duration:o.audio.duration}));
      const record={id,task:"sep",operation,family,variant,modelKey:job.modelKey,sourceId:original.id,sourceName:original.name,sourceReceipt:separationReceipt(original),options:separationLongOptions,time,outputs,...(parsed.timing?{timing:parsed.timing}:{})};
      if(!separationLineage(record,original,outputs))throw fault("Invalid separation response");
      for(let i=0;i<2;i++){ensure();staged.push(createSeparationOutput(canonical,store,job,outputs[i].id,parsed.owners[i],stage));}
      published=persistAttempt(attempt,{resultId:id,job:{...job,state:"ready"}},{rows:[...outputs.map(item=>[kinds.outputs,item]),[kinds.results,record]],staged,finalize:()=>recovery.settle(receipt),guard:()=>{ensure(false);for(let i=0;i<2;i++){verifySeparationOutput(canonical,staged[i]);stage.verify(parsed.owners[i]);}}});
      if(published)receipt=null;else{store.transaction(()=>recovery.settle(receipt));receipt=null;}
    }catch(error){
      const uncertain=requestSent&&!nativeComplete,cancelled=attempt.cancelled&&!uncertain,failed={...job,state:cancelled?"cancelled":"error",...(cancelled?{}:{error:uncertain?GENERATION_STOP_UNCONFIRMED:safeError(error?.message)})};
      if(receipt)try{const finalize=()=>uncertain?recovery.unconfirmed(receipt):recovery.settle(receipt);
        if(!persistAttempt(attempt,{job:failed},{finalize}))store.transaction(finalize);
        if(!uncertain)receipt=null;
      }catch{recovery.failed(receipt);}
    }
    finally{
      watchdog.close();attempt.discard=undefined;localOwners.delete(job.ownerToken);if(!published&&staged.length)discardSeparationOutputs(canonical,store,staged);opened?.close();
      const cleanup=stage?.close({retainInput:requestSent&&!nativeComplete});if(cleanup&&receipt)recovery.retainCleanup(receipt,cleanup);
      if(run===attempt){run=null;lock.busy=false;}
    }
  }
  function exactOutput(id){const item=output(id),record=result(item.resultId),{outputs}=verifyResult(record),media=outputs.find(x=>x.id===id);if(!media||!same(media,item))throw fault("Separated tracks unavailable",404);return media;}
  async function checkedFile(id,kind){
    const lookup=()=>kind===kinds.inputs?source(id):exactOutput(id);let opened;
    try{const item=store.transaction(lookup);if(kind===kinds.inputs&&!separationSource(item))throw Error();opened=openCheckedWav(canonical,item,kind,{singleLink:false,...(kind===kinds.outputs?{outputRate:16000,outputChannels:1}:{})});await verifyCheckedWav(opened);if(kind===kinds.inputs)validateInput(opened.fd,opened.audio);
      if(!same(store.transaction(lookup),item))throw Error();opened.check();return opened;
    }catch{opened?.close();throw fault(kind===kinds.inputs?"Recording changed; choose the original file again":"Separated tracks unavailable",404);}
  }
  function cancel(b){strict(b,["id","draftToken"]);const prev=saved();observe(prev);checkToken(b,prev);if(!run||b.id!==run.job.id)throw fault("Unknown speech separation",409);if(!run.cancelled){if(!persistAttempt(run,{job:{...run.job,state:"cancelling"}}))throw conflict();run.cancelled=true;run.discard?.();}return status();}
  function outputBytes(id){return store.transaction(()=>{const item=output(id),record=result(item.resultId),{outputs}=verifyResult(record),media=outputs.find(x=>x.id===id);if(!media||!same(media,item))throw fault("Separated tracks unavailable",404);const bytes=readRecording(canonical,media,kinds.outputs),wav=separationOutputWav(bytes);if(wav.rate!==media.rate||wav.channels!==media.channels||wav.duration!==media.duration)throw fault("Separated tracks unavailable",404);return bytes;});}
  return {status:publicMethod(status),upload:publicMethod(upload),uploadWav,sourceFile:id=>checkedFile(id,kinds.inputs),outputFile:id=>checkedFile(id,kinds.outputs),select:publicMethod(select),start:publicMethod(start),cancel:publicMethod(cancel),sourceBytes:id=>store.transaction(()=>readSource(source(id)).bytes),outputBytes,jobSnapshot(){const prev=saved();observe(prev);return {job:visibleJob(run?.expected.job??prev?.job??null),resultId:run?.expected.resultId??prev?.resultId??null,activeId:run?.job.id??null,activeDraftToken:run&&!run.detached?token(run.expected):null};}};
}
