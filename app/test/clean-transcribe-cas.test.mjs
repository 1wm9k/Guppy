import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {mediaFixture} from "./fixtures/media-library-state.mjs";
import {asrStudio} from "../asr.mjs";
import {jobsSummary} from "../jobs-overview.mjs";

const modelKey="1234567890abcdef1234";
function fixture(t,kind="tool-outputs"){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-recipe-cas-")),f=mediaFixture(root,0),lock={busy:false,queued:()=>false};
  // Distinct real SQLite connection, not a fake store or a same-process
  // service mutation. Commit a newer valid selection while the old native
  // HTTP response is deliberately held open.
  const writer=new DatabaseSync(path.join(root,"guppy.db"));
  writer.exec("PRAGMA busy_timeout=5000");t.after(()=>{writer.close();fs.rmSync(root,{recursive:true,force:true});});
  const raw=()=>writer.prepare("SELECT value FROM config WHERE key='asrDraft'").get().value;
  const saved=()=>JSON.parse(raw());
  const rows=()=>writer.prepare("SELECT kind,id,value FROM media ORDER BY kind,id").all();
  const files=()=>["asr-inputs","tool-inputs","tool-outputs"].map(k=>fs.readdirSync(path.join(root,k)).sort());
  let response,calls=0;
  const service=asrStudio({root,store:f.store,models:{active:()=>modelKey,canTranscribe:()=>true,engineId:()=>"fixture"},base:"http://127.0.0.1:12345",lock,
    fetchImpl:()=>new Promise((resolve,reject)=>{calls++;response={resolve,reject};})});
  service.select({id:f.results.asr});
  if(kind==="tool-outputs"){
    const output=f.store.read("tool-outputs",f.files.output.id);
    service.useIsolated({outputId:output.id,sha:output.sha,size:output.size,selectionToken:service.selection().token});
  }
  service.language({language:"en"});
  const args={...(kind==="tool-outputs"?{sourceKind:kind}:{}),sourceId:service.status().source.id,modelKey,language:"en"};
  function writeNewer({otherOwner=false,keepJobId=false,keepResult=false,jobState="ready"}={}){
    const previous=saved(),draft=otherOwner?{...previous,sourceKind:"asr-inputs",sourceId:f.files.asr.id,sourceReceipt:null,sourceName:null}:previous;
    const sourceName=draft.sourceKind==="tool-outputs"?f.store.read("tool-results",draft.sourceId).sourceName:f.store.read("asr-inputs",draft.sourceId).name;
    const item={id:randomUUID(),task:"asr",family:"tinyasr",variant:"EN-RU-UK",modelKey,sourceKind:draft.sourceKind,sourceId:draft.sourceId,...(draft.sourceKind==="tool-outputs"?{sourceReceipt:draft.sourceReceipt}:{}),sourceName,requestLanguage:"ru",time:Date.now(),text:"Newer writer transcript"};
    const newer={...draft,language:"ru",resultId:keepResult?draft.resultId:item.id,job:{id:keepJobId?previous.job.id:randomUUID(),state:jobState,time:Date.now(),modelKey,language:"ru",sourceKind:draft.sourceKind,sourceId:draft.sourceId,...(draft.sourceKind==="tool-outputs"?{sourceReceipt:draft.sourceReceipt}:{})}};
    writer.exec("BEGIN IMMEDIATE");try{
      if(!keepResult)writer.prepare("INSERT INTO media VALUES (?,?,?,?)").run("transcripts",item.id,item.time,JSON.stringify(item));
      writer.prepare("INSERT OR REPLACE INTO config VALUES ('asrDraft',?)").run(JSON.stringify(newer));writer.exec("COMMIT");
    }catch(error){writer.exec("ROLLBACK");throw error;}
    return {newer,raw:raw(),rows:rows(),files:files()};
  }
  function assertUnchanged(snapshot){
    assert.equal(raw(),snapshot.raw,"newer persisted draft bytes unchanged");assert.deepEqual(rows(),snapshot.rows,"no orphan result or altered owner");assert.deepEqual(files(),snapshot.files,"no copies or file mutations");
    assert.deepEqual(service.status().draft,snapshot.newer);assert.equal(service.status().result?.id??null,snapshot.newer.resultId);assert.equal(service.status().source.id,snapshot.newer.sourceId);
  }
  function start(){const value=service.start(args);assert.equal(lock.busy,true);assert.ok(response);return value.draft.job.id;}
  async function finish(failure=false){const r=response;response=null;if(failure)r.reject(Error("Synthetic native transport failure"));else r.resolve(Response.json({text:"Old response must not be published"}));for(let i=0;i<200&&lock.busy;i++)await delay(5);assert.equal(lock.busy,false);assert.equal(service.jobSnapshot().activeId,null);}
  function restoreDraft(previous){
    writer.prepare("INSERT OR REPLACE INTO config VALUES ('asrDraft',?)").run(JSON.stringify(previous));
    return {newer:previous,raw:raw(),rows:rows(),files:files()};
  }
  function overview(){
    const entries=[{task:"asr",...service.jobSnapshot()}],before={raw:raw(),rows:rows(),files:files()};
    const page=f.store.jobsOverview({speech:[],files:entries,busy:lock.busy},new URLSearchParams());
    // Same projection used by /api/status (not a second invented count).
    const summary=jobsSummary([],entries,lock.busy),counts=({observedAt,...rest})=>rest;
    assert.deepEqual(counts(page.summary),counts(summary));
    assert.deepEqual({raw:raw(),rows:rows(),files:files()},before,"Jobs observation is read-only");
    for(const privateField of ["activeDraftToken","sourceId","sourceReceipt","Newer writer transcript"])assert.ok(!JSON.stringify(page).includes(privateField),privateField);
    return page;
  }
  function activeProjection(id,state,persistence){
    const snap=service.jobSnapshot();assert.equal(snap.activeId,id);assert.equal(snap.job.id,id);assert.equal(snap.job.state,state);
    assert.equal(snap.job.sourceId,args.sourceId);assert.equal(snap.job.sourceKind,kind);assert.equal(snap.resultId,null);
    const page=overview(),row=page.active.items[0];assert.equal(page.active.total,1);assert.equal(page.fileRecent.length,0);
    assert.deepEqual([row.id,row.state,row.persistence,row.live,row.modelKey],[id,state,persistence,true,modelKey]);
    const name=kind==="tool-outputs"?f.store.read("tool-results",args.sourceId).sourceName:f.store.read("asr-inputs",args.sourceId).name;
    assert.equal(row.name,name);assert.equal(row.sourceKind,kind==="tool-outputs"?kind:undefined);
    assert.equal(page.summary.running,state==="running"?1:0);assert.equal(page.summary.cancelling,state==="cancelling"?1:0);assert.equal(page.summary.total,1);
  }
  function recentProjection(newer){
    const page=overview();assert.equal(page.active.total,0);assert.equal(page.summary.total,0);assert.equal(page.fileRecent.length,1);
    const row=page.fileRecent[0];assert.deepEqual([row.id,row.state,row.persistence,row.live],[newer.newer.job.id,"done","saved",false]);
    assert.equal(row.sourceKind,newer.newer.sourceKind==="tool-outputs"?"tool-outputs":undefined);
  }
  return {service,lock,args,writeNewer,assertUnchanged,start,finish,saved,restoreDraft,activeProjection,recentProjection,calls:()=>calls};
}

