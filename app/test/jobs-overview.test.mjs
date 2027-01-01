import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {createServer} from "node:net";
import http from "node:http";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {database} from "../database.mjs";
import {generationQueue} from "../queue.mjs";
import {asrStudio} from "../asr.mjs";
import {toolStudio} from "../tools.mjs";
import {isolationStudio} from "../isolation.mjs";
import {similarityStudio} from "../similarity.mjs";
import {pcmWave} from "../performance.mjs";
import {jobsQuery,jobsSummary} from "../jobs-overview.mjs";
import {seedJobs} from "./fixtures/jobs-overview-state.mjs";
import {mediaFixture} from "./fixtures/media-library-state.mjs";
const params=q=>new URLSearchParams(q);
const key="1234567890abcdef1234",wav=pcmWave(Buffer.alloc(32000,1),16000),audio=wav.toString("base64");
const empty={speech:[],files:[]};
async function waitFor(fn){for(let i=0;i<200;i++){if(fn())return;await delay(5);}assert.fail("Timed out waiting for fixture state");}
const state=(overview,id)=>[...overview.active.items,...overview.recent.items,...overview.fileRecent].find(x=>x.id===id);
function snapshot(root){
  const db=new DatabaseSync(path.join(root,"guppy.db"),{readOnly:true});
  try{return ["jobs","media","config","workspaces","lines","events","deletion_journal"].map(table=>db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());}finally{db.close();}
}
function assertPrivate(value){
  const text=JSON.stringify(value);
  for(const secret of ["PRIVATE_PROMPT_DO_NOT_EXPOSE","RAW_ERROR_DO_NOT_EXPOSE","/private/","PRIVATE_TRANSCRIPT_FIXTURE","artifacts","embedding_dim","body","results","sourceId"])assert.equal(text.includes(secret),false,secret);
}

test("actual SQLite retained records, bounded active/recent, recovery, safe projection and no write",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-jobs-rows-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const fixture=seedJobs(root,104),{store,workspace,done,failed}=fixture;
  const before=snapshot(root);
  let page=store.jobsOverview(empty,params("recentLimit=24"));
  assert.equal(page.summary.total,0);assert.equal(page.active.total,0);assert.equal(page.recent.total,100);assert.equal(page.recent.items.length,24);
  assert.equal(page.recent.items[0].id,failed);assert.equal(page.recent.items[1].id,done);
  assert.deepEqual([page.recent.items[0].completed,page.recent.items[0].total,page.recent.items[0].errorCode],[1,3,"model_changed"]);
  assert.deepEqual([page.recent.items[1].state,page.recent.items[1].completed,page.recent.items[1].total],["done",1,1]);
  assert.equal(page.recent.items[1].startedAt,undefined);
  assert.equal(store.jobsOverview(empty,params("recentLimit=100")).recent.items.length,100);
  assertPrivate(page);assert.deepEqual(snapshot(root),before);
  for(const q of ["activeLimit=0","activeLimit=101","recentLimit=01","recentLimit=3.0","activeLimit=2&activeLimit=3","path=../"])assert.throws(()=>jobsQuery(params(q)),/Invalid jobs overview query/);
  const backlog=[];
  for(let i=0;i<30;i++){const j={id:randomUUID(),workspace,workspaceName:"Pending "+i,state:"waiting",total:2,results:[],body:{modelKey:key,lines:[{text:"PRIVATE_PROMPT_DO_NOT_EXPOSE"}]},dest:"result"};store.saveJob(j);backlog.push(j);}
  page=store.jobsOverview(empty,params("activeLimit=24"));
  assert.equal(page.active.total,30);assert.equal(page.active.items.length,24);assert.equal(page.summary.total,0);
  assert.ok(page.active.items.every(x=>x.state==="recovering"&&x.persistence==="pending"&&!x.live));
  const live={...backlog[0],state:"running"};page=store.jobsOverview({speech:[live],files:[]},params("activeLimit=1"));
  assert.equal(page.summary.running,1);assert.equal(page.summary.total,1);assert.equal(page.active.items[0].state,"running");assert.equal(page.active.items[0].persistence,"unsaved");assert.equal(page.active.items[0].completed,undefined);
  const malformed={id:randomUUID(),workspace,state:"done",workspaceName:"Malformed result",total:2,results:[{id:randomUUID(),cursor:1}],body:{modelKey:key},dest:"result"};
  store.saveJob(malformed);const bad=state(store.jobsOverview(empty,params("")),malformed.id);assert.equal(bad.state,"unknown");assert.equal(bad.completed,undefined);
  const other=jobsSummary([],[],true);assert.equal(other.otherBusy,true);assert.equal(other.total,0);
});

