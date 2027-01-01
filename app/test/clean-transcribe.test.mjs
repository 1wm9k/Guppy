import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {mediaFixture} from "./fixtures/media-library-state.mjs";
import {asrStudio} from "../asr.mjs";
import {asrOwner,recordingHash as sha} from "../asr-source.mjs";
import {pcmWave} from "../performance.mjs";

const key="1234567890abcdef1234",params=q=>new URLSearchParams(q);
async function waitFor(fn){for(let i=0;i<200;i++){if(fn())return;await delay(5);}assert.fail("Timed out waiting for fixture");}
function physical(root){
  return Object.fromEntries(["voices","takes","asr-inputs","tool-inputs","tool-outputs"].flatMap(kind=>fs.readdirSync(path.join(root,kind)).filter(n=>n.endsWith(".wav")).map(n=>[kind+"/"+n,sha(fs.readFileSync(path.join(root,kind,n)))])));
}
function collision(f,root){
  // A deliberately different original with the same UUID as the derived
  // output. Both physical kinds are valid registered owners.
  const id=f.files.output.id,wav=pcmWave(Buffer.alloc(32000,3),16000),item={id,name:"Collision original.wav",time:Date.now(),size:wav.length,sha:sha(wav),rate:16000,channels:1,duration:1};
  fs.writeFileSync(path.join(root,"asr-inputs",id+".wav"),wav);f.store.save("asr-inputs",item);
  const old={id:randomUUID(),task:"asr",family:"tinyasr",variant:"test",modelKey:key,sourceId:id,sourceName:item.name,requestLanguage:"en",time:item.time,text:"Legacy collision transcript"};
  f.store.save("transcripts",old);return {id,wav,old};
}
function ready(f){const output=f.store.read("tool-outputs",f.files.output.id);return {outputId:output.id,sha:output.sha,size:output.size};}
function handoff(service,f){return service.useIsolated({...ready(f),selectionToken:service.selection().token});}