test("same-owner newer persisted draft/job/result cannot be replaced by stale ASR start",t=>{
  const f=fixture(t),newer=f.writeNewer({jobState:"running"});
  assert.throws(()=>f.service.start(f.args),/draft changed/);f.assertUnchanged(newer);assert.equal(f.calls(),0);assert.equal(f.lock.busy,false);
  // After resynchronization, the actual newer job remains in progress;
  // the old process may not take its place merely because it has no task.
  assert.throws(()=>f.service.start(f.args),/in progress/);f.assertUnchanged(newer);assert.equal(f.calls(),0);
});

test("stale cleaned ASR cancellation cannot replace a newer ordinary recording/result",async t=>{
  const f=fixture(t),old=f.start();f.activeProjection(old,"running","saved");
  const newer=f.writeNewer({otherOwner:true});f.activeProjection(old,"running","unsaved");
  const cancelled=f.service.cancel({id:old});assert.deepEqual(cancelled.draft,newer.newer);f.assertUnchanged(newer);
  assert.equal(f.lock.busy,true);f.activeProjection(old,"cancelling","unsaved");assert.throws(()=>f.service.start(f.args),/in progress|Busy/);
  await f.finish();f.assertUnchanged(newer);f.recentProjection(newer);assert.equal(f.calls(),1);
});

