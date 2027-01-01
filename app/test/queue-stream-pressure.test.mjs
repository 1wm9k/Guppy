import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID} from "node:crypto";
import {generationQueue} from "../queue.mjs";
import {database} from "../database.mjs";
import {TASK_SSE_PENDING_LIMIT,TASK_SSE_LIVE_LIMIT,TASK_SSE_FRAME_OVERHEAD,taskSseFrame,writeTaskSse} from "../tts/live-stream.mjs";

async function setup(t,options={}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-task-sse-pressure-")),store=database(root),id=randomUUID(),key="0123456789abcdef0123",workspace=store.bootstrap({ru:false}).items[0].id,lock={busy:false};
  let emit,finish,started;const ready=new Promise(r=>started=r);
  const q=generationQueue(store,{status:async()=>({active:key,phase:"ready"}),canRender:()=>true,streaming:()=>true,streamingTransport:()=>"task_sse"},async(body,publish,trial,ref,commit)=>{emit=publish;await new Promise(r=>{finish=r;started();});return commit({id:randomUUID(),time:Date.now(),family:"qwen3_tts",modelKey:key,lines:body.lines,sampling:{}});},lock,options);
  q.submit({id,workspace,body:{modelKey:key,lines:[{text:"fixture"}]},copies:1,first:null,dest:"result"});await ready;
  const observed=new Map(),clients=[];
  const server=http.createServer((req,res)=>{observed.set(req.url,res);q.subscribe({id,index:0,live:true},res,(data,status=200)=>{res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(data));});}).listen(0,"127.0.0.1");await once(server,"listening");
  const connect=name=>{const client=http.get("http://127.0.0.1:"+server.address().port+"/"+name);clients.push(client);client.on("error",()=>{});return {client,response:once(client,"response").then(([res])=>{res.on("error",()=>{});return res;})};};
  t.after(async()=>{for(const c of clients)c.destroy();server.closeAllConnections();server.close();if(lock.busy){finish();for(let i=0;i<100&&lock.busy;i++)await delay(5);}await fs.rm(root,{recursive:true,force:true});});
  return {q,store,id,connect,observed,lock,emit:x=>emit(x),finish:()=>finish()};
}
async function readNdjson(res){let pending="",frames=0,bytes=0,take;for await(const data of res){pending+=data.toString("utf8");let pos;while((pos=pending.indexOf("\n"))>=0){const line=pending.slice(0,pos);pending=pending.slice(pos+1);if(!line)continue;const part=JSON.parse(line);if(part.pcm){frames++;bytes+=Buffer.from(part.pcm,"base64").length;}else if(part.take)take=part.take;else assert.fail(JSON.stringify(part));}}assert.equal(pending,"");return {frames,bytes,take};}

