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
const model=catalog.find(c=>c.family==="gradium_phonon"),voice=model.assets[0];
const engine=process.env.GUPPY_TEST_PACKAGE_ENGINE,source=process.env.GUPPY_TEST_GRADIUM_DIR;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function prefix(src,dest,length){const fd=await fs.open(src,"r"),bytes=Buffer.alloc(length);try{assert.equal((await fd.read(bytes,0,length,0)).bytesRead,length);}finally{await fd.close();}await fs.writeFile(dest,bytes);}
async function byte(file,offset,value){const fd=await fs.open(file,"r+");try{const b=Buffer.alloc(1);assert.equal((await fd.read(b,0,1,offset)).bytesRead,1);const original=b[0];b[0]=value??(original^0xff);await fd.write(b,0,1,offset);return original;}finally{await fd.close();}}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");

test("real Gradium Phonon 31M English resumes exact package and speaks with fixed prepared voice",{
  skip:!engine||!source?"set GUPPY_TEST_PACKAGE_ENGINE and GUPPY_TEST_GRADIUM_DIR":false,timeout:180000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-gradium-")),data=path.join(root,"data"),models=path.join(root,"models");
  const target=path.join(models,"phonon-31m-en"),primary=path.join(target,model.name),side=path.join(target,voice.name),log=path.join(root,"fetch.log");
  const cache=path.resolve(source),manual=path.join(root,"manual"),manualPrimary=path.join(manual,"renamed-phonon.gguf"),manualSide=path.join(manual,voice.name);
  let app,logs="",base;
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  await fs.mkdir(target,{recursive:true});await fs.mkdir(manual);
  await prefix(path.join(cache,voice.name),side+".partial",64*1024);
  await prefix(path.join(cache,model.name),primary+".partial",1024*1024);
  database(data).config("model",{version:5,dir:models,pending:model.id,pendingDirectory:target,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[model.family]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/gradium-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),
      GUPPY_TEST_GRADIUM_DIR:cache,GUPPY_TEST_GRADIUM_INSTALLED:target,GUPPY_TEST_GRADIUM_LOG:log},stdio:["ignore","pipe","pipe"],
  });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  async function req(endpoint,body) {
    const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();
  }
  async function ready(phase="ready") {
    let state;for(let i=0;i<1000;i++){
      state=await req("/api/status");if(state.phase===phase&&!state.changing&&!state.pending)return state;
      if(phase!=="error"&&state.phase==="error")throw Error(state.error+"\n"+logs.slice(-1000));await delay(50);
    }throw Error("Timed out waiting for "+phase+": "+JSON.stringify(state));
  }
  async function render(lines,id) {
    const take=await req("/api/render",{lines,seed:347,modelKey:id});assert.equal(take.modelKey,id);
    const bytes=await req("/takes/"+take.id+".wav"),wav=turnAudio(bytes);
    assert.equal(wav.rate,24000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(x=>x!==0));
    return {sha:sha(bytes),duration:wav.pcm.length/48000,take};
  }
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    let state=await req("/api/status");assert.equal(state.phase,"paused");assert.equal(state.pendingDirectory,target);
    await req("/api/model",{action:"download",id:model.id,path:models});state=await ready();
    const item=state.items.find(i=>i.file===primary);assert.ok(item);assert.equal(item.variant,"31M-English");
    assert.equal(state.loadMethod,"package");assert.equal(state.packageId,"gradium_phonon_31m_en_q8_0");
    assert.equal((await fs.stat(primary)).size,model.size);assert.equal((await fs.stat(side)).size,voice.size);
    for(const result of [primary,side])await assert.rejects(fs.stat(result+".partial"),{code:"ENOENT"});
    const ranges=(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);
    assert.deepEqual(ranges[0],{relative:voice.name,start:64*1024,end:voice.size-1});let offset=1024*1024;
    for(const r of ranges.slice(1)){assert.equal(r.relative,model.name);assert.equal(r.start,offset);offset=r.end+1;}assert.equal(offset,model.size);
    const a=await render([{text:"The red boat floats beside the old wooden pier."}],item.id);
    const b=await render([{text:"A quiet garden waits for the morning sun.",voice:"stale-recording"}],item.id);
    assert.notEqual(a.sha,b.sha);assert.equal(b.take.lines[0].voice,"");
    const duo=await render([{text:"The river is calm."},{text:"The lantern is bright.",voice:"another-stale-id"}],item.id);
    assert.equal(duo.take.lines.length,2);
    await assert.rejects(req("/api/clone-preview",{modelKey:item.id,text:"",sample:"Hello.",audio:""}),/Model not ready/);
    t.diagnostic(`Native fixed voice: distinct non-silent mono 24kHz utterances ${a.duration}s, ${b.duration}s; dialogue ${duo.duration}s; clone endpoint refused.`);
    // Exact known artifact may be renamed, but never registered until the
    // prepared companion is present and SHA-verified.
    await fs.copyFile(path.join(cache,model.name),manualPrimary);const count=state.items.length;
    await assert.rejects(req("/api/model",{action:"use",path:manualPrimary}),/Missing or incomplete/);
    assert.equal((await req("/api/status")).items.length,count);
    await fs.copyFile(path.join(cache,voice.name),manualSide);
    const old=await byte(manualSide,voice.size-1);
    await assert.rejects(req("/api/model",{action:"use",path:manualPrimary}),/SHA-256 mismatch/);
    assert.equal((await req("/api/status")).items.length,count);
    await byte(manualSide,voice.size-1,old);
    await req("/api/model",{action:"use",path:manualPrimary});state=await ready();
    const imported=state.items.find(i=>i.file===manualPrimary);assert.ok(imported);assert.equal(imported.variant,"31M-English");
    assert.equal(imported.catalogId,model.id);assert.equal(state.loadMethod,"path");await render([{text:"The sky is clear."}],imported.id);
    // An unsupported opaque-header candidate and any changed voice state must
    // not silently become the language-specific known artifact.
    const fd=await fs.open(manualPrimary,"r"),header=Buffer.alloc(1024*1024);try{await fd.read(header,0,header.length,0);}finally{await fd.close();}
    const nameOffset=header.indexOf(Buffer.from(model.ggufName));assert.ok(nameOffset>=0);
    const nameByte=await byte(manualPrimary,nameOffset);await assert.rejects(req("/api/model",{action:"use",path:manualPrimary}),/Unsupported Gradium Phonon artifact/);await byte(manualPrimary,nameOffset,nameByte);
    const other=path.join(root,"other");await fs.mkdir(other);
    await req("/api/model",{action:"settings",dir:other,backend:"cpu",auto:false,idle:0});
    const bad=await byte(side,voice.size-1);
    await req("/api/model",{action:"load",id:item.id});state=await ready("error");
    assert.match(state.error,/SHA-256 mismatch/);assert.equal(state.failedModel,item.id);assert.equal(state.active,imported.id);
    await byte(side,voice.size-1,bad);await req("/api/model",{action:"load",id:item.id});state=await ready();
    assert.equal(state.loadMethod,"package");assert.equal(state.dir,other);assert.deepEqual(await req("/api/model",{action:"verify",id:item.id}),{verified:true});
    t.diagnostic("Exact partial resumes, native package, renamed verified path, missing/corrupt prepared voice and unknown artifact rejected, old-root SHA gate passed.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-2500));}catch{}throw e;}
});
