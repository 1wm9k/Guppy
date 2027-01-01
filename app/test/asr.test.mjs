import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {asrStudio,uploadedWav,transcriptDetails} from "../asr.mjs";
import {database} from "../database.mjs";
import {DatabaseSync} from "node:sqlite";
import {pcmWave} from "../performance.mjs";
import {profileFor} from "../model-profiles.mjs";
import catalog from "../catalog.json" with {type:"json"};
const wav = pcmWave(Buffer.alloc(32000),16000),audio = wav.toString("base64");
const modelKey="1234567890abcdef1234";
test("ASR keeps exact artifact identity, concrete language pack, no TTS adapter",()=>{
  const entry=catalog.find(c=>c.family==="tinyasr"); assert.equal(entry.size,42735040); assert.equal(entry.sha,"fa6d7c140a25c94cab5e18c03753485dd247c9e77c0331978b0a4a6e646ae3ae");
  const profile=profileFor(entry);assert.equal(profile.task,"asr");assert.deepEqual(profile.languages,["ru","en","uk"]);assert.equal(profile.mode,"offline");assert.equal(profile.backend,"cpu");assert.equal(profile.reference,undefined);assert.throws(()=>profileFor({family:"tinyasr",variant:"other"}));
});
test("original PCM WAV and only actual native offsets are retained",()=>{
  assert.deepEqual(uploadedWav(audio),{bytes:wav,rate:16000,channels:1,duration:1});
  for(const payload of ["","abc",audio+"====",Buffer.from("not wav").toString("base64"),Buffer.from(wav.subarray(0,40)).toString("base64")]) assert.throws(()=>uploadedWav(payload));
  assert.deepEqual(transcriptDetails({text:""}),{text:""});
  assert.deepEqual(transcriptDetails({text:"word",sample_rate:16000,words:[],segments:[]}),{text:"word",sample_rate:16000,words:[],segments:[]});
  const raw={text:"hello",language:"en",sample_rate:16000,words:[{word:"hello",start_sample:12,end_sample:6000,confidence:0.98,start:0,end:1}],segments:[{start_sample:12,end_sample:6500,text:"hello"}],timing:{wall_ms:2,rtf:0.001}};
  assert.deepEqual(transcriptDetails(raw),{...raw,words:[{word:"hello",start_sample:12,end_sample:6000,confidence:0.98}]});
  for(const bad of [{text:"x",words:[raw.words[0]]},{text:"x",sample_rate:0}, {text:"x",sample_rate:16000,words:[{word:"x",start_sample:20,end_sample:1}]},{text:"x",sample_rate:16000,words:[{word:"x",start_sample:1.5,end_sample:2}]},{text:null}])assert.throws(()=>transcriptDetails(bad));
});
test("explicit ASR task: request contract, source integrity, drafts, typed results, cancellation and no speech",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-asr-unit-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),lock={busy:false,queued:()=>false};let ready=false,finish,calls=0;
  const service=asrStudio({root,store,models:{active:()=>modelKey,canTranscribe:()=>ready,engineId:()=>"test-asr"},base:"http://127.0.0.1:12345",lock,fetchImpl:async(url,request)=>{
    calls++;assert.equal(url,"http://127.0.0.1:12345/v1/audio/transcriptions/details");assert.equal(request.method,"POST");assert.equal(request.body.get("model"),"test-asr");assert.equal(request.body.get("language"),"en");assert.deepEqual(JSON.parse(request.body.get("options")),{return_timestamps:true});assert.deepEqual(Buffer.from(await request.body.get("file").arrayBuffer()),wav);return await new Promise(resolve=>finish=resolve);
  }});
  const state=service.upload({name:"clip.wav",audio}),id=state.source.id,start={modelKey,sourceId:id,language:"en"};
  assert.deepEqual(fs.readFileSync(service.sourcePath(id)),wav);assert.equal(store.list("takes").length,0);assert.throws(()=>service.upload({name:"invalid.wav",audio:"bad"}));assert.equal(service.status().source.id,id);
  assert.throws(()=>service.start(start),/Select and load/);assert.equal(calls,0);ready=true;
  assert.throws(()=>service.start({...start,language:"ja"}),/Choose Russian/);assert.throws(()=>service.start({...start,sourceId:"x"}),/Choose a recording/);
  lock.busy=true;assert.throws(()=>service.start(start),/Busy/);lock.busy=false;
  const file=service.sourcePath(id);fs.writeFileSync(file,Buffer.concat([wav.subarray(0,-1),Buffer.from([1])]));assert.throws(()=>service.start(start),/Recording changed/);fs.writeFileSync(file,wav);
  const run=service.start(start);assert.equal(run.draft.job.state,"running");assert.equal(lock.busy,true);assert.throws(()=>service.upload({name:"new.wav",audio}),/in progress/);
  const wait=async()=>{for(let i=0;i<200;i++){if(!lock.busy)return;await delay(5);}assert.fail("ASR is still busy");};
  while(!finish)await delay(5);
  finish(Response.json({text:"Hello!",sample_rate:16000,words:[{word:"Hello!",start_sample:160,end_sample:9000}]}));await wait();
  const first=service.status().result;assert.equal(first.task,"asr");assert.equal(first.sourceId,id);assert.equal(first.words[0].start_sample,160);assert.equal(service.status().draft.job.state,"ready");
  service.edit({id:first.id,text:"Hello, world!"});assert.equal(store.read("transcripts",first.id).text,"Hello!");assert.equal(service.status().result.editedText,"Hello, world!");assert.equal(store.list("takes").length,0);
  finish=null;const cancelled=service.start(start);while(!finish)await delay(5);assert.equal(service.cancel({id:cancelled.draft.job.id}).draft.job.state,"cancelling");assert.equal(lock.busy,true);finish(Response.json({text:"Discard this"}));await wait();assert.equal(service.status().draft.job.state,"cancelled");assert.equal(service.status().result.id,first.id);assert.equal(store.list("transcripts").length,1);
  finish=null;service.start(start);while(!finish)await delay(5);finish(Response.json({text:""}));await wait();assert.equal(service.status().result.text,"");assert.equal(service.status().draft.job.state,"ready");assert.equal(store.list("transcripts").length,2);
  finish=null;service.start(start);while(!finish)await delay(5);ready=false;finish(Response.json({text:"Wrong model"}));await wait();assert.equal(service.status().draft.job.state,"error");assert.equal(store.list("transcripts").length,2);
  ready=true;finish=null;service.start(start);while(!finish)await delay(5);fs.writeFileSync(file,Buffer.concat([wav.subarray(0,-1),Buffer.from([1])]));finish(Response.json({text:"Changed source"}));await wait();assert.equal(service.status().draft.job.state,"error");assert.equal(store.list("transcripts").length,2);fs.writeFileSync(file,wav);
  service.select({id:first.id});assert.equal(service.status().source.id,id);assert.equal(service.status().result.editedText,"Hello, world!");assert.throws(()=>service.sourcePath("../escape"),/Unknown/);
  const backupPath=await store.fullBackup();assert.deepEqual(fs.readFileSync(path.join(backupPath,"asr-inputs",id+".wav")),wav);
  assert.ok(fs.existsSync(path.join(backupPath,"complete.txt")));
  // ASR backup readers must verify against metadata's digest, not only
  // matching source/destination bytes or existence of a completion marker.
  const saved=path.join(backupPath,"asr-inputs",id+".wav");assert.equal(store.backupInfo().location,backupPath);
  fs.writeFileSync(saved,Buffer.concat([wav.subarray(0,-1),Buffer.from([1])]));assert.equal(store.backupInfo().location,undefined);fs.writeFileSync(saved,wav);
  fs.writeFileSync(file,Buffer.concat([wav.subarray(0,-1),Buffer.from([1])]));await delay(5);await assert.rejects(store.fullBackup(),/Backup ASR recording changed/);fs.writeFileSync(file,wav);
  for(const name of fs.readdirSync(path.join(root,"backups")).filter(n=>/^Guppy-\d+$/.test(n)&&path.join(root,"backups",n)!==backupPath))assert.ok(!fs.existsSync(path.join(root,"backups",name,"complete.txt")));
  if(process.platform!=="win32"){
    const sentinel=path.join(root,"outside.wav");fs.writeFileSync(sentinel,wav);fs.unlinkSync(file);fs.symlinkSync(sentinel,file);
    await delay(5);await assert.rejects(store.fullBackup(),/Backup file missing or changed|Backup ASR recording changed/);fs.unlinkSync(file);fs.writeFileSync(file,wav);
  }
  store.config("asrDraft",{...service.status().draft,job:{state:"running"}});
  const restarted=asrStudio({root,store,models:{},base:"",lock});assert.equal(restarted.status().draft.job.state,"error");assert.equal(restarted.status().result.id,first.id);assert.equal(lock.busy,false);
});


