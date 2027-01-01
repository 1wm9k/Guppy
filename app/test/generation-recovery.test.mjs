import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {DatabaseSync} from "node:sqlite";
import {generationRecovery,generationRecoveryKey} from "../tts/generation-recovery.mjs";
import {generationQueue} from "../queue.mjs";
const wait=async fn=>{for(let i=0;i<200;i++){const value=fn();if(value)return value;await delay(10);}throw Error("Recovery fixture timeout");};
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-stop-recovery-unit-")),store=database(root),workspace=store.bootstrap({ru:false}).items[0].id;t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,store,workspace};}
const job=(id,workspace)=>({id,workspace,workspaceName:"Fixture",state:"waiting",body:{lines:[{text:"Original controlled speech"}]},copies:1,first:null,dest:"result",ids:[],results:[],total:1});
const models={status:async()=>({phase:"ready"}),canRender:()=>true,streaming:()=>false};
const nothing=()=>{throw Error("Unexpected inference");};

test("managed owner death is uncertainty, not native settlement; live foreign owner cannot be acknowledged; no cross-process kill or automatic retry",{timeout:10000},async t=>{
  const {root,store,workspace}=fixture(t),id=randomUUID(),entry=job(id,workspace);store.saveJob(entry);
  const dbURL=new URL("../database.mjs",import.meta.url).href,recoveryURL=new URL("../tts/generation-recovery.mjs",import.meta.url).href;
  // This child stands for the owning Guppy process, with a managed-tagged
  // durable lease. No real engine is launched/killed in this crash fixture.
  const source=`import {database} from ${JSON.stringify(dbURL)};import {generationRecovery} from ${JSON.stringify(recoveryURL)};const s=database(${JSON.stringify(root)}),r=generationRecovery(s),j=${JSON.stringify(entry)};s.transaction(()=>{const l=r.acquire(j.id);s.saveJob({...j,state:'running',generationProtocol:1,nativeInFlight:l.id,stop:true,stopMode:'now'},true);});console.log('owned');setInterval(()=>{},1000);`;
  const child=spawn(process.execPath,["--input-type=module","-e",source],{stdio:["ignore","pipe","pipe"]});let out="";child.stdout.on("data",b=>out+=b);t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill("SIGKILL");await once(child,"exit");}});await wait(()=>out.includes("owned"));
  const second=database(root),r=generationRecovery(second),active=r.status();assert.equal(active.active,true);assert.equal(active.kind,"managed");assert.equal(active.jobId,id);assert.throws(()=>r.acknowledge({id:active.id,confirm:true}),/stop could not be confirmed/);assert.equal(child.exitCode,null);assert.equal(r.foreignLive(id),true);
  assert.throws(()=>second.transaction(()=>r.acquire(randomUUID())),/stop could not be confirmed/);assert.equal(store.readGenerationRecovery().id,active.id);
  child.kill("SIGKILL");await once(child,"exit");const uncertain=r.status();assert.deepEqual(uncertain,{id:active.id,kind:"managed",jobId:id,time:active.time});assert.ok(r.blocked());
  const restored=generationRecovery(database(root)),q=generationQueue(second,models,nothing,{busy:false},{recovery:restored});q.restore();await delay(30);assert.equal(store.readJob(id).state,"error");assert.equal(store.readJob(id).results.length,0);assert.deepEqual(restored.status(),uncertain);assert.throws(()=>restored.acknowledge({id:randomUUID(),confirm:true}));assert.deepEqual(restored.acknowledge({id:uncertain.id,confirm:true}),{recovered:true});assert.equal(restored.blocked(),false);assert.equal(store.readGenerationRecovery(),null);assert.equal(store.readJob(id).state,"error");
});
test("two local queue instances cannot duplicate the same restored job or erase its committed receipt",async t=>{
  const {root,store,workspace}=fixture(t),other=database(root),r1=generationRecovery(store),r2=generationRecovery(other),id=randomUUID(),calls=[];let release;
  const render=async(body,emit,trial,ref,commit)=>{calls.push(body);await new Promise(r=>release=r);return commit({id:randomUUID(),time:Date.now(),lines:body.lines,metrics:{duration:1,elapsed:1,rtf:1}});};
  const q1=generationQueue(store,models,render,{busy:false},{recovery:r1}),q2=generationQueue(other,models,render,{busy:false},{recovery:r2});q1.submit({...job(id,workspace),interruptible:true});q2.restore();await wait(()=>calls.length===1);assert.equal(r1.status()?.active,true);assert.throws(()=>q1.stop(id,"now"),/Job changed/);assert.equal(store.readJob(id).state,"running");assert.equal(store.readJob(id).stop,undefined);release();await wait(()=>store.readJob(id).state==="done");const result=store.readJob(id).results[0];q1.resume();await delay(50);assert.equal(calls.length,1);assert.equal(store.list("takes").length,1);assert.deepEqual(store.readJob(id).results,[result]);let answer;q1.subscribe({id,index:0,live:false},{},v=>answer=v);assert.equal(answer.id,result.id);assert.equal(r1.status(),null);
});
test("a legacy persisted running stop stays unconfirmed across startup; malformed/oversize receipt fails closed instead of preventing startup",async t=>{
  const {root,store,workspace}=fixture(t),id=randomUUID();store.saveJob({...job(id,workspace),state:"running",stop:true,stopMode:"now"});const r=generationRecovery(store,{external:true}),q=generationQueue(store,models,nothing,{busy:false},{recovery:r});q.restore();assert.equal(store.readJob(id).state,"error");const gate=r.status();assert.equal(gate.kind,"external");assert.equal(gate.jobId,id);assert.deepEqual(generationRecovery(database(root),{external:true}).status(),gate);r.acknowledge({id:gate.id,confirm:true});
  store.config(generationRecoveryKey,"bad".repeat(2000));const broken=generationRecovery(store);assert.equal(broken.status().kind,"unknown");assert.ok(broken.blocked());assert.throws(()=>store.transaction(()=>broken.acquire(randomUUID())));
  const bad=broken.status();assert.throws(()=>broken.acknowledge({id:randomUUID(),confirm:true}));assert.deepEqual(broken.acknowledge({id:bad.id,confirm:true}),{recovered:true});assert.equal(store.readGenerationRecovery(),null);
});