test("explicit zero-copy handoff: CAS, typed collision, exact cleaned native input, manual start, idempotency, cancellation and backup",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-clean-asr-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const f=mediaFixture(root,0),{store,files,results,derived}=f,c=collision(f,root);
  const lock={busy:false,queued:()=>false};let modelReady=false,calls=0,pending;
  const models={active:()=>key,canTranscribe:()=>modelReady,engineId:()=>"tiny-fixture"};
  const options={root,store,models,base:"http://127.0.0.1:12345",lock,fetchImpl:async(url,request)=>{
    assert.equal(url,"http://127.0.0.1:12345/v1/audio/transcriptions/details");calls++;
    assert.equal(request.body.get("model"),"tiny-fixture");assert.equal(request.body.get("language"),"en");
    assert.deepEqual(JSON.parse(request.body.get("options")),{return_timestamps:true});
    assert.deepEqual(Buffer.from(await request.body.get("file").arrayBuffer()),derived);
    return await new Promise(resolve=>pending=resolve);
  }};
  let asr=asrStudio(options);
  assert.equal(asr.select({id:c.old.id}).draft.sourceKind,"asr-inputs");
  assert.deepEqual(asr.sourceBytes(c.id),c.wav);
  const token=asr.selection().token;asr.language({language:"ru"});
  assert.throws(()=>asr.useIsolated({...ready(f),selectionToken:token}),/draft changed/);
  assert.equal(asr.status().result.id,c.old.id);
  asr.language({language:"en"});
  const selectedToken=asr.selection().token,saved=asr.status().draft,all=physical(root),mediaCount=store.list("asr-inputs").length;
  for(const body of [{...ready(f),outputId:"../x"},{...ready(f),sha:"0".repeat(64)},{...ready(f),size:1},{...ready(f),path:files.output.file}])assert.throws(()=>asr.useIsolated({...body,selectionToken:selectedToken}));
  lock.busy=true;assert.throws(()=>handoff(asr,f),/Busy/);lock.busy=false;lock.queued=()=>true;assert.throws(()=>handoff(asr,f),/Busy/);lock.queued=()=>false;
  assert.deepEqual(asr.status().draft,saved);assert.equal(calls,0);
  // A lost original WAV is not the selected cleaned output; original
  // metadata remains registered and the verified derived owner is usable.
  fs.renameSync(files.iso.file,files.iso.file+".kept");
  const selected=handoff(asr,f);assert.equal(selected.draft.sourceKind,"tool-outputs");assert.equal(selected.source.id,c.id);assert.equal(selected.draft.resultId,null);assert.equal(selected.source.rate,48000);assert.equal(selected.source.channels,1);
  assert.equal(selected.draft.sourceReceipt.originalId,files.iso.id);assert.equal(selected.draft.sourceReceipt.sha,sha(derived));assert.equal(calls,0);
  fs.renameSync(files.iso.file+".kept",files.iso.file);
  assert.deepEqual(physical(root),all);assert.equal(store.list("asr-inputs").length,mediaCount);
  // Same UUID cannot make a legacy original-only start or physical route
  // silently use the cleaned bytes.
  assert.deepEqual(asr.sourceBytes(c.id),c.wav);
  const start={sourceKind:"tool-outputs",sourceId:c.id,modelKey:key,language:"en"};
  assert.throws(()=>asr.start(start),/Select and load/);modelReady=true;
  assert.throws(()=>asr.start({sourceId:c.id,modelKey:key,language:"en"}),/Choose a recording/);
  assert.throws(()=>asr.start({...start,sourceKind:"asr-inputs"}),/Choose a recording/);
  const raw={text:"Clean transcript",sample_rate:16000,words:[{word:"Clean",start_sample:160,end_sample:2500}],segments:[{start_sample:160,end_sample:4000,text:"Clean transcript"}]};
  const run=asr.start(start);assert.equal(run.draft.job.sourceKind,"tool-outputs");await waitFor(()=>!!pending);pending(Response.json(raw));pending=null;await waitFor(()=>!lock.busy);
  const done=asr.status().result;assert.equal(done.sourceKind,"tool-outputs");assert.equal(done.sourceId,c.id);assert.deepEqual(done.sourceReceipt,selected.draft.sourceReceipt);
  assert.equal(done.sample_rate,16000);assert.deepEqual(done.words,raw.words);assert.equal(done.sourceName,"Noise input.wav");
  assert.deepEqual(physical(root),all);assert.equal(store.list("asr-inputs").length,mediaCount);
  const previousDraft=store.config("asrDraft"),again=handoff(asr,f);assert.equal(again.result.id,done.id);assert.deepEqual(store.config("asrDraft"),previousDraft);assert.equal(calls,1);
  // Library records each physical owner exactly once, with separate
  // original-ASR and derived isolation/transcript links even on UUID clash.
  const rows=store.mediaLibrary(params("limit=48")).items;
  const original=rows.find(x=>x.kind==="asr-inputs"&&x.id===c.id),out=rows.find(x=>x.kind==="tool-outputs"&&x.id===c.id);
  assert.deepEqual(original.linkedResult,{task:"asr",id:c.old.id});assert.deepEqual(out.linkedResult,{task:"s2s",id:results.s2s});assert.deepEqual(out.linkedTranscription,{task:"asr",id:done.id});
  assert.equal(rows.filter(x=>x.id===c.id&&["asr-inputs","tool-outputs"].includes(x.kind)).length,2);
  const overview=()=>store.jobsOverview({speech:[],files:[{task:"asr",...asr.jobSnapshot()}]},params(""));
  const job=overview().fileRecent[0];assert.equal(job.state,"done");assert.equal(job.sourceKind,"tool-outputs");assert.equal(job.name,"Noise input.wav");
  // Wrong-kind result receipt cannot be linked or declared completed even
  // with the same UUID and otherwise valid model/timestamps.
  store.save("transcripts",{...done,sourceKind:"asr-inputs",sourceReceipt:null});
  assert.equal(overview().fileRecent[0].state,"unknown");assert.equal(store.mediaLibrary(params("filter=tools")).items.find(x=>x.id===c.id).linkedTranscription,undefined);store.save("transcripts",done);
  const cancel=asr.start(start);await waitFor(()=>!!pending);asr.cancel({id:cancel.draft.job.id});assert.equal(lock.busy,true);assert.throws(()=>handoff(asr,f),/in progress|Busy/);
  pending(Response.json(raw));pending=null;await waitFor(()=>!lock.busy);assert.equal(asr.status().draft.job.state,"cancelled");assert.equal(asr.status().result.id,done.id);
  asr.select({id:done.id});assert.equal(asr.status().source.rate,48000);asr.edit({id:done.id,text:"Edited cleaned transcript"});assert.equal(asr.status().result.editedText,"Edited cleaned transcript");
  // Legacy selection remains original even with same id and a later
  // derived transcript, and derived selection restores its exact kind.
  asr.select({id:c.old.id});assert.equal(asr.status().draft.sourceKind,"asr-inputs");assert.equal(asr.status().source.name,"Collision original.wav");asr.select({id:done.id});assert.equal(asr.status().draft.sourceKind,"tool-outputs");
  asr=asrStudio(options);assert.equal(asr.status().result.id,done.id);assert.equal(calls,2);
  const backup=await store.fullBackup();
  assert.ok(fs.existsSync(path.join(backup,"complete.txt")));assert.deepEqual(fs.readFileSync(path.join(backup,"tool-outputs",c.id+".wav")),derived);assert.deepEqual(fs.readFileSync(path.join(backup,"asr-inputs",c.id+".wav")),c.wav);
  const copied=physical(backup);for(const [name,digest] of Object.entries(copied))assert.equal(all[name],digest,name);
  assert.equal(Object.keys(copied).length,Object.keys(all).length-1,"unregistered fixture orphan is not backed up");
  const bad={...store.read("transcripts",done.id),sourceReceipt:{...done.sourceReceipt,sha:"0".repeat(64)}};
  store.save("transcripts",bad);await assert.rejects(store.fullBackup(),/Invalid backup derived ASR result/);store.save("transcripts",{...done,editedText:"Edited cleaned transcript"});
  fs.renameSync(files.output.file,files.output.file+".kept");assert.equal(asr.status().result.id,done.id);assert.throws(()=>asr.start(start),/Recording changed/);fs.renameSync(files.output.file+".kept",files.output.file);
});