test("ASR metadata readback rejects ignored SQLite writes, retains any unregistered original without publishing it",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-asr-db-fault-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),lock={busy:false,queued:()=>false},db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());
  const service=asrStudio({root,store,models:{active:()=>modelKey,canTranscribe:()=>true,engineId:()=>"fixture"},base:"http://127.0.0.1:12345",lock,fetchImpl:async()=>Response.json({text:"Original"})});
  db.exec("CREATE TRIGGER ignore_asr_config BEFORE INSERT ON config WHEN NEW.key='asrDraft' BEGIN SELECT RAISE(IGNORE); END");
  assert.throws(()=>service.upload({name:"failed.wav",audio}),/Could not save transcription state/);assert.equal(service.status().source,null);assert.equal(store.list("asr-inputs").length,0);
  const kept=fs.readdirSync(path.join(root,"asr-inputs"));assert.equal(kept.length,1);assert.deepEqual(fs.readFileSync(path.join(root,"asr-inputs",kept[0])),wav);assert.throws(()=>service.sourceBytes(kept[0].slice(0,-4)),/Unknown/);db.exec("DROP TRIGGER ignore_asr_config");
  const input=service.upload({name:"saved.wav",audio}).source;
  async function run(){service.start({modelKey,sourceId:input.id,language:"en"});for(let i=0;i<200&&lock.busy;i++)await delay(5);assert.equal(lock.busy,false);return service.status();}
  const first=(await run()).result;assert.equal(first.text,"Original");
  db.exec("CREATE TRIGGER ignore_asr_result BEFORE INSERT ON media WHEN NEW.kind='transcripts' BEGIN SELECT RAISE(IGNORE); END");
  const failed=await run();assert.equal(failed.draft.job.state,"error");assert.equal(failed.result.id,first.id);assert.equal(store.list("transcripts").length,1);assert.throws(()=>service.edit({id:first.id,text:"Changed"}),/Could not save transcription state/);assert.equal(service.status().result.text,"Original");assert.equal(service.status().result.editedText,undefined);db.exec("DROP TRIGGER ignore_asr_result");
});

