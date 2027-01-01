import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {spawnSync} from "node:child_process";
import {DatabaseSync} from "node:sqlite";
import {pcmWave,turnAudio} from "../performance.mjs";
import {toolStudio,vadDetails,normalizeVadWav} from "../tools.mjs";
import {asrStudio} from "../asr.mjs";
import {profileFor} from "../model-profiles.mjs";
import catalog from "../catalog.json" with {type:"json"};
const wav=pcmWave(Buffer.alloc(32000),16000),audio=wav.toString("base64"),key="1234567890abcdef1234";
test("PulseVAD is an exact pinned offline CPU task, not synthesis or ASR",()=>{
  const model=catalog.find(c=>c.family==="pulsevad"),profile=profileFor(model);assert.equal(model.size,394240);assert.equal(model.sha,"574482cd225645646b9474d21a5a05eb6351efc8193d7eedb7ab241696146bec");assert.equal(profile.task,"vad");assert.equal(profile.mode,"offline");assert.equal(profile.backend,"cpu");assert.equal(profile.languageAgnostic,true);assert.equal(profile.reference,undefined);assert.throws(()=>profileFor({family:"pulsevad",variant:"2.1K"}));
});
test("validate exact VAD offsets including native omission of sample_rate and silence",()=>{
  const spans=[{start_sample:160,end_sample:4000,confidence:0},{start_sample:5000,end_sample:10000,confidence:.7}],timing={wall_ms:2};
  assert.deepEqual(vadDetails({segments:spans,timing},16000),{segments:spans,timing});assert.deepEqual(vadDetails({segments:spans,sample_rate:16000,timing},16000),{segments:spans,sample_rate:16000,timing});assert.deepEqual(vadDetails({timing},16000),{timing});
  for(const raw of [{},{timing:"wrong"},{segments:[{start_sample:-1,end_sample:100}]},{segments:[{start_sample:1,end_sample:16001}]},{segments:[{start_sample:10,end_sample:10}]},{segments:[{start_sample:0,end_sample:200},{start_sample:100,end_sample:300}]},{segments:[{start_sample:0,end_sample:1,confidence:2}]},{segments:[],sample_rate:24000},{text:"pretend"},{segments:[{start_sample:1,end_sample:2,text:"words"}]}])assert.throws(()=>vadDetails(raw,16000));
});
test("PCM16 normalized without overwriting original; explicit FFmpeg dependency for stereo 24k",async t=>{
  const original=Buffer.from(wav),same=await normalizeVadWav(wav,"not-required");assert.deepEqual(same.wav,original);assert.equal(same.frames,16000);assert.deepEqual(wav,original);
  const stereo=pcmWave(Buffer.alloc(48000*2),24000,2),copy=Buffer.from(stereo);
  const ffmpeg=process.env.GUPPY_TEST_FFMPEG||"ffmpeg";
  if(spawnSync(ffmpeg,["-version"],{stdio:"ignore"}).status===0){const converted=await normalizeVadWav(stereo,ffmpeg);assert.equal(converted.frames,16000);const normalized=turnAudio(converted.wav);assert.equal(normalized.rate,16000);assert.equal(normalized.channels,1);assert.deepEqual(stereo,copy);}
  else t.diagnostic("Actual FFmpeg normalization skipped: no executable; missing dependency rejection still tested");
  await assert.rejects(normalizeVadWav(stereo,path.join(os.tmpdir(),"no-such-guppy-ffmpeg")),/FFmpeg unavailable|Could not convert/);
});
test("separate VAD/ASR drafts, shared lock, actual inline contract, cancellation, backup and typed results",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-vad-unit-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),lock={busy:false,queued:()=>false};let ready=false,finish,calls=0;
  const models={active:()=>key,canDetectSpeech:()=>ready,canTranscribe:()=>true,engineId:()=>"test-vad"};
  const asr=asrStudio({root,store,models,base:"http://127.0.0.1:12345",lock}),tools=toolStudio({root,store,models,base:"http://127.0.0.1:12345",lock,fetchImpl:async(url,request)=>{
    calls++;assert.equal(url,"http://127.0.0.1:12345/v1/tasks/run");assert.equal(request.method,"POST");assert.deepEqual(JSON.parse(request.body),{model:"test-vad",request:{audio_base64:audio,options:{}}});return await new Promise(resolve=>finish=resolve);
  }});
  const asrDraft=asr.upload({name:"transcribe.wav",audio}),source=tools.upload({name:"speech.wav",audio}).source,start={modelKey:key,sourceId:source.id};assert.notEqual(asrDraft.source.id,source.id);assert.deepEqual(tools.sourceBytes(source.id),wav);assert.equal(asr.status().source.id,asrDraft.source.id);
  assert.throws(()=>tools.start(start),/Select and load/);ready=true;assert.throws(()=>tools.start({...start,threshold:0}),/Unsupported/);assert.throws(()=>tools.start({...start,sourceId:"x"}),/Choose a recording/);
  lock.busy=true;assert.throws(()=>tools.start(start),/Busy/);lock.busy=false;assert.equal(calls,0);
  const wait=async()=>{for(let i=0;i<200;i++){if(!lock.busy)return;await delay(5);}assert.fail("Still busy");};
  const run=tools.start(start);assert.equal(run.draft.job.state,"running");assert.equal(lock.busy,true);assert.throws(()=>asr.start({modelKey:key,sourceId:asrDraft.source.id,language:"en"}),/Busy/);while(!finish)await delay(5);
  finish(Response.json({segments:[{start_sample:160,end_sample:6000,confidence:0}],timing:{wall_ms:2}}));await wait();const first=tools.status().result;assert.equal(first.task,"vad");assert.equal(first.analysis_sample_rate,16000);assert.equal(first.timestamp_rate_source,"normalized-input");assert.equal(first.sample_rate,undefined);assert.deepEqual(first.segments,[{start_sample:160,end_sample:6000,confidence:0}]);assert.equal(store.list("transcripts").length,0);assert.equal(store.list("takes").length,0);
  finish=null;const cancelled=tools.start(start);while(!finish)await delay(5);assert.equal(tools.cancel({id:cancelled.draft.job.id}).draft.job.state,"cancelling");assert.equal(lock.busy,true);finish(Response.json({timing:{wall_ms:1}}));await wait();assert.equal(tools.status().draft.job.state,"cancelled");assert.equal(tools.status().result.id,first.id);
  finish=null;tools.start(start);while(!finish)await delay(5);finish(Response.json({timing:{wall_ms:1}}));await wait();assert.equal(tools.status().draft.job.state,"ready");assert.equal(tools.status().result.segments,undefined);assert.equal(store.list("tool-results").length,2);
  finish=null;tools.start(start);while(!finish)await delay(5);ready=false;finish(Response.json({timing:{wall_ms:1}}));await wait();assert.equal(tools.status().draft.job.state,"error");assert.equal(store.list("tool-results").length,2);ready=true;
  finish=null;tools.start(start);while(!finish)await delay(5);const file=path.join(root,"tool-inputs",source.id+".wav");fs.writeFileSync(file,Buffer.concat([wav.subarray(0,-1),Buffer.from([1])]));finish(Response.json({timing:{wall_ms:1}}));await wait();assert.equal(tools.status().draft.job.state,"error");assert.equal(store.list("tool-results").length,2);assert.throws(()=>tools.sourceBytes(source.id),/Recording changed/);fs.writeFileSync(file,wav);
  fs.renameSync(file,file+".retained");assert.throws(()=>tools.sourceBytes(source.id),{message:"Recording changed; choose the original file again"});assert.throws(()=>tools.start(start),{message:"Recording changed; choose the original file again"});assert.equal(tools.status().result.id!==undefined,true);fs.renameSync(file+".retained",file);
  tools.select({id:first.id});assert.equal(tools.status().result.id,first.id);assert.equal(asr.status().source.id,asrDraft.source.id);assert.deepEqual(asr.sourceBytes(asrDraft.source.id),wav);
  const backup=await store.fullBackup();assert.deepEqual(fs.readFileSync(path.join(backup,"tool-inputs",source.id+".wav")),wav);assert.deepEqual(fs.readFileSync(path.join(backup,"asr-inputs",asrDraft.source.id+".wav")),wav);assert.ok(fs.existsSync(path.join(backup,"complete.txt")));
  store.config("toolDraft:vad",{...tools.status().draft,job:{state:"running"}});const restarted=toolStudio({root,store,models,base:"",lock});assert.equal(restarted.status().draft.job.state,"error");assert.equal(restarted.status().result.id,first.id);
});


