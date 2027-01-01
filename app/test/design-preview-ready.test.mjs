import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {generationRecovery} from "../tts/generation-recovery.mjs";
import {generationQueue} from "../queue.mjs";
const key="1234567890abcdef1234",error="Design preview model readiness changed; load the model and retry";
async function wait(fn){for(let i=0;i<400;i++){const value=fn();if(value)return value;await delay(5);}throw Error("Queue fixture timeout");}
function fixture(t,{busy=false,afterFirst,heldStatus=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-design-ready-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),workspace=store.bootstrap({ru:false}).items[0].id,lock={busy},calls=[];let phase="ready",receipt=randomUUID(),release,hold=heldStatus;
  const models={status:async()=>{if(hold){hold=false;await new Promise(r=>release=r);}return {phase,active:key};},canRender:()=>phase==="ready",streaming:()=>false,
    requireDesignPreviewReady(id,token){if(phase!=="ready"||id!==key||token!==receipt)throw Object.assign(Error(error),{status:409});},
    async action(action){calls.push(action.action);assert.equal(action.action,"load");phase="ready";receipt=randomUUID();}};
  const render=async(body,emit,trial,ref,commit,signal,cancel)=>{calls.push("render");if(cancel.designPreviewReceipt!==undefined)models.requireDesignPreviewReady(body.modelKey,cancel.designPreviewReceipt);const take=commit({id:randomUUID(),time:1,modelKey:key,lines:body.lines,description:body.description});afterFirst?.(change,calls);return take;};
  const q=generationQueue(store,models,render,lock,{recovery:generationRecovery(store)});
  function change(next="idle"){phase=next;receipt=randomUUID();}
  const body=(over={})=>({id:randomUUID(),workspace,body:{modelKey:key,description:"Controlled design",lines:[{voice:"",text:"Technical text"}]},copies:1,first:null,dest:"preview",...over});
  const readyBody=(over={})=>body({readyOnly:true,readyReceipt:receipt,...over});
  const state=id=>store.readJob(id)?.state;const submit=b=>{q.submit(b);return b.id;};
  return {root,store,workspace,lock,calls,models,q,change,body,readyBody,state,submit,get receipt(){return receipt;},get release(){return release;}};
}
test("ready-only admission requires a current exact receipt and compatible job shape, stale/idle/ABA has no job or native call",t=>{
  const f=fixture(t),stale=f.readyBody();f.change("idle");assert.throws(()=>f.q.submit(stale),e=>e.status===409&&e.message===error);assert.equal(f.store.readJob(stale.id),null);
  f.change("ready");assert.throws(()=>f.q.submit(stale),e=>e.status===409&&e.message===error);assert.equal(f.store.readJob(stale.id),null);
  for(const changed of [{readyReceipt:undefined},{readyReceipt:"bad"},{dest:"result"},{retry:randomUUID()},{tracks:[]},{body:{modelKey:key,description:"",lines:[{text:"A"}]}},{readyOnly:false}]){const b=f.readyBody(changed);assert.throws(()=>f.q.submit(b),/Invalid job/);assert.equal(f.store.readJob(b.id),null);}
  assert.deepEqual(f.calls,[]);assert.equal(f.store.list("takes").length,0);
});
test("ready-only waiting job becoming idle or changing load epoch fails without load/render; valid fresh preview and legacy idle queue still work",async t=>{
  const f=fixture(t,{busy:true});const waiting=f.readyBody(),id=f.submit(waiting);assert.equal(f.store.readJob(id).readyReceipt,waiting.readyReceipt);f.change("idle");f.lock.busy=false;f.q.resume();await wait(()=>f.state(id)==="error");assert.equal(f.store.readJob(id).error,error);assert.deepEqual(f.calls,[]);assert.deepEqual(f.store.readJob(id).results,[]);
  f.change("ready");f.lock.busy=true;const aba=f.submit(f.readyBody());f.change("ready");f.lock.busy=false;f.q.resume();await wait(()=>f.state(aba)==="error");assert.deepEqual(f.calls,[]);
  const success=f.submit(f.readyBody());await wait(()=>f.state(success)==="done");assert.deepEqual(f.calls,["render"]);assert.equal(f.store.readJob(success).results.length,1);
  f.change("idle");const legacy=f.submit(f.body());await wait(()=>f.state(legacy)==="done");assert.deepEqual(f.calls,["render","load","render"]);assert.equal(f.store.readJob(legacy).readyOnly,undefined);
});
test("ready-only status overlap after claim rejects before renderer; process restart old waiting receipt never reloads",async t=>{
  const f=fixture(t,{heldStatus:true});const id=f.submit(f.readyBody());await wait(()=>f.release);f.change("idle");f.release();await wait(()=>f.state(id)==="error");assert.deepEqual(f.calls,[]);assert.deepEqual(f.store.readJob(id).results,[]);
  const pending=f.readyBody();f.store.saveJob({...pending,workspaceName:"Old job",ids:[],results:[],total:1,state:"waiting"},true);f.change("ready");const restarted=database(f.root),r=generationQueue(restarted,f.models,()=>{throw Error("Unexpected native render")},{busy:false},{recovery:generationRecovery(restarted)});r.restore();await wait(()=>restarted.readJob(pending.id).state==="error");assert.equal(restarted.readJob(pending.id).error,error);assert.deepEqual(f.calls,[]);assert.equal(restarted.list("takes").length,0);
});
test("ready-only checks every take: a later unavailable load retains prior committed take but never issues another render",async t=>{
  const f=fixture(t,{afterFirst:(change)=>change("idle")});const id=f.submit(f.readyBody({copies:2}));await wait(()=>f.state(id)==="error");assert.deepEqual(f.calls,["render"]);assert.equal(f.store.readJob(id).results.length,1);assert.equal(f.store.list("takes").length,1);assert.equal(f.store.readJob(id).error,error);
});