test("manual transcript CAS is exact, scoped and idempotent inside SQLite; legacy edit is unconditional",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-asr-cas-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {subtitleFixture}=await import("./fixtures/subtitles-state.mjs");
  const {asr,store,result,cleaned,ordinary,inputBytes}=await subtitleFixture(root),id=result.id,base=result.editedText;
  const db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());
  const before=store.read("transcripts",id);asr.select({id:cleaned.id});
  for(const value of [null,4,{},["abc"],"a".repeat(200001)])assert.throws(()=>asr.edit({id,text:"x",expectedText:value}),/Invalid transcript/);
  const a=asr.edit({id,text:"\nА  ",expectedText:base});
  assert.deepEqual(a.editReceipt,{id,text:"\nА  "});assert.equal(a.result.id,cleaned.id);
  const refused=(fn,value)=>assert.throws(fn,e=>e.status===409&&e.transcriptConflict.id===id&&e.transcriptConflict.text===value);
  refused(()=>asr.edit({id,text:"B",expectedText:base}),"\nА  ");
  db.exec("CREATE TRIGGER reject_transcript BEFORE INSERT ON media WHEN NEW.kind='transcripts' BEGIN SELECT RAISE(IGNORE); END");
  assert.deepEqual(asr.edit({id,text:"\nА  ",expectedText:base}).editReceipt,a.editReceipt);
  assert.throws(()=>asr.edit({id,text:"C",expectedText:"\nА  "}),/Could not save transcription state/);
  assert.deepEqual(store.read("transcripts",id),{...before,editedText:"\nА  "});
  db.exec("DROP TRIGGER reject_transcript");
  asr.edit({id,text:"C",expectedText:"\nА  "});refused(()=>asr.edit({id,text:"B",expectedText:"\nА  "}),"C");
  assert.deepEqual(asr.edit({id,text:"",expectedText:"C"}).editReceipt,{id,text:""});
  asr.edit({id,text:"legacy"});assert.deepEqual(store.read("transcripts",id),{...before,editedText:"legacy"});
  assert.deepEqual(store.read("transcripts",cleaned.id),cleaned);assert.deepEqual(asr.sourceBytes(ordinary.id),inputBytes);
});