test("explicit recovery after failed terminal SQLite write retires exact unresolved row atomically, retaining committed receipts", t=>{
  const {root,store,workspace}=fixture(t),id=randomUUID(),r=generationRecovery(store,{external:true}),entry=job(id,workspace),saved={id:randomUUID(),cursor:1};let lease;
  store.transaction(()=>{lease=r.acquire(id);store.saveJob({...entry,state:"running",total:2,results:[saved],generationProtocol:1,nativeInFlight:lease.id,stop:true,stopMode:"now"},true);});
  const db=new DatabaseSync(path.join(root,"guppy.db"));try{
    db.exec("CREATE TRIGGER refusal BEFORE INSERT ON config WHEN NEW.key='generationStopRecovery' BEGIN SELECT RAISE(IGNORE); END");
    assert.throws(()=>store.transaction(()=>r.unconfirmed(lease)),/stop could not be confirmed/);r.failed(lease);const gate=r.status();assert.equal(gate.id,lease.id);assert.equal(store.readJob(id).state,"running");assert.throws(()=>r.acknowledge({id:gate.id,confirm:true}));assert.equal(store.readJob(id).state,"running","failing receipt clear rolls back job retirement");
    db.exec("DROP TRIGGER refusal");assert.deepEqual(r.acknowledge({id:gate.id,confirm:true}),{recovered:true});assert.equal(store.readGenerationRecovery(),null);const old=store.readJob(id);assert.equal(old.state,"error");assert.equal(old.nativeInFlight,null);assert.deepEqual(old.results,[saved]);assert.equal(generationRecovery(database(root),{external:true}).status(),null);
  }finally{db.close();}
});

test("stale unfinished snapshot cannot create a recovery barrier or overwrite another instance's terminal row",t=>{
  const {root,store,workspace}=fixture(t),id=randomUUID(),other=database(root),stale={...job(id,workspace),state:"running",stop:true,stopMode:"now"};store.saveJob(stale);const actualUnfinished=other.unfinished;
  const terminal={...stale,state:"stopped"};let supplied=false;other.unfinished=()=>{if(supplied)return actualUnfinished();supplied=true;const snapshot=actualUnfinished();store.saveJob(terminal,true);return snapshot;};
  const r=generationRecovery(other),q=generationQueue(other,models,nothing,{busy:false},{recovery:r});q.restore();assert.deepEqual(store.readJob(id),terminal);assert.equal(r.status(),null);assert.equal(store.readGenerationRecovery(),null);assert.deepEqual(q.active(),[]);
});
