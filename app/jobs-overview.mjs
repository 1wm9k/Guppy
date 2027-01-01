import {isDeepStrictEqual as same} from "node:util";
import {recordingId,recordingHash,asrOwner,asrSourceKind,isolatedLineage,needsIsolationSourceReceipt,matchesIsolationReceipt} from "./asr-source.mjs";
import {conversionLineage} from "./conversion-lineage.mjs";
import {separationLineage} from "./separation-lineage.mjs";
import {restorationLineage,restorationTask} from "./restoration-lineage.mjs";
import {alignmentLineage,alignmentOperation} from "./alignment-lineage.mjs";

const speechActive=new Set(["waiting","running"]),speechTerminal=new Set(["done","stopped","error"]);
const fileActive=new Set(["running","cancelling"]),fileTerminal=new Set(["ready","error","cancelled"]);
const fileKeys={asr:"asrDraft",vad:"toolDraft:vad",s2s:"toolDraft:isolation",diar:"toolDraft:diar",spk:"toolDraft:similarity",vc:"toolDraft:conversion",sep:"toolDraft:separation",restore:"toolDraft:restoration",align:"toolDraft:alignment"};
const operations={vad:"speech-detection",s2s:"voice-isolation",diar:"speaker-diarization",spk:"voice-similarity",vc:"voice-conversion",sep:"speech-separation",restore:"audio-restoration",align:alignmentOperation};
const jobId=id=>typeof id==="string"&&/^[a-f0-9-]{36}$/.test(id);
const modelKey=v=>typeof v==="string"&&/^[a-f0-9]{20}$/.test(v)?v:null;
const clip=(v,max=120)=>typeof v==="string"?v.replace(/[\u0000-\u001f]/g," ").slice(0,max).trim():"";
const time=v=>Number.isSafeInteger(v)&&v>0&&v<=8640000000000000?v:null;
const parse=value=>{try{const x=JSON.parse(value);return x&&typeof x==="object"&&!Array.isArray(x)?x:null;}catch{return null;}};
const fault=()=>Object.assign(Error("Invalid jobs overview query"),{status:400});

