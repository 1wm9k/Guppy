import {recordingSizeLimit} from "./long-wav.mjs";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {recordingId,maxRecordingBytes,asrOwner,isolatedLineage,needsIsolationSourceReceipt,matchesIsolationReceipt} from "./asr-source.mjs";
import {conversionLineage} from "./conversion-lineage.mjs";
import {separationLineage,separationOperation} from "./separation-lineage.mjs";
import {restorationLineage,restorationOperation,restorationTask} from "./restoration-lineage.mjs";
import {alignmentLineage,alignmentOperation,alignmentSource} from "./alignment-lineage.mjs";
import {separationLanes} from "./separation-audio.mjs";
import {samePath} from "./packages.mjs";

// A projection of registered physical WAV owners, not another storage
// system. No media writes, scan, migration, inferred ownership or dedup.
const filters={
  all:["voices","takes","asr-inputs","tool-inputs","tool-outputs"],
  takes:["takes"],voices:["voices"],asr:["asr-inputs"],tools:["tool-inputs","tool-outputs"],
};
const operations={"speech-detection":"vad","voice-isolation":"s2s","speaker-diarization":"diar","voice-similarity":"spk","voice-conversion":"vc","speech-separation":"sep",[restorationOperation]:"restore",[alignmentOperation]:"align"};
const own=(o,k)=>Object.hasOwn(o,k);
const legacyId=id=>typeof id==="string"&&/^[a-f0-9-]{36}$/.test(id);
const valid=(kind,id)=>filters.all.includes(kind)&&(["voices","takes"].includes(kind)?legacyId(id):recordingId(id));
const parse=value=>{try{const x=JSON.parse(value);return x&&typeof x==="object"&&!Array.isArray(x)?x:null;}catch{return null;}};
const finite=v=>typeof v==="number"&&Number.isFinite(v)&&v>=0;
const timeOk=v=>Number.isSafeInteger(v)&&v>=0;
const clip=(v,max=200)=>typeof v==="string"?v.slice(0,max).trim():"";
const normal=v=>v.normalize("NFKC").toLowerCase();
const fault=()=>Object.assign(Error("Invalid media library query"),{status:400});
const recordingMeta=(x,kind)=>Number.isSafeInteger(x?.size)&&x.size>0&&x.size<=recordingSizeLimit(x,kind)&&typeof x.sha==="string"&&/^[a-f0-9]{64}$/.test(x.sha);
const operation=x=>!own(x,"operation")?"speech-detection":typeof x.operation==="string"?x.operation:"";
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function validOutput(item,result){
  return item.operation==="voice-isolation"&&result?.operation==="voice-isolation"&&result.task==="s2s"&&result.id===item.id&&recordingId(result.sourceId)&&equal(result.output,item)||
    item.operation==="voice-conversion"&&result?.operation==="voice-conversion"&&result.task==="vc"&&result.id===item.id&&recordingId(result.sourceAId)&&recordingId(result.sourceBId)&&equal(result.output,item)||
    item.operation===restorationOperation&&result?.operation===restorationOperation&&result.task===restorationTask&&result.id===item.id&&recordingId(result.sourceId)&&equal(result.output,item)||
    item.operation===separationOperation&&result?.operation===separationOperation&&result.task==="sep"&&result.id===item.resultId&&recordingId(result.id)&&recordingId(result.sourceId)&&separationLanes.includes(item.lane)&&Array.isArray(result.outputs)&&result.outputs.length===2&&result.outputs.some(x=>equal(x,item));
}
function format(kind,item,outputResult){
  if(kind==="takes")return {role:item.description?"preview":"take",task:"tts",name:clip(item.context?.name)||clip(item.description)||clip(item.lines?.[0]?.text),detail:clip(item.context?.name?item.description||item.lines?.[0]?.text:""),duration:finite(item.metrics?.duration)?item.metrics.duration:null};
  if(kind==="voices")return {role:"reference",task:"voice",name:clip(item.name),detail:"",duration:null};
  if(kind==="asr-inputs")return {role:"original",task:"asr",name:clip(item.name),detail:"",duration:finite(item.duration)?item.duration:null};
  if(kind==="tool-inputs")return {role:"original",task:own(operations,operation(item))?operations[operation(item)]:"tools",name:clip(item.name),detail:"",duration:finite(item.duration)?item.duration:null};
  if(item.operation===restorationOperation)return {role:"derived",task:"restore",name:validOutput(item,outputResult)?clip(outputResult.sourceName):"",detail:"",duration:finite(item.duration)?item.duration:null};
  if(item.operation===separationOperation)return {role:"derived",task:"sep",name:validOutput(item,outputResult)?clip(outputResult.sourceName):"",detail:"",duration:finite(item.duration)?item.duration:null};
  return {role:"derived",task:item.operation==="voice-conversion"?"vc":item.operation==="voice-isolation"?"s2s":"tools",name:validOutput(item,outputResult)?clip(item.operation==="voice-conversion"?outputResult.sourceAName:outputResult.sourceName):"",detail:item.operation==="voice-conversion"&&validOutput(item,outputResult)?clip(outputResult.sourceBName):"",duration:finite(item.duration)?item.duration:null};
}
function encode(row,binding){return Buffer.from(JSON.stringify([row.created,row.kind,row.id,binding])).toString("base64url");}
function decode(cursor,binding){
  if(!cursor)return null;
  if(cursor.length>256||!/^[A-Za-z0-9_-]+$/.test(cursor))throw fault();
  try{
    const b=Buffer.from(cursor,"base64url"),value=JSON.parse(b.toString("utf8"));
    if(b.toString("base64url")!==cursor||!Array.isArray(value)||value.length!==4||!timeOk(value[0])||!valid(value[1],value[2])||value[3]!==binding)throw fault();
    return value;
  }catch{throw fault();}
}
export function mediaLibraryQuery(params){
  if(!(params instanceof URLSearchParams))throw fault();
  const allowed=["filter","q","cursor","limit"];
  for(const key of params.keys())if(!allowed.includes(key)||params.getAll(key).length!==1)throw fault();
  const filter=params.get("filter")??"all",query=params.get("q")??"",raw=params.get("limit")??"24";
  if(!own(filters,filter)||query.length>200||!/^[1-9]\d?$/.test(raw)||Number(raw)>48)throw fault();
  const q=normal(query.trim()),binding=createHash("sha256").update(JSON.stringify([filter,q])).digest("hex").slice(0,16),cursor=decode(params.get("cursor"),binding);
  if(cursor&&!filters[filter].includes(cursor[1]))throw fault();
  return {kinds:filters[filter],q,limit:Number(raw),cursor,binding};
}
function visible(kind,id,created,value,output,q){
  const item=parse(value);
  if(!valid(kind,id)||!timeOk(created)||item?.id!==id)return 0;
  if(!q)return 1;
  const {name,detail}=format(kind,item,parse(output));
  return normal([name,detail,clip(item.family),clip(item.variant),clip(item.source),clip(item.name),clip(item.context?.name)].join(" ")).includes(q)?1:0;
}
// Metadata-only presence check, deliberately not an integrity verdict. The
// protected GET routes perform the actual descriptor/hash validation.
function presence(root,row,item,outputOK){
  const typed=!["voices","takes"].includes(row.kind),recorded=typed&&recordingMeta(item,row.kind);
  const knownSize=recorded?item.size:null;
  if(typed&&!recorded||item.operation===alignmentOperation&&(!alignmentSource(item)||row.kind!=="tool-inputs")||row.kind==="tool-outputs"&&!outputOK)return {state:"unavailable",size:knownSize};
  try{
    const canonical=fs.realpathSync(root),dir=path.join(canonical,row.kind),file=path.join(dir,row.id+".wav");
    const ds=fs.lstatSync(dir);
    if(!ds.isDirectory()||ds.isSymbolicLink()||!samePath(fs.realpathSync(dir),dir))throw Error();
    const st=fs.lstatSync(file);
    if(!st.isFile()||st.isSymbolicLink()||!samePath(fs.realpathSync(file),file)||!timeOk(st.size)||!st.size||recorded&&st.size!==item.size||[restorationOperation,alignmentOperation,"voice-isolation"].includes(item.operation)&&st.nlink!==1)throw Error();
    return {state:"unchecked",size:typed?item.size:st.size};
  }catch{return {state:"unavailable",size:knownSize};}
}