test("actual paused task-SSE HTTP subscriber is detached within eight MiB while healthy client and queue finish",{timeout:15000},async t=>{
  const x=await setup(t),slow=await x.connect("slow").response;slow.pause();const healthy=await x.connect("healthy").response,parsed=readNdjson(healthy),res=x.observed.get("/slow");assert.match(healthy.headers["content-type"],/ndjson/);
  const size=512*1024,part={pcm:Buffer.alloc(size,1).toString("base64"),rate:24000,channels:1};let peak=0;
  // The actual reader on localhost consumes concurrently. The paused socket
  // never reads, so a valid 16MiB one-request PCM output provokes pressure.
  for(let i=0;i<32;i++){x.emit(part);peak=Math.max(peak,res.writableLength);await delay(3);assert.ok(res.writableLength<=TASK_SSE_PENDING_LIMIT);}
  assert.ok(res.destroyed,"slow subscriber was not closed");assert.equal(x.lock.busy,true);assert.equal(x.observed.get("/healthy").destroyed,false);
  x.finish();const p=await parsed;assert.equal(p.frames,32);assert.equal(p.bytes,32*size);assert.ok(p.take?.id);assert.deepEqual(x.store.read("takes",p.take.id).id,p.take.id);
  for(let i=0;i<100&&x.lock.busy;i++)await delay(5);assert.equal(x.lock.busy,false);assert.equal(x.q.jobSnapshot()[0].state,"done");assert.ok(peak<TASK_SSE_PENDING_LIMIT);t.diagnostic(`actual paused HTTP peak ${peak} B; slow detached, healthy received ${p.bytes} PCM bytes and terminal take; job done`);
});
test("at most four task-SSE live HTTP outputs; additional subscriber gets the same final JSON take without PCM replay",{timeout:10000},async t=>{
  const x=await setup(t),readers=[];
  for(let i=0;i<TASK_SSE_LIVE_LIMIT;i++){const res=await x.connect("live"+i).response;assert.match(res.headers["content-type"],/ndjson/);readers.push(readNdjson(res));}
  const extra=x.connect("extra");for(let i=0;i<100&&!x.observed.has("/extra");i++)await delay(5);assert.ok(x.observed.has("/extra"));assert.equal(x.observed.get("/extra").headersSent,false);
  x.emit({pcm:Buffer.from([1,0,2,0]).toString("base64"),rate:24000,channels:1});x.finish();const all=await Promise.all(readers);assert.ok(all.every(a=>a.frames===1&&a.take.id===all[0].take.id));const response=await extra.response;assert.match(response.headers["content-type"],/application\/json/);let json="";for await(const b of response)json+=b;assert.equal(JSON.parse(json).id,all[0].take.id);assert.equal(x.q.jobSnapshot()[0].state,"done");
});
test("even terminal take/error NDJSON is bounded including UTF8 and chunk framing before write",()=>{
  const part={take:{id:"fixture",description:"Привет"}},frame=taskSseFrame(part);assert.ok(frame.bytes>frame.text.length);let wrote=0,destroyed=0;
  const response={writableLength:100,write(){wrote++;},destroy(){this.destroyed=true;destroyed++;}};
  assert.equal(writeTaskSse(response,frame,100+frame.bytes+TASK_SSE_FRAME_OVERHEAD-1),false);assert.equal(wrote,0);assert.equal(destroyed,1);
  const valid={writableLength:100,write(){wrote++;},destroy(){assert.fail("valid frame refused");}};assert.equal(writeTaskSse(valid,frame,100+frame.bytes+TASK_SSE_FRAME_OVERHEAD),true);assert.equal(wrote,1);
});

test("waiting stale raw subscriber cannot bypass actual task-SSE transport pressure policy",{timeout:10000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-stale-stream-subscriber-")),store=database(root),id=randomUUID(),key="0123456789abcdef0123",workspace=store.bootstrap({ru:false}).items[0].id,lock={busy:true};
  let transport="raw",emit,finish,ready;const started=new Promise(r=>ready=r),q=generationQueue(store,{status:async()=>({active:key,phase:"ready"}),canRender:()=>true,streaming:()=>true,streamingTransport:()=>transport},async(body,publish,trial,ref,commit)=>{emit=publish;await new Promise(r=>{finish=r;ready();});return commit({id:randomUUID(),lines:body.lines,time:1});},lock);
  q.submit({id,workspace,body:{modelKey:key,lines:[{text:"fixture"}]},copies:1,first:null,dest:"result"});let observed;const server=http.createServer((req,res)=>{observed=res;q.subscribe({id,index:0,live:true},res,(data,status=200)=>{res.writeHead(status);res.end(JSON.stringify(data));});res.flushHeaders();}).listen(0,"127.0.0.1");await once(server,"listening");const client=http.get("http://127.0.0.1:"+server.address().port);client.on("error",()=>{});const [response]=await once(client,"response");response.on("error",()=>{});response.pause();
  t.after(async()=>{client.destroy();server.closeAllConnections();server.close();if(lock.busy&&finish){finish();for(let i=0;i<100&&lock.busy;i++)await delay(5);}await fs.rm(root,{recursive:true,force:true});});
  transport="task_sse";lock.busy=false;await started;emit({pcm:Buffer.from([1,0]).toString("base64"),rate:24000,channels:1});assert.equal(observed.destroyed,true);finish();for(let i=0;i<100&&lock.busy;i++)await delay(5);assert.equal(lock.busy,false);assert.equal(q.jobSnapshot()[0].state,"done");
});