test("real generationQueue observation respects committed take counts, queued stop and failed terminal persistence",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-jobs-queue-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),workspace=store.bootstrap({ru:false}).items[0].id,lock={busy:false};let pending=[];
  fs.mkdirSync(path.join(root,"takes"));
  const queue=generationQueue(store,{status:async()=>({active:key,phase:"ready"}),canRender:()=>true,streaming:()=>false},async(body,emit,trial,ref,commit)=>{
    await new Promise(resolve=>pending.push(resolve));
    const id=randomUUID();fs.writeFileSync(path.join(root,"takes",id+".wav"),wav);
    return commit({id,time:Date.now(),family:"fish_drama3",modelKey:key,lines:body.lines,sampling:{},metrics:{duration:1,elapsed:1,rtf:1}});
  },lock);
  const view=()=>store.jobsOverview({speech:queue.jobSnapshot(),files:[],busy:lock.busy},params(""));
  const submit=copies=>{const id=randomUUID();queue.submit({id,workspace,body:{modelKey:key,lines:[{text:"PRIVATE_PROMPT_DO_NOT_EXPOSE",voice:""}]},copies,first:null,dest:"result"});return id;};
  const first=submit(3);await waitFor(()=>pending.length===1);
  const second=submit(1);
  let page=view();assert.equal(page.summary.running,1);assert.equal(page.summary.queued,1);assert.deepEqual([state(page,first).state,state(page,first).completed,state(page,first).total],["running",0,3]);assert.equal(state(page,second).state,"waiting");
  const prior=snapshot(root);assertPrivate(page);assert.deepEqual(snapshot(root),prior);
  pending.shift()();await waitFor(()=>pending.length===1&&state(view(),first).completed===1);
  queue.stop(first);page=view();assert.equal(state(page,first).state,"stopping");assert.equal(state(page,first).completed,1);assert.equal(page.summary.stopping,1);assert.equal(lock.busy,true);
  pending.shift()();await waitFor(()=>pending.length===1&&state(view(),second).state==="running");
  page=view();assert.equal(state(page,first).state,"stopped");assert.deepEqual([state(page,first).completed,state(page,first).total],[2,3]);assert.equal(state(page,second).completed,0);
  // Final take/event and done now share one transaction. Refusing done
  // rolls back the final take itself; the subsequent truthful error can be
  // persisted. No completed receipt or raw error is invented.
  const db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());
  db.exec("CREATE TRIGGER fail_jobs_terminal BEFORE UPDATE ON jobs WHEN NEW.state='done' BEGIN SELECT RAISE(FAIL,'RAW_ERROR_DO_NOT_EXPOSE'); END");
  pending.shift()();await waitFor(()=>!lock.busy&&queue.jobSnapshot().find(j=>j.id===second)?.state==="error");
  page=view();assert.equal(page.summary.total,0);assert.equal(state(page,second).state,"error");assert.equal(state(page,second).persistence,"saved");assert.equal(state(page,second).completed,0);assertPrivate(page);
  assert.equal(db.prepare("SELECT state FROM jobs WHERE id=?").get(second).state,"error");assert.equal(store.readJob(second).results.length,0);assert.equal(store.list("takes").length,2);db.exec("DROP TRIGGER fail_jobs_terminal");
  // Refusing BOTH the atomic final receipt and the later error write still
  // tests genuine unsaved terminal state, preserving the old running row.
  const third=submit(1);await waitFor(()=>pending.length===1&&state(view(),third).state==="running");
  db.exec("CREATE TRIGGER fail_jobs_terminal BEFORE UPDATE ON jobs WHEN NEW.state IN ('done','error') BEGIN SELECT RAISE(FAIL,'RAW_ERROR_DO_NOT_EXPOSE'); END");
  pending.shift()();await waitFor(()=>!lock.busy&&queue.jobSnapshot().find(j=>j.id===third)?.state==="error");page=view();assert.equal(page.summary.total,0);assert.equal(state(page,third).state,"error");assert.equal(state(page,third).persistence,"unsaved");assert.equal(state(page,third).completed,undefined);assertPrivate(page);
  assert.equal(db.prepare("SELECT state FROM jobs WHERE id=?").get(third).state,"running");assert.equal(store.readJob(third).results.length,0);assert.equal(store.list("takes").length,2);db.exec("DROP TRIGGER fail_jobs_terminal");
});