test("stale same-owner cancellation with changed result and same job ID leaves newer draft intact",async t=>{
  const f=fixture(t),old=f.start(),newer=f.writeNewer({keepJobId:true});
  assert.equal(newer.newer.job.id,old);assert.equal(newer.newer.sourceId,f.args.sourceId);
  f.service.cancel({id:old});f.assertUnchanged(newer);assert.equal(f.lock.busy,true);f.activeProjection(old,"cancelling","unsaved");await f.finish(true);f.assertUnchanged(newer);f.recentProjection(newer);
});

test("cancel first, then a later writer replaces the cancelling draft; terminal cancellation cannot clobber it",async t=>{
  const f=fixture(t),old=f.start();assert.equal(f.service.cancel({id:old}).draft.job.state,"cancelling");assert.equal(f.saved().job.state,"cancelling");assert.equal(f.lock.busy,true);f.activeProjection(old,"cancelling","saved");
  const newer=f.writeNewer({keepJobId:true,jobState:"running"});f.activeProjection(old,"cancelling","unsaved");await f.finish();f.assertUnchanged(newer);
});

test("late successful result cannot replace same-owner newer draft, even with its former job ID",async t=>{
  const f=fixture(t),old=f.start(),newer=f.writeNewer({keepJobId:true,jobState:"running"});assert.equal(newer.newer.job.id,old);
  await f.finish();f.assertUnchanged(newer);
});

test("late native error cannot replace same-owner newer draft with former job ID and changed result",async t=>{
  const f=fixture(t),old=f.start(),newer=f.writeNewer({keepJobId:true,jobState:"running"});assert.equal(newer.newer.job.id,old);
  await f.finish(true);f.assertUnchanged(newer);
});

test("legacy original-only ASR also retains a newer draft on cancellation without changing its request contract",async t=>{
  const f=fixture(t,"asr-inputs"),old=f.start(),newer=f.writeNewer({keepJobId:true});
  f.service.cancel({id:old});f.assertUnchanged(newer);assert.equal(f.lock.busy,true);await f.finish();f.assertUnchanged(newer);
});


test("an observed ownership conflict permanently detaches the old run, even if an earlier draft later reappears",async t=>{
  const f=fixture(t),old=f.start(),earlier=f.saved(),newer=f.writeNewer({otherOwner:true});
  f.service.cancel({id:old});f.assertUnchanged(newer);assert.equal(f.lock.busy,true);
  const restored=f.restoreDraft(earlier);await f.finish();f.assertUnchanged(restored);
});


test("Jobs compares the entire active ASR draft receipt, not just equal persisted job metadata",async t=>{
  const f=fixture(t),old=f.start(),earlier=f.saved();f.activeProjection(old,"running","saved");
  const written=f.writeNewer({keepJobId:true,jobState:"running"});
  // The actual job JSON now matches byte-for-byte; only the newer selected
  // result/language differ. This is not a receipt for the active attempt.
  const newer=f.restoreDraft({...written.newer,job:earlier.job});assert.deepEqual(f.saved().job,earlier.job);
  f.activeProjection(old,"running","unsaved");f.service.cancel({id:old});f.assertUnchanged(newer);f.activeProjection(old,"cancelling","unsaved");
  await f.finish();f.assertUnchanged(newer);
});
