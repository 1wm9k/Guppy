import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import {isolationStudio,isolatedAudio} from "../isolation.mjs";
import {toolStudio} from "../tools.mjs";
import {asrStudio} from "../asr.mjs";
import {profileFor} from "../model-profiles.mjs";
import catalog from "../catalog.json" with {type:"json"};
const key="1234567890abcdef1234",original=pcmWave(Buffer.alloc(32000),16000),derived=pcmWave(Buffer.alloc(96000,1),48000),audio=original.toString("base64"),raw={audio:derived.toString("base64"),sample_rate:48000,channels:1,timing:{wall_ms:2}};
test("isolator pinned profile and actual geometry, never TTS or native path output",()=>{
  const row=catalog.find(c=>c.family==="voice_isolator"),p=profileFor(row);assert.equal(row.size,232808896);assert.equal(row.ggufName,"tmpn7uay2or");assert.equal(row.sha,"0849ffb2b9e2fb4efc835455a57967bb92ce87defd2274f19e0f2cc3aa52a7e9");assert.equal(p.task,"s2s");assert.equal(p.mode,"offline");assert.equal(p.backend,"cpu");assert.equal(p.languageAgnostic,true);assert.throws(()=>profileFor({family:row.family,variant:"Offline"}));
  const validated=isolatedAudio(raw,1);assert.deepEqual(validated.bytes,derived);assert.equal(validated.duration,1);assert.equal(validated.rate,48000);assert.equal(validated.channels,1);assert.equal(validated.sample_rate,48000);
  assert.equal(isolatedAudio({audio:pcmWave(Buffer.alloc(96000),48000).toString("base64")},1).duration,1,"silence is valid WAV output");
  for(const bad of [{},{audio:"/tmp/output.wav"},{...raw,channels:2},{...raw,sample_rate:24000},{...raw,audio:original.toString("base64")},{...raw,audio:pcmWave(Buffer.alloc(192000),48000,2).toString("base64")},{...raw,audio:pcmWave(Buffer.alloc(192000),48000).toString("base64")},{...raw,text:"invented"},{...raw,named_audio_outputs:[]}])assert.throws(()=>isolatedAudio(bad,1));
});
test("isolation independent drafts, exact bytes and typed output, shared lock, cancellation, rollback, restore and backup",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-isolate-unit-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),lock={busy:false,queued:()=>false};let ready=false,finish,calls=0;
  const models={active:()=>key,canIsolateVoice:()=>ready,canDetectSpeech:()=>true,canTranscribe:()=>true,engineId:()=>"isolate-fixture"};
  const isolation=isolationStudio({root,store,models,base:"http://127.0.0.1:12345",lock,fetchImpl:async(url,request)=>{calls++;assert.equal(url,"http://127.0.0.1:12345/v1/tasks/run");assert.deepEqual(JSON.parse(request.body),{model:"isolate-fixture",request:{audio_base64:audio,options:{}}});return await new Promise(resolve=>finish=resolve);}}),vad=toolStudio({root,store,models,base:"",lock}),asr=asrStudio({root,store,models,base:"",lock});
  const a=asr.upload({name:"asr.wav",audio}),v=vad.upload({name:"vad.wav",audio});assert.equal(isolation.upload({name:"long.wav",audio:pcmWave(Buffer.alloc(8000*121*2),8000).toString("base64")}).source.duration,121);
  const item=isolation.upload({name:"noisy.wav",audio}).source,start={modelKey:key,sourceId:item.id};assert.deepEqual(isolation.sourceBytes(item.id),original);assert.equal(asr.status().source.id,a.source.id);assert.equal(vad.status().source.id,v.source.id);assert.throws(()=>isolation.sourceBytes(v.source.id),/Unknown/);assert.throws(()=>isolation.outputBytes("../bad"),/Unknown/);
  assert.throws(()=>isolation.start(start),/Select and load/);ready=true;assert.throws(()=>isolation.start({...start,threshold:0}),/Unsupported/);assert.throws(()=>isolation.start({...start,sourceId:v.source.id}),/Choose a recording/);
  lock.busy=true;assert.throws(()=>isolation.start(start),/Busy/);lock.busy=false;assert.equal(calls,0);
  const wait=async()=>{for(let i=0;i<200;i++){if(!lock.busy)return;await delay(5);}assert.fail("Still busy");};
  const run=async(response=raw)=>{finish=null;const running=isolation.start(start);while(!finish)await delay(5);finish(Response.json(response));await wait();return {running,state:isolation.status()};};
  const firstRun=await run(),first=firstRun.state.result;assert.equal(firstRun.state.draft.job.state,"ready");assert.equal(first.task,"s2s");assert.equal(first.sourceId,item.id);assert.equal(first.output.id,first.id);assert.deepEqual(isolation.outputBytes(first.id),derived);assert.deepEqual(isolation.sourceBytes(item.id),original);assert.equal(store.list("takes").length,0);assert.equal(store.list("transcripts").length,0);
  finish=null;const secondJob=isolation.start(start);assert.equal(lock.busy,true);assert.throws(()=>vad.start({modelKey:key,sourceId:v.source.id}),/Busy/);assert.throws(()=>asr.start({modelKey:key,sourceId:a.source.id,language:"en"}),/Busy/);while(!finish)await delay(5);assert.equal(isolation.cancel({id:secondJob.draft.job.id}).draft.job.state,"cancelling");finish(Response.json(raw));await wait();assert.equal(isolation.status().draft.job.state,"cancelled");assert.equal(isolation.status().result.id,first.id);
  const wrong=await run({...raw,channels:2});assert.equal(wrong.state.draft.job.state,"error");assert.equal(wrong.state.result.id,first.id);assert.equal(store.list("tool-outputs").length,1);
  const db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());db.exec("CREATE TRIGGER ignore_isolation BEFORE INSERT ON media WHEN NEW.kind='tool-results' AND json_extract(NEW.value,'$.operation')='voice-isolation' BEGIN SELECT RAISE(IGNORE); END");
  const failed=await run();assert.equal(failed.state.draft.job.state,"error");assert.equal(failed.state.result.id,first.id);assert.equal(store.list("tool-results").length,1);assert.equal(store.list("tool-outputs").length,1);db.exec("DROP TRIGGER ignore_isolation");
  const orphans=fs.readdirSync(path.join(root,"tool-outputs")).filter(n=>n!==first.id+".wav");assert.equal(orphans.length,0);
  const file=path.join(root,"tool-inputs",item.id+".wav"),save=store.save;store.save=(kind,row)=>{save(kind,row);if(kind==="tool-results")fs.appendFileSync(file,Buffer.from([1]));};
  try{const drift=await run();assert.equal(drift.state.draft.job.state,"error");assert.equal(drift.state.result.id,first.id);assert.equal(store.list("tool-outputs").length,1);}finally{store.save=save;fs.writeFileSync(file,original);}
  store.save=(kind,row)=>{save(kind,row);if(kind==="tool-results")ready=false;};try{const drift=await run();assert.equal(drift.state.draft.job.state,"error");assert.equal(drift.state.result.id,first.id);assert.equal(store.list("tool-outputs").length,1);}finally{store.save=save;ready=true;}
  const media=path.join(root,"tool-outputs",first.id+".wav"),backup=await store.fullBackup();assert.deepEqual(fs.readFileSync(path.join(backup,"tool-inputs",item.id+".wav")),original);assert.deepEqual(fs.readFileSync(path.join(backup,"tool-outputs",first.id+".wav")),derived);assert.ok(fs.existsSync(path.join(backup,"complete.txt")));assert.equal(store.backupInfo().location,backup);
  fs.writeFileSync(media,Buffer.concat([derived.subarray(0,-1),Buffer.from([2])]));assert.throws(()=>isolation.outputBytes(first.id),/Recording changed/);await delay(5);await assert.rejects(store.fullBackup(),/Backup audio-tool recording changed/);fs.writeFileSync(media,derived);
  const broken=path.join(backup,"tool-outputs",first.id+".wav");fs.renameSync(broken,broken+".kept");assert.equal(store.backupInfo().location,undefined);fs.renameSync(broken+".kept",broken);assert.equal(store.backupInfo().location,backup);
  db.prepare("DELETE FROM media WHERE kind='tool-outputs' AND id=?").run(first.id);await delay(5);await assert.rejects(store.fullBackup(),/Invalid backup voice isolation result/);store.save("tool-outputs",first.output);
  // Newer VAD rows cannot hide the isolation history, and vice versa.
  for(let i=0;i<42;i++)store.save("tool-results",{...first,id:store.id+String(i),operation:"speech-detection",time:first.time+i+1,sourceId:v.source.id,sourceName:v.source.name,segments:[]});
  assert.equal(isolation.status().recent.length,1);assert.equal(vad.status().recent.length,40);
  fs.renameSync(file,file+".kept");assert.throws(()=>isolation.start(start),{message:"Recording changed; choose the original file again"});assert.deepEqual(isolation.outputBytes(first.id),derived);fs.renameSync(file+".kept",file);
  store.config("toolDraft:isolation",{...isolation.status().draft,job:{state:"running"}});const restarted=isolationStudio({root,store,models,base:"",lock});assert.equal(restarted.status().draft.job.state,"error");assert.equal(restarted.status().result.id,first.id);
});
