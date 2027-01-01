import {generationRecovery} from "./tts/generation-recovery.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {maxRecordingBytes} from "./asr-source.mjs";
import {openCheckedWav,verifyCheckedWav,receiveWav} from "./long-wav.mjs";
import {longAudioStage,readStagedNativeAudio,nativeLongFetch,drainNativeResponse,nativeDiscardWatchdog} from "./long-audio-stage.mjs";
import {createConversionOutput,verifyConversionOutput,discardConversionOutputs,recoverConversionOutputs,consumeConversionOutputs,ensureConversionCapacity} from "./conversion-output.mjs";
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {recordingId as idOK,recordingHash as sha,recordingPath,readRecording} from "./asr-source.mjs";
import {turnAudio} from "./performance.mjs";
import {conversionInput,conversionSeed,convertedAudio,readConversionResponse,convertedStagedAudio,conversionBudget,validateConversionInput} from "./voice-conversion-audio.mjs";
import {conversionOperation as operation,conversionReceipt,conversionLineage,conversionFamily as family,conversionVariant as variant} from "./conversion-lineage.mjs";
import {exclusive,ownedFile,removeOwned,privateTarget,recoverConversionTargets} from "./conversion-target.mjs";
const kinds={inputs:"tool-inputs",results:"tool-results",outputs:"tool-outputs"},configKey="toolDraft:conversion";
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),token=saved=>sha(Buffer.from(JSON.stringify(saved??null)));
const activeState=job=>["running","cancelling"].includes(job?.state);
const conflict=()=>fault("Voice conversion draft changed; retry selection",409);
const slotKey=slot=>slot==="a"?"sourceAId":slot==="b"?"sourceBId":null;
const empty=()=>({operation,sourceAId:null,sourceBId:null,resultId:null,seed:42,job:null});
function strict(body,keys){if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))throw fault("Unsupported voice conversion option");}
function alive(pid){if(!Number.isSafeInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code!=="ESRCH";}}
// Within one process, an exact run nonce distinguishes a live attempt from
// a detached/stale draft even if the copied PID is still alive. For another
// process, treat a live PID conservatively; never supersede its active owner.
const localOwners=new Set();
const ownerLive=job=>job?.ownerPid===process.pid?idOK(job.ownerToken)&&localOwners.has(job.ownerToken):alive(job?.ownerPid);
// Public conversion errors are a small fixed vocabulary. Native failures and
// unexpected filesystem/transport/SQLite messages may contain private paths
// or sensitive values, so never persist or expose their raw diagnostics.
const safeErrors=new Set([GENERATION_STOP_UNCONFIRMED,"Voice conversion requires recordings of at least 0.5 seconds","Not enough available RAM for the native long audio operation","Result exceeds the standard RIFF WAV format; split the recording explicitly","Not enough disk space for the recording and result","Could not save long audio stage","Invalid long audio response","Native long audio requires a locally managed engine","Backup in progress","Setup required","Recording changed; choose the original file again",
  "Voice conversion failed","Voice conversion draft changed; retry selection","Unsupported voice conversion option","Could not save voice conversion state","Unknown voice conversion recording","Unknown voice conversion","Choose recording A or B","Choose two recordings first","Busy","Select and load a voice conversion model","Voice conversion in progress","Voice conversion interrupted; retry","Voice conversion model changed","Voice conversion cancelled","Voice conversion recording changed","Voice conversion reference changed","Recording A changed; choose the original file again","Recording B changed; choose the original file again","Converted recording unavailable","Choose a PCM16 WAV file up to 25 MB","Choose a valid PCM16 WAV recording","Recording must be at most 10 minutes","Voice conversion requires recordings from 0.5 to 30 seconds","Choose a recording containing a voice, not silence","Invalid voice conversion seed","Invalid voice conversion response","Unexpected voice conversion output","Invalid converted WAV","Invalid converted audio format","Unexpected converted audio length","Converted audio is silent","Voice conversion response is too large","Invalid voice conversion output",
]);
const safeError=message=>typeof message==="string"&&safeErrors.has(message)?message:"Voice conversion failed";
const publicMethod=fn=>(...args)=>{try{return fn(...args);}catch(e){throw fault(safeError(e?.message),[400,404,409,500,503].includes(e?.status)?e.status:400);}};
function known(store,kind,id){if(!idOK(id))throw fault("Unknown voice conversion recording",404);try{const item=store.read(kind,id);if(item.id===id&&item.operation===operation)return item;}catch{}throw fault("Unknown voice conversion recording",404);}
export function conversionStudio({root,store,models,base,lock,fetchImpl=fetch,recovery=generationRecovery(store),longFetchImpl=fetchImpl===fetch?nativeLongFetch:((base,body,{signal}={})=>fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal}))}){
  const canonical=fs.realpathSync(root);for(const kind of [kinds.inputs,kinds.outputs])fs.mkdirSync(path.join(canonical,kind),{recursive:true});
  const source=id=>known(store,kinds.inputs,id),result=id=>known(store,kinds.results,id),output=id=>known(store,kinds.outputs,id);
  const saved=()=>store.config(configKey)??null,current=()=>saved()??empty();let run=null;
  const checkToken=(b,prev)=>{if(typeof b.draftToken!=="string"||b.draftToken!==token(prev))throw conflict();};
  const update=(prev,patch)=>({...prev??empty(),...patch,revision:randomUUID()});
  function writeDraft(next){store.config(configKey,next);if(!same(saved(),next))throw fault("Could not save voice conversion state");}
  function writeRow(kind,item){store.save(kind,item);if(!same(store.read(kind,item.id),item))throw fault("Could not save voice conversion state");}
  function ready(key){return typeof key==="string"&&/^[a-f0-9]{20}$/.test(key)&&models.active()===key&&models.canConvertVoice();}
  function readSource(item,letter){try{if(!same(source(item.id),item)||!conversionReceipt(item))throw Error();const bytes=readRecording(canonical,item,kinds.inputs),wav=turnAudio(bytes);if(wav.rate!==item.rate||wav.channels!==item.channels||wav.pcm.length/(2*wav.channels*wav.rate)!==item.duration)throw Error();return bytes;}catch{throw fault("Recording "+letter+" changed; choose the original file again");}}
  function verifyResult(item){const a=source(item.sourceAId),b=source(item.sourceBId),media=output(item.id);if(!conversionLineage(media,item,a,b))throw fault("Converted recording unavailable",404);return {a,b,media};}
  function present(item,kind){try{if(!conversionReceipt(item))return false;const file=recordingPath(canonical,item.id,kind),st=fs.lstatSync(file);return st.isFile()&&!st.isSymbolicLink()&&st.size===item.size&&fs.realpathSync(file)===file;}catch{return false;}}
  const fileUnconfirmed=job=>recovery.fileUnconfirmed("vc",job);
  function recover(){recoverConversionTargets(canonical,store,ownerLive);recoverConversionOutputs(canonical,store,ownerLive);const prev=saved(),uncertain=fileUnconfirmed(prev?.job);try{store.transaction(()=>{const current=saved();if(activeState(current?.job)&&!ownerLive(current.job))writeDraft(update(current,{job:{...current.job,state:"error",error:uncertain&&same(current,prev)?GENERATION_STOP_UNCONFIRMED:"Voice conversion interrupted; retry"}}));});}catch(e){if(!uncertain)throw e;}}
  // A second live server must not turn another process's running attempt into
  // a crash. Only a definitely absent owner can be recovered; all writes CAS.
  recover();
  function status(){const snapshot=saved();if(!run&&activeState(snapshot?.job)&&!ownerLive(snapshot.job))recover();const prev=saved(),draft=prev??empty();let a=null,b=null,selected=null,sourceAUnavailable=false,sourceBUnavailable=false,outputUnavailable=false;
    if(draft.sourceAId)try{a=source(draft.sourceAId);sourceAUnavailable=!present(a,kinds.inputs);}catch{sourceAUnavailable=true;}
    if(draft.sourceBId)try{b=source(draft.sourceBId);sourceBUnavailable=!present(b,kinds.inputs);}catch{sourceBUnavailable=true;}
    if(draft.resultId)try{selected=result(draft.resultId);if(selected.sourceAId!==draft.sourceAId||selected.sourceBId!==draft.sourceBId)throw fault("Converted recording unavailable",404);const checked=verifyResult(selected);outputUnavailable=!present(checked.media,kinds.outputs);}catch{selected=null;outputUnavailable=true;}
    // Do not leak internal owner PID/receipts into public drafts. CAS covers
    // the exact private row including revision and ownership, not this view.
    const view={operation,sourceAId:draft.sourceAId??null,sourceBId:draft.sourceBId??null,resultId:draft.resultId??null,seed:draft.seed??42};
    const shown=!run&&activeState(draft.job)&&fileUnconfirmed(draft.job)?{...draft.job,state:"error",error:GENERATION_STOP_UNCONFIRMED}:draft.job;const publicJob=shown?Object.fromEntries(Object.entries(shown).filter(([k])=>["id","state","time","sourceAId","sourceBId","modelKey","seed"].includes(k))):null;
    if(publicJob&&shown.state==="error")publicJob.error=safeError(shown.error);
    return {draft:{...view,job:publicJob},draftToken:token(prev),sourceA:a,sourceB:b,result:selected,sourceAUnavailable,sourceBUnavailable,outputUnavailable,
      recent:store.list(kinds.results,40,operation).filter(x=>idOK(x?.id)&&x.operation===operation).map(x=>({id:x.id,time:x.time,sourceAName:x.sourceAName,sourceBName:x.sourceBName,duration:x.output?.duration,seed:x.seed}))};}
  function idle(prev){if(run||activeState(prev?.job))throw fault("Voice conversion in progress",409);}
  function change(b,keys,fn){strict(b,keys);let next;store.transaction(()=>{const prev=saved();checkToken(b,prev);idle(prev);next=fn(prev);writeDraft(next);});return status();}
  function upload(b){strict(b,["slot","name","audio","draftToken"]);const slot=slotKey(b.slot);if(!slot)throw fault("Choose recording A or B");const before=saved();checkToken(b,before);idle(before);
    const {bytes,rate,channels,duration}=conversionInput(b.audio),name=typeof b.name==="string"?b.name.replace(/[\\/\u0000-\u001f]/g,"_").slice(0,200).trim():"";
    const item={id:randomUUID(),operation,name:name||"Recording.wav",time:Date.now(),size:bytes.length,sha:sha(bytes),rate,channels,duration},file=recordingPath(canonical,item.id,kinds.inputs),receipt=exclusive(file,bytes);
    try{return change(b,["slot","name","audio","draftToken"],prev=>{ownedFile(file,receipt);readRecording(canonical,item,kinds.inputs);writeRow(kinds.inputs,item);ownedFile(file,receipt);return update(prev,{[slot]:item.id,resultId:null,job:null});});}
    catch(e){try{store.read(kinds.inputs,item.id);}catch{removeOwned(file,receipt);}throw e;}
  }
  const extended=item=>item.size>maxRecordingBytes||item.duration>30;
  async function uploadWav(b,req,{contentLength,canCommit=()=>{}}={}){
    strict(b,["slot","name","draftToken"]);const slot=slotKey(b.slot);if(!slot)throw fault("Choose recording A or B");
    const check=()=>{canCommit();const prev=saved();checkToken(b,prev);idle(prev);};check();let received;
    try{received=await receiveWav(canonical,store,kinds.inputs,operation,b.name,req,{check,contentLength,validate:validateConversionInput});
      if(!conversionReceipt(received.item))throw fault("Choose a valid PCM16 WAV recording");
      const next=change(b,["slot","name","draftToken"],prev=>{received.guard();writeRow(kinds.inputs,received.item);received.guard();return update(prev,{[slot]:received.item.id,resultId:null,job:null});});received.complete();return next;
    }catch(e){throw fault(safeError(e?.message),e?.status||400);}finally{received?.close();}
  }
  function select(b){return change(b,["id","draftToken"],prev=>{const selected=result(b.id);verifyResult(selected);return update(prev,{sourceAId:selected.sourceAId,sourceBId:selected.sourceBId,resultId:selected.id,seed:selected.seed,job:null});});}
  function start(b){strict(b,["modelKey","sourceAId","sourceBId","seed","draftToken"]);if(lock.busy||lock.queued())throw fault("Busy",409);if(recovery.blocked())throw fault(GENERATION_STOP_UNCONFIRMED,409);let inputs,bytes,attempt;
    store.transaction(()=>{const prev=saved();checkToken(b,prev);idle(prev);if(!ready(b.modelKey))throw fault("Select and load a voice conversion model",409);
      if(!prev?.sourceAId||!prev.sourceBId||prev.sourceAId!==b.sourceAId||prev.sourceBId!==b.sourceBId)throw fault("Choose two recordings first");
      inputs=[source(prev.sourceAId),source(prev.sourceBId)];
      if(inputs.some(extended)){const opened=[];try{for(const input of inputs){if(!conversionReceipt(input))throw fault("Choose a valid PCM16 WAV recording");const o=openCheckedWav(canonical,input,kinds.inputs);opened.push(o);validateConversionInput(o.fd,o.audio);}conversionBudget(canonical,opened[0].audio,opened[1].audio);ensureConversionCapacity(store);}finally{for(const o of opened)o.close();}}
      else {bytes=[readSource(inputs[0],"A"),readSource(inputs[1],"B")];for(const wav of bytes)conversionInput(wav.toString("base64"));}
      const seed=conversionSeed(b.seed===undefined?(prev.seed??42):b.seed),job={id:randomUUID(),state:"running",time:Date.now(),sourceAId:inputs[0].id,sourceBId:inputs[1].id,modelKey:b.modelKey,seed,ownerPid:process.pid,ownerToken:randomUUID()};
      attempt={job,cancelled:false,detached:false,expected:update(prev,{seed,job})};if(!bytes)attempt.lease=recovery.acquire(job.id,{scope:"vc",fileOwnerToken:job.ownerToken});writeDraft(attempt.expected);
    });run=attempt;localOwners.add(attempt.job.ownerToken);lock.busy=true;if(bytes)void finish(attempt,inputs,bytes);else void finishLong(attempt,inputs);return status();}
  // Compare exact persisted draft within SQLite's writer transaction. Once
  // detached, never reacquire permission through rollback/ABA of another row.
  function persistAttempt(attempt,patch,{rows=[],guard=()=>{},staged=[],finalize=()=>{}}={}){
    if(attempt.detached)return false;let next;
    const committed=store.transaction(()=>{if(!same(saved(),attempt.expected))return false;guard();for(const [kind,item] of rows)writeRow(kind,item);next=update(attempt.expected,patch);writeDraft(next);guard();if(!same(saved(),next))throw fault("Could not save voice conversion state");if(staged.length)consumeConversionOutputs(store,staged);finalize();return true;});
    if(!committed){attempt.detached=true;return false;}attempt.expected=next;return true;
  }
  async function finish(attempt,inputs,bytes){const {job}=attempt;let privateRef,mediaFile,mediaReceipt,mediaId,published=false;
    const ensure=(checkDraft=true)=>{if(attempt.cancelled)throw fault("Voice conversion cancelled");if(attempt.detached||checkDraft&&!same(saved(),attempt.expected)){attempt.detached=true;throw conflict();}if(run!==attempt||!ready(job.modelKey))throw fault("Voice conversion model changed",409);readSource(inputs[0],"A");readSource(inputs[1],"B");privateRef?.verify();};
    try{ensure();privateRef=privateTarget(canonical,store,job,bytes[1]);ensure();const response=await fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:models.engineId(),request:{audio_base64:bytes[0].toString("base64"),voice_ref:privateRef.file,options:{seed:job.seed}}}),signal:AbortSignal.timeout(600000)});
      const raw=await readConversionResponse(response);if(!response.ok)throw fault("Voice conversion failed");ensure();const audio=convertedAudio(raw,inputs[0].duration),id=mediaId=randomUUID(),time=Date.now();
      const media={id,operation,time,size:audio.bytes.length,sha:sha(audio.bytes),rate:audio.rate,channels:audio.channels,duration:audio.duration},record={id,task:"vc",operation,family,variant,modelKey:job.modelKey,sourceAId:inputs[0].id,sourceBId:inputs[1].id,sourceAName:inputs[0].name,sourceBName:inputs[1].name,sourceAReceipt:conversionReceipt(inputs[0]),sourceBReceipt:conversionReceipt(inputs[1]),seed:job.seed,time,output:media,...(audio.timing?{timing:audio.timing}:{})};
      if(!conversionLineage(media,record,...inputs))throw fault("Invalid voice conversion output");mediaFile=recordingPath(canonical,id,kinds.outputs);mediaReceipt=exclusive(mediaFile,audio.bytes);
      // CAS, both persisted source receipts, model revision, actual output
      // descriptor and digest; never publish partial or a stale attempt.
      published=persistAttempt(attempt,{resultId:id,job:{...job,state:"ready"}},{rows:[[kinds.outputs,media],[kinds.results,record]],guard:()=>{ensure(false);ownedFile(mediaFile,mediaReceipt);readRecording(canonical,media,kinds.outputs);}});
    }catch(error){if(run===attempt){const failed={...job,state:attempt.cancelled?"cancelled":"error",...(attempt.cancelled?{}:{error:safeError(error?.message)})};try{persistAttempt(attempt,{job:failed});}catch{}}}
    finally{localOwners.delete(job.ownerToken);privateRef?.clear();if(!published&&mediaReceipt){try{store.read(kinds.outputs,mediaId);}catch{removeOwned(mediaFile,mediaReceipt);}}if(run===attempt){run=null;lock.busy=false;}}
  }
  async function finishLong(attempt,inputs){const {job}=attempt,opened=[],stages=[],owners=[],staged=[];let published=false,requestSent=false,nativeComplete=false,receipt=attempt.lease;const watchdog=nativeDiscardWatchdog();
    const ensure=(checkDraft=true)=>{if(attempt.cancelled)throw fault("Voice conversion cancelled");if(attempt.detached||checkDraft&&!same(saved(),attempt.expected)){attempt.detached=true;throw conflict();}if(run!==attempt||!ready(job.modelKey))throw fault("Voice conversion model changed",409);
      for(let i=0;i<2;i++){if(!same(source(inputs[i].id),inputs[i]))throw fault("Recording "+"AB"[i]+" changed; choose the original file again");opened[i]?.check();if(owners[i])stages[i].verify(owners[i]);}};
    try{
      ensure();for(const item of inputs){const o=openCheckedWav(canonical,item,kinds.inputs);opened.push(o);validateConversionInput(o.fd,o.audio);}const budget=conversionBudget(canonical,opened[0].audio,opened[1].audio);
      // Exact independent private inputs. The pinned MeanVC2 offline run
      // processes the full source continuously and embeds the full target.
      // No synthetic split or truncated target reference is introduced.
      for(const o of opened){const stage=longAudioStage(canonical);stages.push(stage);owners.push(await stage.input(o,ensure));}
      ensure();requestSent=true;attempt.discard=watchdog.discard;const response=await longFetchImpl(base,{model:models.engineId(),request:{audio:owners[0].file,voice_ref:owners[1].file,options:{seed:job.seed}}},{signal:watchdog.signal});
      const stream={onDiscard:watchdog.discard,onProgress:watchdog.progress,onComplete:()=>{nativeComplete=true;watchdog.complete();}};
      if(!response.ok){await drainNativeResponse(response,stream);throw fault("Voice conversion failed");}
      const decoded=await readStagedNativeAudio(response,stages[0],{maxFiles:1,maxAudioBytes:budget.maxAudioBytes,check:ensure,...stream});ensure();
      const audio=convertedStagedAudio(stages[0],decoded,inputs[0].duration);for(let i=0;i<2;i++){await verifyCheckedWav(opened[i],{check:ensure});stages[i].verify(owners[i],{hash:true});}ensure();
      const o=audio.owner,id=randomUUID(),time=Date.now(),media={id,operation,time,size:o.size,sha:o.sha,rate:o.audio.rate,channels:o.audio.channels,duration:o.audio.duration},record={id,task:"vc",operation,family,variant,modelKey:job.modelKey,sourceAId:inputs[0].id,sourceBId:inputs[1].id,sourceAName:inputs[0].name,sourceBName:inputs[1].name,sourceAReceipt:conversionReceipt(inputs[0]),sourceBReceipt:conversionReceipt(inputs[1]),seed:job.seed,time,output:media,...(audio.timing?{timing:audio.timing}:{})};
      if(!conversionLineage(media,record,...inputs))throw fault("Invalid voice conversion output");
      ensure();staged.push(createConversionOutput(canonical,store,job,id,o,stages[0]));
      published=persistAttempt(attempt,{resultId:id,job:{...job,state:"ready"}},{rows:[[kinds.outputs,media],[kinds.results,record]],staged,finalize:()=>recovery.settle(receipt),guard:()=>{ensure(false);verifyConversionOutput(canonical,staged[0]);stages[0].verify(o);}});
      if(published)receipt=null;else{store.transaction(()=>recovery.settle(receipt));receipt=null;}
    }catch(error){const uncertain=requestSent&&!nativeComplete,cancelled=attempt.cancelled&&!uncertain,failed={...job,state:cancelled?"cancelled":"error",...(cancelled?{}:{error:uncertain?GENERATION_STOP_UNCONFIRMED:safeError(error?.message)})};
      if(receipt)try{const finalize=()=>uncertain?recovery.unconfirmed(receipt):recovery.settle(receipt);if(!persistAttempt(attempt,{job:failed},{finalize}))store.transaction(finalize);if(!uncertain)receipt=null;}catch{recovery.failed(receipt);}
    }finally{
      watchdog.close();attempt.discard=undefined;localOwners.delete(job.ownerToken);if(!published&&staged.length)discardConversionOutputs(canonical,store,staged);for(const o of opened)o.close();
      const cleanups=stages.map(stage=>stage.close({retainInput:requestSent&&!nativeComplete})).filter(Boolean);if(cleanups.length&&receipt)recovery.retainCleanup(receipt,()=>{for(const cleanup of cleanups)cleanup();});
      if(run===attempt){run=null;lock.busy=false;}
    }
  }
  async function checkedFile(id,kind){const lookup=()=>kind===kinds.inputs?source(id):verifyResult(result(id)).media;let opened;try{const item=store.transaction(lookup);if(!conversionReceipt(item))throw Error();opened=openCheckedWav(canonical,item,kind);await verifyCheckedWav(opened);if(!same(store.transaction(lookup),item))throw Error();opened.check();return opened;}catch{opened?.close();throw fault(kind===kinds.outputs?"Converted recording unavailable":"Recording changed; choose the original file again",404);}}
  function cancel(b){strict(b,["id","draftToken"]);const prev=saved();checkToken(b,prev);if(!run||b.id!==run.job.id)throw fault("Unknown voice conversion",409);if(!run.cancelled){if(!persistAttempt(run,{job:{...run.job,state:"cancelling"}}))throw conflict();run.cancelled=true;run.discard?.();}return status();}
  function outputBytes(id){const record=result(id),{media}=verifyResult(record);return readRecording(canonical,media,kinds.outputs);}
  return {status:publicMethod(status),upload:publicMethod(upload),uploadWav,sourceFile:id=>checkedFile(id,kinds.inputs),outputFile:id=>checkedFile(id,kinds.outputs),select:publicMethod(select),start:publicMethod(start),cancel:publicMethod(cancel),sourceBytes:id=>readRecording(canonical,source(id),kinds.inputs),outputBytes,jobSnapshot(){const prev=saved();return {job:run?.expected.job??(!run&&activeState(prev?.job)&&fileUnconfirmed(prev.job)?{...prev.job,state:"error",error:GENERATION_STOP_UNCONFIRMED}:prev?.job??null),resultId:run?.expected.resultId??prev?.resultId??null,activeId:run?.job.id??null,activeDraftToken:run&&!run.detached?token(run.expected):null};}};
}
