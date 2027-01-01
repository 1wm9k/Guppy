import {generationRecovery} from "./tts/generation-recovery.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {maxRecordingBytes} from "./asr-source.mjs";
import {openCheckedWav,verifyCheckedWav,receiveWav,containsSignal,requireDisk} from "./long-wav.mjs";
import {longAudioStage,availableNativeMemory,nativeLongFetch,readNativeMetadata,drainNativeResponse,nativeDiscardWatchdog} from "./long-audio-stage.mjs";
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {recordingId as idOK,recordingHash as sha,recordingPath,readRecording} from "./asr-source.mjs";
import {alignmentInput,alignmentWav,alignmentNativeWav,alignmentText,alignmentDetails,readAlignmentResponse,alignmentOptions,alignmentGeometry,alignmentMaxWords,completeAlignmentWords} from "./alignment-audio.mjs";
import {alignmentOperation as operation,alignmentFamily as family,alignmentVariant as variant,alignmentTask as nativeTask,alignmentReceipt,alignmentSource,alignmentLineage} from "./alignment-lineage.mjs";
import {exclusive,ownedFile,removeOwned} from "./conversion-target.mjs";

const inputs="tool-inputs",results="tool-results",configKey="toolDraft:alignment";
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),token=saved=>sha(Buffer.from(JSON.stringify(saved??null)));
const active=job=>["running","cancelling"].includes(job?.state);
const conflict=()=>fault("Alignment draft changed; retry selection",409);
const empty=()=>({operation,sourceId:null,resultId:null,job:null,text:"",language:null});
function strict(body,keys){if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))throw fault("Unsupported alignment option");}
function alive(pid){if(!Number.isSafeInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){return e.code!=="ESRCH";}}
const owners=new Set();
const ownerLive=job=>job?.ownerPid===process.pid?idOK(job.ownerToken)&&owners.has(job.ownerToken):alive(job?.ownerPid);
const saveError="Could not save alignment state",changed="Recording changed; choose the original file again";
const errors=new Set([GENERATION_STOP_UNCONFIRMED,"Choose a valid PCM16 WAV recording","Alignment requires a recording from 0.5 seconds to 5 minutes","Enter the known transcript for alignment","Not enough available RAM for the native long audio operation","Native result metadata exceeds available memory","Not enough disk space for the recording and result","Native long audio requires a locally managed engine","Could not save long audio stage","Invalid long audio response","Backup in progress","Setup required","Alignment returned only part of the transcript","Transcript exceeds the alignment model context","Alignment failed","Alignment draft changed; retry selection","Unsupported alignment option",saveError,changed,"Unknown alignment recording","Unknown alignment","Choose a recording first","Busy","Select and load an alignment model","Alignment in progress","Alignment interrupted; retry","Alignment model changed","Alignment cancelled","Alignment result unavailable","Choose a valid PCM16 WAV file up to 25 MB","Alignment requires a recording from 0.5 to 30 seconds","Choose Russian or English for alignment","Enter the known transcript for alignment (up to 4000 characters)","Invalid alignment response","Alignment response is too large","No usable alignment timings","Recording contains only digital silence"]);
const safeError=message=>typeof message==="string"&&errors.has(message)?message:"Alignment failed";
const publicMethod=fn=>(...args)=>{try{return fn(...args);}catch(e){throw fault(safeError(e?.message),[400,404,409,500,503].includes(e?.status)?e.status:400);}};
function known(store,kind,id){if(!idOK(id))throw fault("Unknown alignment recording",404);try{const item=store.read(kind,id);if(item.id===id&&item.operation===operation)return item;}catch{}throw fault("Unknown alignment recording",404);}
export function alignmentStudio({root,store,models,base,lock,fetchImpl=fetch,recovery=generationRecovery(store),longFetchImpl=fetchImpl===fetch?nativeLongFetch:((base,body,{signal}={})=>fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal}))}){
  const canonical=fs.realpathSync(root);fs.mkdirSync(path.join(canonical,inputs),{recursive:true});
  const source=id=>known(store,inputs,id),result=id=>known(store,results,id),saved=()=>store.config(configKey)??null;let run=null;
  const checkToken=(b,prev)=>{if(typeof b.draftToken!=="string"||b.draftToken!==token(prev))throw conflict();};
  const update=(prev,patch)=>({...prev??empty(),...patch,operation,revision:randomUUID()});
  function writeDraft(next){store.config(configKey,next);if(!same(saved(),next))throw fault(saveError);}
  function writeRow(kind,item){if(store.hasMedia(kind,item.id))throw fault(saveError);store.save(kind,item);verifyRow(kind,item);}
  function verifyRow(kind,item){if(!same(store.read(kind,item.id),item))throw fault(saveError);}
  const ready=key=>typeof key==="string"&&/^[a-f0-9]{20}$/.test(key)&&models.active()===key&&models.canAlignText();
  function readSource(item){
    try{
      if(!alignmentSource(item)||!same(source(item.id),item))throw Error();
      const f=recordingPath(canonical,item.id,inputs),before=fs.lstatSync(f,{bigint:true});
      if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.ino===0n)throw Error();
      const bytes=readRecording(canonical,item,inputs),after=fs.lstatSync(f,{bigint:true}),audio=alignmentWav(bytes);
      if(!after.isFile()||!["dev","ino","birthtimeNs","size","mtimeNs","ctimeNs","nlink"].every(k=>before[k]===after[k])||
        audio.rate!==item.rate||audio.channels!==item.channels||audio.frames!==item.frames||audio.duration!==item.duration)throw Error();
      return audio;
    }catch{throw fault(changed);}
  }
  function verifyResult(item){try{const original=source(item.sourceId);if(!alignmentLineage(item,original))throw Error();return original;}catch{throw fault("Alignment result unavailable",404);}}
  function present(item){try{if(!alignmentSource(item))return false;const file=recordingPath(canonical,item.id,inputs),st=fs.lstatSync(file);return st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size===item.size&&fs.realpathSync(file)===file;}catch{return false;}}
  const fileUnconfirmed=job=>recovery.fileUnconfirmed("align",job);
  function recover(){const prev=saved(),uncertain=fileUnconfirmed(prev?.job);try{store.transaction(()=>{const current=saved();if(active(current?.job)&&!ownerLive(current.job))writeDraft(update(current,{job:{...current.job,state:"error",error:uncertain&&same(current,prev)?GENERATION_STOP_UNCONFIRMED:"Alignment interrupted; retry"}}));});}catch(e){if(!uncertain)throw e;}}
  recover();
  // Once a different persisted draft is observed, an old in-flight attempt
  // is permanently detached even if another writer later restores its JSON.
  function observe(prev){if(run&&!same(prev,run.expected))run.detached=true;}
  function visibleJob(job){if(!job)return null;if(!run&&active(job)&&fileUnconfirmed(job))job={...job,state:"error",error:GENERATION_STOP_UNCONFIRMED};const out=Object.fromEntries(Object.entries(job).filter(([k])=>["id","state","time","sourceId","modelKey","language"].includes(k)));if(job.state==="error")out.error=safeError(job.error);return out;}
  function localJob(){return run?{...run.job,state:run.cancelled?"cancelling":"running"}:null;}
  function status(){
    let prev=saved();observe(prev);if(!run&&active(prev?.job)&&!ownerLive(prev.job)){recover();prev=saved();}
    const draft=prev??empty();let original=null,selected=null,sourceUnavailable=false,resultUnavailable=false;
    if(draft.sourceId)try{original=source(draft.sourceId);if(!alignmentSource(original))throw Error();sourceUnavailable=!present(original);}catch{original=null;sourceUnavailable=true;}
    if(draft.resultId)try{selected=result(draft.resultId);if(selected.sourceId!==draft.sourceId)throw Error();verifyResult(selected);}catch{selected=null;resultUnavailable=true;}
    let text="",language=null;try{({text,language}=alignmentText(draft.text,draft.language));}catch{}
    const recent=store.list(results,40,operation).flatMap(x=>{try{verifyResult(x);return [{id:x.id,time:x.time,sourceName:x.sourceName,language:x.language,count:x.words.length}];}catch{return [];}});
    return {draft:{operation,sourceId:draft.sourceId??null,resultId:draft.resultId??null,job:visibleJob(draft.job),text,language},draftToken:token(prev),activeJob:visibleJob(localJob()),canCancel:!!run&&!run.cancelled,source:original,result:selected,sourceUnavailable,resultUnavailable,recent};
  }
  function idle(prev){if(run||active(prev?.job))throw fault("Alignment in progress",409);}
  function upload(b){
    strict(b,["name","audio","draftToken"]);const before=saved();checkToken(b,before);idle(before);
    const audio=alignmentInput(b.audio),name=typeof b.name==="string"?b.name.replace(/[\\/\u0000-\u001f]/g,"_").slice(0,200).trim():"";
    const item={id:randomUUID(),operation,name:name||"Recording.wav",time:Date.now(),size:audio.bytes.length,sha:sha(audio.bytes),rate:audio.rate,channels:audio.channels,frames:audio.frames,duration:audio.duration};
    const file=recordingPath(canonical,item.id,inputs),receipt=exclusive(file,audio.bytes);
    try{
      store.transaction(()=>{const prev=saved();checkToken(b,prev);idle(prev);ownedFile(file,receipt);writeRow(inputs,item);readSource(item);
        const next=update(prev,{sourceId:item.id,resultId:null,job:null,text:"",language:null});writeDraft(next);
        ownedFile(file,receipt);readSource(item);verifyRow(inputs,item);if(!same(saved(),next))throw fault(saveError);
      });
      return status();
    }catch(e){try{if(!store.hasMedia(inputs,item.id))removeOwned(file,receipt);}catch{}throw e;}
  }
  const extended=(item,known)=>item.size>maxRecordingBytes||item.duration>30||item.rate>48000||known.text.length>4000||Buffer.byteLength(known.text)>16*1024;
  function validateInput(fd,audio){if(!alignmentGeometry(audio))throw fault("Alignment requires a recording from 0.5 seconds to 5 minutes");}
  function budget(audio,known){const frames=Math.round(audio.frames*16000/audio.rate),textBytes=Buffer.byteLength(known.text),features=Math.ceil(frames/160),
    // Native decode/resample, 128-bin features and whole prompt metadata.
    // The pinned model, not Guppy, tokenizes the full supplied transcript.
    estimate=audio.frames*audio.channels*8+frames*12+features*128*8+textBytes*16,
    available=availableNativeMemory(),metadataBytes=Math.min(0x1fffffe8,Math.floor((available*.8-estimate)/8),textBytes*12+alignmentMaxWords*256+65536);
    if(!Number.isFinite(estimate)||metadataBytes<4096)throw fault("Not enough available RAM for the native long audio operation",409);
    requireDisk(canonical,audio.size);return metadataBytes;
  }
  async function uploadWav(b,req,{contentLength,canCommit=()=>{}}={}){
    strict(b,["name","draftToken"]);const check=()=>{canCommit();const prev=saved();checkToken(b,prev);idle(prev);};check();let received;
    try{received=await receiveWav(canonical,store,inputs,operation,b.name,req,{check,contentLength,validate:validateInput});
      // Exact integer sample count derived from the validated PCM descriptor.
      const item={...received.item,frames:Math.round(received.item.duration*received.item.rate)};
      if(!alignmentSource(item))throw fault("Choose a valid PCM16 WAV recording");
      store.transaction(()=>{const prev=saved();checkToken(b,prev);idle(prev);received.guard();writeRow(inputs,item);received.guard();verifyRow(inputs,item);const next=update(prev,{sourceId:item.id,resultId:null,job:null,text:"",language:null});writeDraft(next);if(!same(saved(),next))throw fault(saveError);});received.complete();return status();
    }catch(e){throw fault(safeError(e?.message),e?.status||400);}finally{received?.close();}
  }
  function select(b){strict(b,["id","draftToken"]);store.transaction(()=>{const prev=saved();checkToken(b,prev);idle(prev);const item=result(b.id);verifyResult(item);
    const next=update(prev,{sourceId:item.sourceId,resultId:item.id,job:null,text:item.text,language:item.language});writeDraft(next);verifyRow(results,item);verifyResult(item);if(!same(saved(),next))throw fault(saveError);
  });return status();}
  function start(b){
    strict(b,["modelKey","sourceId","text","language","draftToken"]);const knownText=alignmentText(b.text,b.language);
    if(lock.busy||lock.queued())throw fault("Busy",409);if(recovery.blocked())throw fault(GENERATION_STOP_UNCONFIRMED,409);let original,audio,attempt;
    store.transaction(()=>{const prev=saved();checkToken(b,prev);idle(prev);
      if(!ready(b.modelKey))throw fault("Select and load an alignment model",409);
      if(!prev?.sourceId||prev.sourceId!==b.sourceId)throw fault("Choose a recording first");
      original=source(prev.sourceId);
      if(extended(original,knownText)){if(!alignmentSource(original))throw fault(changed);const opened=openCheckedWav(canonical,original,inputs,{singleLink:true});try{validateInput(opened.fd,opened.audio);if(!containsSignal(opened.fd,opened.audio))throw fault("Recording contains only digital silence");budget(opened.audio,knownText);}finally{opened.close();}}
      else {audio=readSource(original);if(!audio.pcm.some(byte=>byte!==0))throw fault("Recording contains only digital silence");}
      // Exact digital silence is provable; nonzero noise is not proof of speech.
      const job={id:randomUUID(),state:"running",time:Date.now(),sourceId:original.id,sourceReceipt:alignmentReceipt(original),modelKey:b.modelKey,language:knownText.language,textSha:knownText.textSha,ownerPid:process.pid,ownerToken:randomUUID()};
      attempt={job,cancelled:false,detached:false,expected:update(prev,{job,text:knownText.text,language:knownText.language})};
      if(!audio)attempt.lease=recovery.acquire(job.id,{scope:"align",fileOwnerToken:job.ownerToken});writeDraft(attempt.expected);if(audio)readSource(original);if(!ready(b.modelKey)||!same(saved(),attempt.expected))throw fault(saveError);
    });
    run=attempt;owners.add(attempt.job.ownerToken);lock.busy=true;if(audio)void finish(attempt,original,audio,knownText);else void finishLong(attempt,original,knownText);return status();
  }
  function persistAttempt(attempt,patch,{rows=[],guard=()=>{},finalize=()=>{}}={}){
    if(attempt.detached)return false;let next;
    const committed=store.transaction(()=>{if(!same(saved(),attempt.expected))return false;guard();
      for(const [kind,item] of rows)writeRow(kind,item);next=update(attempt.expected,patch);writeDraft(next);guard();
      for(const [kind,item] of rows)verifyRow(kind,item);
      if(!same(saved(),next))throw fault(saveError);finalize();return true;
    });
    if(!committed){attempt.detached=true;return false;}attempt.expected=next;return true;
  }
  async function finish(attempt,original,audio,knownText){
    const {job}=attempt;
    const ensure=(checkDraft=true)=>{if(attempt.cancelled)throw fault("Alignment cancelled");if(checkDraft)observe(saved());if(attempt.detached)throw conflict();if(run!==attempt||!ready(job.modelKey))throw fault("Alignment model changed",409);readSource(original);};
    try{
      ensure();
      const response=await fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:models.engineId(),request:{audio_base64:alignmentNativeWav(audio).toString("base64"),text:knownText.text,language:knownText.language,options:alignmentOptions}}),signal:AbortSignal.timeout(600000)});
      const raw=await readAlignmentResponse(response);if(!response.ok)throw fault("Alignment failed");ensure();
      const details=alignmentDetails(raw,audio,knownText.text,knownText.language),id=randomUUID();
      const item={id,task:nativeTask,operation,family,variant,modelKey:job.modelKey,sourceId:original.id,sourceName:original.name,sourceReceipt:alignmentReceipt(original),...knownText,options:alignmentOptions,time:Date.now(),analysisFrames:original.frames,analysis_sample_rate:original.rate,timestamp_rate_source:"original-input",...details};
      if(!alignmentLineage(item,original))throw fault("Invalid alignment response");
      persistAttempt(attempt,{resultId:id,job:{...job,state:"ready"}},{rows:[[results,item]],guard:()=>{ensure(false);if(!alignmentLineage(item,source(original.id)))throw fault("Invalid alignment response");}});
    }catch(error){if(run===attempt){const failed={...job,state:attempt.cancelled?"cancelled":"error",...(attempt.cancelled?{}:{error:safeError(error?.message)})};try{persistAttempt(attempt,{job:failed});}catch{}}}
    finally{owners.delete(job.ownerToken);if(run===attempt){run=null;lock.busy=false;}}
  }
  async function finishLong(attempt,original,knownText){const {job}=attempt;let opened,stage,input,requestSent=false,nativeComplete=false,receipt=attempt.lease;const watchdog=nativeDiscardWatchdog();
    const ensure=(checkDraft=true)=>{if(attempt.cancelled)throw fault("Alignment cancelled");if(checkDraft)observe(saved());if(attempt.detached)throw conflict();if(run!==attempt||!ready(job.modelKey))throw fault("Alignment model changed",409);if(!same(source(original.id),original))throw fault(changed);opened?.check();if(input)stage.verify(input);};
    try{
      ensure();opened=openCheckedWav(canonical,original,inputs,{singleLink:true});validateInput(opened.fd,opened.audio);if(!containsSignal(opened.fd,opened.audio))throw fault("Recording contains only digital silence");
      const limit=budget(opened.audio,knownText);stage=longAudioStage(canonical);input=await stage.input(opened,ensure);ensure();
      // One full private path and exact supplied transcript. Do not infer
      // chunk boundaries, normalize text, resample, or split the request.
      requestSent=true;attempt.discard=watchdog.discard;const response=await longFetchImpl(base,{model:models.engineId(),request:{audio:input.file,text:knownText.text,language:knownText.language,options:alignmentOptions}},{signal:watchdog.signal});
      const stream={onDiscard:watchdog.discard,onProgress:watchdog.progress,onComplete:()=>{nativeComplete=true;watchdog.complete();}};
      if(!response.ok){await drainNativeResponse(response,stream);throw fault("Alignment failed");}
      const raw=await readNativeMetadata(response,limit,{check:ensure,...stream});ensure();
      const details=alignmentDetails(raw,opened.audio,knownText.text,knownText.language);if(!completeAlignmentWords(details.words,knownText.text))throw fault("Alignment returned only part of the transcript");
      await verifyCheckedWav(opened,{check:ensure});stage.verify(input,{hash:true});ensure();
      const id=randomUUID(),item={id,task:nativeTask,operation,family,variant,modelKey:job.modelKey,sourceId:original.id,sourceName:original.name,sourceReceipt:alignmentReceipt(original),...knownText,options:alignmentOptions,time:Date.now(),analysisFrames:original.frames,analysis_sample_rate:original.rate,timestamp_rate_source:"original-input",...details,wordCoverage:"full-transcript"};
      if(!alignmentLineage(item,original))throw fault("Invalid alignment response");
      if(persistAttempt(attempt,{resultId:id,job:{...job,state:"ready"}},{rows:[[results,item]],guard:()=>{ensure(false);if(!alignmentLineage(item,source(original.id)))throw fault("Invalid alignment response");},finalize:()=>recovery.settle(receipt)}))receipt=null;
      else{store.transaction(()=>recovery.settle(receipt));receipt=null;}
    }catch(error){const uncertain=requestSent&&!nativeComplete,cancelled=attempt.cancelled&&!uncertain,failed={...job,state:cancelled?"cancelled":"error",...(cancelled?{}:{error:uncertain?GENERATION_STOP_UNCONFIRMED:safeError(error?.message)})};
      if(receipt)try{const finalize=()=>uncertain?recovery.unconfirmed(receipt):recovery.settle(receipt);if(!persistAttempt(attempt,{job:failed},{finalize}))store.transaction(finalize);if(!uncertain)receipt=null;}catch{recovery.failed(receipt);}
    }finally{watchdog.close();attempt.discard=undefined;owners.delete(job.ownerToken);opened?.close();const cleanup=stage?.close({retainInput:requestSent&&!nativeComplete});if(cleanup&&receipt)recovery.retainCleanup(receipt,cleanup);if(run===attempt){run=null;lock.busy=false;}}
  }
  async function sourceFile(id){let opened;try{const item=store.transaction(()=>source(id));if(!alignmentSource(item))throw Error();opened=openCheckedWav(canonical,item,inputs,{singleLink:true});await verifyCheckedWav(opened);if(!same(store.transaction(()=>source(id)),item))throw Error();opened.check();return opened;}catch{opened?.close();throw fault(changed,404);}}
  function cancel(b){
    strict(b,["id","draftToken"]);const prev=saved();observe(prev);checkToken(b,prev);
    if(!run||b.id!==run.job.id)throw fault("Unknown alignment",409);
    if(!run.cancelled){try{persistAttempt(run,{job:{...run.job,state:"cancelling"}});}finally{run.cancelled=true;run.discard?.();}}
    // No unsafe engine interruption. Keep the shared lock until the exact
    // outstanding native request settles; never overwrite a detached draft.
    return status();
  }
  return {status:publicMethod(status),upload:publicMethod(upload),uploadWav,sourceFile,select:publicMethod(select),start:publicMethod(start),cancel:publicMethod(cancel),
    sourceBytes:id=>store.transaction(()=>readSource(source(id)).bytes),
    jobSnapshot(){const prev=saved();observe(prev);return run?{job:localJob(),resultId:run.detached?null:run.expected.resultId,activeId:run.job.id,activeDraftToken:run.detached?null:token(run.expected)}:{job:prev?.job??null,resultId:prev?.resultId??null,activeId:null,activeDraftToken:null};}
  };
}
