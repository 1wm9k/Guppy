import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {turnAudio} from "../performance.mjs";
import {database} from "../database.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.id==="soprano_tts-q8_0");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_FLAT_SOPRANO:source}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function checksum(file){const hash=createHash("sha256");for await(const b of createReadStream(file))hash.update(b);return hash.digest("hex");}
async function changeByte(file,value){const fd=await fs.open(file,"r+"),b=Buffer.alloc(1);try{const offset=model.size-1;await fd.read(b,0,1,offset);const old=b[0];b[0]=value??(old^255);await fd.write(b,0,1,offset);return old;}finally{await fd.close();}}

test("real nonnative Soprano Q8 flat catalog verification, cancellation, cache, corruption, restart and custom import",{skip:process.platform!=="linux"||!engine||!source?"provide cached authentic Soprano Q8 and pinned Linux engine":false,timeout:240000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-flat-integrity-")),data=path.join(root,"data"),models=path.join(root,"models"),other=path.join(root,"other");
  const file=path.join(models,model.name),manual=path.join(other,"custom-soprano.gguf"),log=path.join(root,"observed.log"),gate=path.join(root,"slow");
  let app,logs="",base;
  async function stop(){if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}app=null;}
  t.after(async()=>{await stop();await fs.rm(root,{recursive:true,force:true});});
  await fs.mkdir(models);await fs.mkdir(other);assert.equal(await checksum(path.resolve(source)),model.sha);await fs.copyFile(path.resolve(source),file);
  database(data).config("model",{version:5,dir:models,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[...new Set(catalog.map(c=>c.family))]});
  async function start(){
    const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
    app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/integrity-observe.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
      env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_INTEGRITY_ROOT:root,GUPPY_TEST_INTEGRITY_LOG:log},stdio:["ignore","pipe","pipe"],
    });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))return;await delay(30);}throw Error("Guppy not ready "+logs);
  }
  async function req(endpoint,body) {
    const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();
  }
  async function wait(predicate){let state;for(let i=0;i<1000;i++){state=await req("/api/status");if(predicate(state))return state;await delay(25);}throw Error("Timed out waiting for state: "+JSON.stringify(state));}
  const ready=(phase="ready")=>wait(s=>s.phase===phase&&!s.changing&&!s.pending);
  async function render(id,text="A quiet little boat crosses the river."){
    const take=await req("/api/render",{modelKey:id,lines:[{text}],seed:347});assert.equal(take.modelKey,id);
    const wav=turnAudio(await req("/takes/"+take.id+".wav"));assert.equal(wav.rate,32000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(x=>x!==0));return take;
  }
  const records=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  const hashes=async(p=file)=>(await records()).filter(x=>x.hashOpen===p).length;
  const loads=async()=>(await records()).filter(x=>x.load).length;
  const itemOf=(state,p=file)=>state.items.find(i=>i.file===p);
  try{
    await start();let state=await ready("select");assert.equal(state.items.length,0);
    // Slow actual hash reads only via the temporary test gate. HTTP status
    // remains responsive and cancellation prevents registration/load.
    await fs.writeFile(gate,"slow fixture");const importing=req("/api/model",{action:"use",path:file});
    const cancelled=assert.rejects(importing,/Verification cancelled/);
    state=await wait(s=>s.verification?.name===model.name&&s.verification.bytes>0);
    assert.equal(state.verification.total,model.size);assert.ok(state.verification.bytes<model.size);
    await req("/api/model",{action:"cancel-verify"});await cancelled;await fs.unlink(gate);
    state=await ready("select");assert.equal(state.items.length,0);assert.equal(state.verification,undefined);assert.equal(await hashes(),1);assert.equal(await loads(),0);assert.equal(await checksum(file),model.sha);
    // Real catalog file hashes once through registration + subsequent load;
    // exact native engine receives path (not package_id).
    await req("/api/model",{action:"use",path:file});state=await ready();const item=itemOf(state);assert.ok(item);
    assert.equal(item.catalogId,model.id);assert.equal(item.integrity,"verified");assert.equal(state.loadMethod,"path");assert.equal(await hashes(),2);
    const first=await render(item.id);
    assert.equal((await records()).filter(x=>x.load).at(-1).load.path,file);
    assert.equal(await loads(),1);await req("/api/model",{action:"verify",id:item.id});assert.equal(await hashes(),3);
    // Modify tensor bytes without changing filename/size or metadata. The
    // ready guard prevents synthesis; the subsequent load rechecks SHA.
    const originalByte=await changeByte(file);state=await ready("error");assert.equal(state.ready,false);assert.equal(state.active,item.id);assert.equal(state.failedModel,item.id);
    assert.equal(itemOf(state).integrity,"unchecked");await assert.rejects(req("/api/render",{modelKey:item.id,lines:[{text:"Do not render."}]}),/Model not ready/);
    await req("/api/model",{action:"load",id:item.id});state=await ready("error");assert.match(state.error,/SHA-256 mismatch/);assert.equal(itemOf(state).integrity,"invalid");
    assert.equal(await hashes(),4);assert.equal(await loads(),1);assert.equal((await fs.stat(file)).size,model.size);
    await changeByte(file,originalByte);await req("/api/model",{action:"load",id:item.id});state=await ready();assert.equal(itemOf(state).integrity,"verified");assert.equal(await hashes(),5);await render(item.id);
    // A genuinely supported, manually named weight is kept as unknown; do
    // not demand a checksum it never had or misreport it as catalog verified.
    await fs.copyFile(file,manual);await req("/api/model",{action:"use",path:manual});state=await ready();const custom=itemOf(state,manual);assert.ok(custom);
    assert.equal(custom.catalogId,undefined);assert.equal(custom.integrity,"unknown");assert.equal(await hashes(manual),0);await render(custom.id,"A bright star is shining.");
    await req("/api/model",{action:"settings",dir:other,backend:"cpu",auto:false,idle:0});await req("/api/model",{action:"load",id:item.id});state=await ready();
    assert.equal(state.active,item.id);assert.equal(itemOf(state).integrity,"verified");assert.equal(await hashes(),5);assert.equal(state.dir,other);
    // A restart never trusts the old in-memory verified flag. Inject a
    // same-size change after verification at actual engine health/startup,
    // before load; the engine must not receive the changed GGUF at all.
    await stop();await start();state=await ready("idle");assert.equal(state.active,item.id);assert.equal(itemOf(state).integrity,"unchecked");assert.equal(itemOf(state,manual).integrity,"unknown");
    const number=await loads();await fs.writeFile(path.join(root,"mutate-at-health"),file);
    await req("/api/model",{action:"load",id:item.id});state=await ready("error");assert.match(state.error,/Package file changed/);assert.equal(await loads(),number);assert.equal(await hashes(),6);
    assert.ok((await records()).some(x=>x.changedBeforeLoad===file));assert.equal(itemOf(state).integrity,"unchecked");
    await changeByte(file,originalByte);await req("/api/model",{action:"load",id:item.id});state=await ready();assert.equal(itemOf(state).integrity,"verified");assert.equal(await hashes(),7);
    assert.equal((await req("/api/data")).takes.find(t=>t.id===first.id).modelKey,item.id);await render(item.id,"A yellow lantern lights the shore.");assert.equal(await checksum(file),model.sha);
    t.diagnostic("Actual flat Soprano Q8 mono 32 kHz, responsive cancel before import (no load), one digest on add+load, forced recheck, same-size corruption while ready blocks rendering/load, unknown custom actual inference, root switch cache, restart rehash, mutation before engine request blocked, preserved IDs/take/model bytes.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}t.diagnostic(logs.slice(-3000));throw e;}
});