test("all five file services expose actual attempts: cancellation holds lock, ready/error/restart, no invented result history",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-jobs-files-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),lock={busy:false,queued:()=>false};let pending=[];
  const models={active:()=>key,canTranscribe:()=>true,canDetectSpeech:()=>true,canDiarize:()=>true,canIsolateVoice:()=>true,canCompareVoices:()=>true,engineId:()=>"fixture"};
  const options={root,store,models,base:"http://127.0.0.1:12345",lock,fetchImpl:()=>new Promise(resolve=>pending.push(resolve))};
  const services={asr:asrStudio(options),vad:toolStudio(options),s2s:isolationStudio(options),diar:toolStudio({...options,kind:"diar"}),spk:similarityStudio(options)};
  const starts={};
  for(const task of ["asr","vad","s2s","diar"]){const source=services[task].upload({name:task+".wav",audio}).source;starts[task]={modelKey:key,sourceId:source.id,...(task==="asr"?{language:"en"}:{})};}
  const a=services.spk.upload({slot:"a",name:"A.wav",audio}).sourceA,b=services.spk.upload({slot:"b",name:"B.wav",audio}).sourceB;starts.spk={modelKey:key,sourceAId:a.id,sourceBId:b.id};
  const vec=Buffer.alloc(1024);vec.writeFloatLE(1,0);
  const raw={asr:{text:"PRIVATE_TRANSCRIPT_FIXTURE"},vad:{timing:{wall_ms:2}},diar:{speaker_turns:[],timing:{wall_ms:2}},s2s:{audio:pcmWave(Buffer.alloc(96000,1),48000).toString("base64"),sample_rate:48000,channels:1},spk:{artifacts:[{id:"speaker_embedding",kind:"speaker_embedding",meta:{mime:"application/octet-stream",extension:"f32",source_family:"wespeaker",embedding_dim:"256",normalization:"l2"},payload:vec.toString("base64")}]}}
  const view=()=>store.jobsOverview({speech:[],files:Object.entries(services).map(([task,service])=>({task,...service.jobSnapshot()})),busy:lock.busy},params(""));
  const completed={};
  for(const [task,service] of Object.entries(services)){
    const started=service.start(starts[task]),id=started.draft.job.id;await waitFor(()=>pending.length===1);
    let page=view();assert.equal(page.summary.running,1);assert.equal(state(page,id).state,"running");assert.equal(state(page,id).startedAt,started.draft.job.time);assert.equal(state(page,id).completed,undefined);
    pending.shift()(Response.json(raw[task]));if(task==="spk"){await waitFor(()=>pending.length===1);pending.shift()(Response.json(raw[task]));}
    await waitFor(()=>!lock.busy);page=view();assert.equal(state(page,id).state,"done",task);assert.equal(state(page,id).persistence,"saved");completed[task]=service.status().result.id;assertPrivate(page);
  }
  const attempt=services.asr.start(starts.asr);await waitFor(()=>pending.length===1);
  services.asr.cancel({id:attempt.draft.job.id});assert.equal(lock.busy,true);let page=view();assert.equal(page.summary.cancelling,1);assert.equal(state(page,attempt.draft.job.id).state,"cancelling");
  pending.shift()(Response.json({text:"Discarded"}));await waitFor(()=>!lock.busy);assert.equal(state(view(),attempt.draft.job.id).state,"cancelled");assert.equal(services.asr.status().result.id,completed.asr);
  assert.equal(view().fileRecent.length,5);assert.equal(view().fileRecent.find(x=>x.task==="spk").name,"A: A.wav · B: B.wav");
  const next=services.asr.start(starts.asr);await waitFor(()=>pending.length===1);
  pending.shift()(Response.json({error:{message:"/private/RAW_ERROR_DO_NOT_EXPOSE"}},{status:500}));await waitFor(()=>!lock.busy);
  page=view();assert.equal(state(page,next.draft.job.id).state,"error");assert.equal(services.asr.status().result.id,completed.asr);assertPrivate(page);
  services.asr.select({id:completed.asr});assert.equal(view().fileRecent.some(x=>x.task==="asr"),false);assert.equal(store.list("transcripts").length,1);
  // Simulate process interruption from a genuine persisted job identity.
  const draft=store.config("toolDraft:vad"),job={...draft.job,state:"running"};store.config("toolDraft:vad",{...draft,job});
  services.vad=toolStudio(options);page=view();assert.equal(state(page,job.id).state,"error");assert.equal(state(page,job.id).errorCode,"interrupted");assert.equal(page.summary.total,0);
  // A failed terminal save retains an actual in-memory error, never a
  // false active/done indication based on previous result/job state.
  const db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());
  const failing=services.diar.start(starts.diar);await waitFor(()=>pending.length===1);
  db.exec("CREATE TRIGGER fail_diar_config BEFORE INSERT ON config WHEN NEW.key='toolDraft:diar' BEGIN SELECT RAISE(FAIL,'RAW_ERROR_DO_NOT_EXPOSE'); END");
  pending.shift()(Response.json(raw.diar));await waitFor(()=>!lock.busy);page=view();assert.equal(state(page,failing.draft.job.id).state,"error");assert.equal(state(page,failing.draft.job.id).persistence,"unsaved");assert.equal(page.summary.total,0);assertPrivate(page);
  assert.equal(store.config("toolDraft:diar").job.state,"running");db.exec("DROP TRIGGER fail_diar_config");
});