// Only safe categories reach the overview. No raw native errors, paths,
// request bodies, scripts, reference text, transcripts or embeddings.
function errorCode(message){
  if(typeof message!=="string")return "failed";
  if(/interrupted; retry$/i.test(message))return "interrupted";
  if(/^Could not save .* state$/i.test(message))return "save";
  if(message==="Generation stop could not be confirmed; check server")return "stop_unconfirmed";
  if(/^Recording(?: [AB])? changed; choose the original file again$/i.test(message))return "source_changed";
  if(/^(?:Model changed|Design preview model readiness changed|(?:Transcription|Speech detection|Speaker diarization|Voice isolation|Voice comparison|Voice conversion|Speech separation|Audio restoration|Alignment) model changed|Package file changed|Runtime file changed)/i.test(message))return "model_changed";
  if(/^FFmpeg unavailable;/i.test(message))return "dependency";
  return "failed";
}
function speechState(j){return speechActive.has(j?.state)&&j.stop===true?"stopping":j?.state;}
function validSummaryCounts(j,registeredTake){
  if(!Number.isInteger(j?.total)||j.total<1||j.total>640||!Array.isArray(j.results)||j.results.length>j.total||
    j.results.some(x=>!jobId(x?.id)||!Number.isSafeInteger(x?.cursor)||x.cursor<1)||new Set(j.results.map(x=>x.id)).size!==j.results.length||
    j.state==="done"&&j.results.length!==j.total||j.results.some(x=>!registeredTake(x.id)))return null;
  return {completed:j.results.length,total:j.total};
}
function validSpeech(row,j){
  return !!row&&!!j&&jobId(row.id)&&j.id===row.id&&typeof row.workspace==="string"&&j.workspace===row.workspace&&j.state===row.state&&
    (speechActive.has(row.state)||speechTerminal.has(row.state));
}
function speechIdentity(j){
  return {id:j.id,workspace:j.workspace,state:j.state,stop:j.stop===true,stopMode:j.stop===true?(j.stopMode||"after"):undefined,total:j.total,results:j.results,modelKey:modelKey(j.modelKey??j.body?.modelKey),dest:j.dest,workspaceName:j.workspaceName,error:j.state==="error"?j.error:undefined};
}
function basicSpeech(row,j,live,registeredTake){
  const valid=validSpeech(row,j);
  const confirmed=valid&&(!live||same(speechIdentity(j),speechIdentity(live)));
  const liveActive=!!live&&speechActive.has(live.state),counts=confirmed?validSummaryCounts(j,registeredTake):null;
  let state,persistence;
  if(liveActive){
    state=speechState(live);persistence=confirmed?"saved":"unsaved";
  }else if(live&&speechTerminal.has(live.state)&&!confirmed){
    state=live.state==="done"?"unknown":live.state;persistence="unsaved";
  }else if(valid&&speechActive.has(j.state)){
    state="recovering";persistence="pending";
  }else if(valid&&j.state==="done"&&!counts){state="unknown";persistence="unconfirmed";}
  else if(valid){state=j.state;persistence="saved";}
  else{state="unknown";persistence="unsaved";}
  if(confirmed&&!counts)persistence="unconfirmed";
  const shown=live||j||{};
  return {
    task:"tts",id:row?.id??shown.id,state,persistence,live:liveActive,
    name:clip(shown.workspaceName),destination:["preview","result"].includes(shown.dest)?shown.dest:null,
    modelKey:modelKey(shown.modelKey??shown.body?.modelKey),
    // Each persisted receipt must still have its exact registered takes
    // metadata owner in this snapshot. No filesystem availability claim.
    ...(counts||{}),
    ...(state==="error"?{errorCode:errorCode(shown.error)}:{}),
  };
}
function fileJobValid(task,j){
  return !!j&&recordingId(j.id)&&time(j.time)!==null&&modelKey(j.modelKey)!==null&&
    (fileActive.has(j.state)||fileTerminal.has(j.state))&&
    (task==="asr"?!!asrOwner(j):(task==="spk"||task==="vc")?recordingId(j.sourceAId)&&recordingId(j.sourceBId)&&(task!=="vc"||Number.isSafeInteger(j.seed)&&j.seed>=0&&j.seed<=0xffffffff):recordingId(j.sourceId)&&(task!=="align"||["ru","en"].includes(j.language)&&typeof j.textSha==="string"&&/^[a-f0-9]{64}$/.test(j.textSha)&&j.sourceReceipt?.id===j.sourceId));
}
export function jobsSummary(speech,files,busy=false){
  const result={queued:0,running:0,stopping:0,cancelling:0,total:0,otherBusy:false};
  for(const j of speech)if(speechActive.has(j.state)){
    const state=speechState(j);result[state==="waiting"?"queued":state]++;
  }
  for(const entry of files)if(entry.activeId){
    result[entry.job?.id===entry.activeId&&entry.job.state==="cancelling"?"cancelling":"running"]++;
  }
  result.total=result.queued+result.running+result.stopping+result.cancelling;
  result.otherBusy=!!busy&&!result.running&&!result.cancelling&&!result.stopping;
  return {...result,observedAt:Date.now()};
}
export function jobsQuery(params){
  if(!(params instanceof URLSearchParams))throw fault();
  for(const name of params.keys())if(!["activeLimit","recentLimit"].includes(name)||params.getAll(name).length!==1)throw fault();
  function limit(name){const raw=params.get(name)??"24";if(!/^[1-9]\d{0,2}$/.test(raw)||Number(raw)>100)throw fault();return Number(raw);}
  return {activeLimit:limit("activeLimit"),recentLimit:limit("recentLimit")};
}
export function createJobsOverview(db){
  // The number/ids of active rows can exceed the display bound. Only read
  // full job values for the requested page. Recent rows are already capped
  // by the existing queue persistence retention, not a new job history.
  const meta=db.prepare("SELECT rowid,id,workspace,state FROM jobs ORDER BY rowid");
  const readSpeech=db.prepare("SELECT id,workspace,state,value FROM jobs WHERE id=?");
  const readConfig=db.prepare("SELECT value FROM config WHERE key=?");
  const readMedia=db.prepare("SELECT value FROM media WHERE kind=? AND id=?");
  const readTake=db.prepare("SELECT CASE WHEN json_valid(value) THEN json_extract(value,'$.id') END AS owner FROM media WHERE kind='takes' AND id=?");
  function cleanedSource(job){
    const owner=asrOwner(job);
    if(owner?.kind!=="tool-outputs")return null;
    const item=parse(readMedia.get("tool-outputs",owner.id)?.value),record=parse(readMedia.get("tool-results",owner.id)?.value);
    const original=recordingId(record?.sourceId)?parse(readMedia.get("tool-inputs",record.sourceId)?.value):null;
    const receipt=isolatedLineage(item,record,original);
    return matchesIsolationReceipt(job,receipt)?{record,receipt}:null;
  }
  function readyResult(task,job,resultId){
    if(!recordingId(resultId))return false;
    const result=parse(readMedia.get(task==="asr"?"transcripts":"tool-results",resultId)?.value);
    if(result?.id!==resultId||result.task!==(task==="restore"?restorationTask:task)||result.modelKey!==job.modelKey)return false;
    if(task==="asr"){
      const a=asrOwner(job),b=asrOwner(result);
      if(!a||!b||a.kind!==b.kind||a.id!==b.id||Object.hasOwn(result,"operation")||!["ru","en","uk"].includes(job.language)||result.requestLanguage!==job.language)return false;
      if(a.kind==="tool-outputs"){
        const clean=cleanedSource(job);
        return !!clean&&matchesIsolationReceipt(result,clean.receipt);
      }
      return true;
    }
    if(result.operation!==operations[task])return false;
    if(task==="spk")return result.sourceAId===job.sourceAId&&result.sourceBId===job.sourceBId;
    if(task==="vc"){
      const output=parse(readMedia.get("tool-outputs",resultId)?.value),a=parse(readMedia.get("tool-inputs",job.sourceAId)?.value),b=parse(readMedia.get("tool-inputs",job.sourceBId)?.value);
      return result.sourceAId===job.sourceAId&&result.sourceBId===job.sourceBId&&result.seed===job.seed&&conversionLineage(output,result,a,b);
    }
    if(result.sourceId!==job.sourceId)return false;
    if(task==="sep"){
      const source=parse(readMedia.get("tool-inputs",job.sourceId)?.value),outputs=Array.isArray(result.outputs)&&result.outputs.length===2?result.outputs.map(o=>recordingId(o?.id)?parse(readMedia.get("tool-outputs",o.id)?.value):null):[];
      return separationLineage(result,source,outputs);
    }
    if(task==="restore"){
      const source=parse(readMedia.get("tool-inputs",job.sourceId)?.value),output=parse(readMedia.get("tool-outputs",resultId)?.value);
      return restorationLineage(result,source,output);
    }
    if(task==="align"){
      const source=parse(readMedia.get("tool-inputs",job.sourceId)?.value);
      return result.language===job.language&&result.textSha===job.textSha&&same(result.sourceReceipt,job.sourceReceipt)&&alignmentLineage(result,source);
    }
    if(task==="s2s"){
      const output=parse(readMedia.get("tool-outputs",resultId)?.value);
      const original=parse(readMedia.get("tool-inputs",job.sourceId)?.value);
      if(needsIsolationSourceReceipt(result,original,output))return !!isolatedLineage(output,result,original);
      return output?.id===resultId&&output.operation===operations.s2s&&same(output,result.output);
    }
    return true;
  }
  function sourceName(task,id){
    if(!recordingId(id))return "";
    const source=parse(readMedia.get(task==="asr"?"asr-inputs":"tool-inputs",id)?.value);
    if(source?.id!==id)return "";
    if(task!=="asr"&&!(task==="vad"&&!Object.hasOwn(source,"operation"))&&source.operation!==operations[task])return "";
    return clip(source.name);
  }
  function fileRow(entry){
    const task=entry.task;
    if(!Object.hasOwn(fileKeys,task))return null;
    const persisted=parse(readConfig.get(fileKeys[task])?.value),saved=persisted?.job??null,live=entry.job??null;
    if(!saved&&!live&&!entry.activeId)return null;
    const current=live||saved||{},valid=fileJobValid(task,current),active=!!entry.activeId;
    // A tracked active attempt is saved only if the *whole* persisted draft
    // still matches the run's CAS receipt in this SQLite read snapshot.
    // Equal job ID/metadata alone is insufficient; the result/selection
    // can belong to a newer writer. The receipt is internal, never output.
    const matching=fileJobValid(task,saved)&&same(saved,live)&&
      (current.state!=="ready"||persisted.resultId===entry.resultId)&&
      (!["asr","vad","s2s","diar","spk","vc","sep","restore","align"].includes(task)||!active||typeof entry.activeDraftToken==="string"&&entry.activeDraftToken===recordingHash(Buffer.from(JSON.stringify(persisted??null))));
    const otherInstance=!active&&matching&&fileActive.has(current.state)&&typeof entry.otherOwnerDraftToken==="string"&&
      entry.otherOwnerDraftToken===recordingHash(Buffer.from(JSON.stringify(persisted)));
    let state,persistence;
    if(active){
      state=current.id===entry.activeId&&fileActive.has(current.state)?current.state:"running";
      persistence=matching&&current.id===entry.activeId?"saved":"unsaved";
    }else if(otherInstance){
      state=current.state;persistence="saved";
    }else if(valid&&fileActive.has(current.state)){
      state="recovering";persistence="pending";
    }else if(valid&&fileTerminal.has(current.state)){
      const retained=matching||!live&&saved;
      if(current.state==="ready"){
        // A ready draft alone is not a completion receipt. Confirm its
        // exact typed result owner, model and source(s) in this snapshot;
        // never infer an attempt from another result or inspect WAV files.
        const receipt=retained&&readyResult(task,current,live?entry.resultId:persisted?.resultId);
        state=receipt?"done":"unknown";persistence=receipt?"saved":retained?"unconfirmed":"unsaved";
      }else{state=current.state;persistence=retained?"saved":"unsaved";}
    }else{state="unknown";persistence="unsaved";}
    return {
      task,id:recordingId(current.id)?current.id:null,state,persistence,live:active,...(otherInstance?{otherInstance:true}:{}),
      name:["spk","vc"].includes(task)?["A: "+(sourceName(task,current.sourceAId)||"—"),"B: "+(sourceName(task,current.sourceBId)||"—")].join(" · "):task==="asr"&&asrSourceKind(current)==="tool-outputs"?clip(cleanedSource(current)?.record.sourceName):sourceName(task,current.sourceId),
      ...(task==="asr"&&asrSourceKind(current)==="tool-outputs"?{sourceKind:"tool-outputs"}:{}),
      modelKey:modelKey(current.modelKey),startedAt:time(current.time),
      ...(state==="error"?{errorCode:errorCode(current.error)}:{}),
    };
  }
  return function overview({speech,files,busy=false},params){
    const {activeLimit,recentLimit}=jobsQuery(params),summary=jobsSummary(speech,files,busy);
    const liveById=new Map(speech.filter(j=>jobId(j?.id)).map(j=>[j.id,j]));
    let active,recent,fileRecent,invalidCount=0;
    db.exec("BEGIN");
    try{
      const rows=meta.all(),persistedIds=new Set(),pending=[],terminal=[];
      for(const row of rows){
        if(!jobId(row.id)||!speechActive.has(row.state)&&!speechTerminal.has(row.state)){invalidCount++;continue;}
        persistedIds.add(row.id);
        const live=liveById.get(row.id);
        if(speechActive.has(row.state)||live&&speechActive.has(live.state))pending.push({row,live});
        else terminal.push({row,live});
      }
      // A server job acknowledged in memory but not in SQLite remains
      // visible as unsaved, never as durable history.
      for(const live of liveById.values())if(speechActive.has(live.state)&&!persistedIds.has(live.id))pending.push({row:null,live});
      const fileLive=[],fileDone=[];
      for(const entry of files){
        const row=fileRow(entry);if(!row)continue;
        if(row.live||row.otherInstance||row.state==="recovering")fileLive.push(row);else fileDone.push(row);
      }
      const takeOwners=new Map();
      function registeredTake(id){
        if(!takeOwners.has(id))takeOwners.set(id,readTake.get(id)?.owner===id);
        return takeOwners.get(id);
      }
      function project({row,live}){
        const full=row?readSpeech.get(row.id):null;
        return basicSpeech(full,parse(full?.value),live,registeredTake);
      }
      // Real in-process work is always shown before pending recovery or
      // unsaved terminal states, even if an old database has a long backlog.
      const speechRunning=pending.filter(x=>x.live?.state==="running"),speechWaiting=pending.filter(x=>x.live?.state==="waiting");
      const recovery=pending.filter(x=>!speechActive.has(x.live?.state));
      const ordered=[...fileLive.filter(x=>x.live).map(row=>({file:row})),...speechRunning,...speechWaiting,...fileLive.filter(x=>!x.live).map(row=>({file:row})),...recovery];
      active={total:ordered.length,items:ordered.slice(0,activeLimit).map(x=>x.file??project(x))};
      const retained=terminal.slice(-100).reverse();
      recent={total:retained.length,items:retained.slice(0,recentLimit).map(project)};
      fileRecent=fileDone.sort((a,b)=>(b.startedAt??0)-(a.startedAt??0));
      db.exec("COMMIT");
    }catch(error){try{db.exec("ROLLBACK");}catch{}throw error;}
    return {summary,active,recent,fileRecent,invalidCount};
  };
}
