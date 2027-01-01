import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID,createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import {database} from "../database.mjs";
import {turnAudio} from "../performance.mjs";
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_PACKAGE_TINY:tiny}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}

test("real queued/direct synthesis revalidates runtime after response, keeps earlier valid take and blocks subsequent turns",{skip:process.platform!=="linux"||!engine||!tiny?"provide cached authentic Tiny-voca and pinned Linux engine":false,timeout:120000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-render-integrity-")),data=path.join(root,"data"),dir=path.join(root,"models"),file=path.join(dir,"tiny-voca-orig.gguf"),control=path.join(root,"mutate");
  await fs.mkdir(dir);await fs.copyFile(path.resolve(tiny),file);const sha=async()=>createHash("sha256").update(await fs.readFile(file)).digest("hex"),original=await sha();
  database(data).config("model",{version:5,dir,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["tiny_voca"]});
  const p=await port();let bp=await port();while(bp===p)bp=await port();const base="http://127.0.0.1:"+p;
  const app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/render-revision.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(bp),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_RENDER_REVISION_ROOT:root,GUPPY_TEST_RENDER_REVISION_FILE:file},stdio:["ignore","pipe","pipe"],
  });let logs="";app.stdout.on("data",x=>logs+=x);app.stderr.on("data",x=>logs+=x);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  async function req(endpoint,b){const r=await fetch(base+endpoint,b===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function stateReady(phase){let s;for(let i=0;i<800;i++){s=await req("/api/status");if(s.phase===phase&&!s.changing&&!s.busy)return s;await delay(20);}throw Error("Timed out waiting for "+phase+": "+JSON.stringify(s));}
  const records=async()=>{try{return (await fs.readFile(path.join(root,"speech.log"),"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  const calls=async()=>(await records()).filter(x=>x.speech).length;
  const trigger=async(call,when)=>fs.writeFile(control,JSON.stringify({call,when}));
  const speech={text:"A little boat crosses the quiet river.",voice:"tiny_voca_M2"};
  async function jobResult(id){const db=new DatabaseSync(path.join(data,"guppy.db"),{readOnly:true});try{let j;for(let i=0;i<800;i++){j=JSON.parse(db.prepare("SELECT value FROM jobs WHERE id=?").get(id).value);if(["done","error","stopped"].includes(j.state))return j;await delay(20);}throw Error("Job timed out "+JSON.stringify(j));}finally{db.close();}}
  try{
    for(let i=0;i<200;i++){if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(25);}
    await req("/api/model",{action:"use",path:file});let state=await stateReady("ready"),id=state.active;assert.equal(state.items[0].integrity,"verified");
    const bootstrap=await req("/api/bootstrap",{ru:false}),workspace=bootstrap.items[0].id;
    async function queue(copies){const job=randomUUID();await req("/api/enqueue",{id:job,workspace,body:{modelKey:id,lines:[speech]},copies,first:null,dest:"result"});return jobResult(job);}
    // Kile's exact queue reproduction: revision changes after the first actual
    // response, before publication. No first take and never a second request.
    await trigger(1,"headers");let job=await queue(2);state=await stateReady("error");
    assert.match(job.error,/Package file changed/);assert.equal(job.state,"error");assert.equal(job.results.length,0);assert.equal(await calls(),1);
    assert.equal((await req("/api/data")).takes.length,0);assert.equal((await fs.readdir(path.join(data,"takes"))).length,0);
    assert.equal(state.ready,false);assert.equal(await sha(),original);
    // First valid committed take survives if a later awaited WAV body changes
    // the revision. The second take is discarded; third request never issued.
    await req("/api/model",{action:"load",id});await stateReady("ready");await trigger(3,"body");
    job=await queue(3);state=await stateReady("error");assert.equal(job.state,"error");assert.match(job.error,/Package file changed/);
    assert.equal(job.results.length,1);assert.equal(await calls(),3);const valid=job.results[0].id;
    assert.deepEqual((await req("/api/data")).takes.map(t=>t.id),[valid]);assert.deepEqual(await fs.readdir(path.join(data,"takes")),[valid+".wav"]);
    const wav=turnAudio(await req("/takes/"+valid+".wav"));assert.equal(wav.rate,24000);assert.ok(wav.pcm.some(x=>x!==0));
    // Same shared render guard covers direct multi-request dialogue, without
    // leaving a stitched partial take when the first turn loses integrity.
    await req("/api/model",{action:"load",id});await stateReady("ready");await trigger(4,"body");
    await assert.rejects(req("/api/render",{modelKey:id,lines:[speech,{text:"The sky is blue.",voice:"tiny_voca_F2"}]}),/Package file changed/);
    await stateReady("error");assert.equal(await calls(),4);assert.deepEqual((await req("/api/data")).takes.map(t=>t.id),[valid]);assert.equal(await sha(),original);
    await req("/api/model",{action:"load",id});state=await stateReady("ready");assert.equal(state.active,id);
    const after=await req("/api/render",{modelKey:id,lines:[speech]});assert.notEqual(after.id,valid);assert.equal(await calls(),5);assert.equal(await sha(),original);
    // Kile's independent fd/path replacement fixture. No guard-failure cleanup
    // or metadata commit may unlink/claim an unrelated file at the WAV name.
    await trigger(6,"write");await assert.rejects(req("/api/render",{modelKey:id,lines:[speech]}),/Package file changed/);await stateReady("error");
    await req("/api/model",{action:"load",id});await stateReady("ready");
    await trigger(7,"replaceOnly");await assert.rejects(req("/api/render",{modelKey:id,lines:[speech]}),/Generated WAV was replaced/);await stateReady("ready");
    const raced=(await records()).filter(x=>x.racedPath).map(x=>x.racedPath);assert.equal(raced.length,2);
    for(const dest of raced){assert.equal(await fs.readFile(dest,"utf8"),"KEEP replacement sentinel");assert.equal((await fs.readFile(dest+".fixture-original")).subarray(0,4).toString(),"RIFF");}
    assert.deepEqual(new Set((await req("/api/data")).takes.map(t=>t.id)),new Set([valid,after.id]));assert.equal(await calls(),7);assert.equal(await sha(),original);
    t.diagnostic("Actual queue first response invalidation: 1 request, 0 takes; later body invalidation: 2 of 3 requests, first valid take retained; direct two-turn partial rejected, no orphan WAVs in ordinary failure, same GGUF SHA, explicit reload restores synthesis; WAV path replacement with/without changed model preserves both names, no invalid metadata.");
  }catch(e){t.diagnostic(logs.slice(-3000));throw e;}
});
