import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createReadStream} from "node:fs";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID,createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {database} from "../database.mjs";
import {turnAudio} from "../performance.mjs";
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_PACKAGE_TINY:tiny}=process.env;
async function sha(file){const h=createHash("sha256");for await(const c of createReadStream(file))h.update(c);return h.digest("hex");}
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("actual Guppy matching Studio enqueue: pinned managed offline half-close returns native 499, no cancelled WAV, next request succeeds",{skip:process.platform!=="linux"||!engine||!tiny?"provide cached authentic pinned engine and Tiny-voca":false,timeout:60000},async t=>{
  assert.equal(await sha(engine),"d225ef64bf6e7315a7c65aa843c8ab65f9fb3e306c5898d54fd4487dd6fd8266");const weight=await sha(tiny);assert.equal(weight,"6940a20162d7e6a31141ad42aaa552b4fdb5182edeff9402e5ffaf66adfd72a0");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-stop-native-")),data=path.join(root,"data"),log=path.join(root,"native-http.log"),p=await port(),bp=await port(),base="http://127.0.0.1:"+p,native="http://127.0.0.1:"+bp;
  const store=database(data);store.config("model",{version:5,dir:path.dirname(path.dirname(path.resolve(tiny))),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["tiny_voca"]});
  const app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/stop-native-observe.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(bp),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_STOP_NATIVE_LOG:log},stdio:["ignore","pipe","pipe"]});let logs="";app.stdout.on("data",x=>logs+=x);app.stderr.on("data",x=>logs+=x);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  async function req(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,data:r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):await r.json()};}
  async function ok(route,body){const r=await req(route,body);if(r.status!==200)throw Error(JSON.stringify(r));return r.data;}
  const status=()=>ok("/api/status"),trace=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  async function waitFor(fn){for(let i=0;i<800;i++){const value=await fn();if(value)return value;await delay(10);}throw Error("Native stop timeout\n"+logs);}
  try{await waitFor(async()=>{try{return (await ok("/api/install")).ready;}catch{return false;}});await waitFor(async()=>{const s=await status();return !s.changing&&!s.busy;});await ok("/api/model",{action:"use",path:path.resolve(tiny)});const state=await waitFor(async()=>{const s=await status();if(s.phase==="error")throw Error(s.error);return s.ready&&!s.changing?s:null;});assert.equal(state.managed,true);const key=state.active,workspace=(await ok("/api/bootstrap",{ru:false})).items[0].id;
    const enqueue=async(text,copies=1)=>{const id=randomUUID();await ok("/api/enqueue",{id,workspace,body:{modelKey:key,lines:[{text,voice:"tiny_voca_M2"}]},copies,first:null,dest:"result",interruptible:true});return id;};
    const id=await enqueue("A small boat is on the quiet river today. ".repeat(24).trim(),2),pending=req("/api/job-take",{id,index:0});await waitFor(async()=> (await trace()).some(x=>x.id===1&&x.event==="sent"));await delay(100);
    const next=await enqueue("A small boat is on the quiet river today.");const started=performance.now(),reply=await ok("/api/stop",{id,mode:"now"});assert.equal(reply.state,"stopping");assert.equal(reply.completed,0);const stopped=await pending;assert.ok([400,409].includes(stopped.status));assert.deepEqual(stopped.data,{error:"Stopped",code:"JOB_STOPPED",jobId:id});const ms=performance.now()-started;
    const valid=await ok("/api/job-take",{id:next,index:0});assert.notEqual(valid.id,id);const audio=turnAudio(await ok("/takes/"+valid.id+".wav"));assert.equal(audio.rate,24000);assert.equal(audio.channels,1);assert.ok(audio.pcm.some(b=>b!==0));
    const calls=await trace();assert.deepEqual(calls.filter(x=>x.event==="response").map(x=>[x.id,x.status]),[[1,499],[2,200]]);assert.ok(calls.find(x=>x.id===1&&x.event==="complete")?.complete);assert.ok(calls.find(x=>x.id===2&&x.event==="sent").time>=calls.find(x=>x.id===1&&x.event==="complete").time);assert.equal(calls.filter(x=>x.event==="sent").length,2);
    const all=await ok("/api/data");assert.deepEqual(all.takes.map(t=>t.id),[valid.id]);assert.deepEqual(await fs.readdir(path.join(data,"takes")),[valid.id+".wav"]);const modelList=await fetch(native+"/v1/models").then(r=>r.json());assert.ok(modelList.data.some(m=>m.id==="guppy-"+key&&m.loaded));assert.equal((await status()).ready,true);assert.equal(await sha(tiny),weight);
    const overview=await ok("/api/jobs-overview"),j=overview.recent.items.find(x=>x.id===id);assert.equal(j.state,"stopped");assert.equal(j.completed,0);assert.equal(j.persistence,"saved");console.log("ACTUAL_GUPPY_NATIVE_STOP",JSON.stringify({nativeResponses:[499,200],firstCompleteAcknowledgement:true,nextStartedAfterAck:true,stoppedJobResults:j.completed,subsequentTake:valid.id,modelStillLoaded:true,stopAckMs:Math.round(ms),weightUnchanged:true}));
  }catch(e){throw Error(e.message+"\nApp diagnostics:\n"+logs,{cause:e});}
});
