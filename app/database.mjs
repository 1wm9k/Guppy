import {
  upgradeV2,
  upgradeLine,
  importHistory,
  upgradeStudio,
  upgradeWorkspace,
} from "./migrations.mjs";
import { isDeepStrictEqual } from "node:util";
import { DatabaseSync, backup } from "node:sqlite";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {readRecording,recordingId,maxRecordingBytes,asrSourceKind,asrOwner,isolatedLineage,needsIsolationSourceReceipt,matchesIsolationReceipt} from "./asr-source.mjs";
import {conversionLineage,conversionOperation} from "./conversion-lineage.mjs";
import {separationLineage,separationOperation} from "./separation-lineage.mjs";
import {restorationLineage,restorationOperation} from "./restoration-lineage.mjs";
import {longAudioOperation,longWavOwner,recordingSizeLimit,openCheckedWav,verifyCheckedWavSync} from "./long-wav.mjs";
import {alignmentLineage,alignmentSource,alignmentReceipt,alignmentOperation} from "./alignment-lineage.mjs";
import {alignmentText} from "./alignment-audio.mjs";
import {createMediaLibrary} from "./media-library.mjs";
import {createJobsOverview} from "./jobs-overview.mjs";

const stringify = JSON.stringify;
const keys = [
  "studio",
  "voiceFolders",
  "guppyBuiltinStars",
  "theme",
  "language",
  "current",
];
const validId = (id) => typeof id === "string" && /^[\w-]{1,100}$/.test(id);
// Backups copy the exact media set in the SQLite snapshot, never a later
// query of the live database. File receipts captured before the snapshot
// detect missing/replaced/changed files while another instance is active.
const mediaKinds=["voices","takes","asr-inputs","tool-inputs","tool-outputs"],wavId=/^[a-f0-9-]{36}$/;
const win=process.platform==="win32";
const pathEqual=(a,b)=>win?path.normalize(a).toLowerCase()===path.normalize(b).toLowerCase():path.normalize(a)===path.normalize(b);
const backupFault=file=>Error("Backup file missing or changed: "+file);
function backupDirectory(dir) {
  const st=fs.lstatSync(dir,{throwIfNoEntry:false});
  if(!st?.isDirectory()||!pathEqual(fs.realpathSync(dir),dir))throw backupFault(dir);
}
function backupRevision(a,b) {
  return !!a&&!!b&&a.isFile()&&b.isFile()&&["dev","ino","size","mtimeNs","ctimeNs","nlink"].every(k=>a[k]===b[k]);
}
function backupReceipt(file) {
  backupDirectory(path.dirname(file));
  const st=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
  if(!st?.isFile()||st.ino===0n||!pathEqual(fs.realpathSync(file),file)||!Number.isSafeInteger(Number(st.size))||!backupRevision(st,fs.lstatSync(file,{bigint:true,throwIfNoEntry:false})))
    throw backupFault(file);
  return st;
}
function assertBackupReceipt(file,receipt) {if(!backupRevision(receipt,backupReceipt(file)))throw backupFault(file);}
// SQLite's backup API accepts a pathname, not a held descriptor. Confine it
// to a newly created, private random directory; the final public backup DB
// is published only through the exclusive descriptor copy below.
function privateStageIdentity(dir) {
  const st=fs.lstatSync(dir,{bigint:true,throwIfNoEntry:false});
  if(!st?.isDirectory()||st.ino===0n||!pathEqual(fs.realpathSync(dir),dir)||(!win&&(st.mode&0o077n)!==0n))throw backupFault(dir);
  return {dev:st.dev,ino:st.ino};
}
function assertPrivateStage(dir,expected) {
  const current=privateStageIdentity(dir);
  if(current.dev!==expected.dev||current.ino!==expected.ino)throw backupFault(dir);
}
function assertNoSnapshotSidecars(file) {
  for(const suffix of ["-wal","-shm","-journal"])if(fs.lstatSync(file+suffix,{throwIfNoEntry:false}))throw Error("Backup snapshot has unresolved SQLite sidecars");
}
// A normal read-only SQLite connection may still create WAL/SHM sidecars.
// A finished backup is an archive, not a live SQLite database. Immutable
// access is safe only when no WAL or rollback journal can contain data not
// present in its main DB. Older backup-info calls may have left an empty WAL
// and its derived SHM file; preserve them byte-for-byte, don't open them.
const backupSidecarFault=()=>Object.assign(Error("Backup snapshot has unresolved SQLite sidecars"),{code:"backup-sidecars"});
function backupSidecarReceipts(file) {
  try {
    return ["-wal","-shm","-journal"].map(suffix=>{
      const p=file+suffix;
      if(!fs.lstatSync(p,{throwIfNoEntry:false}))return [suffix,null];
      const receipt=backupReceipt(p);
      if(suffix!=="-shm"&&receipt.size!==0n)throw backupSidecarFault();
      return [suffix,receipt];
    });
  }catch{throw backupSidecarFault();}
}
function assertBackupSidecarReceipts(file,before) {
  const after=backupSidecarReceipts(file);
  for(let i=0;i<before.length;i++){
    const [suffix,receipt]=before[i],next=after[i][1];
    if(receipt===null?next!==null:!backupRevision(receipt,next))throw backupSidecarFault();
  }
}
function cleanupPrivateStage(dir,identity,file,receipt) {
  try {
    assertPrivateStage(dir,identity);
    // Never recursively remove a staging directory or delete a changed file.
    if(receipt){assertBackupReceipt(file,receipt);fs.unlinkSync(file);}
    assertPrivateStage(dir,identity);
    if(fs.readdirSync(dir).length===0)fs.rmdirSync(dir);
  }catch{} // incomplete/private files are retained for inspection
}
function recordingBackupMetadata(row) {
  if(!["asr-inputs","tool-inputs","tool-outputs"].includes(row.kind))return null;
  const item=JSON.parse(row.value);
  if(!recordingId(row.id)||item?.id!==row.id||!Number.isSafeInteger(item.size)||item.size<=0||item.size>recordingSizeLimit(item,row.kind)||typeof item.sha!=="string"||!/^[a-f0-9]{64}$/.test(item.sha))
    throw Error("Invalid backup recording");
  return item;
}
// A portable backup must not inherit work or recovery leases belonging to an
// unrelated process on this machine. Never acknowledge or mutate the live DB.
// Called both under BEGIN IMMEDIATE and on the immutable snapshot: another
// process can start work after the initial receipt capture.
function assertPortableBackup(snapshot) {
  const refuse=message=>{throw Object.assign(Error(message),{status:409});};
  for(const [key,label] of [["separationOutputReceipts","speech separation"],["restorationOutputReceipts","audio restoration"],["conversionTargetReceipts","voice conversion"],["conversionOutputReceipts","voice conversion"]]){
    const row=snapshot.prepare("SELECT CASE WHEN length(CAST(value AS BLOB))<=65536 THEN value END AS value FROM config WHERE key=?").get(key);
    if(row){let clean=false;try{const list=JSON.parse(row.value);clean=Array.isArray(list)&&list.length===0;}catch{}
      if(!clean)refuse("Backup "+label+" staging unresolved; retry backup");}
  }
  if(snapshot.prepare("SELECT 1 FROM jobs WHERE state IN ('waiting','running') LIMIT 1").get())
    refuse("Busy: queued or running generation; retry backup after it finishes");
  const receipt=snapshot.prepare("SELECT CASE WHEN length(CAST(value AS BLOB))<=4096 THEN value END AS value FROM config WHERE key='generationStopRecovery'").get();
  if(receipt){let cleared=false;try{cleared=typeof receipt.value==="string"&&JSON.parse(receipt.value)===null;}catch{}
    if(!cleared)refuse("Generation recovery pending; resolve it before backup");}
  // ASR and every file-tool studio keep their actual worker in a process,
  // but their running/cancelling job in a persisted draft.
  if(snapshot.prepare(`SELECT 1 FROM config WHERE (key='asrDraft' OR key GLOB 'toolDraft:*')
    AND CASE WHEN json_valid(value) THEN json_extract(value,'$.job.state') IN ('waiting','running','cancelling') ELSE 1 END LIMIT 1`).get())
    refuse("Busy: audio task in progress or unresolved; retry backup after it finishes");
}
function backupRows(snapshot) {
  assertPortableBackup(snapshot);
  const rows=snapshot.prepare("SELECT kind,id,created,value FROM media WHERE kind IN ('voices','takes','asr-inputs','tool-inputs','tool-outputs') ORDER BY kind,id").all();
  const byKey=new Map(),isolatedReceipts=new Map();
  for(const row of rows) {
    if(!mediaKinds.includes(row.kind)||!wavId.test(row.id)||JSON.parse(row.value)?.id!==row.id)throw Error("Invalid backup media record");
    recordingBackupMetadata(row);byKey.set(row.kind+"/"+row.id,row);
  }
  // Each registered voice-isolation result must include its exact derived
  // recording and original in this same SQLite snapshot, not a live lookup.
  for(const row of snapshot.prepare("SELECT id,value FROM media WHERE kind='tool-results' AND json_extract(value,'$.operation')='voice-isolation'").all()){
    const result=JSON.parse(row.value),source=byKey.get("tool-inputs/"+result.sourceId),output=byKey.get("tool-outputs/"+row.id);
    if(result.id!==row.id||!source||JSON.parse(source.value)?.operation!=="voice-isolation"||!output||JSON.parse(output.value)?.operation!=="voice-isolation"||JSON.stringify(result.output)!==JSON.stringify(JSON.parse(output.value)))throw Error("Invalid backup voice isolation result");
    const receipt=isolatedLineage(JSON.parse(output.value),result,JSON.parse(source.value));
    if(!receipt&&needsIsolationSourceReceipt(result,JSON.parse(source.value)))throw Error("Invalid backup voice isolation result");
    if(receipt)isolatedReceipts.set(row.id,receipt);
  }
  for(const row of snapshot.prepare("SELECT id,value FROM media WHERE kind='tool-results' AND json_extract(value,'$.operation')='speaker-diarization'").all()){
    const result=JSON.parse(row.value),source=byKey.get("tool-inputs/"+result.sourceId);
    if(result.id!==row.id||!source||JSON.parse(source.value)?.operation!=="speaker-diarization")throw Error("Invalid backup speaker diarization result");
  }
  for(const row of snapshot.prepare("SELECT id,value FROM media WHERE kind='tool-results' AND json_extract(value,'$.operation')='voice-similarity'").all()){
    const result=JSON.parse(row.value),a=byKey.get("tool-inputs/"+result.sourceAId),b=byKey.get("tool-inputs/"+result.sourceBId);
    if(result.id!==row.id||!a||!b||JSON.parse(a.value)?.operation!=="voice-similarity"||JSON.parse(b.value)?.operation!=="voice-similarity")throw Error("Invalid backup voice similarity result");
  }
  const conversionResults=new Set();
  for(const row of snapshot.prepare("SELECT id,value FROM media WHERE kind='tool-results' AND json_extract(value,'$.operation')='voice-conversion'").all()){
    const result=JSON.parse(row.value),a=byKey.get("tool-inputs/"+result.sourceAId),b=byKey.get("tool-inputs/"+result.sourceBId),output=byKey.get("tool-outputs/"+row.id);
    if(result.id!==row.id||!a||!b||!output||!conversionLineage(JSON.parse(output.value),result,JSON.parse(a.value),JSON.parse(b.value)))throw Error("Invalid backup voice conversion result");
    conversionResults.add(row.id);
  }
  for(const row of rows)if(row.kind==="tool-outputs"&&JSON.parse(row.value).operation===conversionOperation&&!conversionResults.has(row.id))throw Error("Invalid backup voice conversion output");
  const separatedOwners=new Set();
  for(const row of snapshot.prepare("SELECT id,value FROM media WHERE kind='tool-results' AND json_extract(value,'$.operation')='speech-separation'").all()){
    const result=JSON.parse(row.value),source=byKey.get("tool-inputs/"+result.sourceId),outputs=Array.isArray(result.outputs)&&result.outputs.length===2?result.outputs.map(o=>byKey.get("tool-outputs/"+o?.id)):[];
    if(result.id!==row.id||!source||outputs.length!==2||outputs.some(o=>!o||separatedOwners.has(o.id))||!separationLineage(result,JSON.parse(source.value),outputs.map(o=>JSON.parse(o.value))))throw Error("Invalid backup speech separation result");
    for(const output of outputs)separatedOwners.add(output.id);
  }
  for(const row of rows)if(row.kind==="tool-outputs"&&JSON.parse(row.value).operation===separationOperation&&!separatedOwners.has(row.id))throw Error("Invalid backup speech separation output");
  const restoredOwners=new Set();
  for(const row of snapshot.prepare("SELECT id,value FROM media WHERE kind='tool-results' AND json_extract(value,'$.operation')='audio-restoration'").all()){
    const result=JSON.parse(row.value),source=byKey.get("tool-inputs/"+result.sourceId),output=byKey.get("tool-outputs/"+row.id);
    if(result.id!==row.id||!source||!output||!restorationLineage(result,JSON.parse(source.value),JSON.parse(output.value)))throw Error("Invalid backup audio restoration result");
    restoredOwners.add(row.id);
  }
  for(const row of rows)if(row.kind==="tool-outputs"&&JSON.parse(row.value).operation===restorationOperation&&!restoredOwners.has(row.id))throw Error("Invalid backup audio restoration output");
  // Forced alignment owns only its original WAV and exact typed word
  // result, never a derived audio file. Validate the immutable snapshot.
  const aligned=new Map();
  for(const row of rows){
    const item=JSON.parse(row.value);
    if(item.operation===alignmentOperation&&(row.kind!=="tool-inputs"||!alignmentSource(item)))throw Error("Invalid backup alignment source");
  }
  for(const row of snapshot.prepare("SELECT id,value FROM media WHERE kind='tool-results' AND json_extract(value,'$.operation')='forced-alignment'").all()){
    const item=JSON.parse(row.value),source=byKey.get("tool-inputs/"+item.sourceId);
    if(item.id!==row.id||!source||!alignmentLineage(item,JSON.parse(source.value)))throw Error("Invalid backup alignment result");
    aligned.set(row.id,item);
  }
  const alignmentDraft=snapshot.prepare("SELECT value FROM config WHERE key='toolDraft:alignment'").get()?.value;
  if(alignmentDraft){
    const draft=JSON.parse(alignmentDraft),source=byKey.get("tool-inputs/"+draft.sourceId),original=source&&JSON.parse(source.value),selected=draft.resultId&&aligned.get(draft.resultId);
    if(draft.operation!==alignmentOperation||draft.sourceId&&!alignmentSource(original)||draft.resultId&&(!selected||selected.sourceId!==draft.sourceId))throw Error("Invalid backup alignment draft");
    if(draft.job){
      const job=draft.job,known=alignmentText(draft.text,draft.language);
      if(!original||job.sourceId!==original.id||stringify(job.sourceReceipt)!==stringify(alignmentReceipt(original))||job.textSha!==known.textSha||job.language!==known.language||
        job.state==="ready"&&(!selected||selected.textSha!==job.textSha||selected.language!==job.language||selected.modelKey!==job.modelKey))throw Error("Invalid backup alignment job");
    }
  }
  // Derived ASR records reference an already registered physical output;
  // no new media row or copied WAV is introduced. Validate exact lineage
  // against the same immutable snapshot, not against live metadata.
  const derivedTranscripts=new Map();
  function exactDerived(record){
    const owner=asrOwner(record);
    return !!owner&&owner.kind==="tool-outputs"&&matchesIsolationReceipt(record,isolatedReceipts.get(owner.id));
  }
  for(const row of snapshot.prepare("SELECT id,value FROM media WHERE kind='transcripts'").all()){
    const item=JSON.parse(row.value),kind=asrSourceKind(item);
    if(!kind||kind==="asr-inputs"&&item?.sourceReceipt!=null)throw Error("Invalid backup ASR source kind");
    if(kind==="tool-outputs"){
      if(item.id!==row.id||item.task!=="asr"||!exactDerived(item))throw Error("Invalid backup derived ASR result");
      derivedTranscripts.set(row.id,item);
    }
  }
  const rawDraft=snapshot.prepare("SELECT value FROM config WHERE key='asrDraft'").get()?.value;
  if(rawDraft){
    const draft=JSON.parse(rawDraft),kind=asrSourceKind(draft);
    if(!kind||kind==="asr-inputs"&&draft?.sourceReceipt!=null)throw Error("Invalid backup ASR source kind");
    if(kind==="tool-outputs"){
      if(!exactDerived(draft))throw Error("Invalid backup derived ASR draft");
      if(draft.job&&(!exactDerived(draft.job)||draft.job.sourceId!==draft.sourceId))throw Error("Invalid backup derived ASR job");
      if(draft.resultId){
        const result=derivedTranscripts.get(draft.resultId);
        if(!result||result.sourceId!==draft.sourceId)throw Error("Invalid backup derived ASR selection");
      }
    }
  }
  return rows;
}
function checkBackupRecording(row,receipt,digest) {
  const item=recordingBackupMetadata(row);
  if(item&&(receipt.size!==BigInt(item.size)||[restorationOperation,alignmentOperation].includes(item.operation)&&receipt.nlink!==1n||(digest!==undefined&&digest!==item.sha)))throw Error(row.kind==="asr-inputs"?"Backup ASR recording changed; retry backup":"Backup audio-tool recording changed; retry backup");
  return item;
}
// A restoration owner has a strict PCM geometry contract in addition to
// its hash. Verify the copied/read-back bytes before marking a new backup
// complete; a forged same-size metadata/hash pair is not a valid WAV owner.
const descriptorBackup=(item,kind)=>longAudioOperation(item?.operation)||item?.size>maxRecordingBytes&&longWavOwner(item,kind);
function checkLongBackupWav(root,row,item){
  if(!longWavOwner(item,row.kind))return;
  let opened;try{
    if(!["asr-inputs","tool-inputs","tool-outputs"].includes(row.kind))throw Error();
    const rest=item.operation===restorationOperation,align=item.operation===alignmentOperation;
    if(align&&(row.kind!=="tool-inputs"||!alignmentSource(item)))throw Error();
    opened=openCheckedWav(root,item,row.kind,{singleLink:rest||align||item.operation==="voice-isolation",...(row.kind==="tool-outputs"&&item.operation!==conversionOperation&&(item.operation!=="voice-isolation"||item.size===44+Math.round(item.duration*48000)*2)?{outputRate:rest||item.operation==="voice-isolation"?48000:16000,outputChannels:rest?2:1}:{})});verifyCheckedWavSync(opened);
  }catch{throw Error(item.operation===restorationOperation?"Backup audio restoration recording changed; retry backup":item.operation===alignmentOperation?"Backup alignment recording changed; retry backup":item.operation===conversionOperation?"Backup voice conversion recording changed; retry backup":item.operation==="speech-separation"?"Backup speech separation recording changed; retry backup":row.kind==="asr-inputs"?"Backup ASR recording changed; retry backup":"Backup audio-tool recording changed; retry backup");}finally{opened?.close();}
}
const mediaKey=row=>row.kind+"/"+row.id;
const mediaFile=(root,row)=>path.join(root,row.kind,row.id+".wav");
function cleanJournal(snapshot) {
  if(snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='deletion_journal'").get()&&snapshot.prepare("SELECT 1 FROM deletion_journal LIMIT 1").get())
    throw Error("Deletion recovery pending; backup unavailable");
}
async function copyBackupMedia(source,receipt,dest) {
  assertBackupReceipt(source,receipt);backupDirectory(path.dirname(dest));
  const flags=fs.constants,read=await fs.promises.open(source,flags.O_RDONLY|(win?0:(flags.O_NOFOLLOW||0)|(flags.O_NONBLOCK||0)));
  let write,created,digest;
  try {
    if(!backupRevision(receipt,await read.stat({bigint:true})))throw backupFault(source);
    assertBackupReceipt(source,receipt);
    write=await fs.promises.open(dest,"wx+",0o600);
    const buffer=Buffer.alloc(1024*1024),size=Number(receipt.size),sourceHash=createHash("sha256");
    let position=0;
    while(position<size) {
      const {bytesRead}=await read.read(buffer,0,Math.min(buffer.length,size-position),position);
      if(!bytesRead)throw backupFault(source);
      sourceHash.update(buffer.subarray(0,bytesRead));let offset=0;
      while(offset<bytesRead){const {bytesWritten}=await write.write(buffer,offset,bytesRead-offset,position+offset);if(!bytesWritten)throw backupFault(dest);offset+=bytesWritten;}
      position+=bytesRead;
    }
    if(!backupRevision(receipt,await read.stat({bigint:true})))throw backupFault(source);
    assertBackupReceipt(source,receipt);await write.sync();const before=await write.stat({bigint:true});
    if(!before.isFile()||before.size!==receipt.size)throw backupFault(dest);
    assertBackupReceipt(dest,before);
    // Verify the exact copied bytes from the still-owned destination fd. This
    // remains bounded for long recordings and catches same-size corruption.
    const targetHash=createHash("sha256");position=0;
    while(position<size){const {bytesRead}=await write.read(buffer,0,Math.min(buffer.length,size-position),position);if(!bytesRead)throw backupFault(dest);targetHash.update(buffer.subarray(0,bytesRead));position+=bytesRead;}
    created=await write.stat({bigint:true});digest=sourceHash.digest("hex");
    if(!backupRevision(before,created)||targetHash.digest("hex")!==digest)throw backupFault(dest);
    assertBackupReceipt(source,receipt);
  }finally{try{if(write)await write.close();}finally{await read.close();}}
  assertBackupReceipt(dest,created);return {receipt:created,sha:digest};
}
function union(a = [], b = []) {
  return [...new Set([...a, ...b].map((x) => stringify(x)))].map((x) =>
    JSON.parse(x),
  );
}
function merge(key, a, b) {
  if (a === undefined) return b;
  if (key === "guppyBuiltinStars") return union(a, b);
  if (key === "voiceFolders")
    return { names: union(a.names, b.names), map: { ...b.map, ...a.map } };
  if (key === "studio") {
    const prefs = {
      ...b,
      ...a,
      keys: { ...b.keys, ...a.keys },
      modelPresets: { ...a.modelPresets },
    };
    for (const k of ["stars", "custom"]) prefs[k] = union(a[k], b[k]);
    for (const [k, v] of Object.entries(b.modelPresets || {}))
      if (/^[a-z0-9_]+$/.test(k))
        prefs.modelPresets[k] = union(a.modelPresets?.[k], v);
    return prefs;
  }
  return a;
}
export function database(root) {
  fs.mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(path.join(root, "guppy.db"));
  db.exec(
    "PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL",
  );
  const sql = (q) => db.prepare(q);
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      try {db.exec("ROLLBACK");} catch {} // preserve the original SQLite failure
      throw e;
    }
  }
  function config(k, value) {
    if (value !== undefined)
      sql("INSERT OR REPLACE INTO config VALUES (?,?)").run(
        k,
        stringify(value),
      );
    else
      return JSON.parse(
        sql("SELECT value FROM config WHERE key=?").get(k)?.value ?? "null",
      );
  }
  // Do not materialize an arbitrarily large corrupt private-target journal
  // in JS. The normal receipt list is tiny; recovery can keep malformed rows.
  function readConversionTargetReceipts(){
    const row=sql("SELECT length(CAST(value AS BLOB)) AS bytes,CASE WHEN length(CAST(value AS BLOB))<=65536 THEN value ELSE NULL END AS value FROM config WHERE key='conversionTargetReceipts'").get();
    if(!row)return null;if(!Number.isSafeInteger(row.bytes)||row.bytes>65536||typeof row.value!=="string")throw Error("Could not save voice conversion state");return JSON.parse(row.value);
  }
  function readSeparationOutputReceipts(){
    const row=sql("SELECT length(CAST(value AS BLOB)) AS bytes,CASE WHEN length(CAST(value AS BLOB))<=65536 THEN value ELSE NULL END AS value FROM config WHERE key='separationOutputReceipts'").get();
    if(!row)return null;if(!Number.isSafeInteger(row.bytes)||row.bytes>65536||typeof row.value!=="string")throw Error("Could not save speech separation state");return JSON.parse(row.value);
  }
  function readRestorationOutputReceipts(){
    const row=sql("SELECT length(CAST(value AS BLOB)) AS bytes,CASE WHEN length(CAST(value AS BLOB))<=65536 THEN value ELSE NULL END AS value FROM config WHERE key='restorationOutputReceipts'").get();
    if(!row)return null;if(!Number.isSafeInteger(row.bytes)||row.bytes>65536||typeof row.value!=="string")throw Error("Could not save audio restoration state");return JSON.parse(row.value);
  }
  function readConversionOutputReceipts(){
    const row=sql("SELECT length(CAST(value AS BLOB)) AS bytes,CASE WHEN length(CAST(value AS BLOB))<=65536 THEN value ELSE NULL END AS value FROM config WHERE key='conversionOutputReceipts'").get();
    if(!row)return null;if(!Number.isSafeInteger(row.bytes)||row.bytes>65536||typeof row.value!=="string")throw Error("Could not save voice conversion state");return JSON.parse(row.value);
  }
  function readGenerationRecovery(){
    const row=sql("SELECT length(CAST(value AS BLOB)) AS bytes,CASE WHEN length(CAST(value AS BLOB))<=4096 THEN value ELSE NULL END AS value FROM config WHERE key='generationStopRecovery'").get();
    if(!row)return null;if(!Number.isSafeInteger(row.bytes)||row.bytes>4096||typeof row.value!=="string")throw Error("Generation recovery state invalid");return JSON.parse(row.value);
  }
  function hasMedia(kind,id){return !!sql("SELECT 1 FROM media WHERE kind=? AND id=?").get(kind,id);}
  function save(kind, item) {
    sql("INSERT OR REPLACE INTO media VALUES (?,?,?,?)").run(
      kind,
      item.id,
      item.time || 0,
      stringify(item),
    );
    return item;
  }
  function read(kind, id) {
    const row = sql("SELECT value FROM media WHERE kind=? AND id=?").get(
      kind,
      id,
    );
    if (!row) throw Error("Missing " + kind + " record");
    return JSON.parse(row.value);
  }
  function list(kind, limit, operation) {
    if(limit!==undefined&&(!Number.isInteger(limit)||limit<1||limit>100))throw Error("Invalid media list limit");
    if(operation!==undefined&&(kind!=="tool-results"||!["speech-detection","voice-isolation","speaker-diarization","voice-similarity","voice-conversion","speech-separation","audio-restoration","forced-alignment"].includes(operation)||limit===undefined))throw Error("Invalid media list operation");
    const rows=operation!==undefined?sql("SELECT value FROM media WHERE kind=? AND json_extract(value,'$.operation')=? ORDER BY created DESC LIMIT ?").all(kind,operation,limit):
      limit===undefined?sql("SELECT value FROM media WHERE kind=? ORDER BY created DESC").all(kind):sql("SELECT value FROM media WHERE kind=? ORDER BY created DESC LIMIT ?").all(kind,limit);
    return rows.map(r=>JSON.parse(r.value));
  }
  function dialogueVoiceNames() {
    // One authoritative, bounded SQLite snapshot. Never truncate a name
    // inventory: omitting a duplicate could incorrectly resolve a marker.
    const rows=sql("SELECT id,json_extract(value,'$.id') AS recordId,json_extract(value,'$.name') AS name,json_extract(value,'$.text') AS text FROM media WHERE kind='voices' ORDER BY created DESC LIMIT 10001").all();
    if(rows.length>10000||rows.some(r=>typeof r.id!=="string"||r.recordId!==r.id||typeof r.name!=="string"||r.text!=null&&typeof r.text!=="string"))throw Error("Voice library unavailable");
    const items=rows.map(({id,name,text})=>({id,name,hasTranscript:!!text?.trim()}));
    if(Buffer.byteLength(JSON.stringify(items))>4*1024*1024)throw Error("Voice library unavailable");
    return items;
  }
  function dialogueVoiceSnapshot() {
    const voices=dialogueVoiceNames();
    const revision=createHash("sha256").update(stringify([...voices].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0))).digest("hex");
    return {voices,revision};
  }
  const hasVoice=id=>!!sql("SELECT 1 FROM media WHERE kind='voices' AND id=?").get(id);
  function removeVoice(id) {
    const result=sql("DELETE FROM media WHERE kind='voices' AND id=?").run(id);
    if(result.changes!==1||hasVoice(id))throw Error("Voice changed");
    return result;
  }
  const used = (id) =>
    !!sql("SELECT 1 FROM lines WHERE voice=? LIMIT 1").get(id);
  const backups = path.join(root, "backups");
  function snapshot(prefix) {
    fs.mkdirSync(backups, { recursive: true });
    const file = path.join(
      backups,
      prefix + "-" + Date.now() + "-" + randomUUID().slice(0, 8) + ".db",
    );
    sql("VACUUM INTO ?").run(file);
    return file;
  }
  const version = sql("PRAGMA user_version").get().user_version;
  if (version > 3) throw Error("Guppy database requires a newer release");
  if (!version) {
    transaction(() => {
      db.exec(`
 CREATE TABLE config(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE media(kind TEXT,id TEXT,created INTEGER,value TEXT NOT NULL,PRIMARY KEY(kind,id));
 CREATE INDEX history ON media(kind,created DESC);
 CREATE TABLE imports(hash TEXT PRIMARY KEY,source TEXT NOT NULL);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,rev INTEGER);
 CREATE TABLE workspaces(id TEXT PRIMARY KEY,value TEXT,rev INTEGER);
 CREATE TABLE lines(workspace TEXT REFERENCES workspaces(id) ON DELETE CASCADE,id TEXT,pos INTEGER,value TEXT,voice TEXT GENERATED ALWAYS AS (json_extract(value,'$.voice')) VIRTUAL,PRIMARY KEY(workspace,id));
 CREATE INDEX refs ON lines(voice);
 CREATE TABLE jobs(id TEXT PRIMARY KEY,workspace TEXT,state TEXT,value TEXT);
 CREATE TABLE events(seq INTEGER PRIMARY KEY AUTOINCREMENT,workspace TEXT,value TEXT);
 CREATE INDEX updates ON events(workspace,seq);
 PRAGMA user_version=1;
 `);
      config("id", randomUUID());
      const load = (p) =>
        JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
      for (const key of ["model", "runtime"]) {
        const p = path.join(root, key + ".json");
        if (fs.existsSync(p)) config(key, load(p));
      }
      for (const kind of ["voices", "takes"]) {
        const dir = path.join(root, kind);
        if (!fs.existsSync(dir)) continue;
        for (const name of fs
          .readdirSync(dir)
          .filter((x) => x.endsWith(".json"))) {
          const item = load(path.join(dir, name));
          if (item.id + ".json" !== name || !/^[a-f0-9-]{36}$/.test(item.id))
            throw Error("Invalid metadata: " + name);
          save(kind, item);
        }
      }
    });
  }
  if (!config("initialBackup")) {
    snapshot("migration");
    config("initialBackup", true);
  }
  if (version < 2) {
    if (version === 1) snapshot("before-1.4.3");
    transaction(() => {
      upgradeV2({ sql, root, getProject, list });
      db.exec("PRAGMA user_version=2");
    });
  }
  // Older binaries refuse v3 instead of opening a database whose media
  // might be in an unfinished, recoverable deletion operation.
  if(version<3) {
    if(version>0)snapshot("before-deletion-journal");
    transaction(()=>db.exec(`
 CREATE TABLE deletion_journal(id TEXT PRIMARY KEY,state TEXT NOT NULL CHECK(state IN ('pending','committed')),value TEXT NOT NULL);
 PRAGMA user_version=3;
 `));
  }
  function journalRow(row) {
    if(!row)return;
    let operation;try{operation=JSON.parse(row.value);}catch{}
    return {id:row.id,state:row.state,operation};
  }
  const deletionOperation=id=>journalRow(sql("SELECT * FROM deletion_journal WHERE id=?").get(id));
  const deletionOperations=()=>sql("SELECT * FROM deletion_journal ORDER BY rowid").all().map(journalRow);
  function beginDeletion(operation) {sql("INSERT INTO deletion_journal VALUES (?,'pending',?)").run(operation.id,stringify(operation));}
  function commitDeletion(id) {
    if(sql("UPDATE deletion_journal SET state='committed' WHERE id=? AND state='pending'").run(id).changes!==1||deletionOperation(id)?.state!=="committed")
      throw Error("Deletion journal changed");
  }
  function finishDeletion(id) {
    if(sql("DELETE FROM deletion_journal WHERE id=?").run(id).changes!==1||deletionOperation(id))throw Error("Deletion journal changed");
  }
  function setting(key, value) {
    sql(
      "INSERT INTO settings VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET value=excluded.value,rev=rev+1 WHERE value<>excluded.value",
    ).run(key, stringify(value));
  }
  function getProject(id) {
    const row = sql("SELECT value FROM workspaces WHERE id=?").get(id);
    if (!row) return;
    return {
      ...JSON.parse(row.value),
      lines: sql("SELECT value FROM lines WHERE workspace=? ORDER BY pos")
        .all(id)
        .map((l) => JSON.parse(l.value)),
    };
  }
  function putProject(p, bump = true, expectedRevision) {
    const { lines, ...meta } = upgradeWorkspace(p);
    if (
      !validId(p.id) ||
      typeof p.name !== "string" ||
      !Array.isArray(lines) ||
      !lines.length
    )
      throw Error("Invalid workspace");
    const expectedMeta=stringify(meta),verifiedLines=expectedRevision===undefined?null:[];
    sql(
      "INSERT INTO workspaces VALUES (?,?,1) ON CONFLICT(id) DO UPDATE SET value=excluded.value,rev=rev+?",
    ).run(p.id, expectedMeta, +bump);
    const write = sql(
      "INSERT INTO lines(workspace,id,pos,value) VALUES(?,?,?,?) ON CONFLICT(workspace,id) DO UPDATE SET pos=excluded.pos,value=excluded.value WHERE pos<>excluded.pos OR value<>excluded.value",
    );
    const seen = new Set();
    for (const [i, l] of lines.entries()) {
      if (!validId(l.uid) || seen.has(l.uid) || typeof l.text !== "string")
        throw Error("Invalid line");
      seen.add(l.uid);
      const value=stringify(upgradeLine(l));
      write.run(p.id, l.uid, i, value);
      if(verifiedLines)verifiedLines.push({id:l.uid,pos:i,value});
    }
    for (const { id } of sql("SELECT id FROM lines WHERE workspace=?").all(
      p.id,
    ))
      if (!seen.has(id))
        sql("DELETE FROM lines WHERE workspace=? AND id=?").run(p.id, id);
    if(verifiedLines){
      // A SQLite trigger can silently refuse a write (RAISE(IGNORE)).
      // A revision increment or an OK statement alone is not proof that
      // EVERY intended row persisted. Compare the exact normalized merged
      // workspace and each physical row, including ID and position, before
      // the surrounding IMMEDIATE transaction can return success.
      const saved=sql("SELECT value,rev FROM workspaces WHERE id=?").get(p.id);
      const actual=sql("SELECT id,pos,value FROM lines WHERE workspace=? ORDER BY pos,id").all(p.id);
      if(saved?.rev!==expectedRevision||saved.value!==expectedMeta||actual.length!==verifiedLines.length||
        actual.some((line,i)=>line.id!==verifiedLines[i].id||line.pos!==verifiedLines[i].pos||line.value!==verifiedLines[i].value))
        throw Object.assign(Error("Dialogue import could not be saved"),{status:500});
    }
  }
  function importBrowser(raw) {
    const hash = createHash("sha256").update(stringify(raw)).digest("hex");
    if (sql("SELECT 1 FROM imports WHERE hash=?").get(hash)) return false;
    const get = (k) => (raw[k] === undefined ? undefined : JSON.parse(raw[k]));
    let projects = get("guppyProjects");
    if (!projects && (raw.draft || raw.sampling))
      projects = {
        items: [
          {
            ...get("draft"),
            id: randomUUID(),
            name: "Guppy",
            sampling: get("sampling") || {},
          },
        ],
      };
    if (projects) {
      if (!Array.isArray(projects.items))
        throw Error("Invalid browser projects");
      for (const p of projects.items) {
        if (!p.lines?.length) p.lines = [{ voice: "", text: "" }];
        for (const l of p.lines) upgradeLine(l).uid ??= randomUUID();
        upgradeWorkspace(p);
        const previous = getProject(p.id);
        if (previous) {
          const comparable = (x) =>
            JSON.parse(
              JSON.stringify(x, (k, v) => (k === "uid" ? undefined : v)),
            );
          if (isDeepStrictEqual(comparable(previous), comparable(p))) continue;
          p.id = randomUUID();
          p.name += " (import)";
        }
        putProject(p);
        importHistory(p, sql);
      }
    }
    for (const k of keys) {
      const v =
        k === "current"
          ? projects?.current
          : ["language", "theme"].includes(k)
            ? raw[k]
            : get(k);
      if (v == null) continue;
      const prev = sql("SELECT value FROM settings WHERE key=?").get(k);
      setting(
        k,
        merge(
          k,
          prev && JSON.parse(prev.value),
          k === "studio" ? upgradeStudio(v) : v,
        ),
      );
    }
    sql("INSERT INTO imports VALUES(?,?)").run(hash, stringify(raw));
    return true;
  }
  const id = config("id");
  function bootstrap({ legacy, marker, ru }) {
    const migrate = legacy && Object.keys(legacy).length && marker !== id;
    let imported = false;
    const result = transaction(() => {
      if (migrate) imported = importBrowser(legacy);
      if (!sql("SELECT 1 FROM workspaces").get()) {
        const key = randomUUID();
        putProject({
          id: key,
          name: ru ? "Первое пространство" : "First workspace",
          lines: [{ uid: randomUUID(), voice: "", text: "" }],
        });
        setting("current", key);
      }
      const settings = {},
        revs = {},
        items = [];
      for (const r of sql("SELECT * FROM settings").all()) {
        settings[r.key] = JSON.parse(r.value);
        revs[r.key] = r.rev;
      }
      for (const r of sql(
        "SELECT id,rev FROM workspaces ORDER BY rowid",
      ).all()) {
        items.push(getProject(r.id));
        revs["p:" + r.id] = r.rev;
      }
      return { id, settings, revs, items };
    });
    if (imported) snapshot("browser");
    return result;
  }
  function change({ changes, databaseId, voiceLibraryRevision, dialogueImport }) {
    if (databaseId !== id)
      throw Object.assign(Error("Storage changed"), { status: 409 });
    if(dialogueImport!==undefined&&dialogueImport!==true)throw Error("Invalid dialogue import precondition");
    // All confirmed structured imports opt into strict durable readback,
    // including unnamed text/file imports. Older named-paste clients that
    // supply only a voice revision receive the same protection.
    const guardedImport=dialogueImport===true||voiceLibraryRevision!==undefined;
    return transaction(() => {
      if(guardedImport){
        const c=changes?.[0],value=c?.value,lines=value?.lines,order=c?.order;
        const validOrder=Array.isArray(order)&&order.length>0&&order.length<=80&&order.every(validId)&&new Set(order).size===order.length;
        if(!Array.isArray(changes)||changes.length!==1||typeof c?.key!=="string"||!c.key.startsWith("p:")||
          !validId(c.key.slice(2))||!value||value.id!==c.key.slice(2)||!Number.isSafeInteger(c.rev)||c.rev<1||c.rev>=Number.MAX_SAFE_INTEGER||
          !Array.isArray(lines)||lines.length>80||lines.some(l=>!validId(l?.uid)||typeof l.text!=="string"||l.text.length>4000)||
          new Set(lines.map(l=>l.uid)).size!==lines.length||
          (dialogueImport===true||order!==undefined?(!validOrder||lines.some(l=>!order.includes(l.uid))):!lines.length))
          throw Error("Invalid dialogue import precondition");
      }
      function assertVoiceRevision(){
        if(voiceLibraryRevision===undefined)return;
        if(typeof voiceLibraryRevision!=="string"||! /^[a-f0-9]{64}$/.test(voiceLibraryRevision))throw Error("Invalid dialogue paste precondition");
        let observed;try{observed=dialogueVoiceSnapshot().revision;}catch{}
        if(observed!==voiceLibraryRevision)throw Object.assign(Error("Voice library changed"),{status:409});
      }
      // Compare under the SAME SQLite write lock as the workspace update.
      assertVoiceRevision();
      const revs = {};
      for (const { key, value, rev, order } of changes) {
        const project = key.startsWith("p:"),
          id = key.slice(2);
        if (project ? !validId(id) : !keys.includes(key))
          throw Error("Invalid key");
        const query = sql(
          project
            ? "SELECT rev FROM workspaces WHERE id=?"
            : "SELECT rev FROM settings WHERE key=?",
        );
        const current = () => query.get(project ? id : key)?.rev || 0;
        if (key !== "current" && current() !== rev) {
          if (!guardedImport && project && stringify(getProject(id)) === stringify(value)) {
            revs[key] = current();
            continue;
          }
          throw Object.assign(Error("Conflict: " + key), { status: 409 });
        }
        if (!project)
          setting(key, key === "studio" ? upgradeStudio(value) : value);
        else if (value === null) {
          if (
            sql("SELECT count(*) n FROM workspaces").get().n <= 1 ||
            sql(
              "SELECT 1 FROM jobs WHERE workspace=? AND state IN ('waiting','running')",
            ).get(id)
          )
            throw Error("Workspace in use");
          sql("DELETE FROM workspaces WHERE id=?").run(id);
          sql("DELETE FROM events WHERE workspace=?").run(id);
        } else {
          if (value.id !== id) throw Error("Invalid id");
          if (order) {
            const byId = new Map(getProject(id)?.lines.map((l) => [l.uid, l]));
            for (const l of value.lines) byId.set(l.uid, l);
            value.lines = order.map((uid) => byId.get(uid));
            if (value.lines.some((l) => !l)) throw Error("Unknown line");
          }
          for (const row of sql(
            "SELECT seq,value FROM events WHERE workspace=? AND seq>? ORDER BY seq",
          ).all(id, value.cursor || 0))
            applyResult(value, JSON.parse(row.value), row.seq);
          // The expected receipt is computed only after merging unchanged
          // rows and replaying newer queue events, so the readback verifies
          // the real intended final workspace rather than the browser delta.
          putProject(value,true,guardedImport?rev+1:undefined);
          if(guardedImport)assertVoiceRevision();
        }
        revs[key] = current();
      }
      return revs;
    });
  }
  // Generation events can race an autosave. Reapply only results newer than the editor snapshot.
  function applyResult(p, e, seq) {
    p.cursor = seq;
    if (e.track) {
      const line = p.lines.find((l) => l.uid === e.track);
      if (!line) return;
      const recordings = (line.recordings ??= []);
      if (!recordings.includes(e.take)) recordings.push(e.take);
      if (!line.pinned) line.chosen = e.take;
    } else {
      p[e.dest + "List"] = e.ids;
      p[e.dest] = e.take;
    }
  }
  function record(workspace, event) {
    const p = getProject(workspace);
    if (!p) throw Error("Missing workspace");
    const seq = sql("INSERT INTO events(workspace,value) VALUES (?,?)").run(
      workspace,
      stringify(event),
    ).lastInsertRowid;
    applyResult(p, event, seq);
    putProject(p, false);
    return seq;
  }
  function saveJob(j, verify=false) {
    sql(
      "INSERT INTO jobs VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,value=excluded.value",
    ).run(j.id, j.workspace, j.state, stringify(j));
    if(verify&&sql("SELECT value FROM jobs WHERE id=?").get(j.id)?.value!==stringify(j))throw Error("Could not save stop request");
    if (["done", "stopped", "error"].includes(j.state))
      sql(
        "DELETE FROM jobs WHERE rowid IN (SELECT rowid FROM jobs WHERE state NOT IN ('running','waiting') ORDER BY rowid DESC LIMIT -1 OFFSET 100)",
      ).run();
  }
  // Exact persisted job receipt lookup for reconnects and ownership checks.
  // Never restores a job to the in-memory queue or issues native requests.
  function readJob(id){
    if(!recordingId(id))return null;
    const row=sql("SELECT workspace,state,value FROM jobs WHERE id=?").get(id);if(!row)return null;
    const j=JSON.parse(row.value);if(!j||j.id!==id||j.workspace!==row.workspace||j.state!==row.state||!["waiting","running","done","stopped","error"].includes(j.state)||!Number.isInteger(j.total)||j.total<1||j.total>640||!Array.isArray(j.results)||j.results.length>j.total)throw Error("Invalid job receipt");return j;
  }
  // A pre-terminal legacy job may already own every committed take even
  // though its last state write was interrupted. Verify the exact registered
  // media and workspace event receipts, NOT model readiness or current WAV
  // availability. A missing event/owner is uncertainty, never reason to
  // replay generation or mutate the original recording.
  function jobReceiptMatches(j,r,index,expectedItem,expectedEvent){
    try{
      if(!j||!Number.isInteger(j.copies)||j.copies<1||j.copies>8||!["preview","result"].includes(j.dest)||!recordingId(r?.id)||!Number.isSafeInteger(r.cursor)||r.cursor<1)return false;
      const take=read("takes",r.id);if(take?.id!==r.id||j.body?.modelKey&&take.modelKey!==j.body.modelKey||expectedItem&&stringify(take)!==stringify(expectedItem))return false;
      const event=sql("SELECT workspace,value FROM events WHERE seq=?").get(r.cursor);if(event?.workspace!==j.workspace||expectedEvent&&event.value!==stringify(expectedEvent))return false;
      const value=JSON.parse(event.value),track=j.tracks?.[Math.floor(index/j.copies)];
      return !!value&&value.take===r.id&&value.dest===j.dest&&(value.track??null)===(track??null)&&Array.isArray(value.ids)&&(track?value.ids.length===0:value.ids.at(-1)===r.id);
    }catch{return false;}
  }
  function jobHasCompleteReceipts(j){
    if(!j||!Number.isInteger(j.total)||j.total<1||j.total>640||!Array.isArray(j.results)||j.results.length!==j.total)return false;
    const ids=new Set(),cursors=new Set();
    for(let index=0;index<j.results.length;index++){
      const r=j.results[index];if(!jobReceiptMatches(j,r,index)||ids.has(r.id)||cursors.has(r.cursor))return false;
      ids.add(r.id);cursors.add(r.cursor);
    }
    return true;
  }
  const unfinished = () =>
    sql(
      "SELECT value FROM jobs WHERE state IN ('waiting','running') ORDER BY rowid",
    )
      .all()
      .map((r) => JSON.parse(r.value));
  function backupInfo() {
    const directory = path.resolve(backups);
    const folders = fs.existsSync(directory)
      ? fs.readdirSync(directory).filter(n=>/^Guppy-\d+$/.test(n)).sort().reverse():[];
    // Old releases could leave a complete marker for a DB whose live media
    // list changed during copying. Never advertise such a missing-file backup.
    // Report the newest skipped SQLite-sidecar archive without mutating it.
    let unavailable;
    for(const folder of folders) {
      const location=path.join(directory,folder),marker=path.join(location,"complete.txt"),dbFile=path.join(location,"guppy.db");
      let snapshot;
      try {
        const canonical=fs.realpathSync(location);if(!pathEqual(canonical,path.join(fs.realpathSync(directory),folder)))continue;
        const receipt=backupReceipt(path.join(canonical,"complete.txt"));
        if(Number.isNaN(Date.parse(fs.readFileSync(marker,"utf8"))))continue;
        const dbReceipt=backupReceipt(path.join(canonical,"guppy.db")),sidecars=backupSidecarReceipts(dbFile);
        const snapshotUrl=pathToFileURL(dbFile);snapshotUrl.searchParams.set("immutable","1");
        snapshot=new DatabaseSync(snapshotUrl.href,{readOnly:true});cleanJournal(snapshot);
        for(const row of backupRows(snapshot)){
          const file=mediaFile(canonical,row),sourceReceipt=backupReceipt(file),item=checkBackupRecording(row,sourceReceipt);
          if(item){if(descriptorBackup(item,row.kind))checkLongBackupWav(canonical,row,item);else readRecording(canonical,item,row.kind);assertBackupReceipt(file,sourceReceipt);}
        }
        snapshot.close();snapshot=null;
        assertBackupReceipt(path.join(canonical,"guppy.db"),dbReceipt);assertBackupReceipt(path.join(canonical,"complete.txt"),receipt);
        assertBackupSidecarReceipts(dbFile,sidecars);
        return {directory,location,time:Number(receipt.mtimeNs/1000000n),...(unavailable?{unavailable}:{})};
      }catch(e){if(e.code==="backup-sidecars"&&!unavailable)unavailable={location,reason:"sqlite-sidecars"};}finally{try{snapshot?.close();}catch{}}
    }
    return {directory,...(unavailable?{unavailable}:{})};
  }
  async function fullBackup() {
    const studio=fs.realpathSync(root),backupRoot=path.join(studio,"backups");
    // Briefly lock metadata while capturing revisions; do not hold a SQLite
    // transaction across slow copies. A later unmatched snapshot row forces a
    // safe retry rather than silently making a different/incomplete backup.
    const captured=transaction(()=>{
      if(deletionOperations().length)throw Error("Deletion recovery pending; backup unavailable");
      return new Map(backupRows(db).map(row=>{const source=mediaFile(studio,row),receipt=backupReceipt(source);checkBackupRecording(row,receipt);return [mediaKey(row),{row,source,receipt}];}));
    });
    fs.mkdirSync(backupRoot,{recursive:true});backupDirectory(backupRoot);
    const stage=fs.mkdtempSync(path.join(backupRoot,".guppy-snapshot-")),identity=privateStageIdentity(stage),stagedDb=path.join(stage,"snapshot.db");
    let target,dbFile,rows,snapshotReceipt,stagedReceipt;
    try {
      assertPrivateStage(stage,identity);
      if(fs.lstatSync(stagedDb,{throwIfNoEntry:false}))throw backupFault(stagedDb);
      // Do not reserve/close a final DB path and give it to SQLite: an
      // unrelated replacement could be overwritten by backup(path).
      await backup(db,stagedDb);
      assertPrivateStage(stage,identity);stagedReceipt=backupReceipt(stagedDb);
      // The completed private backup is a standalone file. Use immutable
      // read-only SQLite access so a WAL-mode header does not generate
      // persistent shm/wal sidecars simply to verify the snapshot.
      assertNoSnapshotSidecars(stagedDb);
      const snapshotUrl=pathToFileURL(stagedDb);snapshotUrl.searchParams.set("immutable","1");
      const snapshotDb=new DatabaseSync(snapshotUrl.href,{readOnly:true});
      try{cleanJournal(snapshotDb);if(snapshotDb.prepare("PRAGMA quick_check").get()?.quick_check!=="ok")throw Error("Backup database integrity check failed");rows=backupRows(snapshotDb);}finally{snapshotDb.close();}
      assertPrivateStage(stage,identity);assertBackupReceipt(stagedDb,stagedReceipt);
      assertNoSnapshotSidecars(stagedDb);
      // Both source and destination bytes are read back and SHA-checked on
      // their owned FDs. A recreated final DB path makes wx+ fail untouched.
      target=path.join(backupRoot,"Guppy-"+Date.now());fs.mkdirSync(target);backupDirectory(target);
      dbFile=path.join(target,"guppy.db");
      snapshotReceipt=(await copyBackupMedia(stagedDb,stagedReceipt,dbFile)).receipt;
    }finally{cleanupPrivateStage(stage,identity,stagedDb,stagedReceipt);}
    const copied=[];
    for(const kind of mediaKinds) {
      const dir=path.join(target,kind);fs.mkdirSync(dir);backupDirectory(dir);
      for(const row of rows.filter(r=>r.kind===kind)) {
        const expected=captured.get(mediaKey(row));
        if(!expected||expected.row.created!==row.created||expected.row.value!==row.value)throw Error("Backup media changed; retry backup");
        const dest=mediaFile(target,row),verified=await copyBackupMedia(expected.source,expected.receipt,dest);
        const metadata=checkBackupRecording(row,verified.receipt,verified.sha);
        if(descriptorBackup(metadata,row.kind)){checkLongBackupWav(target,row,metadata);assertBackupReceipt(dest,verified.receipt);}
        copied.push({dest,receipt:verified.receipt});
      }
    }
    // Only the exact snapshot DB and every successfully copied snapshot WAV
    // may receive a completion marker. Preserve incomplete folders on failure.
    assertBackupReceipt(dbFile,snapshotReceipt);
    for(const item of copied)assertBackupReceipt(item.dest,item.receipt);
    fs.writeFileSync(path.join(target,"complete.txt"),new Date().toISOString(),{flag:"wx"});
    return target;
  }
  return {
    id,
    config,
    readConversionTargetReceipts,readConversionOutputReceipts,readSeparationOutputReceipts,readRestorationOutputReceipts,readGenerationRecovery,hasMedia,
    list,
    dialogueVoiceNames,
    dialogueVoiceSnapshot,
    read,
    save,
    removeVoice,hasVoice,
    used,
    bootstrap,
    change,
    transaction,
    record,
    getProject,
    saveJob,readJob,jobHasCompleteReceipts,jobReceiptMatches,
    unfinished,
    backupInfo,
    // Same durable work/recovery preflight as the portable backup, without
    // creating any artifact or touching the database.
    updateBackupReady:()=>{try{cleanJournal(db);assertPortableBackup(db);return true;}catch{return false;}},
    fullBackup,
    mediaLibrary:createMediaLibrary(db,root),
    jobsOverview:createJobsOverview(db),
    beginDeletion,commitDeletion,finishDeletion,deletionOperation,deletionOperations,
  };
}