export function createMediaLibrary(db,root){
  db.function("guppy_media_visible",{deterministic:true},visible);
  const read=db.prepare("SELECT value FROM media WHERE kind=? AND id=?");
  const latestAsr=db.prepare(`SELECT id,value FROM media WHERE kind='transcripts'
    AND CASE WHEN json_valid(value) THEN json_extract(value,'$.sourceId') END=?
    AND CASE WHEN json_valid(value) THEN json_extract(value,'$.task') END='asr'
    AND CASE WHEN json_valid(value) THEN CASE WHEN json_type(value,'$.sourceKind') IS NULL THEN 'asr-inputs' ELSE json_extract(value,'$.sourceKind') END END=?
    ORDER BY created DESC,id ASC LIMIT 1`);
  const latestTool=db.prepare(`SELECT id,value FROM media WHERE kind='tool-results'
    AND CASE WHEN json_valid(value) THEN json_extract(value,'$.operation') END=?
    AND CASE WHEN json_valid(value) THEN json_extract(value,'$.sourceId') END=?
    ORDER BY created DESC,id ASC LIMIT 1`);
  const latestSimilarity=db.prepare(`SELECT id,value FROM media WHERE kind='tool-results'
    AND CASE WHEN json_valid(value) THEN json_extract(value,'$.operation') END='voice-similarity'
    AND (CASE WHEN json_valid(value) THEN json_extract(value,'$.sourceAId') END=? OR CASE WHEN json_valid(value) THEN json_extract(value,'$.sourceBId') END=?)
    ORDER BY created DESC,id ASC LIMIT 1`);
  const latestConversion=db.prepare(`SELECT id,value FROM media WHERE kind='tool-results'
    AND CASE WHEN json_valid(value) THEN json_extract(value,'$.operation') END='voice-conversion'
    AND (CASE WHEN json_valid(value) THEN json_extract(value,'$.sourceAId') END=? OR CASE WHEN json_valid(value) THEN json_extract(value,'$.sourceBId') END=?)
    ORDER BY created DESC,id ASC LIMIT 1`);
  function known(kind,id){
    if(!valid(kind,id))return null;
    const value=parse(read.get(kind,id)?.value);
    return value?.id===id?value:null;
  }
  function linkedVoiceIds(kind,item){
    // A reference owns its own voice card. A take only names the recorded
    // line references: UUID collisions between kinds, names, and a voice's
    // later `take` backreference are not evidence of its original speaker.
    if(kind==="voices")return [item.id];
    if(kind!=="takes"||!Array.isArray(item.lines))return [];
    return [...new Set(item.lines.map(line=>line?.voice).filter(legacyId))];
  }
  function liveVoice(id){
    const voice=known("voices",id);
    return voice&&voice.builtin!==true&&typeof voice.name==="string"?voice:null;
  }
  function voiceLinks(kind,item){
    // Current takes have at most 80 lines. Keep legacy metadata projection
    // bounded too, without guessing a single speaker for a mixed take.
    const ids=linkedVoiceIds(kind,item);
    if(ids.length>80)return [];
    return ids.map(liveVoice).filter(Boolean).map(voice=>({id:voice.id,name:clip(voice.name,80)}));
  }
  function voiceCard(params){
    if(!(params instanceof URLSearchParams))throw fault();
    for(const key of params.keys())if(!["kind","id","voice"].includes(key)||params.getAll(key).length!==1)throw fault();
    const kind=params.get("kind"),id=params.get("id"),voiceId=params.get("voice");
    if(!["voices","takes"].includes(kind)||!legacyId(id)||!legacyId(voiceId))throw fault();
    // The listed association is only a hint. Re-read the exact typed source
    // and live voice in one SQLite snapshot, even after another tab deletes
    // a voice; this is metadata only and never claims the WAV is readable.
    db.exec("BEGIN");
    try{
      const item=known(kind,id),voice=item&&linkedVoiceIds(kind,item).includes(voiceId)?liveVoice(voiceId):null;
      db.exec("COMMIT");return voice;
    }catch(error){try{db.exec("ROLLBACK");}catch{}throw error;}
  }
  function toolSource(id,op){
    const value=known("tool-inputs",id);
    return !!value&&operation(value)===op;
  }
  function transcriptionLink(row,item,outputResult){
    const match=latestAsr.get(row.id,row.kind),result=parse(match?.value),owner=asrOwner(result);
    if(!recordingId(match?.id)||result?.id!==match.id||result.task!=="asr"||owner?.id!==row.id||owner.kind!==row.kind)return null;
    if(row.kind==="tool-outputs"){
      const receipt=isolatedLineage(item,outputResult,known("tool-inputs",outputResult?.sourceId));
      if(!matchesIsolationReceipt(result,receipt))return null;
    }
    return {task:"asr",id:match.id};
  }
  function convertedOwner(output,result){return conversionLineage(output,result,known("tool-inputs",result?.sourceAId),known("tool-inputs",result?.sourceBId));}
  function isolationOutputOK(output,result,original){
    if(!original||original.operation!=="voice-isolation"||!validOutput(output,result))return false;
    return needsIsolationSourceReceipt(result,original,output)?!!isolatedLineage(output,result,original):true;
  }
  function restoredOwner(output,result){return restorationLineage(result,known("tool-inputs",result?.sourceId),output);}
  function separatedOwner(output,result){
    const source=known("tool-inputs",result?.sourceId),outputs=Array.isArray(result?.outputs)&&result.outputs.length===2?result.outputs.map(o=>known("tool-outputs",o?.id)):[];
    return separationLineage(result,source,outputs)&&(!output||outputs.some(item=>equal(item,output)));
  }
  function getLink(row,item,outputResult){
    if(row.kind==="asr-inputs")return transcriptionLink(row,item,outputResult);
    if(row.kind==="tool-inputs"){
      const op=operation(item);
      if(!own(operations,op))return null;
      const task=operations[op],match=op==="voice-similarity"?latestSimilarity.get(row.id,row.id):op==="voice-conversion"?latestConversion.get(row.id,row.id):latestTool.get(op,row.id),result=parse(match?.value);
      if(!recordingId(match?.id)||result?.id!==match.id||result.task!==(op===restorationOperation?restorationTask:task)||result.operation!==op)return null;
      if(op==="voice-similarity"||op==="voice-conversion"){
        if(row.id!==result.sourceAId&&row.id!==result.sourceBId||!toolSource(result.sourceAId,op)||!toolSource(result.sourceBId,op))return null;
      }else if(result.sourceId!==row.id)return null;
      if(op==="voice-conversion"&&!convertedOwner(known("tool-outputs",result.id),result))return null;
      if(op===separationOperation&&!separatedOwner(null,result))return null;
      if(op===restorationOperation&&!restoredOwner(known("tool-outputs",result.id),result))return null;
      if(op===alignmentOperation&&!alignmentLineage(result,item))return null;
      if(op==="voice-isolation"){
        const output=known("tool-outputs",result.id);
        // A missing physical WAV is recoverable; a broken metadata owner is
        // not an exact result link.
        if(!output||!isolationOutputOK(output,result,item))return null;
      }
      return {task,id:result.id};
    }
    if(row.kind==="tool-outputs"&&item.operation===restorationOperation&&restoredOwner(item,outputResult))return {task:"restore",id:row.id};
    if(row.kind==="tool-outputs"&&item.operation===separationOperation&&separatedOwner(item,outputResult))return {task:"sep",id:outputResult.id};
    if(row.kind==="tool-outputs"&&item.operation==="voice-conversion"&&convertedOwner(item,outputResult))return {task:"vc",id:row.id};
    if(row.kind==="tool-outputs"&&item.operation==="voice-isolation"&&isolationOutputOK(item,outputResult,known("tool-inputs",outputResult?.sourceId)))return {task:"s2s",id:row.id};
    return null;
  }
  function page(params){
    const {kinds,q,limit,cursor,binding}=mediaLibraryQuery(params),args=[...kinds,q];
    let predicate="";
    if(cursor){
      predicate="AND (m.created<? OR (m.created=? AND (m.kind>? OR (m.kind=? AND m.id>?))))";
      args.push(cursor[0],cursor[0],cursor[1],cursor[1],cursor[2]);
    }
    // One short consistent metadata snapshot, independent of concurrent
    // media publication. File access is never performed inside this lock.
    let rows,projected;
    db.exec("BEGIN");
    try{
      rows=db.prepare(`SELECT m.kind,m.id,m.created,m.value,r.value AS output_result
        FROM media m LEFT JOIN media r ON m.kind='tool-outputs' AND r.kind='tool-results' AND r.id=CASE WHEN json_valid(m.value) THEN CASE WHEN json_extract(m.value,'$.operation')='speech-separation' THEN json_extract(m.value,'$.resultId') ELSE m.id END ELSE m.id END
        WHERE m.kind IN (${kinds.map(()=>"?").join(",")})
        AND guppy_media_visible(m.kind,m.id,m.created,m.value,r.value,?)=1
        ${predicate} ORDER BY m.created DESC,m.kind ASC,m.id ASC LIMIT ?`).all(...args,limit+1);
      projected=rows.slice(0,limit).map(row=>{
        const item=parse(row.value),outputResult=parse(row.output_result),link=getLink(row,item,outputResult);
        const outputOK=item.operation==="voice-isolation"&&row.kind==="tool-outputs"?isolationOutputOK(item,outputResult,known("tool-inputs",outputResult?.sourceId)):item.operation===restorationOperation&&row.kind==="tool-outputs"?restoredOwner(item,outputResult):item.operation===separationOperation&&row.kind==="tool-outputs"?separatedOwner(item,outputResult):item.operation==="voice-conversion"?convertedOwner(item,outputResult):validOutput(item,outputResult);
        return {row,item,link,voices:voiceLinks(row.kind,item),transcription:row.kind==="tool-outputs"?transcriptionLink(row,item,outputResult):null,outputOK,fields:format(row.kind,item,[separationOperation,restorationOperation].includes(item.operation)&&!outputOK?null:outputResult)};
      });
      db.exec("COMMIT");
    }catch(error){try{db.exec("ROLLBACK");}catch{}throw error;}
    return {
      items:projected.map(({row,item,link,voices,transcription,outputOK,fields})=>({
        kind:row.kind,id:row.id,time:row.created||null,...fields,
        ...presence(root,row,item,outputOK),
        ...(Number.isInteger(item.rate)&&item.rate>0?{rate:item.rate}:{}),
        ...(Number.isInteger(item.channels)&&item.channels>0?{channels:item.channels}:{}),
        ...(row.kind==="tool-outputs"&&item.operation===separationOperation&&outputOK?{lane:item.lane}:{}),
        ...(link?{linkedResult:link}:{}),
        ...(voices.length?{linkedVoices:voices}:{}),
        ...(transcription?{linkedTranscription:transcription}:{}),
      })),
      nextCursor:rows.length>limit?encode(rows[limit-1],binding):null,
    };
  }
  page.voiceCard=voiceCard;return page;
}