test("receipt drift/unsafe source/selection race fail without new owner or stale result publication",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-clean-receipt-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const f=mediaFixture(root,0),{store,files,derived}=f,lock={busy:false,queued:()=>false};let pending,requests=0;
  const models={active:()=>key,canTranscribe:()=>true,engineId:()=>"fixture"};
  const asr=asrStudio({root,store,models,base:"",lock,fetchImpl:()=>new Promise(resolve=>{requests++;pending=resolve;})});
  const output=store.read("tool-outputs",files.output.id),iso=store.read("tool-results",output.id),oldOwner=store.read("tool-inputs",iso.sourceId);
  asr.select({id:f.results.asr});const before=asr.status().draft;
  store.save("tool-results",{...iso,output:{...output,size:output.size+1}});assert.throws(()=>handoff(asr,f),/Recording changed/);store.save("tool-results",iso);
  const db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());
  db.prepare("DELETE FROM media WHERE kind='tool-inputs' AND id=?").run(oldOwner.id);assert.throws(()=>handoff(asr,f),/Recording changed/);store.save("tool-inputs",oldOwner);
  if(process.platform==="linux"){
    const kept=files.output.file+".kept";fs.renameSync(files.output.file,kept);fs.symlinkSync(kept,files.output.file);assert.throws(()=>handoff(asr,f),/Recording changed/);fs.unlinkSync(files.output.file);fs.renameSync(kept,files.output.file);
  }
  assert.deepEqual(asr.status().draft,before);
  const altered=Buffer.from(derived);altered[altered.length-1]^=1;fs.writeFileSync(files.output.file,altered);assert.throws(()=>handoff(asr,f),/Recording changed/);fs.writeFileSync(files.output.file,derived);
  asr.language({language:"en"});let selected=handoff(asr,f),start={sourceKind:"tool-outputs",sourceId:output.id,modelKey:key,language:"en"};
  asr.start(start);await waitFor(()=>!!pending);pending(Response.json({text:"First"}));pending=null;await waitFor(()=>!lock.busy);const first=asr.status().result;
  asr.start(start);await waitFor(()=>!!pending);fs.writeFileSync(files.output.file,altered);pending(Response.json({text:"Invalid"}));pending=null;await waitFor(()=>!lock.busy);assert.equal(asr.status().draft.job.state,"error");assert.equal(asr.status().result.id,first.id);fs.writeFileSync(files.output.file,derived);
  // Replace both matching metadata records and actual bytes under the
  // same ID: the earlier selection's captured receipt must not rebind.
  const replacement={...output,sha:sha(altered)};fs.writeFileSync(files.output.file,altered);store.save("tool-outputs",replacement);store.save("tool-results",{...iso,output:replacement});
  assert.equal(asr.status().sourceUnavailable,true);assert.equal(asr.status().result.id,first.id);assert.throws(()=>asr.start(start),/Recording changed/);assert.throws(()=>handoff(asr,f),/Recording changed/);
  store.save("tool-outputs",output);store.save("tool-results",iso);fs.writeFileSync(files.output.file,derived);
  assert.equal(asr.status().sourceUnavailable,false);
  // A later explicit same-server selection or another persisted writer
  // invalidates a delayed handoff confirmation.
  const token=asr.selection().token;asr.select({id:f.results.asr});assert.throws(()=>asr.useIsolated({...ready(f),selectionToken:token}),/draft changed/);assert.equal(asr.status().result.id,f.results.asr);
  selected=handoff(asr,f);asr.start(start);await waitFor(()=>!!pending);
  const newer={...store.config("asrDraft"),sourceKind:"asr-inputs",sourceId:files.asr.id,sourceReceipt:null,sourceName:null,resultId:f.results.asr,job:null,language:"ru"};
  store.config("asrDraft",newer);pending(Response.json({text:"Stale job must not overwrite"}));pending=null;await waitFor(()=>!lock.busy);
  assert.deepEqual(store.config("asrDraft"),newer);assert.equal(asr.status().result.id,f.results.asr);assert.equal(store.list("transcripts").length,3);assert.equal(requests,3);
});

