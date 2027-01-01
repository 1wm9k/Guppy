import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {randomUUID} from "node:crypto";
import {setImmediate as tick} from "node:timers/promises";
import {generationQueue} from "../queue.mjs";
function fixture(transport="task_sse",options={}){
  const takes=new Map(),jobs=new Map(),workspace=randomUUID(),id=randomUUID();
  const store={getProject:()=>({name:"Test",lines:[],resultList:[]}),saveJob:j=>jobs.set(j.id,structuredClone(j)),transaction:fn=>fn(),save:(k,t)=>takes.set(t.id,t),record:()=>1,read:(k,id)=>takes.get(id)};
  const models={status:async()=>({phase:"ready",active:"active"}),canRender:()=>true,streaming:()=>true,streamingTransport:()=>transport};
  const renders=[];let emit,finish,requested;
  const started=()=>new Promise(r=>requested=r);
  const q=generationQueue(store,models,async (body,publish,trial,ref,commit)=>{renders.push(body);emit=publish;const failure=await new Promise(r=>{finish=r;requested?.();requested=undefined;});if(failure)throw Error(failure);return commit({id:randomUUID()});},{busy:false},options);
  const submit=async(copies=1)=>{const wait=started();q.submit({id,workspace,body:{modelKey:"active",lines:[{text:"Hello"}]},copies,first:1,dest:"result"});await wait;};
  const subscribe=(index=0,live=true)=>{const res=new EventEmitter(),parts=[];let stream=false,ended=false,resolve;const done=new Promise(r=>resolve=r);res.writeHead=()=>stream=true;res.write=s=>parts.push(JSON.parse(s));res.end=()=>{ended=true;resolve();};q.subscribe({id,index,live},res,(data,status)=>{parts.push({json:data,status});res.end();});return {parts,done,res,get stream(){return stream;},get ended(){return ended;}};};
  return {q,submit,subscribe,renders,emit:p=>emit(p),finish:err=>finish(err),started,takes,jobs,id};
}
const part=value=>({pcm:Buffer.from([value,0]).toString("base64"),rate:24000,channels:1});
test("task SSE late subscribe replays ordered bounded prefix, then receives current events exactly once",async()=>{
  const x=fixture();await x.submit();const early=x.subscribe();x.emit(part(1));x.emit(part(2));const late=x.subscribe();assert.equal(late.stream,true);assert.deepEqual(late.parts,[part(1),part(2)]);x.emit(part(3));x.finish();await Promise.all([early.done,late.done]);assert.deepEqual(late.parts,early.parts);assert.equal(late.parts.length,4);assert.ok(late.parts[3].take.id);assert.equal(x.takes.size,1);
});
test("overflow suppresses partial replay for late subscriber, existing live listener remains valid, completed take JSON",async()=>{
  const x=fixture("task_sse",{replayLimit:4});await x.submit();const early=x.subscribe();x.emit(part(1));x.emit(part(2));const late=x.subscribe();assert.equal(late.stream,false);assert.equal(late.parts.length,0);x.finish();await Promise.all([early.done,late.done]);assert.deepEqual(early.parts.slice(0,2),[part(1),part(2)]);assert.equal(late.parts[0].json.id,early.parts.at(-1).take.id);await tick();const done=x.subscribe();await done.done;assert.equal(done.parts[0].json.id,late.parts[0].json.id);
});
test("task SSE failed render never saves take or replays stale PCM; stop waits for current complete take",async()=>{
  const x=fixture();await x.submit(2);x.emit(part(1));const failed=x.subscribe();x.finish("Stream interrupted");await failed.done;assert.deepEqual(failed.parts,[part(1),{error:"Stream interrupted"}]);assert.equal(x.takes.size,0);assert.equal(x.renders.length,1);await tick();const later=x.subscribe();assert.equal(later.stream,false);assert.equal(later.parts[0].json.error,"Stream interrupted");
  const y=fixture();await y.submit(2);const first=y.subscribe();y.emit(part(1));y.q.stop(y.id);const second=y.subscribe(1);y.finish();await Promise.all([first.done,second.done]);assert.ok(first.parts.at(-1).take.id);assert.equal(second.parts.at(-1).error,"Stopped");assert.equal(y.renders.length,1);assert.equal(y.takes.size,1);
});
test("legacy raw transport does not acquire task-SSE replay semantics",async()=>{
  const x=fixture("raw");await x.submit();x.emit(part(1));const late=x.subscribe();assert.equal(late.stream,true);assert.deepEqual(late.parts,[]);x.emit(part(2));x.finish();await late.done;assert.deepEqual(late.parts[0],part(2));assert.equal(late.parts.length,2);
});