test("actual localhost overview and status read-only, persisted recent on restart, exact existing file metadata", {timeout:30000}, async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-jobs-http-")),f=seedJobs(root,2);
  const listener=createServer().listen(0,"127.0.0.1");await once(listener,"listening");const port=listener.address().port;await new Promise(r=>listener.close(r));
  const app=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(port),STUDIO_DATA:root,DRAMA_URL:"",DRAMA_BIN:path.join(root,"no-engine")},stdio:["ignore","pipe","pipe"]});let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}fs.rmSync(root,{recursive:true,force:true});});
  const base="http://127.0.0.1:"+port,get=url=>fetch(base+url);
  for(let i=0;i<150;i++){try{if((await get("/api/jobs-overview")).ok)break;}catch{}if(i===149)throw Error(logs);await delay(30);}
  const before=snapshot(root),r=await get("/api/jobs-overview?recentLimit=24");assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");
  const page=await r.json();assert.equal(page.summary.total,0);assert.equal(page.fileRecent.length,5);assert.equal(state(page,f.jobs.diar).errorCode,"interrupted");assert.equal(state(page,f.done).state,"done");assertPrivate(page);
  const status=await (await get("/api/status")).json();assert.equal(status.jobSummary.total,0);
  assert.equal((await get("/api/jobs-overview?activeLimit=1000")).status,400);
  assert.equal((await get("/api/jobs-overview?path=../../")).status,400);
  assert.equal((await get("/jobs-overview.js")).status,200);
  assert.deepEqual(snapshot(root),before);
});

test("speech receipt must have exact registered take metadata, not same UUID voice or current WAV availability",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-jobs-take-owner-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {store,files,done}=seedJobs(root,2),db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());
  const view=()=>state(store.jobsOverview(empty,params("")),done),owner=store.read("takes",files.take.id);
  assert.deepEqual([view().state,view().persistence,view().completed,view().total],["done","saved",1,1]);
  // The actual fixture has a same-UUID voice and original take. A matching
  // physical path or a different media kind does not register a take.
  assert.equal(store.read("voices",files.take.id).id,files.take.id);
  db.prepare("DELETE FROM media WHERE kind='takes' AND id=?").run(files.take.id);
  const before=snapshot(root);assert.deepEqual([view().state,view().persistence,view().completed,view().total],["unknown","unconfirmed",undefined,undefined]);assert.ok(fs.existsSync(files.take.file));assert.deepEqual(snapshot(root),before);
  store.save("takes",owner);db.prepare("UPDATE media SET value=? WHERE kind='takes' AND id=?").run(JSON.stringify({...owner,id:randomUUID()}),owner.id);
  assert.deepEqual([view().state,view().persistence,view().completed],["unknown","unconfirmed",undefined]);
  db.prepare("UPDATE media SET value='not JSON' WHERE kind='takes' AND id=?").run(owner.id);assert.equal(view().state,"unknown");
  store.save("takes",owner);
  const retained=files.take.file+".retained";fs.renameSync(files.take.file,retained);
  // A registered historical result receipt is not a physical file health
  // verdict. Media playback/backup have their own checked routes.
  assert.deepEqual([view().state,view().persistence,view().completed,view().total],["done","saved",1,1]);
  fs.renameSync(retained,files.take.file);
});