test("real localhost handoff CAS and strict physical GET/Range; no model starts or extra files", {timeout:30000}, async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-clean-http-")),f=mediaFixture(root,0),c=collision(f,root),before=physical(root);
  const listener=createServer().listen(0,"127.0.0.1");await once(listener,"listening");const port=listener.address().port;await new Promise(r=>listener.close(r));
  const app=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(port),STUDIO_DATA:root,DRAMA_URL:"",DRAMA_BIN:path.join(root,"no-engine")},stdio:"ignore"});
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}fs.rmSync(root,{recursive:true,force:true});});
  const base="http://127.0.0.1:"+port,get=(url,options)=>fetch(base+url,options),post=(url,b)=>get(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)}),json=async r=>{assert.equal(r.status,200);return r.json();};
  let sel;
  for(let i=0;i<150;i++){try{const r=await get("/api/asr/selection");if(r.ok){sel=await r.json();break;}}catch{}await delay(30);}
  assert.ok(sel);const old=sel.token;
  await json(await post("/api/asr/select",{id:c.old.id}));assert.equal((await post("/api/asr/use-isolated",{...ready(f),selectionToken:old})).status,409);
  sel=await json(await get("/api/asr/selection"));
  const selected=await json(await post("/api/asr/use-isolated",{...ready(f),selectionToken:sel.token}));
  assert.equal(selected.draft.sourceKind,"tool-outputs");assert.equal(selected.source.id,c.id);assert.equal(selected.source.rate,48000);
  assert.deepEqual(physical(root),before);assert.equal((await json(await get("/api/status"))).jobSummary.total,0);
  const url="/tool-outputs/"+c.id+".wav",receipt=selected.draft.sourceReceipt,good=url+"?expected_sha="+receipt.sha+"&expected_original="+receipt.originalId;
  assert.deepEqual(Buffer.from(await (await get("/asr-inputs/"+c.id+".wav")).arrayBuffer()),c.wav);
  assert.deepEqual(Buffer.from(await (await get(good)).arrayBuffer()),f.derived);
  const range=await get(good,{headers:{Range:"bytes=0-8"}});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),f.derived.subarray(0,9));
  for(const q of ["?expected_sha="+receipt.sha,"?expected_sha="+("0".repeat(64))+"&expected_original="+receipt.originalId,"?expected_sha="+receipt.sha+"&expected_original="+randomUUID(),"?expected_sha="+receipt.sha+"&expected_sha="+receipt.sha+"&expected_original="+receipt.originalId])assert.equal((await get(url+q)).status,404);
  assert.equal((await post("/api/asr/start",{sourceKind:"tool-outputs",sourceId:c.id,modelKey:key,language:"en"})).status,409);
  assert.deepEqual(physical(root),before);
  // Same action with new current token can be safely repeated, no job/run.
  const again=await json(await post("/api/asr/use-isolated",{...ready(f),selectionToken:(await json(await get("/api/asr/selection"))).token}));
  assert.equal(again.draft.job,null);assert.equal(again.draft.sourceId,c.id);assert.deepEqual(physical(root),before);
});
