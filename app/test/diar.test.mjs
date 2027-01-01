import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import {toolStudio,diarDetails} from "../tools.mjs";
import {asrStudio} from "../asr.mjs";
import {isolationStudio} from "../isolation.mjs";
import {profileFor} from "../model-profiles.mjs";
import catalog from "../catalog.json" with {type:"json"};
const wav=pcmWave(Buffer.alloc(32000),16000),audio=wav.toString("base64"),key="1234567890abcdef1234";
const turns=[{speaker_id:"speaker_0",start_sample:100,end_sample:6000,confidence:0.91},{speaker_id:"speaker_1",start_sample:5000,end_sample:10000,confidence:0.82},{speaker_id:"speaker_0",start_sample:12000,end_sample:15000,confidence:0.93}];
const raw={speaker_turns:turns,sample_rate:16000,timing:{wall_ms:2}};
test("Diarization pinned Q8 profile and native anonymous overlapping speaker turns, no identity/artifacts/stems",()=>{
  const row=catalog.find(c=>c.family==="nemotron_3_diar"),profile=profileFor(row);assert.equal(row.size,106675136);assert.equal(row.sha,"9a737455bd10123bcf1e036d9a0b07b6e8c42e7d0dd1a5ee4141dc386db46d0b");assert.equal(row.ggufName,"audiocpp-staging");assert.equal(profile.task,"diar");assert.equal(profile.mode,"offline");assert.equal(profile.backend,"cpu");assert.equal(profile.languageAgnostic,true);assert.throws(()=>profileFor({family:row.family,variant:"BF16"}));
  assert.deepEqual(diarDetails(raw,16000),raw);assert.deepEqual(diarDetails({speaker_turns:turns,timing:{wall_ms:1}},16000),{speaker_turns:turns,timing:{wall_ms:1}});assert.deepEqual(diarDetails({timing:{wall_ms:2}},16000),{timing:{wall_ms:2}});
  for(const bad of [{},{speaker_turns:[{speaker_id:"John",start_sample:1,end_sample:2}]},{speaker_turns:[{speaker_id:"speaker_8",start_sample:1,end_sample:2}]},{speaker_turns:[{speaker_id:"speaker_0",start_sample:2,end_sample:1}]},{speaker_turns:[{speaker_id:"speaker_0",start_sample:0,end_sample:16001}]},{speaker_turns:[{speaker_id:"speaker_0",start_sample:1,end_sample:2,confidence:2}]},{...raw,sample_rate:24000},{...raw,text:"invented"},{...raw,artifacts:[]},{...raw,named_audio_outputs:[]}])assert.throws(()=>diarDetails(bad,16000));
});
test("Diarization separate typed draft, source and overlapping result; lock, rollback, backup and recent history",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-diar-unit-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),lock={busy:false,queued:()=>false};let ready=false,finish,calls=0;
  const models={active:()=>key,canDiarize:()=>ready,canDetectSpeech:()=>true,canTranscribe:()=>true,canIsolateVoice:()=>true,engineId:()=>"diar-fixture"};
  const diar=toolStudio({root,store,models,base:"http://127.0.0.1:12345",lock,kind:"diar",fetchImpl:async(url,request)=>{calls++;assert.equal(url,"http://127.0.0.1:12345/v1/tasks/run");assert.deepEqual(JSON.parse(request.body),{model:"diar-fixture",request:{audio_base64:audio,options:{}}});return await new Promise(resolve=>finish=resolve);}}),vad=toolStudio({root,store,models,base:"",lock}),asr=asrStudio({root,store,models,base:"",lock}),iso=isolationStudio({root,store,models,base:"",lock});
  const a=asr.upload({name:"asr.wav",audio}),v=vad.upload({name:"vad.wav",audio}),i=iso.upload({name:"isolate.wav",audio});assert.equal(diar.upload({name:"long-121s.wav",audio:pcmWave(Buffer.alloc(8000*121*2),8000).toString("base64")}).source.duration,121);
  const d=diar.upload({name:"meeting.wav",audio}).source,start={modelKey:key,sourceId:d.id};assert.deepEqual(diar.sourceBytes(d.id),wav);assert.throws(()=>diar.sourceBytes(v.source.id),/Unknown/);assert.notEqual(d.id,a.source.id);assert.notEqual(d.id,i.source.id);
  assert.throws(()=>diar.start(start),/Select and load/);ready=true;assert.throws(()=>diar.start({...start,speaker_threshold:0}),/Unsupported/);assert.throws(()=>diar.start({...start,sourceId:v.source.id}),/Choose a recording/);assert.equal(calls,0);
  const wait=async()=>{for(let i=0;i<200;i++){if(!lock.busy)return;await delay(5);}assert.fail("Still busy");};
  const run=async(response=raw)=>{finish=null;diar.start(start);while(!finish)await delay(5);finish(Response.json(response));await wait();return diar.status();};
  let first=(await run()).result;assert.equal(first.task,"diar");assert.equal(first.operation,"speaker-diarization");assert.equal(first.sample_rate,16000);assert.equal(first.timestamp_rate_source,"native");assert.deepEqual(first.speaker_turns,turns);assert.equal(diar.status().recent[0].speakers,2);assert.equal(store.list("takes").length,0);assert.equal(store.list("transcripts").length,0);assert.equal(store.list("tool-outputs").length,0);
  finish=null;const cancelled=diar.start(start);assert.equal(lock.busy,true);assert.throws(()=>asr.start({modelKey:key,sourceId:a.source.id,language:"en"}),/Busy/);assert.throws(()=>vad.start({modelKey:key,sourceId:v.source.id}),/Busy/);assert.throws(()=>iso.start({modelKey:key,sourceId:i.source.id}),/Busy/);while(!finish)await delay(5);diar.cancel({id:cancelled.draft.job.id});finish(Response.json(raw));await wait();assert.equal(diar.status().draft.job.state,"cancelled");assert.equal(diar.status().result.id,first.id);
  const invalid=await run({...raw,artifacts:[{id:"biometric"}]});assert.equal(invalid.draft.job.state,"error");assert.equal(invalid.result.id,first.id);
  const db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());db.exec("CREATE TRIGGER ignore_diar BEFORE INSERT ON media WHEN NEW.kind='tool-results' AND json_extract(NEW.value,'$.operation')='speaker-diarization' BEGIN SELECT RAISE(IGNORE); END");
  const failed=await run();assert.equal(failed.draft.job.state,"error");assert.equal(failed.result.id,first.id);assert.equal(store.list("tool-results").length,1);db.exec("DROP TRIGGER ignore_diar");
  const file=path.join(root,"tool-inputs",d.id+".wav"),save=store.save;store.save=(kind,row)=>{save(kind,row);if(kind==="tool-results")fs.appendFileSync(file,Buffer.from([1]));};try{const drift=await run();assert.equal(drift.draft.job.state,"error");assert.equal(drift.result.id,first.id);assert.equal(store.list("tool-results").length,1);}finally{store.save=save;fs.writeFileSync(file,wav);}
  store.save=(kind,row)=>{save(kind,row);if(kind==="tool-results")ready=false;};try{const drift=await run();assert.equal(drift.draft.job.state,"error");assert.equal(drift.result.id,first.id);assert.equal(store.list("tool-results").length,1);}finally{store.save=save;ready=true;}
  const empty=await run({timing:{wall_ms:1}});assert.equal(empty.draft.job.state,"ready");assert.equal(empty.result.speaker_turns,undefined);assert.equal(empty.result.sample_rate,undefined);assert.equal(empty.result.analysis_sample_rate,16000);assert.equal(empty.result.timestamp_rate_source,"normalized-input");diar.select({id:first.id});assert.throws(()=>vad.select({id:first.id}),/Unknown/);assert.throws(()=>iso.select({id:first.id}),/Unknown/);
  const backup=await store.fullBackup();assert.deepEqual(fs.readFileSync(path.join(backup,"tool-inputs",d.id+".wav")),wav);assert.ok(fs.existsSync(path.join(backup,"complete.txt")));assert.equal(store.backupInfo().location,backup);
  fs.writeFileSync(file,Buffer.concat([wav.subarray(0,-1),Buffer.from([1])]));await delay(5);await assert.rejects(store.fullBackup(),/Backup audio-tool recording changed/);fs.writeFileSync(file,wav);
  db.prepare("DELETE FROM media WHERE kind='tool-inputs' AND id=?").run(d.id);await delay(5);await assert.rejects(store.fullBackup(),/Invalid backup speaker diarization result/);store.save("tool-inputs",d);
  for(let n=0;n<42;n++)store.save("tool-results",{...first,id:store.id+String(n),operation:"speech-detection",time:first.time+n+1,sourceId:v.source.id,segments:[]});assert.equal(vad.status().recent.length,40);assert.equal(diar.status().recent.length,2);
  fs.renameSync(file,file+".kept");assert.throws(()=>diar.start(start),{message:"Recording changed; choose the original file again"});assert.equal(diar.status().result.id,first.id);fs.renameSync(file+".kept",file);
  store.config("toolDraft:diar",{...diar.status().draft,job:{state:"running"}});const restart=toolStudio({root,store,models,base:"",lock,kind:"diar"});assert.equal(restart.status().draft.job.state,"error");assert.equal(restart.status().result.id,first.id);
});
