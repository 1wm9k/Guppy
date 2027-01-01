import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash,randomUUID} from "node:crypto";
import {DatabaseSync,backup as sqliteBackup} from "node:sqlite";
import {fork} from "node:child_process";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import {toolStudio} from "../tools.mjs";
import {isolationStudio} from "../isolation.mjs";
import {similarityStudio} from "../similarity.mjs";

const key="1234567890abcdef1234",model={active:()=>key,canDetectSpeech:()=>true,canDiarize:()=>true,canIsolateVoice:()=>true,canCompareVoices:()=>true,engineId:()=>"fixture"};
const wavA=pcmWave(Buffer.alloc(32000,1),16000),wavB=pcmWave(Buffer.alloc(32000,2),16000),isolated=pcmWave(Buffer.alloc(96000,3),48000);
const embedding=Buffer.alloc(1024);embedding.writeFloatLE(1,0);
const raw={vad:{segments:[{start_sample:100,end_sample:4000,confidence:.9}]},diar:{speaker_turns:[{speaker_id:"speaker_0",start_sample:100,end_sample:4000,confidence:.9}]},s2s:{audio:isolated.toString("base64"),sample_rate:48000,channels:1},spk:{artifacts:[{id:"speaker_embedding",kind:"speaker_embedding",meta:{mime:"application/octet-stream",extension:"f32",source_family:"wespeaker",embedding_dim:"256",normalization:"l2"},payload:embedding.toString("base64")}]}};
const config={vad:"toolDraft:vad",diar:"toolDraft:diar",s2s:"toolDraft:isolation",spk:"toolDraft:similarity"};
const slot=kind=>kind==="spk"?"sourceAId":"sourceId";
const pendingLock=()=>({busy:false,queued:()=>false});
async function waitFor(fn){for(let i=0;i<200;i++){if(fn())return;await delay(5);}assert.fail("Controlled fixture timed out");}
function create(kind,root,store,lock,fetchImpl){const options={root,store,lock,models:model,base:"http://fixture",fetchImpl};return kind==="spk"?similarityStudio(options):kind==="s2s"?isolationStudio(options):toolStudio({...options,kind});}
function upload(api,kind,bytes,name,which="a",draftToken=api.status().draftToken){return api.upload({name,audio:bytes.toString("base64"),draftToken,...(kind==="spk"?{slot:which}:{})});}
function startBody(api,kind){const s=api.status();return {modelKey:key,draftToken:s.draftToken,...(kind==="spk"?{sourceAId:s.draft.sourceAId,sourceBId:s.draft.sourceBId}:{sourceId:s.draft.sourceId})};}
function start(api,kind){return api.start(startBody(api,kind));}
function overview(store,kind,api,lock){return store.jobsOverview({speech:[],files:[{task:kind,...api.jobSnapshot()}],busy:lock.busy},new URLSearchParams());}

