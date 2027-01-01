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
import {database} from "../database.mjs";
import {turnAudio} from "../performance.mjs";
import catalog from "../catalog.json" with {type:"json"};
const tiny=catalog.find(c=>c.id==="tiny_voca-orig");
const engine=process.env.GUPPY_TEST_PACKAGE_ENGINE,weights=process.env.GUPPY_TEST_PACKAGE_TINY;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}

test("real native Tiny-voca canonical load, legacy v4 resume, root switch and corruption gate through Guppy HTTP",{
  skip:!engine||!weights?"set GUPPY_TEST_PACKAGE_ENGINE and GUPPY_TEST_PACKAGE_TINY":false,
  timeout:180000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-native-pkg-"));
  const data=path.join(root,"data"),a=path.join(root,"legacy"),b=path.join(root,"native"),c=path.join(root,"new-default");
  const log=path.join(root,"fetch.log"),flat=path.join(a,tiny.name),canonical=path.join(b,"tiny-voca-GGUF",tiny.name);
  let app,logs="",base;
  async function stop(){if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}app=null;}
  t.after(async()=>{await stop();await fs.rm(root,{recursive:true,force:true});});
  await fs.mkdir(a);await fs.mkdir(b);await fs.mkdir(c);
  const source=await fs.open(path.resolve(weights),"r"),partial=Buffer.alloc(1024*1024);
  try{assert.equal((await source.read(partial,0,partial.length,0)).bytesRead,partial.length);}finally{await source.close();}
  await fs.writeFile(flat+".partial",partial);
  // The actual v4 config has no pendingDirectory: the old flat offset must
  // survive upgrade without moving/restarting the user's partial download.
  database(data).config("model",{version:4,dir:a,pending:tiny.id,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[]});
  const env={...process.env,STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),
    GUPPY_TEST_PACKAGE_TINY:path.resolve(weights),GUPPY_TEST_PACKAGE_LOG:log};
  async function start(){
    const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
    app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/package-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
      env:{...env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend)},stdio:["ignore","pipe","pipe"],
    });app.stdout.on("data",x=>logs+=x);app.stderr.on("data",x=>logs+=x);
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited: "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))return;await delay(30);}
    throw Error("Guppy not ready: "+logs);
  }
  async function req(endpoint,body) {
    const response=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!response.ok)throw Error(await response.text());
    return response.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await response.arrayBuffer()):response.json();
  }
  async function ready(phase="ready") {
    let state;
    for(let i=0;i<600;i++){
      state=await req("/api/status");
      if(state.phase===phase&&!state.changing&&!state.pending)return state;
      if(phase!=="error"&&state.phase==="error")throw Error(state.error+"\n"+logs.slice(-1000));
      await delay(50);
    }
    throw Error("Timed out waiting for "+phase+": "+JSON.stringify(state));
  }
  async function settings(dir){await req("/api/model",{action:"settings",dir,backend:"cpu",auto:false,idle:0});}
  async function render(voice,modelKey) {
    const take=await req("/api/render",{lines:[{text:"A blue lantern shines beside our quiet window.",voice}],seed:347});
    assert.equal(take.modelKey,modelKey);
    const bytes=await req("/takes/"+take.id+".wav"),wav=turnAudio(bytes);
    assert.equal(wav.rate,24000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>12000);assert.ok(wav.pcm.some(x=>x!==0));
    return {take,sha:createHash("sha256").update(bytes).digest("hex")};
  }
  await start();
  let state=await req("/api/status");assert.equal(state.pending,tiny.id);assert.equal(state.phase,"paused");
  await assert.rejects(settings(b),/Download pending/);
  await req("/api/model",{action:"download",id:tiny.id,path:a});state=await ready();
  const first=state.items.find(i=>i.file===flat);assert.ok(first);assert.equal(state.active,first.id);assert.equal(state.loadMethod,"path");assert.equal(state.packageId,undefined);
  assert.equal((await fs.stat(flat)).size,tiny.size);await assert.rejects(fs.stat(flat+".partial"),{code:"ENOENT"});
  await assert.rejects(fs.stat(path.join(a,"tiny-voca-GGUF")),{code:"ENOENT"});
  const firstTake=await render("tiny_voca_M2",first.id);
  await settings(b);await req("/api/model",{action:"download",id:tiny.id,path:b});state=await ready();
  const second=state.items.find(i=>i.file===canonical);assert.ok(second);assert.notEqual(first.id,second.id);
  assert.equal(state.active,second.id);assert.equal(state.loadMethod,"package");assert.equal(state.packageId,"tiny_voca_orig");
  const secondTake=await render("tiny_voca_F2",second.id);assert.notEqual(firstTake.sha,secondTake.sha);
  const ranges=(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(ranges,[{start:1024*1024,end:tiny.size-1},{start:0,end:tiny.size-1}]);
  // Emulate a process crash immediately after publish link and before cleanup
  // or clearing the DB pending record. Real restart must reuse the final,
  // remove only the redundant staging link, retain the same item ID, and make
  // a later explicit model delete actually remove both names.
  await stop();await fs.link(canonical,canonical+".partial");
  const db=database(data),saved=db.config("model");
  db.config("model",{...saved,pending:tiny.id,pendingDirectory:path.dirname(canonical),dir:b});
  await start();state=await req("/api/status");assert.equal(state.phase,"paused");
  await req("/api/model",{action:"download",id:tiny.id,path:b});state=await ready();
  assert.equal(state.active,second.id);assert.equal(state.loadMethod,"package");
  assert.equal((await fs.stat(canonical)).nlink,1);
  await assert.rejects(fs.stat(canonical+".partial"),{code:"ENOENT"});
  assert.deepEqual((await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse),ranges);
  // Changing the default root must not relocate an installed model instance.
  await settings(c);await req("/api/model",{action:"load",id:first.id});state=await ready();assert.equal(state.loadMethod,"path");
  await req("/api/model",{action:"load",id:second.id});state=await ready();assert.equal(state.dir,c);assert.equal(state.loadMethod,"package");assert.equal(state.active,second.id);
  await stop();await start();state=await req("/api/status");assert.equal(state.active,second.id);assert.equal(state.phase,"idle");
  assert.equal(state.items.find(i=>i.file===flat).id,first.id);
  assert.equal((await req("/api/data")).takes.find(i=>i.id===firstTake.take.id).modelKey,first.id);
  await req("/api/model",{action:"load",id:second.id});state=await ready();assert.equal(state.loadMethod,"package");
  // Keep the valid legacy model selected while a different canonical target
  // fails preflight. The active identity must remain legacy; error belongs
  // to the requested native instance, not the previously selected row.
  await req("/api/model",{action:"load",id:first.id});state=await ready();assert.equal(state.active,first.id);
  // Same-size byte change outside the bounded GGUF header; canonical A/B
  // provenance is verified even though the current default root is C.
  const handle=await fs.open(canonical,"r+");let original;
  try{original=Buffer.alloc(1);await handle.read(original,0,1,tiny.size-1);await handle.write(Buffer.from([original[0]^0xff]),0,1,tiny.size-1);}finally{await handle.close();}
  await req("/api/model",{action:"load",id:second.id});state=await ready("error");
  assert.match(state.error,/SHA-256 mismatch/);assert.equal(state.loadMethod,undefined);assert.equal(state.ready,false);
  assert.equal(state.active,first.id);assert.equal(state.failedModel,second.id);
  assert.equal((await fs.stat(canonical)).size,tiny.size);
  // Forget only the failed nonactive target; leave its actual GGUF and the
  // previous active identity intact, clear stale error conservatively to idle.
  await req("/api/model",{action:"forget",id:second.id});
  state=await req("/api/status");assert.equal(state.active,first.id);assert.equal(state.phase,"idle");
  assert.equal(state.error,"");assert.equal(state.failedModel,undefined);assert.equal(state.ready,false);
  assert.ok(!state.items.some(i=>i.id===second.id));assert.equal((await fs.stat(canonical)).size,tiny.size);
  const repair=await fs.open(canonical,"r+");try{await repair.write(original,0,1,tiny.size-1);}finally{await repair.close();}
  await req("/api/model",{action:"use",path:canonical});state=await ready();assert.equal(state.active,second.id);assert.equal(state.loadMethod,"package");assert.equal(state.failedModel,undefined);
  assert.deepEqual(await req("/api/model",{action:"verify",id:second.id}),{verified:true});
  const manuallyNamed=path.join(c,"manual-tiny.gguf");
  await fs.copyFile(path.resolve(weights),manuallyNamed);
  await req("/api/model",{action:"use",path:manuallyNamed});state=await ready();
  const manual=state.items.find(i=>i.file===manuallyNamed);assert.ok(manual);
  assert.equal(manual.catalogId,undefined);assert.equal(state.loadMethod,"path");
  const corrupt=await fs.open(canonical,"r+");try{await corrupt.write(Buffer.from([original[0]^0xff]),0,1,tiny.size-1);}finally{await corrupt.close();}
  await req("/api/model",{action:"load",id:second.id});state=await ready("error");
  assert.equal(state.active,manual.id);assert.equal(state.failedModel,second.id);
  // Removing an unrelated row must not erase the still applicable failure.
  await req("/api/model",{action:"forget",id:first.id});state=await req("/api/status");
  assert.equal(state.failedModel,second.id);assert.equal(state.phase,"error");assert.equal(state.active,manual.id);
  // Explicit deletion of the failed target resolves its error, but doesn't
  // promote the old selection to ready without a new verified load.
  await req("/api/model",{action:"delete",id:second.id,confirm:second.name,confirmPath:canonical});
  state=await req("/api/status");assert.equal(state.active,manual.id);assert.equal(state.phase,"idle");
  assert.equal(state.failedModel,undefined);assert.equal(state.error,"");assert.equal(state.ready,false);
  await assert.rejects(fs.stat(canonical),{code:"ENOENT"});
  await assert.rejects(fs.stat(canonical+".partial"),{code:"ENOENT"});
  t.diagnostic("Pinned Tiny-voca M2/F2 generated distinct non-silent 24kHz WAV; exact 1MiB flat resume, canonical package_id, original root reuse, persisted IDs/takes, same-size corruption blocked and repaired.");
});
