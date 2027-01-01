import {generationRecovery} from "./tts/generation-recovery.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "./tts/stop-generation.mjs";
import {openCheckedWav,verifyCheckedWav,verifyCheckedWavSync,receiveWav} from "./long-wav.mjs";
import {longAudioStage,readNativeMetadata,drainNativeResponse,nativeDiscardWatchdog} from "./long-audio-stage.mjs";
import {analysisResourceBudget,nativeLongTranscription} from "./long-analysis.mjs";
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {recordingId as idOK,recordingHash as sha,recordingPath,readRecording,maxRecordingBytes as maxBytes,standardRiffBytes,asrSourceKind,asrOwner,isolatedLineage,matchesIsolationReceipt} from "./asr-source.mjs";
import {turnAudio} from "./performance.mjs";
import {tinyAsrProfile} from "./model-profiles.mjs";
import {rawSubtitleFile,subtitleFormats} from "./subtitles.mjs";

// One local offline transcription draft, separate from TTS takes, voices and
// queue state. Original uploaded WAVs and typed results have independent IDs.
const kinds={inputs:"asr-inputs",results:"transcripts"};
const maxDuration=600,maxText=200000,maxSpans=20000;
const langOK=language=>tinyAsrProfile.languages.includes(language);
const finite=n=>typeof n==="number"&&Number.isFinite(n);
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const fault=(message,status=400)=>Object.assign(Error(message),{status});
function text(v,limit=maxText) {
  if(typeof v!=="string"||v.length>limit)throw fault("Invalid transcript response");
  return v;
}
// Do not synthesize timing or convert by the input WAV sample rate. The
// server's sample offsets and sample_rate are the only timestamp authority.
export function transcriptDetails(raw,{long=false,metadataLimit=maxText}={}){
  if(!raw||typeof raw!=="object"||Array.isArray(raw))throw fault("Invalid transcript response");
  const limit=long?metadataLimit:maxText,result={text:text(raw.text,limit)};
  if(raw.language!==undefined)result.language=text(raw.language,64);
  if(raw.sample_rate!==undefined){if(!integer(raw.sample_rate)||raw.sample_rate<1000||raw.sample_rate>384000)throw fault("Invalid transcript sample rate");result.sample_rate=raw.sample_rate;}
  for(const key of ["words","segments"]){
    const spans=raw[key];if(spans===undefined)continue;
    if(!Array.isArray(spans)||spans.length>(long?metadataLimit:maxSpans))throw fault("Invalid transcript timestamps");
    if(spans.length&&!result.sample_rate)throw fault("Missing transcript sample rate");
    result[key]=spans.map(span=>{
      if(!span||!integer(span.start_sample)||!integer(span.end_sample)||span.end_sample<span.start_sample)throw fault("Invalid transcript timestamps");
      const out={start_sample:span.start_sample,end_sample:span.end_sample};
      if(key==="words")out.word=text(span.word,2048);
      if(key==="segments"&&span.text!==undefined)out.text=text(span.text,limit);
      if(span.confidence!==undefined){if(!finite(span.confidence))throw fault("Invalid transcript timestamps");out.confidence=span.confidence;}
      return out;
    });
  }
  if(raw.timing&&typeof raw.timing==="object"){
    const timing={};for(const k of ["wall_ms","audio_duration_ms","rtf","ttft_ms"])if(finite(raw.timing[k])&&raw.timing[k]>=0)timing[k]=raw.timing[k];
    if(Object.keys(timing).length)result.timing=timing;
  }
  return result;
}
export function uploadedWav(payload,{durationLimit=maxDuration}={}){
  // Avoid Buffer's permissive base64 decoder accepting a truncated or mixed
  // payload. Bound both encoded and decoded sizes before reading PCM.
  if(typeof payload!=="string"||payload.length>Math.ceil(maxBytes/3)*4||payload.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(payload))throw fault("Choose a PCM16 WAV file up to 25 MB");
  const bytes=Buffer.from(payload,"base64");
  if(!bytes.length||bytes.length>maxBytes||bytes.toString("base64")!==payload)throw fault("Choose a PCM16 WAV file up to 25 MB");
  let wav;try{wav=turnAudio(bytes);}catch{throw fault("Choose a valid PCM16 WAV recording");}
  const duration=wav.pcm.length/(2*wav.channels*wav.rate);
  if(duration<=0||duration>durationLimit)throw fault("Recording must be at most 10 minutes");
  return {bytes,rate:wav.rate,channels:wav.channels,duration};
}
function registered(store,kind,id){
  if(!idOK(id))throw fault("Unknown transcript recording",404);
  try{const item=store.read(kind,id);if(item.id===id)return item;}catch{}
  throw fault("Unknown transcript recording",404);
}
export function asrStudio({root,store,models,base,lock,fetchImpl=fetch,recovery=generationRecovery(store),longTranscribe=nativeLongTranscription}){
  const canonicalRoot=fs.realpathSync(root),dir=path.join(canonicalRoot,kinds.inputs);
  fs.mkdirSync(dir,{recursive:true});
  const inputPath=id=>recordingPath(canonicalRoot,id);
  const source=id=>registered(store,kinds.inputs,id);
  const result=id=>registered(store,kinds.results,id);
  const changed=()=>fault("Recording changed; choose the original file again",409);
  function isolationSource(id){
    try{
      const item=registered(store,"tool-outputs",id),record=registered(store,"tool-results",id),original=registered(store,"tool-inputs",record.sourceId);
      const receipt=isolatedLineage(item,record,original);
      if(!receipt||typeof record.sourceName!=="string"||!record.sourceName)throw changed();
      return {kind:"tool-outputs",item,receipt,name:record.sourceName};
    }catch{throw changed();}
  }
  function selectedSource(record){
    const owner=asrOwner(record);if(!owner)throw fault("Unknown transcript recording",404);
    if(owner.kind==="asr-inputs"){
      const item=source(owner.id);return {kind:owner.kind,item,name:item.name};
    }
    const selected=isolationSource(owner.id);
    if(!matchesIsolationReceipt(record,selected.receipt))throw changed();
    return selected;
  }
  function exactSource(record,expected){
    const current=selectedSource(record);
    // Re-resolve the exact registered owner, not a path or a stale result,
    // before/after inference and before/after metadata publication.
    if(expected&&(!same(current.item,expected.item)||current.kind!==expected.kind||current.name!==expected.name||!same(current.receipt,expected.receipt)))throw changed();
    return current;
  }
  function openSource(record,expected){const current=exactSource(record,expected);return openCheckedWav(canonicalRoot,current.item,current.kind,current.kind==="tool-outputs"?{outputRate:48000,outputChannels:1}:{});}
  function verifySource(record,expected){const current=exactSource(record,expected);const bytes=readRecording(canonicalRoot,current.item,current.kind);
    if(current.kind==="tool-outputs"){
      let wav;try{wav=turnAudio(bytes);}catch{throw changed();}
      if(wav.rate!==current.receipt.rate||wav.channels!==current.receipt.channels||wav.pcm.length/(2*wav.channels*wav.rate)!==current.receipt.duration)throw changed();
    }
    return bytes;
  }
  const extended=item=>item.size>maxBytes||item.duration>maxDuration;
  const subtitleReceipt=item=>({id:item.id,size:item.size,sha:item.sha,rate:item.rate,channels:item.channels,duration:item.duration});
  function subtitles(id,format){
    if(!Object.hasOwn(subtitleFormats,format))throw fault("Invalid subtitle format");
    // No draft selection, model request, edit or media publication. Hold
    // one database snapshot across owner lookup and verified byte capture.
    return store.transaction(()=>{
      const record=result(id);
      if(record.task!=="asr"||record.family!==tinyAsrProfile.family||record.variant!==tinyAsrProfile.variant)throw fault("Unknown transcript recording",404);
      const selected=selectedSource(record),receipt=subtitleReceipt(selected.item);
      // Older ordinary results identify an immutable registered input by
      // ID; newly saved ones also bind the recognition to its exact digest.
      // Cleaned results always carry the existing typed isolation receipt.
      if(selected.kind==="asr-inputs"&&Object.hasOwn(record,"subtitleSource")){
        const bound=record.subtitleSource;
        if(!bound||typeof bound!=="object"||Array.isArray(bound)||Object.keys(bound).length!==6||Object.keys(receipt).some(k=>bound[k]!==receipt[k]))throw changed();
      }
      if(extended(selected.item)){const opened=openSource(record,selected);try{const wav=verifyCheckedWavSync(opened);return rawSubtitleFile(record,{rate:wav.rate,frames:wav.frames},format);}finally{opened.close();}}
      const bytes=verifySource(record,selected);let wav;
      try{wav=turnAudio(bytes);}catch{throw changed();}
      const frames=wav.pcm.length/(2*wav.channels);
      if(receipt.rate!==wav.rate||receipt.channels!==wav.channels||receipt.duration!==frames/wav.rate)throw changed();
      return rawSubtitleFile(record,{rate:wav.rate,frames},format);
    });
  }
  function sourcePatch(record){
    const owner=asrOwner(record);if(!owner)throw fault("Unknown transcript recording",404);
    return {sourceKind:owner.kind,sourceId:owner.id,...(owner.kind==="tool-outputs"?{sourceReceipt:record.sourceReceipt}:{})};
  }
  function sameOwner(a,b){
    const x=asrOwner(a),y=asrOwner(b);
    return !!x&&!!y&&x.kind===y.kind&&x.id===y.id&&(x.kind!=="tool-outputs"||matchesIsolationReceipt(a,b.sourceReceipt));
  }
  const emptyDraft=()=>({language:"ru",sourceId:null,resultId:null,job:null});
  let draft=store.config("asrDraft")||emptyDraft();
  if(!langOK(draft.language))draft.language="ru";
  let task=null;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  function saveDraft(next){store.config("asrDraft",next);if(!same(store.config("asrDraft"),next))throw fault("Could not save transcription state");}
  function saveItem(kind,item){store.save(kind,item);if(!same(store.read(kind,item.id),item))throw fault("Could not save transcription state");}
  function set(patch,guard=()=>{}){const next={...draft,...patch};store.transaction(()=>{guard();saveDraft(next);});draft=next;}
  function storeWithDraft(kind,item,patch,guard=()=>{}){
    const next={...draft,...patch};
    store.transaction(()=>{guard();saveItem(kind,item);saveDraft(next);guard();});
    draft=next;
  }
  const draftChanged=()=>fault("Transcription draft changed; retry selection",409);
  // The run owns one exact persisted draft, not every draft with the same
  // source or job ID. BEGIN IMMEDIATE serializes the comparison and write
  // with other SQLite writers; an unsuccessful compare writes nothing.
  function persistRun(run,patch,{item,verify=()=>{},finalize=()=>{}}={}){
    // Once a run observes another owner, it cannot reacquire its old
    // write permission even if a writer later restores identical JSON.
    if(run.detached){draft=store.config("asrDraft")||emptyDraft();return false;}
    const next={...run.expected,...patch};
    const committed=store.transaction(()=>{
      if(!same(store.config("asrDraft"),run.expected))return false;
      verify();if(item)saveItem(kinds.results,item);
      saveDraft(next);verify();
      if(!same(store.config("asrDraft"),next))throw fault("Could not save transcription state");finalize();
      return true;
    });
    if(!committed){run.detached=true;draft=store.config("asrDraft")||emptyDraft();return false;}
    run.expected=next;draft=next;return true;
  }
  const active=job=>["running","cancelling"].includes(job?.state),fileUnconfirmed=job=>recovery.fileUnconfirmed("asr",job);
  function refreshOwnedDraft(){if(task)return;const saved=store.config("asrDraft");if(draft.job?.ownerToken&&saved&&!same(saved,draft))draft=saved;}
  function recoverLongDraft(){
    refreshOwnedDraft();const before=draft;if(task||!active(before.job)||!before.job.ownerToken||recovery.fileActive("asr",before.job))return;
    const uncertain=fileUnconfirmed(before.job),next={...before,job:{...before.job,state:"error",error:uncertain?GENERATION_STOP_UNCONFIRMED:"Transcription interrupted; retry"}};
    try{const committed=store.transaction(()=>{if(!same(store.config("asrDraft"),before))return false;saveDraft(next);return true;});if(committed)draft=next;else refreshOwnedDraft();}catch(e){if(!uncertain)throw e;}
  }
  function visibleJob(job){if(!job)return null;const {ownerPid,ownerToken,...shown}=job;return !task&&active(job)&&fileUnconfirmed(job)?{...shown,state:"error",error:GENERATION_STOP_UNCONFIRMED}:shown;}
  if(active(draft.job)){if(draft.job.ownerToken)recoverLongDraft();else set({job:{...draft.job,state:"error",error:"Transcription interrupted; retry"}});}
  function status(){recoverLongDraft();
    let input=null,sourceUnavailable=false;
    if(draft.sourceId){
      try{const selected=selectedSource(draft);input=selected.kind==="tool-outputs"?{...selected.item,name:selected.name}:selected.item;}
      catch(error){
        // A previous transcript remains editable/exportable if its exact
        // cleaned owner is unavailable; don't play a substituted output.
        if(asrOwner(draft)?.kind!=="tool-outputs")throw error;
        const r=draft.sourceReceipt;
        input={id:draft.sourceId,name:draft.sourceName||"Cleaned recording.wav",size:r.size,rate:r.rate,channels:r.channels,duration:r.duration,sha:r.sha};sourceUnavailable=true;
      }
    }
    const selected=draft.resultId?result(draft.resultId):null;
    if(selected&&!sameOwner(draft,selected))throw fault("Unknown transcript recording",404);
    // Token describes the exact draft shown, not an unseen newer writer's
    // selection. A never-saved empty draft uses the existing null token.
    const saved=store.config("asrDraft"),observedToken=selectionToken(saved===null&&same(draft,emptyDraft())?null:draft);
    return {draft:{...draft,job:visibleJob(draft.job)},canCancel:!!task&&!task.cancelled,selectionToken:observedToken,source:input,sourceUnavailable,result:selected,
      recent:store.list(kinds.results,40).map(x=>({id:x.id,time:x.time,sourceName:x.sourceName,sourceKind:asrSourceKind(x),language:x.requestLanguage,text:(x.editedText??x.text).slice(0,160)}))};
  }
  const selectionToken=saved=>sha(Buffer.from(JSON.stringify(saved??null)));
  function selection(){
    const saved=store.config("asrDraft"),current=saved??draft,owner=asrOwner(current);
    return {token:selectionToken(saved),hasSource:!!current.sourceId,sourceKind:owner?.kind??null,sourceId:owner?.id??null,sha:owner?.kind==="tool-outputs"?current.sourceReceipt.sha:null};
  }
  function useIsolated(b){
    idle();if(lock.busy||lock.queued())throw fault("Busy",409);
    if(!b||Object.keys(b).some(k=>!["outputId","sha","size","selectionToken"].includes(k))||!idOK(b.outputId)||
      typeof b.sha!=="string"||!/^[a-f0-9]{64}$/.test(b.sha)||!Number.isSafeInteger(b.size)||b.size<=0||b.size>standardRiffBytes||
      typeof b.selectionToken!=="string"||!/^[a-f0-9]{64}$/.test(b.selectionToken))throw fault("Invalid cleaned recording selection");
    const commit=(opened,pinned)=>{
      idle();if(lock.busy||lock.queued())throw fault("Busy",409);let next;
      store.transaction(()=>{
        const saved=store.config("asrDraft"),previous=saved??draft;
        // The confirmation applies to the actual persisted draft observed by
        // the caller. A newer selection or job must not be overwritten.
        if(selectionToken(saved)!==b.selectionToken)throw fault("Transcription draft changed; retry selection",409);
        if(["running","cancelling"].includes(previous.job?.state))throw fault("Busy",409);
        const selected=isolationSource(b.outputId);
        if(selected.receipt.sha!==b.sha||selected.receipt.size!==b.size)throw changed();
        const patch={sourceKind:"tool-outputs",sourceId:b.outputId,sourceReceipt:selected.receipt,sourceName:selected.name};
        const verify=()=>{if(opened){exactSource(patch,pinned);opened.check();}else verifySource(patch,selected);};
        verify();
        if(previous.sourceKind==="tool-outputs"&&previous.sourceId===b.outputId){
          if(!matchesIsolationReceipt(previous,selected.receipt))throw changed();
          // Re-selecting this exact owner does not clear a saved transcript.
          next=previous;
        }else{
          next={...previous,...patch,resultId:null,job:null,language:langOK(previous.language)?previous.language:"ru"};
          saveDraft(next);
        }
        verify();
      });
      draft=next;return status();
    };
    if(b.size<=maxBytes)return commit();
    // Hash the immutable descriptor in bounded blocks outside the writer
    // transaction; the actual click still binds to the old selection token.
    const pinned=isolationSource(b.outputId);
    if(pinned.item.size!==b.size||pinned.item.sha!==b.sha)throw changed();
    const record={sourceId:b.outputId,sourceKind:"tool-outputs",sourceReceipt:pinned.receipt};
    return (async()=>{const opened=openSource(record,pinned);
      try{await verifyCheckedWav(opened);return commit(opened,pinned);}finally{opened.close();}
    })();
  }
  function idle(){if(task||active(store.config("asrDraft")?.job)&&store.config("asrDraft")?.job?.ownerToken)throw fault("Transcription in progress",409);}
  function upload(b){
    idle();const {bytes,rate,channels,duration}=uploadedWav(b.audio,{durationLimit:Infinity});
    const filename=typeof b.name==="string"?b.name.replace(/[\\/\u0000-\u001f]/g,"_").slice(0,200).trim():"";
    const item={id:randomUUID(),name:filename||"Recording.wav",time:Date.now(),size:bytes.length,sha:sha(bytes),rate,channels,duration};
    const file=inputPath(item.id),patch={sourceKind:"asr-inputs",sourceId:item.id,sourceReceipt:null,sourceName:null,resultId:null,job:null};
    const writeOriginal=()=>{const fd=fs.openSync(file,"wx",0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
    const verify=()=>readRecording(canonicalRoot,item);
    // The microphone review captures one exact observed selection. Under
    // the same SQLite write lock, reject a stale choice BEFORE creating any
    // file. Existing manual WAV callers retain the original behavior.
    if(Object.hasOwn(b,"selectionToken")){
      if(typeof b.selectionToken!=="string"||!/^[a-f0-9]{64}$/.test(b.selectionToken))throw draftChanged();
      let next;
      store.transaction(()=>{
        const saved=store.config("asrDraft"),previous=saved??draft;
        if(selectionToken(saved)!==b.selectionToken)throw draftChanged();
        if(["running","cancelling"].includes(previous.job?.state))throw fault("Transcription in progress",409);
        next={...previous,...patch};writeOriginal();verify();saveItem(kinds.inputs,item);saveDraft(next);verify();
      });
      draft=next;
    }else{
      writeOriginal();storeWithDraft(kinds.inputs,item,patch,verify);
    }
    // As with an ordinary explicit file upload, a failed post-write commit
    // may retain an unregistered original rather than delete a replaced path.
    return status();
  }
  async function uploadWav(b,req,{contentLength,canCommit=()=>{}}={}){
    if(!b||Object.keys(b).some(k=>!["name","selectionToken"].includes(k))||typeof b.selectionToken!=="string")throw draftChanged();
    const check=()=>{canCommit();idle();const current=store.config("asrDraft");if(selectionToken(current)!==b.selectionToken)throw draftChanged();if(active(current?.job))throw fault("Transcription in progress",409);};
    let received;try{check();received=await receiveWav(canonicalRoot,store,kinds.inputs,undefined,b.name,req,{check,contentLength});let next;
      store.transaction(()=>{check();const previous=store.config("asrDraft")??draft;received.guard(false);if(store.hasMedia(kinds.inputs,received.item.id))throw fault("Could not save transcription state");
        saveItem(kinds.inputs,received.item);next={...previous,sourceKind:"asr-inputs",sourceId:received.item.id,sourceReceipt:null,sourceName:null,resultId:null,job:null};saveDraft(next);received.guard(false);});
      received.complete();draft=next;return status();
    }finally{received?.close();}
  }
  function select(b){
    idle();const selected=result(b.id),owner=asrOwner(selected);
    if(!owner)throw fault("Unknown transcript recording",404);
    if(owner.kind==="asr-inputs")source(owner.id);
    // Selecting a saved transcript is a read of its metadata, even if a
    // previously verified cleaned recording has become unavailable.
    set({...sourcePatch(selected),sourceReceipt:owner.kind==="tool-outputs"?selected.sourceReceipt:null,sourceName:owner.kind==="tool-outputs"?selected.sourceName:null,resultId:selected.id,language:selected.requestLanguage,job:null});return status();
  }
  function language(b){idle();if(!langOK(b.language))throw fault("Choose Russian, English or Ukrainian");set({language:b.language});return status();}
  function edit(b){
    const valid=s=>typeof s==="string";
    if(!b||!valid(b.text)||(Object.hasOwn(b,"expectedText")&&!valid(b.expectedText)))throw fault("Invalid transcript text");
    // Old API clients may omit expectedText. New clients compare their base
    // and capture their exact receipt under the same BEGIN IMMEDIATE lock.
    const receipt=store.transaction(()=>{
      const item=result(b.id),current=item.editedText??item.text,observed={id:item.id,text:current};
      if(!item.longRecording&&[b.text,b.expectedText].some(v=>typeof v==="string"&&v.length>maxText))throw fault("Invalid transcript text");
      if(!valid(current))throw fault("Could not save transcription state",500);
      if(Object.hasOwn(b,"expectedText")){
        if(current===b.text)return observed; // previously committed, ACK lost
        if(current!==b.expectedText)throw Object.assign(fault("Transcript changed in another editor",409),{transcriptConflict:observed});
      }
      saveItem(kinds.results,{...item,editedText:b.text});
      return {id:item.id,text:b.text};
    });
    return {...status(),editReceipt:receipt};
  }
  const modelReady=modelKey=>typeof modelKey==="string"&&/^[a-f0-9]{20}$/.test(modelKey)&&models.active()===modelKey&&models.canTranscribe();
  async function responseJson(response){
    const reader=response.body?.getReader();if(!reader)throw fault("Invalid transcript response");
    const parts=[];let total=0;
    try{for(;;){const {done,value}=await reader.read();if(done)break;if((total+=value.byteLength)>8*1024*1024){await reader.cancel();throw fault("Transcript response is too large");}parts.push(value);}}
    finally{reader.releaseLock();}
    try{return JSON.parse(Buffer.concat(parts,total).toString("utf8"));}catch{throw fault("Invalid transcript response");}
  }
  function start(b){
    idle();if(lock.busy||lock.queued())throw fault("Busy",409);
    if(!modelReady(b.modelKey))throw fault("Select and load a transcription model",409);
    if(!langOK(b.language))throw fault("Choose Russian, English or Ukrainian");
    const requested={sourceKind:asrSourceKind(b),sourceId:b.sourceId},owner=asrOwner(draft);
    // Legacy callers may omit the kind for ordinary ASR originals only.
    if(!owner||requested.sourceKind!==owner.kind||requested.sourceId!==owner.id)throw fault("Choose a recording first");
    if(["running","cancelling"].includes(draft.job?.state))throw fault("Transcription in progress",409);
    if(recovery.blocked())throw fault(GENERATION_STOP_UNCONFIRMED,409);
    const input=selectedSource(draft),long=extended(input.item),job={id:randomUUID(),state:"running",time:Date.now(),...sourcePatch(draft),modelKey:b.modelKey,language:b.language,...(long?{ownerPid:process.pid,ownerToken:randomUUID()}:{})};
    let bytes;if(long){const opened=openSource(draft,input);try{analysisResourceBudget(canonicalRoot,opened.audio,{kind:"asr",multipart:true});}finally{opened.close();}}else bytes=verifySource(draft,input);
    const run={job,cancelled:false,expected:draft};
    if(!persistRun(run,{job,language:b.language},{verify:()=>{
      if(!modelReady(b.modelKey))throw fault("Transcription model changed",409);
      if(long)exactSource(job,input);else verifySource(job,input);
    },finalize:()=>{if(long)run.lease=recovery.acquire(job.id,{scope:"asr",fileOwnerToken:job.ownerToken});}}))throw draftChanged();
    task=run;lock.busy=true;
    if(long)void finishLong(run,input);else void finish(run,input,bytes);return status();
  }
  async function finish(run,input,bytes){
    const {job}=run;
    try{
      const form=new FormData();form.append("model",models.engineId());form.append("language",job.language);
      form.append("options",JSON.stringify({return_timestamps:true}));
      form.append("file",new Blob([bytes],{type:"audio/wav"}),"input.wav");
      const response=await fetchImpl(base+"/v1/audio/transcriptions/details",{method:"POST",body:form,signal:AbortSignal.timeout(600000)});
      const raw=await responseJson(response);if(!response.ok)throw fault(text(raw?.error?.message||"Transcription failed",4096));
      if(run.cancelled)throw fault("Transcription cancelled");if(task!==run||!modelReady(job.modelKey))throw fault("Transcription model changed",409);
      const details=transcriptDetails(raw),out={id:randomUUID(),task:"asr",family:tinyAsrProfile.family,variant:tinyAsrProfile.variant,modelKey:job.modelKey,...sourcePatch(job),sourceName:input.name,requestLanguage:job.language,time:Date.now(),...(input.kind==="asr-inputs"?{subtitleSource:subtitleReceipt(input.item)}:{}),...details};
      // Compare and publish the result and draft atomically. Even another
      // result/job for the same selected owner invalidates this exact run.
      persistRun(run,{resultId:out.id,job:{...job,state:"ready"}},{item:out,verify:()=>{
        if(task!==run||run.cancelled||!modelReady(job.modelKey))throw fault("Transcription model changed",409);
        verifySource(job,input);
      }});
    }catch(error){
      if(task===run){
        const failed={...job,state:run.cancelled?"cancelled":"error",...(run.cancelled?{}:{error:String(error?.message||error).slice(0,4096)})};
        try{persistRun(run,{job:failed});}
        catch{
          // If persistence itself failed, never even replace a newer draft
          // in memory. Only the still-owned draft may show a local error.
          try{
            const saved=store.config("asrDraft");
            draft=same(saved,run.expected)?{...saved,job:{...failed,error:"Could not save transcription state"}}:saved||emptyDraft();
          }catch{} // the persistent state is unknown, not ours to overwrite
        }
      }
    }finally{if(task===run){task=null;lock.busy=false;}}
  }
  async function finishLong(run,input){
    const {job}=run,watchdog=nativeDiscardWatchdog();let opened,stage,nativeInput,requestSent=false,nativeComplete=false,receipt=run.lease;
    const ensure=(checkDraft=true)=>{if(run.cancelled)throw fault("Transcription cancelled");if(checkDraft&&!same(store.config("asrDraft"),run.expected))run.detached=true;
      if(task!==run||run.detached||!modelReady(job.modelKey))throw fault("Transcription draft changed; retry selection",409);exactSource(job,input);opened?.check();if(nativeInput)stage.verify(nativeInput);
    };
    try{
      ensure();opened=openSource(job,input);const budget=analysisResourceBudget(canonicalRoot,opened.audio,{kind:"asr",multipart:true});stage=longAudioStage(canonicalRoot);
      nativeInput=await stage.input(opened,ensure);ensure();requestSent=true;run.discard=watchdog.discard;
      const response=await longTranscribe(base,{model:models.engineId(),language:job.language,owner:nativeInput,stage,signal:watchdog.signal});
      const stream={onDiscard:watchdog.discard,onProgress:watchdog.progress,onComplete:()=>{nativeComplete=true;watchdog.complete();}};
      if(!response.ok){await drainNativeResponse(response,stream);throw fault("Transcription failed");}
      const raw=await readNativeMetadata(response,budget.metadataBytes,{...stream,check:ensure});ensure();
      const details=transcriptDetails(raw,{long:true,metadataLimit:budget.metadataBytes}),out={id:randomUUID(),task:"asr",family:tinyAsrProfile.family,variant:tinyAsrProfile.variant,modelKey:job.modelKey,...sourcePatch(job),sourceName:input.name,requestLanguage:job.language,time:Date.now(),longRecording:true,...(input.kind==="asr-inputs"?{subtitleSource:subtitleReceipt(input.item)}:{}),...details};
      await verifyCheckedWav(opened,{check:ensure});stage.verify(nativeInput,{hash:true});ensure();
      const committed=persistRun(run,{resultId:out.id,job:{...job,state:"ready"}},{item:out,verify:()=>ensure(false),finalize:()=>recovery.settle(receipt)});
      if(!committed)store.transaction(()=>recovery.settle(receipt));receipt=null;
    }catch(error){
      if(error?.beforeNative)requestSent=false;
      const uncertain=requestSent&&!nativeComplete,cancelled=run.cancelled&&!uncertain,failed={...job,state:cancelled?"cancelled":"error",...(cancelled?{}:{error:uncertain?GENERATION_STOP_UNCONFIRMED:String(error?.message||error).slice(0,4096)})};
      if(receipt)try{const finalize=()=>uncertain?recovery.unconfirmed(receipt):recovery.settle(receipt);if(!persistRun(run,{job:failed},{finalize}))store.transaction(finalize);if(!uncertain)receipt=null;}catch{recovery.failed(receipt);}
    }finally{
      watchdog.close();run.discard=undefined;opened?.close();const cleanup=stage?.close({retainInput:requestSent&&!nativeComplete});if(cleanup&&receipt)recovery.retainCleanup(receipt,cleanup);if(task===run){task=null;lock.busy=false;}
    }
  }
  async function sourceFile(id){
    let opened;try{const item=store.transaction(()=>source(id));opened=openCheckedWav(canonicalRoot,item,kinds.inputs);await verifyCheckedWav(opened);if(!same(store.transaction(()=>source(id)),item))throw Error();opened.check();return opened;}catch{opened?.close();throw changed();}
  }
  function cancel(b){
    if(!task||b.id!==task.job.id)throw fault("Unknown transcription",409);
    // The pinned JSON endpoint does not expose a completion acknowledgement
    // for cancelling inference. Discard its result, retain the shared lock
    // until the in-flight response settles; never pretend the model is idle.
    if(!task.cancelled){
      const run=task;run.cancelled=true;run.discard?.();
      // Cancellation is local even if a newer persisted draft now owns the
      // selection. Do not write its job/result; keep the run/lock until the
      // native response settles, then use the same guarded terminal path.
      persistRun(run,{job:{...run.job,state:"cancelling"}});
    }
    return status();
  }
  function jobSnapshot(){
    // The local native call owns the active attempt until it settles, even
    // if a newer persisted selection is already shown in the Studio draft.
    // Do not attribute that newer job/result to the older live request.
    if(task)return {job:{...task.job,state:task.cancelled?"cancelling":"running"},resultId:null,activeId:task.job.id,
      activeDraftToken:task.detached?null:selectionToken(task.expected)};
    return {job:visibleJob(draft.job),resultId:draft.resultId??null,activeId:null,otherOwnerDraftToken:draft.job?.ownerToken&&recovery.fileActive("asr",draft.job)?selectionToken(draft):null};
  }
  return {status,selection,useIsolated,jobSnapshot,upload,uploadWav,sourceFile,select,language,edit,start,cancel,subtitles,sourcePath:id=>{source(id);return inputPath(id);},sourceBytes:id=>readRecording(canonicalRoot,source(id))};
}