for(const kind of ["vad","diar","s2s","spk"])test(`${kind}: live duplicate refused, exact CAS success/cancel/failure/same-source/observed ABA preserve newer owners`,async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-file-life-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const firstDB=database(root),secondDB=database(root),lock=pendingLock(),otherLock=pendingLock(),cfg=config[kind],pending=[];let calls=0;
  const fetchImpl=()=>{calls++;return new Promise(resolve=>pending.push(resolve));};
  const a=create(kind,root,firstDB,lock,fetchImpl),b=create(kind,root,secondDB,otherLock,fetchImpl);
  upload(a,kind,wavA,"Original A.wav");if(kind==="spk")upload(a,kind,wavA,"Reference.wav","b");
  const first=start(a,kind);await waitFor(()=>pending.length===1);pending.shift()(Response.json(raw[kind]));
  if(kind==="spk"){await waitFor(()=>pending.length===1);pending.shift()(Response.json(raw[kind]));}
  await waitFor(()=>!lock.busy);const prior=a.status(),priorResult=prior.result,oldId=prior.draft[slot(kind)];assert.equal(prior.draft.job.state,"ready");assert.ok(priorResult);
  const beforeNew=firstDB.config(cfg),priorTake=kind==="s2s"?a.outputBytes(priorResult.id):null;
  const newer=upload(b,kind,wavB,"New selection B.wav"),newerSaved=secondDB.config(cfg),newId=newer.draft[slot(kind)];assert.notEqual(newId,oldId);
  assert.throws(()=>upload(a,kind,wavA,"Stale upload.wav","a",prior.draftToken),/draft changed/);
  assert.throws(()=>a.select({id:priorResult.id,draftToken:prior.draftToken}),/draft changed/);
  assert.throws(()=>a.start({...startBody(a,kind),draftToken:prior.draftToken}),/draft changed/);
  for(const mode of ["success","cancel","failure","same-source","aba"]){
    const oldSelection=a.select({id:priorResult.id,draftToken:a.status().draftToken});assert.equal(oldSelection.draft[slot(kind)],oldId);
    const running=start(a,kind),runId=running.draft.job.id,owned=firstDB.config(cfg);await waitFor(()=>pending.length===1);
    const c=create(kind,root,secondDB,otherLock,fetchImpl),live=c.status();
    assert.equal(live.draft.job.state,"running");assert.equal(live.draft.job.id,runId);assert.equal(live.activeJob,null);assert.equal(live.canCancel,false);
    assert.ok(!JSON.stringify(live).includes("ownerPid")&&!JSON.stringify(live).includes("ownerToken")&&!JSON.stringify(live).includes("ownerRoot"));
    assert.deepEqual(secondDB.config(cfg),owned,"second startup may not falsely interrupt active owner");
    await assert.rejects(secondDB.fullBackup(),e=>e.status===409);assert.equal(secondDB.backupInfo().location,undefined);assert.deepEqual(secondDB.config(cfg),owned,"backup refusal must not alter live owner");
    const observed=c.jobSnapshot(),view=overview(secondDB,kind,c,otherLock),remote=view.active.items.find(row=>row.id===runId);
    assert.equal(view.summary.total,0,"a remote receipt is not a local engine slot");
    assert.equal(remote?.state,"running");assert.equal(remote?.otherInstance,true);assert.equal(remote?.live,false);
    assert.equal(remote?.persistence,"saved");assert.equal(view.fileRecent.length,0);
    // Compare the entire receipt against this Jobs SQLite snapshot. An
    // intervening revision must not certify a different selection/owner.
    secondDB.config(cfg,{...owned,revision:randomUUID()});
    const raced=secondDB.jobsOverview({speech:[],files:[{task:kind,...observed}],busy:false},new URLSearchParams());
    assert.equal(raced.active.items[0]?.otherInstance,undefined);secondDB.config(cfg,owned);
    const inputCount=secondDB.list("tool-inputs").length;
    assert.throws(()=>upload(c,kind,wavB,"Refused while owner live.wav"),/in progress/);
    assert.throws(()=>c.select({id:priorResult.id,draftToken:live.draftToken}),/in progress/);
    assert.throws(()=>start(c,kind),/in progress/);assert.throws(()=>c.cancel({id:runId,draftToken:live.draftToken}),/Unknown/);
    assert.equal(secondDB.list("tool-inputs").length,inputCount);assert.deepEqual(secondDB.config(cfg),owned);
    // Explicit competing SQLite writer simulates a newer committed selection
    // (legacy process, recovery, or data writer). Normal current duplicates
    // are already refused above. This also covers a changed revision on the
    // SAME source with an existing valid result/job ID other than runId.
    const expected={...(mode==="same-source"?beforeNew:newerSaved),revision:randomUUID()};
    secondDB.config(cfg,expected);
    const snapshot=a.status(),activeRow=overview(firstDB,kind,a,lock).active.items[0];
    assert.equal(snapshot.draft[slot(kind)],expected[slot(kind)]);assert.equal(snapshot.activeJob.id,runId);assert.equal(activeRow.id,runId);assert.equal(activeRow.state,"running");assert.equal(activeRow.persistence,"unsaved");assert.equal(lock.busy,true);
    assert.equal(a.jobSnapshot().activeDraftToken,null);assert.equal(a.jobSnapshot().resultId,null);
    if(mode==="aba")secondDB.config(cfg,owned); // already observed conflict; old run cannot reacquire it
    if(mode==="cancel"||mode==="same-source"){
      const cancelled=a.cancel({id:runId,draftToken:running.draftToken});assert.equal(cancelled.activeJob.state,"cancelling");assert.equal(cancelled.canCancel,false);assert.equal(lock.busy,true);
      assert.deepEqual(secondDB.config(cfg),expected);const page=overview(firstDB,kind,a,lock);assert.equal(page.summary.cancelling,1);assert.equal(page.active.items[0].id,runId);assert.equal(page.active.items[0].persistence,"unsaved");assert.equal(page.active.items[0].state,"cancelling");
    }
    const oldCalls=calls;pending.shift()(mode==="failure"?Response.json({error:{message:"Controlled failure"}},{status:500}):Response.json(raw[kind]));
    await waitFor(()=>!lock.busy);assert.equal(calls,oldCalls,"detached similarity must not start another native request");assert.equal(pending.length,0);
    if(mode==="aba"){
      assert.deepEqual(secondDB.config(cfg),owned,"old response must not write even if exact earlier JSON was restored");
      const recovered=a.status();assert.equal(recovered.draft.job.state,"error");assert.equal(recovered.result.id,priorResult.id);
    }else{
      assert.deepEqual(secondDB.config(cfg),expected,"late response/cancel must never replace newer selection");
      const after=a.status();assert.equal(after.activeJob,null);assert.equal(after.draft[slot(kind)],expected[slot(kind)]);
      const page=overview(firstDB,kind,a,lock);assert.equal(page.summary.total,0);assert.equal(page.active.total,0);
      if(mode==="same-source"){assert.equal(page.fileRecent[0].id,beforeNew.job.id);assert.equal(page.fileRecent[0].state,"done");assert.equal(page.fileRecent[0].persistence,"saved");}
    }
    assert.equal(secondDB.list("tool-results").length,1);assert.deepEqual(secondDB.read("tool-results",priorResult.id),priorResult);
    if(kind==="s2s"){assert.equal(secondDB.list("tool-outputs").length,1);assert.deepEqual(a.outputBytes(priorResult.id),priorTake);}
    assert.deepEqual(fs.readFileSync(path.join(root,"tool-inputs",oldId+".wav")),wavA);assert.deepEqual(fs.readFileSync(path.join(root,"tool-inputs",newId+".wav")),wavB);
  }
  t.diagnostic("All 5 exact competing-selection cases plus live duplicate/read-only refusal, stale client tokens, old Jobs/cancel ownership and original bytes passed");
});

