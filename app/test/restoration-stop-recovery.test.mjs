import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {createServer} from "node:net";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID,createHash} from "node:crypto";
import {database} from "../database.mjs";
import {generationRecovery} from "../tts/generation-recovery.mjs";
import {pcmWave,turnAudio} from "../performance.mjs";
import {restorationOptions} from "../restoration-audio.mjs";
import catalog from "../catalog.json" with {type:"json"};
const weight=process.env.GUPPY_TEST_OVERTONE_SMALL;
const artifact=catalog.find(c=>c.id==="overtone-small-f16");
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function freePort(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}

test("actual managed Guppy HTTP: retained generation barrier refuses idle Overtone restoration; exact acknowledgement permits only manual restoration",{skip:!weight?"provide cached exact Overtone Small F16 for controlled managed HTTP fixture":false,timeout:60000},async t=>{
  // The actual catalog artifact is verified locally but never executed. The
  // owned fake native server returns bounded technical PCM on explicit POST.
  const file=path.resolve(weight);assert.equal(path.basename(file),artifact.name);assert.equal((await fs.stat(file)).size,artifact.size);assert.equal(sha(await fs.readFile(file)),artifact.sha);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-restore-stop-")),data=path.join(root,"data"),fake=path.join(root,"native-fixture.mjs"),trace=path.join(root,"trace.jsonl"),preload=path.join(root,"offline.mjs");
  const source=pcmWave(Buffer.alloc(48000,3),24000),output=pcmWave(Buffer.alloc(192000,5),48000,2);let app,logs="";
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  await fs.writeFile(fake,`#!/usr/bin/env node
import http from "node:http";import fs from "node:fs";import {createHash} from "node:crypto";let entry;
const log=${JSON.stringify(trace)},output=${JSON.stringify(output.toString("base64"))};
const sha=b=>createHash("sha256").update(b).digest("hex");
http.createServer(async(req,res)=>{const u=new URL(req.url,"http://127.0.0.1"),parts=[];for await(const c of req)parts.push(c);const body=parts.length?JSON.parse(Buffer.concat(parts)):{};const json=(o,status=200)=>{res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(o));};
if(u.pathname==="/health")return json({status:"ok",ui_management:true,version:"dev"});
if(u.pathname==="/v1/models/load"){entry={...body,loaded:true};fs.appendFileSync(log,JSON.stringify({route:u.pathname,family:body.family,task:body.task,mode:body.mode,hasPath:typeof body.path==="string"})+"\\n");return json(entry);}
if(u.pathname==="/v1/models/unload"){entry=null;return json({});}
if(u.pathname==="/v1/models")return json({data:entry?[entry]:[]});
if(u.pathname!=="/v1/tasks/run")return json({error:{message:"Unexpected fixture route"}},404);
const r=body.request;fs.appendFileSync(log,JSON.stringify({route:u.pathname,model:body.model,keys:Object.keys(r).sort(),sourceSha:sha(Buffer.from(r.audio_base64,"base64")),options:r.options})+"\\n");
return json({audio:output,sample_rate:48000,channels:2});}).listen(Number(process.argv[process.argv.indexOf("--port")+1]),"127.0.0.1");
`,{mode:0o700});
  await fs.writeFile(preload,`const real=fetch;globalThis.fetch=(u,o)=>{const url=typeof u==="string"?u:u.url;if(!/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(url))throw Error("offline fixture");return real(u,o);};\n`);
  const store=database(data);store.config("model",{version:5,dir:path.dirname(path.dirname(file)),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["overtone"]});
  const p=await freePort();let native=await freePort();while(native===p)native=await freePort();const base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",preload,fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(native),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:fake},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs=(logs+b).slice(-6000));app.stderr.on("data",b=>logs=(logs+b).slice(-6000));
  const raw=(url,body)=>fetch(base+url,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  async function req(url,body){const r=await raw(url,body);if(!r.ok)throw Error(r.status+" "+await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  const status=()=>req("/api/tools/restoration"),actions=async(route,body)=>req("/api/tools/restoration/"+route,{...body,draftToken:(await status()).draftToken});
  const wait=async fn=>{for(let i=0;i<500;i++){if(app.exitCode!==null)throw Error(logs);const result=await fn();if(result)return result;await delay(20);}throw Error("Fixture timeout: "+logs);};
  const records=async()=>{try{return (await fs.readFile(trace,"utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);}catch{return [];}};
  try{
    await wait(()=>req("/api/install").then(x=>x.ready,()=>false));
    const uploaded=await actions("upload",{name:"Own technical PCM.wav",audio:source.toString("base64")});
    await wait(async()=>{const s=await req("/api/status");return !s.changing&&!s.busy;});
    await req("/api/model",{action:"use",path:file});
    const loaded=await wait(async()=>{const s=await req("/api/status");if(s.phase==="error")throw Error(s.error);return s.ready&&!s.changing&&s;});
    const key=loaded.active,sourceId=uploaded.draft.sourceId;
    assert.equal(loaded.family,"overtone");assert.equal(loaded.task,"s2s");assert.equal(loaded.items.find(x=>x.id===key).integrity,"verified");assert.deepEqual(await records(),[{route:"/v1/models/load",family:"overtone",task:"s2s",mode:"offline",hasPath:true}]);
    // Match actual persisted terminal-unknown state via a second SQLite
    // owner after Overtone is already ready, not a phase/error-only fixture.
    const recovery=generationRecovery(store),jobId=randomUUID(),workspace=store.bootstrap({ru:false}).items[0].id;
    store.transaction(()=>{const lease=recovery.acquire(jobId);recovery.unconfirmed(lease);store.saveJob({id:jobId,workspace,state:"error",generationProtocol:1,nativeInFlight:null,stop:true,stopMode:"now",total:1,results:[],copies:1,body:{lines:[{text:"Original technical fixture"}]},dest:"result",error:"Generation stop could not be confirmed; check server"},true);});
    const gate=recovery.status(),unchanged=await status(),before=await records();assert.ok(gate);assert.equal(store.unfinished().length,0);
    const startBody={sourceId,modelKey:key,draftToken:unchanged.draftToken};
    async function refused(){const s=await req("/api/status");assert.equal(s.busy,false);assert.equal(s.ready,false);assert.equal(s.active,key);assert.deepEqual(s.generationRecovery,gate);const reply=await raw("/api/tools/restoration/start",startBody);assert.equal(reply.status,409);assert.match((await reply.json()).error,/load an audio restoration model/);assert.deepEqual(await status(),unchanged);assert.deepEqual(await records(),before);assert.equal(store.unfinished().length,0);assert.deepEqual(await req("/tool-inputs/"+sourceId+".wav"),source);assert.equal(store.list("tool-outputs").length,0);}
    await refused();assert.equal((await raw("/api/stop-recovery",{id:randomUUID(),confirm:true})).status,409);await refused();
    assert.deepEqual(await req("/api/stop-recovery",{id:gate.id,confirm:true}),{recovered:true});
    const ready=await wait(async()=>{const s=await req("/api/status");return s.ready&&!s.busy&&s;});
    assert.equal(ready.active,key);assert.equal(ready.generationRecovery,null);assert.deepEqual(await status(),unchanged);assert.deepEqual(await records(),before,"acknowledgement never launches restoration or reloads a model");
    await req("/api/tools/restoration/start",startBody);
    const settled=await wait(async()=>{const s=await status();if(s.draft.job?.state==="error")throw Error(s.draft.job.error);return s.draft.job?.state==="ready"&&s;});
    const result=settled.result;assert.equal(result.sourceId,sourceId);assert.equal(result.operation,"audio-restoration");assert.equal(result.output.rate,48000);assert.equal(result.output.channels,2);assert.notEqual(result.id,sourceId);
    assert.deepEqual(await req("/tool-inputs/"+sourceId+".wav"),source);assert.deepEqual(await req("/tool-outputs/"+result.id+".wav"),output);assert.equal(turnAudio(output).channels,2);
    assert.deepEqual((await records()).slice(before.length),[{route:"/v1/tasks/run",model:"guppy-"+key,keys:["audio_base64","options"],sourceSha:sha(source),options:restorationOptions}]);assert.equal(store.list("tool-outputs").length,1);assert.deepEqual(store.readRestorationOutputReceipts(),[]);assert.equal(store.unfinished().length,0);
    console.log("ACTUAL_MANAGED_HTTP Overtone barrier refused before native, wrong ack retained, exact ack no auto, explicit one controlled 48k stereo result and original unchanged");
  }catch(e){throw Error(e.message+"\nApp diagnostics:\n"+logs,{cause:e});}
});
