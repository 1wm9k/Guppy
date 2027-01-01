// Real Guppy HTTP/DB/files/queue, controlled fake native transport. Requires
// only an existing authentic Qwen GGUF to pass genuine catalog integrity; no
// model inference, runtime download or user files. Linux fixture only.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID} from "node:crypto";
import {database} from "../database.mjs";
import {defaults,pcmWave,turnAudio} from "../performance.mjs";
import {identify} from "../models.mjs";
import {QWEN_TASK_TAKE_AUDIO_LIMIT} from "../tts/task-stream.mjs";
const model=process.env.GUPPY_TEST_QWEN_BASE;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}

test("real Guppy HTTP task-SSE pressure: queue survives paused live subscriber; direct disconnect/pressure and whole-take limit never publish partial",{skip:process.platform!=="linux"||!model?"provide cached authentic Qwen 0.6B Base GGUF (integrity only, fake transport)":false,timeout:120000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-qwen-pressure-http-")),data=path.join(root,"data"),trace=path.join(root,"trace.ndjson"),engine=path.join(root,"synthetic-engine.mjs"),preload=path.join(root,"loopback-only.mjs");
  let app,logs="";const clients=[];t.after(async()=>{for(const c of clients)c.destroy();if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  await fs.copyFile(fileURLToPath(new URL("./fixtures/qwen-pressure-engine.mjs",import.meta.url)),engine);await fs.chmod(engine,0o700);
  await fs.writeFile(preload,'const original=globalThis.fetch; globalThis.fetch=(input,opts)=>{const url=typeof input==="string"?input:input.url;if(!/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(url))throw Error("Unexpected non-loopback request in fixture");return original(input,opts);};\n');
  const item={...identify(path.resolve(model)),owned:false,tuning:{...defaults,stream:true}};assert.equal(item.catalogId,"qwen3-tts-12hz-0.6b-base-q8_0");
  const db=database(data),voice=randomUUID();db.config("model",{version:5,file:item.file,dir:path.join(root,"models"),items:[item],tuning:item.tuning,auto:false,idle:0,backend:"cpu",knownFamilies:[item.family]});
  db.save("voices",{id:voice,name:"Technical fixture",text:"",description:"",time:1,source:"import"});await fs.mkdir(path.join(data,"voices"),{recursive:true});await fs.writeFile(path.join(data,"voices",voice+".wav"),pcmWave(Buffer.alloc(32000,7),16000));
  const p=await port();let backend=await port();while(backend===p)backend=await port();const base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",preload,fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:engine,GUPPY_TEST_PRESSURE_TRACE:trace},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  const post=b=>({method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});
  async function req(endpoint,b){const r=await fetch(base+endpoint,b===undefined?{}:post(b));if(!r.ok)throw Error(`${r.status} ${await r.text()}`);return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function live(endpoint,b){const payload=JSON.stringify({...b,live:true}),client=http.request(base+endpoint,{method:"POST",headers:{"content-type":"application/json","content-length":Buffer.byteLength(payload)}});clients.push(client);client.on("error",()=>{});const response=once(client,"response").then(([res])=>{res.on("error",()=>{});return res;});client.end(payload);const res=await response;assert.match(res.headers["content-type"],/application\/x-ndjson/);return {client,res};}
  const body=(texts)=>({modelKey:item.id,lines:texts.map(text=>({text,voice})),seed:431,sampling:{x_vector_only_mode:true,language:"en"}});
  const takes=async()=> (await req("/api/data")).takes;
  const records=async()=>{try{return (await fs.readFile(trace,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  async function idle(){for(let i=0;i<400;i++){if(!(await req("/api/status")).busy)return;await delay(25);}throw Error("Timed out waiting for Guppy idle");}
  async function observed(kind,phase){for(let i=0;i<400;i++){const row=(await records()).find(x=>x.kind===kind&&x.phase===phase);if(row)return row;await delay(15);}throw Error(`Missing fixture observation ${kind} ${phase}`);}
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    await req("/api/model",{action:"load",id:item.id});let state;for(let i=0;i<800;i++){state=await req("/api/status");if(state.phase==="ready"&&!state.changing)break;if(state.phase==="error")throw Error(state.error);await delay(25);}assert.equal(state.phase,"ready");assert.equal(state.streamingAvailable,true);assert.equal(state.tuning.stream,true);assert.equal(state.items.find(i=>i.id===item.id).integrity,"verified");
    // Direct consumer explicitly disconnects after observing a real Guppy PCM
    // event. The fake native connection closes before successful terminal.
    const first=await live("/api/render",body(["disconnect"]));let pending="";await new Promise((resolve,reject)=>{first.res.on("data",b=>{pending+=b.toString();const pos=pending.indexOf("\n");if(pos>=0){try{const part=JSON.parse(pending.slice(0,pos));assert.ok(part.pcm);first.res.destroy();first.client.destroy();resolve();}catch(e){reject(e);}}});first.res.on("end",()=>reject(Error("No PCM")));});
    const closed=await observed("disconnect","closed");assert.equal(closed.terminal,false);await idle();assert.equal((await takes()).length,0);assert.deepEqual(await fs.readdir(path.join(data,"takes")),[]);
    // Paused direct response reaches pending cap and aborts render.
    const direct=await live("/api/render",body(["pressure-direct"]));direct.res.pause();await observed("pressure-direct","started");await idle();direct.res.destroy();direct.client.destroy();assert.equal((await takes()).length,0);assert.deepEqual(await fs.readdir(path.join(data,"takes")),[]);assert.equal((await observed("pressure-direct","closed")).terminal,false);
    // Queue observer is not the render owner. Same id/index final JSON lookup
    // awaits the original complete take; no second synthesis request.
    const workspace=(await req("/api/bootstrap",{ru:false})).items[0].id,id=randomUUID();await req("/api/enqueue",{id,workspace,body:body(["pressure-queue"]),copies:1,first:431,dest:"result"});
    const slow=await live("/api/job-take",{id,index:0});slow.res.pause();await observed("pressure-queue","started");const take=await req("/api/job-take",{id,index:0,live:false});slow.res.destroy();slow.client.destroy();await idle();const output=turnAudio(await req("/takes/"+take.id+".wav"));assert.equal(output.pcm.length,16*1024*1024);assert.equal(output.rate,24000);assert.equal(output.channels,1);assert.deepEqual(output.pcm,Buffer.alloc(16*1024*1024,7));assert.equal((await takes()).length,1);assert.equal((await observed("pressure-queue","completed")).terminal,true);
    // Four 15MiB responses fit the entire take; the fifth exceeds 64MiB
    // after a valid prefix, and shared render rejects before any commit.
    assert.equal(QWEN_TASK_TAKE_AUDIO_LIMIT,64*1024*1024);
    await assert.rejects(req("/api/render",body(Array.from({length:5},(_,i)=>"aggregate line "+(i+1)))),/Task SSE take audio limit exceeded/);await idle();assert.equal((await takes()).length,1);assert.deepEqual(await fs.readdir(path.join(data,"takes")),[take.id+".wav"]);
    const rows=await records();assert.equal(rows.filter(x=>x.kind==="pressure-queue"&&x.phase==="started").length,1);assert.equal(rows.filter(x=>x.kind==="aggregate"&&x.phase==="started").length,5);assert.equal(rows.filter(x=>x.kind==="aggregate"&&x.phase==="completed").length,4);
    t.diagnostic("Actual HTTP fake native fixture: direct disconnect after valid PCM and paused direct pressure abort with zero takes; paused queue produces exactly one full 16MiB PCM take via same id/index ordinary read; five 15MiB turns exceed 64MiB with four complete native results, rejected without any new file/row. No real model inference.");
  }catch(e){t.diagnostic(logs.slice(-3000));try{t.diagnostic((await fs.readFile(trace,"utf8")).slice(-4000));}catch{}throw e;}
});