test("real separate process: refuse live backup, recover legacy copied root, and restore portable settled backup independently",{timeout:30000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-file-life-process-")),restored=root+"-restored",portable=root+"-portable";let child;
  t.after(async()=>{if(child&&child.exitCode===null&&child.signalCode===null){child.kill();await once(child,"exit");}fs.rmSync(root,{recursive:true,force:true});fs.rmSync(restored,{recursive:true,force:true});fs.rmSync(portable,{recursive:true,force:true});});
  const oldStore=database(root),good=await oldStore.fullBackup(),backups=path.join(root,"backups"),names=()=>fs.readdirSync(backups).sort();
  const sha=f=>createHash("sha256").update(fs.readFileSync(f)).digest("hex"),previous=names(),beforeHashes=["guppy.db","complete.txt"].map(f=>sha(path.join(good,f)));
  child=fork(fileURLToPath(new URL("./fixtures/file-task-lifecycle-process.mjs",import.meta.url)),[root],{stdio:["ignore","pipe","pipe","ipc"]});
  const messages=[];child.on("message",m=>messages.push(m));
  const next=async kind=>{await waitFor(()=>messages.some(m=>m.kind===kind));return messages.splice(messages.findIndex(m=>m.kind===kind),1)[0];};
  const initial=await next("running"),store=database(root),lock=pendingLock(),b=create("vad",root,store,lock,()=>assert.fail("Second process inference forbidden"));
  const before=store.config(config.vad),snapshot=b.status();assert.equal(snapshot.draft.job.id,initial.id);assert.equal(snapshot.draft.job.state,"running");assert.equal(snapshot.activeJob,null);assert.equal(snapshot.canCancel,false);assert.deepEqual(store.config(config.vad),before);
  assert.throws(()=>upload(b,"vad",wavB,"Refused live owner.wav"),/in progress/);
  await assert.rejects(store.fullBackup(),e=>e.status===409);assert.deepEqual(names(),previous);assert.equal(store.backupInfo().location,good);assert.deepEqual(store.config(config.vad),before);
  assert.deepEqual(["guppy.db","complete.txt"].map(f=>sha(path.join(good,f))),beforeHashes);
  // Earlier versions allowed active drafts in complete-marked snapshots. Build
  // that legacy fixture directly with SQLite backup (not fullBackup), so the
  // previous copied-root owner recovery regression remains covered.
  const legacy=path.join(backups,"Guppy-9999999999999");fs.mkdirSync(legacy);const legacySource=new DatabaseSync(path.join(root,"guppy.db"),{readOnly:true});
  try{await sqliteBackup(legacySource,path.join(legacy,"guppy.db"));}finally{legacySource.close();}
  fs.cpSync(path.join(root,"tool-inputs"),path.join(legacy,"tool-inputs"),{recursive:true});fs.writeFileSync(path.join(legacy,"complete.txt"),new Date().toISOString());
  assert.equal(store.backupInfo().location,good);assert.ok(fs.existsSync(path.join(legacy,"complete.txt")));
  fs.cpSync(legacy,restored,{recursive:true});assert.ok(fs.existsSync(path.join(restored,"complete.txt")));
  const restoredDB=database(restored),restoredTool=create("vad",restored,restoredDB,pendingLock(),()=>assert.fail("No inference from restored fixture"));
  assert.equal(restoredTool.status().draft.job.id,initial.id);assert.equal(restoredTool.status().draft.job.state,"error");assert.match(restoredTool.status().draft.job.error,/interrupted/);
  assert.equal(upload(restoredTool,"vad",wavB,"Restored root independent.wav").draft.job,null);assert.deepEqual(store.config(config.vad),before);
  child.send({action:"finish"});const finished=await next("ready");assert.equal(b.status().result.id,finished.id);assert.equal(b.status().draft.job.state,"ready");
  const settled=store.config(config.vad),safe=await store.fullBackup();assert.equal(store.backupInfo().location,safe);assert.notEqual(safe,good);fs.cpSync(safe,portable,{recursive:true});
  const portableDB=database(portable),portableTool=create("vad",portable,portableDB,pendingLock(),()=>assert.fail("No inference from portable fixture"));
  assert.equal(portableTool.status().draft.job.state,"ready");assert.equal(portableTool.status().result.id,finished.id);assert.equal(portableTool.status().activeJob,null);assert.equal(child.exitCode,null);
  assert.deepEqual(fs.readFileSync(path.join(portable,"tool-inputs",settled.sourceId+".wav")),wavA);
  assert.equal(upload(portableTool,"vad",wavB,"Portable root independent.wav").draft.job,null);assert.deepEqual(store.config(config.vad),settled);
  child.send({action:"start"});const abandoned=await next("running");assert.equal(b.status().draft.job.id,abandoned.id);assert.equal(b.status().draft.job.state,"running");
  child.send({action:"cancel"});await next("cancelling");
  const remote=overview(store,"vad",b,lock);assert.equal(remote.summary.total,0);
  assert.equal(remote.active.items[0]?.id,abandoned.id);assert.equal(remote.active.items[0]?.state,"cancelling");
  assert.equal(remote.active.items[0]?.otherInstance,true);assert.equal(remote.active.items[0]?.live,false);
  child.send({action:"exit"});await once(child,"exit");assert.equal(b.status().draft.job.id,abandoned.id);assert.equal(b.status().draft.job.state,"error");assert.equal(b.status().result.id,finished.id);
  t.diagnostic("Separate Node owner PID + root receipt refuses nonportable live backup; legacy copied-root recovery and settled portable restore are independent; only abandoned source draft recovered");
});