test("ready file job requires exact registered typed result, source(s), model and isolation output metadata",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-jobs-ready-owner-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {store,files,results}=mediaFixture(root,0),db=new DatabaseSync(path.join(root,"guppy.db"));t.after(()=>db.close());
  const keys={asr:"asrDraft",vad:"toolDraft:vad",s2s:"toolDraft:isolation",diar:"toolDraft:diar",spk:"toolDraft:similarity"};
  const entries={},drafts={};
  for(const [task,name,op] of [["asr","asr",null],["vad","vad","speech-detection"],["s2s","iso","voice-isolation"],["diar","diar","speaker-diarization"],["spk","simA","voice-similarity"]]){
    const result=store.read(task==="asr"?"transcripts":"tool-results",results[task]);
    const job={id:randomUUID(),state:"ready",time:1715000000000,modelKey:result.modelKey,...(task==="asr"?{language:"ru"}:{}),...(task==="spk"?{sourceAId:files.simA.id,sourceBId:files.simB.id}:{sourceId:files[name].id})};
    const draft={job,resultId:result.id,...(task==="asr"?{language:"ru"}:{operation:op})};
    drafts[task]=draft;store.config(keys[task],draft);entries[task]={task,job,resultId:result.id,activeId:null};
  }
  const view=task=>store.jobsOverview({speech:[],files:Object.values(entries)},params("")).fileRecent.find(x=>x.task===task);
  for(const task of Object.keys(entries))assert.deepEqual([view(task).state,view(task).persistence],["done","saved"],task);
  function mutate(task,patch){
    const changed={...drafts[task],...patch};store.config(keys[task],changed);
    entries[task]={task,job:changed.job,resultId:changed.resultId,activeId:null};
    const result=view(task);assert.deepEqual([result.state,result.persistence],["unknown","unconfirmed"],task);
    store.config(keys[task],drafts[task]);entries[task]={task,job:drafts[task].job,resultId:drafts[task].resultId,activeId:null};
  }
  mutate("asr",{resultId:null});mutate("asr",{job:{...drafts.asr.job,language:"en"}});mutate("asr",{job:{...drafts.asr.job,sourceId:files.sourceOnly.id}});
  mutate("s2s",{resultId:randomUUID()});mutate("vad",{resultId:results.diar});mutate("diar",{job:{...drafts.diar.job,modelKey:key}});
  mutate("spk",{job:{...drafts.spk.job,sourceAId:files.simB.id,sourceBId:files.simA.id}});
  const result=store.read("tool-results",results.vad);
  store.save("tool-results",{...result,operation:"speaker-diarization"});assert.equal(view("vad").state,"unknown");store.save("tool-results",result);
  const output=store.read("tool-outputs",results.s2s);
  db.prepare("DELETE FROM media WHERE kind='tool-outputs' AND id=?").run(output.id);assert.deepEqual([view("s2s").state,view("s2s").persistence],["unknown","unconfirmed"]);store.save("tool-outputs",output);
  const file=files.output.file,retained=file+".retained";fs.renameSync(file,retained);assert.deepEqual([view("s2s").state,view("s2s").persistence],["done","saved"]);fs.renameSync(retained,file);
  // Current in-memory ready with a different committed draft receipt is
  // not a durable completed status either.
  store.config(keys.asr,{...drafts.asr,resultId:null});
  assert.deepEqual([view("asr").state,view("asr").persistence],["unknown","unsaved"]);
});

