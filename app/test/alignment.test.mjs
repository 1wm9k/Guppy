import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import {alignmentStudio} from "../alignment.mjs";
import {alignmentWav,alignmentInput,alignmentNativeWav,alignmentText,alignmentDetails,readAlignmentResponse,alignmentOptions} from "../alignment-audio.mjs";
import {alignmentLineage,alignmentReceipt} from "../alignment-lineage.mjs";
import {profileFor,detectVariant} from "../model-profiles.mjs";
import catalog from "../catalog.json" with {type:"json"};
const key="1234567890abcdef1234",text="Тест речи.",lang="ru",A=pcmWave(Buffer.alloc(24001*4,1),24000,2),B=pcmWave(Buffer.alloc(16000*2,2),16000);
const raw={text,language:lang,words:[{word:"Тест",start_sample:100,end_sample:4000,confidence:0},{word:"речи",start_sample:4000,end_sample:9000,confidence:0}],timing:{wall_ms:2}};
function extraChunk(wav){const out=Buffer.concat([wav.subarray(0,12),Buffer.from("JUNK\0\0\0\0","latin1"),wav.subarray(12)]);out.writeUInt32LE(out.length-8,4);return out;}
async function waitFor(fn){for(let i=0;i<200;i++){if(fn())return;await delay(5);}throw Error("Timed out waiting for alignment fixture");}
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-alignment-")),store=database(root),other=database(root),db=new DatabaseSync(path.join(root,"guppy.db")),lock={busy:false,queued:()=>false};let ready=true;
  const pending=[],models={active:()=>key,canAlignText:()=>ready,engineId:()=>"aligner"};
  const studio=alignmentStudio({root,store,models,base:"http://engine",lock,fetchImpl:(url,options)=>new Promise(resolve=>pending.push({url,body:JSON.parse(options.body),resolve}))});
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  const action=(name,args)=>studio[name]({...args,draftToken:studio.status().draftToken}),upload=(bytes=A,name="Original.wav")=>action("upload",{name,audio:bytes.toString("base64")});
  const start=(known=text,language=lang)=>action("start",{sourceId:studio.status().draft.sourceId,modelKey:key,text:known,language});
  const settle=async (response=raw,status=200)=>{await waitFor(()=>pending.length===1);pending.shift().resolve(Response.json(response,{status}));await waitFor(()=>!lock.busy);return studio.status();};
  const overview=()=>store.jobsOverview({speech:[],files:[{task:"align",...studio.jobSnapshot()}],busy:lock.busy},new URLSearchParams());
  return {root,store,other,db,lock,models,pending,studio,action,upload,start,settle,overview,setReady:v=>ready=v};
}
test("pinned Q8-only profile, exact original geometry, text and untrusted native word bounds",async()=>{
  const artifact=catalog.find(c=>c.family==="qwen3_forced_aligner");assert.equal(artifact.size,1142622368);assert.equal(artifact.quant,"Q8_0");assert.equal(artifact.nativePackage.id,"qwen3_forced_aligner_0_6b_q8_0");
  assert.deepEqual(profileFor(artifact).languages,["ru","en"]);assert.equal(profileFor(artifact).task,"align");assert.equal(detectVariant(artifact.family,{},artifact),"0.6B");assert.throws(()=>detectVariant(artifact.family,{},null),/Unsupported/);
  const a=alignmentWav(extraChunk(A));assert.equal(a.frames,24001);assert.equal(a.rate,24000);assert.equal(a.channels,2);assert.deepEqual(alignmentNativeWav(a),A);assert.deepEqual(alignmentInput(A.toString("base64")).bytes,A);
  for(const bad of [Buffer.alloc(45),A.subarray(0,-1),Buffer.concat([A,Buffer.from("x")]),pcmWave(Buffer.alloc(7999*2),16000),pcmWave(Buffer.alloc((4_800_000+1)*2),16000),(()=>{const v=Buffer.from(A);v.writeUInt32LE(384000,24);v.writeUInt32LE(384000*4,28);return v;})(),pcmWave(Buffer.alloc(6000*2),8000).map((b,i)=>i===20?3:b)])
    assert.throws(()=>alignmentWav(bad),/WAV|0.5 seconds to 5 minutes/);
  assert.throws(()=>alignmentInput("%%%="),/WAV/);assert.throws(()=>alignmentInput(A.toString("base64")+"="),/WAV/);
  assert.equal(alignmentWav(pcmWave(Buffer.alloc(8000*2),16000)).duration,.5);assert.equal(alignmentWav(pcmWave(Buffer.alloc(4_800_000*2),16000)).duration,300);
  assert.equal(alignmentText("  В тихой реке.\n","ru").text,"  В тихой реке.\n");
  for(const [x,l] of [["...?!","en"],[" ","ru"],["x","uk"],["x\0","en"],["\ud800x","en"]])assert.throws(()=>alignmentText(x,l),/Choose Russian|known transcript/);
  const out=alignmentDetails(raw,a,text,lang);assert.deepEqual(out.words,raw.words.map(({confidence,...w})=>w));assert.equal(out.sample_rate,undefined);assert.deepEqual(out.timing,{wall_ms:2});
  for(const bad of [
    {...raw,text:"Wrong"},{...raw,language:"en"},{...raw,sample_rate:16000},{...raw,audio:"ignored"},{...raw,words:[]},{...raw,words:undefined},
    {...raw,words:[{word:"x",start_sample:-1,end_sample:2}]},{...raw,words:[{word:"x",start_sample:4,end_sample:4}]},
    {...raw,words:[{word:"x",start_sample:0,end_sample:a.frames+1}]},{...raw,words:[{word:"x",start_sample:0,end_sample:100},{word:"y",start_sample:50,end_sample:120}]},
    {...raw,words:[{word:"x",start_sample:0,end_sample:100,confidence:.9}]},{...raw,words:[{word:"x",start_sample:a.frames-1,end_sample:a.frames}]},
    {...raw,words:Array.from({length:4097},(_,i)=>({word:"x",start_sample:i*2,end_sample:i*2+2}))},{...raw,timing:{wall_ms:-1}}
  ])assert.throws(()=>alignmentDetails(bad,a,text,lang),/Invalid alignment|No usable alignment/);
  await assert.rejects(readAlignmentResponse(new Response("x".repeat(1024*1024+1))),/too large/);
});
test("exact native request and stored lineage, no derivative, protected original, Jobs/Library and actual backup",async t=>{
  const f=fixture(t),original=extraChunk(A),s=f.upload(original);assert.equal(s.source.frames,24001);assert.deepEqual(f.studio.sourceBytes(s.source.id),original);
  f.start();assert.equal(f.lock.busy,true);await waitFor(()=>f.pending.length===1);assert.equal(f.overview().active.items[0].state,"running");assert.equal(f.overview().active.items[0].persistence,"saved");
  assert.deepEqual(f.pending[0].body,{model:"aligner",request:{audio_base64:A.toString("base64"),text,language:lang,options:alignmentOptions}});
  const done=await f.settle(),r=done.result;assert.equal(done.draft.job.state,"ready");assert.equal(r.analysis_sample_rate,24000);assert.equal(r.analysisFrames,24001);assert.equal(r.timestamp_rate_source,"original-input");assert.equal(r.text,text);assert.equal(r.language,lang);
  assert.ok(alignmentLineage(r,s.source));assert.deepEqual(r.sourceReceipt,alignmentReceipt(s.source));assert.deepEqual(f.studio.sourceBytes(s.source.id),original);assert.equal(f.store.list("tool-outputs").length,0);
  assert.equal(f.overview().fileRecent[0].state,"done");assert.equal(f.overview().fileRecent[0].persistence,"saved");assert.ok(!JSON.stringify(f.overview()).includes(text));
  const lib=f.store.mediaLibrary(new URLSearchParams("filter=tools"));assert.equal(lib.items.length,1);assert.equal(lib.items[0].task,"align");assert.deepEqual(lib.items[0].linkedResult,{task:"align",id:r.id});
  const backup=await f.store.fullBackup();assert.ok(fs.existsSync(path.join(backup,"complete.txt")));assert.deepEqual(fs.readFileSync(path.join(backup,"tool-inputs",s.source.id+".wav")),original);
  const snapshot=new DatabaseSync(path.join(backup,"guppy.db"),{readOnly:true});try{assert.deepEqual(JSON.parse(snapshot.prepare("SELECT value FROM media WHERE kind='tool-results' AND id=?").get(r.id).value),r);assert.equal(snapshot.prepare("SELECT count(*) n FROM media WHERE kind='tool-outputs'").get().n,0);}finally{snapshot.close();}
  f.store.save("tool-results",{...r,words:[{word:"forged",start_sample:0,end_sample:s.source.frames+1}]});
  assert.equal(f.overview().fileRecent[0].state,"unknown");assert.equal(f.overview().fileRecent[0].persistence,"unconfirmed");assert.equal(f.store.mediaLibrary(new URLSearchParams("filter=tools")).items[0].linkedResult,undefined);
  await assert.rejects(f.store.fullBackup(),/Invalid backup alignment result/);
});
test("cancel holds lock, invalid/mismatched/source failure keeps prior result, exact digital silence and Stop/model guards",async t=>{
  const f=fixture(t),s=f.upload();f.start();const first=(await f.settle()).result;
  f.start();await waitFor(()=>f.pending.length===1);const job=f.studio.status().activeJob;
  f.action("cancel",{id:job.id});assert.equal(f.overview().summary.cancelling,1);assert.equal(f.lock.busy,true);
  assert.throws(()=>f.start(),/Busy|in progress/);const cancelled=await f.settle();assert.equal(cancelled.draft.job.state,"cancelled");assert.deepEqual(cancelled.result,first);assert.equal(f.store.list("tool-results").length,1);
  f.start();const bad=await f.settle({...raw,words:[{word:"x",start_sample:24000,end_sample:24001}]});assert.equal(bad.draft.job.state,"error");assert.equal(bad.draft.job.error,"No usable alignment timings");assert.deepEqual(bad.result,first);
  f.setReady(false);assert.throws(()=>f.start(),/Select and load/);f.setReady(true);
  f.lock.queued=()=>true;assert.throws(()=>f.start(),/Busy/);f.lock.queued=()=>false;
  assert.throws(()=>f.start("..."),/known transcript/);assert.throws(()=>f.start(text,"uk"),/Choose Russian/);
  const filename=path.join(f.root,"tool-inputs",s.source.id+".wav");
  f.start();await waitFor(()=>f.pending.length===1);const changed=Buffer.from(A);changed[44]^=1;fs.writeFileSync(filename,changed);
  const refused=await f.settle();assert.equal(refused.draft.job.state,"error");assert.match(refused.draft.job.error,/Recording changed/);assert.deepEqual(refused.result,first);
  fs.writeFileSync(filename,A);fs.linkSync(filename,filename+".link");assert.throws(()=>f.start(),/Recording changed/);fs.unlinkSync(filename+".link");
  fs.unlinkSync(filename);const absent=f.studio.status();assert.equal(absent.sourceUnavailable,true);assert.deepEqual(absent.result,first);assert.throws(()=>f.studio.sourceBytes(s.source.id),/Recording changed/);
  f.upload(pcmWave(Buffer.alloc(8000*2),16000));assert.throws(()=>f.start(),/digital silence/);assert.equal(f.pending.length,0);
});
test("two SQLite writers: stale token, detached/ABA attempt and local actual cancellation never overwrite a newer draft",async t=>{
  const f=fixture(t),s=f.upload();f.start();const prior=(await f.settle()).result;
  const stale=f.studio.status().draftToken;f.action("select",{id:prior.id});
  assert.throws(()=>f.studio.start({sourceId:s.source.id,modelKey:key,text,language:lang,draftToken:stale}),/draft changed/);
  f.start();await waitFor(()=>f.pending.length===1);const saved=f.store.config("toolDraft:alignment"),newer={...saved,revision:randomUUID(),job:null,text:"Новый текст.",language:"ru"};f.other.config("toolDraft:alignment",newer);
  assert.equal(f.studio.status().activeJob.id,saved.job.id);assert.equal(f.overview().active.items[0].persistence,"unsaved");
  f.other.config("toolDraft:alignment",saved);const recovered=await f.settle();assert.equal(recovered.draft.job.state,"error");assert.equal(recovered.draft.job.error,"Alignment interrupted; retry");assert.deepEqual(recovered.result,prior);assert.equal(f.store.list("tool-results").length,1);
  f.studio.status();f.action("select",{id:prior.id});f.start();await waitFor(()=>f.pending.length===1);
  const active=f.store.config("toolDraft:alignment"),replacement={...active,revision:randomUUID(),job:null,text:"Другой текст.",language:"ru"};f.other.config("toolDraft:alignment",replacement);
  f.action("cancel",{id:active.job.id});assert.equal(f.lock.busy,true);assert.equal(f.overview().summary.cancelling,1);assert.deepEqual(f.store.config("toolDraft:alignment"),replacement);
  await f.settle();assert.deepEqual(f.store.config("toolDraft:alignment"),replacement);assert.equal(f.store.list("tool-results").length,1);
});
test("ignored SQLite result/draft writes roll back, no unconfirmed result or orphan source cleanup",async t=>{
  const f=fixture(t);f.upload();f.start();const prior=(await f.settle()).result;
  f.start();f.db.exec("CREATE TRIGGER refused BEFORE INSERT ON media WHEN NEW.kind='tool-results' BEGIN SELECT RAISE(IGNORE); END");
  const failed=await f.settle();assert.equal(failed.draft.job.state,"error");assert.deepEqual(failed.result,prior);assert.equal(f.store.list("tool-results").length,1);f.db.exec("DROP TRIGGER refused");
  f.start();f.db.exec("CREATE TRIGGER refused BEFORE INSERT ON config WHEN NEW.key='toolDraft:alignment' AND json_extract(NEW.value,'$.job.state')='ready' BEGIN SELECT RAISE(IGNORE); END");
  assert.deepEqual((await f.settle()).result,prior);assert.equal(f.store.list("tool-results").length,1);f.db.exec("DROP TRIGGER refused");
  const before=fs.readdirSync(path.join(f.root,"tool-inputs")),n=f.store.list("tool-inputs").length;
  f.db.exec("CREATE TRIGGER refused BEFORE INSERT ON media WHEN NEW.kind='tool-inputs' BEGIN SELECT RAISE(IGNORE); END");
  assert.throws(()=>f.upload(B));assert.deepEqual(fs.readdirSync(path.join(f.root,"tool-inputs")),before);assert.equal(f.store.list("tool-inputs").length,n);f.db.exec("DROP TRIGGER refused");
  assert.deepEqual(f.studio.status().result,prior);
});