test("VAD source and result metadata publish only after exact SQLite readback",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-vad-db-fault-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),lock={busy:false,queued:()=>false},db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());
  let ready=true;const models={active:()=>key,canDetectSpeech:()=>ready,engineId:()=>"fixture"};
  const tools=toolStudio({root,store,models,base:"http://127.0.0.1:12345",lock,fetchImpl:async()=>Response.json({segments:[{start_sample:100,end_sample:6000}],timing:{wall_ms:2}})});
  db.exec("CREATE TRIGGER ignore_tool_config BEFORE INSERT ON config WHEN NEW.key='toolDraft:vad' BEGIN SELECT RAISE(IGNORE); END");
  assert.throws(()=>tools.upload({name:"failed.wav",audio}),/Could not save speech detection state/);assert.equal(tools.status().source,null);assert.equal(store.list("tool-inputs").length,0);
  const kept=fs.readdirSync(path.join(root,"tool-inputs"));assert.equal(kept.length,1);assert.deepEqual(fs.readFileSync(path.join(root,"tool-inputs",kept[0])),wav);assert.throws(()=>tools.sourceBytes(kept[0].slice(0,-4)),/Unknown/);db.exec("DROP TRIGGER ignore_tool_config");
  const input=tools.upload({name:"saved.wav",audio}).source,file=path.join(root,"tool-inputs",input.id+".wav");
  async function run(){tools.start({modelKey:key,sourceId:input.id});for(let i=0;i<200&&lock.busy;i++)await delay(5);assert.equal(lock.busy,false);return tools.status();}
  const first=(await run()).result;assert.equal(first.segments.length,1);
  db.exec("CREATE TRIGGER ignore_tool_result BEFORE INSERT ON media WHEN NEW.kind='tool-results' BEGIN SELECT RAISE(IGNORE); END");
  let failed=await run();assert.equal(failed.draft.job.state,"error");assert.equal(failed.result.id,first.id);assert.equal(store.list("tool-results").length,1);db.exec("DROP TRIGGER ignore_tool_result");
  // Simulate source drift while the database transaction is writing the
  // result, not only before/after the native endpoint returns.
  const originalSave=store.save;store.save=(kind,item)=>{originalSave(kind,item);if(kind==="tool-results")fs.appendFileSync(file,Buffer.from([1]));};
  try{failed=await run();assert.equal(failed.draft.job.state,"error");assert.equal(failed.result.id,first.id);assert.equal(store.list("tool-results").length,1);}finally{store.save=originalSave;fs.writeFileSync(file,wav);}
  store.save=(kind,item)=>{originalSave(kind,item);if(kind==="tool-results")ready=false;};
  try{failed=await run();assert.equal(failed.draft.job.state,"error");assert.equal(failed.result.id,first.id);assert.equal(store.list("tool-results").length,1);}finally{store.save=originalSave;ready=true;}
  assert.equal((await run()).draft.job.state,"ready");assert.equal(store.list("tool-results").length,2);
});