test("actual queue ignored take/event INSERT rolls back own current WAV and receipt, preserves earlier takes and unrelated replacement", {timeout:30000}, async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-jobs-ignored-take-")),store=database(root),workspace=store.bootstrap({ru:false}).items[0].id;
  const responses=[],backend=http.createServer(async(req,res)=>{
    if(req.method==="GET"&&req.url.startsWith("/v1/models")){res.writeHead(200,{"content-type":"application/json"});return res.end(JSON.stringify({data:[{id:"drama3",loaded:true}]}));}
    if(req.method==="POST"&&req.url==="/v1/audio/speech"){
      for await(const chunk of req){void chunk;}
      responses.push(()=>{res.writeHead(200,{"content-type":"audio/wav","content-length":wav.length});res.end(wav);});return;
    }res.writeHead(404);res.end("{}");
  }).listen(0,"127.0.0.1");await once(backend,"listening");
  const sign=createServer().listen(0,"127.0.0.1");await once(sign,"listening");const port=sign.address().port;await new Promise(r=>sign.close(r));
  const marker=path.join(root,"swap-receipt"),app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/take-receipt-replacement.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(port),STUDIO_DATA:root,DRAMA_URL:"http://127.0.0.1:"+backend.address().port,DRAMA_BIN:"",GUPPY_TEST_TAKE_RECEIPT_SWAP:marker},stdio:["ignore","pipe","pipe"]});let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  const db=new DatabaseSync(path.join(root,"guppy.db"));
  t.after(async()=>{db.close();if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}for(const go of responses)go();backend.closeAllConnections();await new Promise(r=>backend.close(r));fs.rmSync(root,{recursive:true,force:true});});
  const base="http://127.0.0.1:"+port,req=async(url,body)=>{const r=await fetch(base+url,body===undefined?{}:{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});assert.equal(r.status,200,logs);return r.json();};
  for(let i=0;i<150;i++){try{if((await req("/api/status")).ready)break;}catch{}if(i===149)throw Error(logs);await delay(30);}
  const submit=async(copies=1)=>{const id=randomUUID();await req("/api/enqueue",{id,workspace,body:{lines:[{text:"PRIVATE_PROMPT_DO_NOT_EXPOSE",voice:""}]},copies,first:null,dest:"result"});await waitFor(()=>responses.length===1);return id;};
  const getJob=id=>JSON.parse(db.prepare("SELECT value FROM jobs WHERE id=?").get(id).value);
  let id=await submit();responses.shift()();await waitFor(()=>getJob(id).state==="done");
  let result=state(await req("/api/jobs-overview"),id),take=getJob(id).results[0].id;
  assert.deepEqual([result.state,result.persistence,result.completed,result.total],["done","saved",1,1]);
  assert.equal((await fetch(base+"/takes/"+take+".wav")).status,200);
  const file=path.join(root,"takes",take+".wav"),retained=file+".retained";fs.renameSync(file,retained);
  assert.equal((await fetch(base+"/takes/"+take+".wav")).status,404);
  assert.deepEqual([state(await req("/api/jobs-overview"),id).state,state(await req("/api/jobs-overview"),id).completed],["done",1]);
  fs.renameSync(retained,file);
  // Failure on the second take of a batch preserves the earlier committed
  // receipt and its exact WAV, rather than pretending the batch completed.
  id=await submit(2);responses.shift()();await waitFor(()=>responses.length===1&&getJob(id).results.length===1);const first=getJob(id).results[0],priorFile=path.join(root,"takes",first.id+".wav"),earlier=fs.readFileSync(priorFile),eventsBefore=db.prepare("SELECT count(*) AS n FROM events").get().n;
  const receiptError=async(job,index)=>{const response=await fetch(base+"/api/job-take",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:job,index,live:false})});assert.ok([400,409].includes(response.status));assert.equal((await response.json()).error,"Could not save generated take receipt");};
  db.exec("CREATE TRIGGER ignore_job_take BEFORE INSERT ON media WHEN NEW.kind='takes' BEGIN SELECT RAISE(IGNORE); END");responses.shift()();await waitFor(()=>getJob(id).state==="error");await receiptError(id,1);assert.deepEqual(getJob(id).results,[first]);assert.deepEqual(fs.readFileSync(priorFile),earlier);assert.equal(db.prepare("SELECT count(*) AS n FROM events").get().n,eventsBefore);assert.deepEqual(fs.readdirSync(path.join(root,"takes")).sort(),[take+".wav",first.id+".wav"].sort());
  let page=await req("/api/jobs-overview");result=state(page,id);assert.deepEqual([result.state,result.persistence,result.completed,result.total],["error","saved",1,2]);assert.equal(page.summary.total,0);assertPrivate(page);assert.equal(store.readGenerationRecovery(),null);db.exec("DROP TRIGGER ignore_job_take");
  // Refusing the matching event must also roll back its just-inserted take,
  // despite lastInsertRowid possibly still referring to another row.
  id=await submit();db.exec("CREATE TRIGGER ignore_job_event BEFORE INSERT ON events BEGIN SELECT RAISE(IGNORE); END");responses.shift()();await waitFor(()=>getJob(id).state==="error");await receiptError(id,0);assert.equal(getJob(id).results.length,0);assert.equal(store.list("takes").length,2);assert.equal(db.prepare("SELECT count(*) AS n FROM events").get().n,eventsBefore);assert.deepEqual(fs.readdirSync(path.join(root,"takes")).sort(),[take+".wav",first.id+".wav"].sort());db.exec("DROP TRIGGER ignore_job_event");
  // Swap the current pathname after the failed INSERT, before readback.
  // Never unlink the unrelated replacement or the moved original.
  id=await submit();fs.writeFileSync(marker,"replace once",{flag:"wx"});db.exec("CREATE TRIGGER ignore_job_take BEFORE INSERT ON media WHEN NEW.kind='takes' BEGIN SELECT RAISE(IGNORE); END");responses.shift()();await waitFor(()=>getJob(id).state==="error");await receiptError(id,0);const swapped=fs.readFileSync(marker+".id","utf8"),swappedPath=path.join(root,"takes",swapped+".wav");assert.equal(fs.readFileSync(swappedPath,"utf8"),"KEEP unrelated receipt replacement");assert.deepEqual(fs.readFileSync(swappedPath+".fixture-original"),wav);assert.equal((await fetch(base+"/takes/"+swapped+".wav")).status,404);assert.deepEqual(fs.readFileSync(priorFile),earlier);assert.equal(getJob(id).results.length,0);assert.equal(store.list("takes").length,2);
  const before=snapshot(root);page=await req("/api/jobs-overview");result=state(page,id);assert.deepEqual([result.state,result.persistence,result.completed,result.total],["error","saved",0,1]);assert.equal(page.summary.total,0);assertPrivate(page);assert.deepEqual(snapshot(root),before);db.exec("DROP TRIGGER ignore_job_take");
});

test("real localhost restart: persisted ready ASR missing result, isolation missing result, diar wrong model are not completed", {timeout:30000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-jobs-ready-http-")),{store,files,results}=mediaFixture(root,0),started=1715000000000;
  const ids={asr:randomUUID(),s2s:randomUUID(),diar:randomUUID()};
  store.config("asrDraft",{job:{id:ids.asr,state:"ready",time:started,modelKey:"0123456789abcdef0123",sourceId:files.asr.id,language:"ru"},sourceId:files.asr.id,resultId:null,language:"ru"});
  store.config("toolDraft:isolation",{operation:"voice-isolation",job:{id:ids.s2s,state:"ready",time:started,modelKey:"0123456789abcdef0123",sourceId:files.iso.id},sourceId:files.iso.id,resultId:randomUUID()});
  store.config("toolDraft:diar",{operation:"speaker-diarization",job:{id:ids.diar,state:"ready",time:started,modelKey:key,sourceId:files.diar.id},sourceId:files.diar.id,resultId:results.diar});
  const listener=createServer().listen(0,"127.0.0.1");await once(listener,"listening");const port=listener.address().port;await new Promise(r=>listener.close(r));
  const app=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(port),STUDIO_DATA:root,DRAMA_URL:"",DRAMA_BIN:path.join(root,"no-engine")},stdio:"ignore"});
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}fs.rmSync(root,{recursive:true,force:true});});
  const base="http://127.0.0.1:"+port;let page;
  for(let i=0;i<150;i++){try{const r=await fetch(base+"/api/jobs-overview");if(r.ok){page=await r.json();break;}}catch{}await delay(30);}
  assert.ok(page);
  for(const id of Object.values(ids)){const result=state(page,id);assert.deepEqual([result.state,result.persistence],["unknown","unconfirmed"]);}
  assert.equal((await (await fetch(base+"/api/asr")).json()).result,null);assert.equal((await fetch(base+"/api/tools/isolation")).status,404);
});
