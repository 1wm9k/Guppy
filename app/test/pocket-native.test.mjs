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
const engine=process.env.GUPPY_TEST_PACKAGE_ENGINE,tiny=process.env.GUPPY_TEST_PACKAGE_TINY;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function copyPrefix(src,dest,length){const fd=await fs.open(src,"r"),bytes=Buffer.alloc(length);try{assert.equal((await fd.read(bytes,0,length,0)).bytesRead,length);}finally{await fd.close();}await fs.writeFile(dest,bytes);}
async function flip(file,offset){const fd=await fs.open(file,"r+");try{const b=Buffer.alloc(1);assert.equal((await fd.read(b,0,1,offset)).bytesRead,1);const original=b[0];b[0]^=0xff;await fd.write(b,0,1,offset);return original;}finally{await fd.close();}}
async function restore(file,offset,value){const fd=await fs.open(file,"r+");try{await fd.write(Buffer.from([value]),0,1,offset);}finally{await fd.close();}}
function audio(bytes){const wav=turnAudio(bytes);assert.equal(wav.rate,24000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(x=>x!==0));return wav;}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");

for(const [family,pocketDir,referenceWav,label] of [
  ["pocket_tts",process.env.GUPPY_TEST_POCKET_DIR,null,"PocketTTS EN Q8"],
  ["pocket_tts_small",process.env.GUPPY_TEST_POCKET_SMALL_DIR,process.env.GUPPY_TEST_POCKET_SMALL_REF,"PocketTTS Small EN 18M ReFL F32"],
]) {
const pocket=catalog.find(c=>c.family===family),alba=pocket.assets[0],speaker=family+"_alba",small=family==="pocket_tts_small";
const unsupported=small?/Unsupported PocketTTS Small artifact/:/Unsupported PocketTTS artifact/;
test(`real ${label} package resumes both files, speaks Alba and clones WAV without transcript`,{
  skip:!engine||!pocketDir||(small?!referenceWav:!tiny)?"provide pinned engine, exact package and original spoken reference fixture":false,
  timeout:300000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-pocket-native-"));
  const data=path.join(root,"data"),models=path.join(root,"models"),canonical=path.join(models,pocket.nativePackage.directory);
  const primary=path.join(canonical,pocket.name),sidecar=path.join(canonical,alba.relativePath),log=path.join(root,"fetch.log");
  const source=path.resolve(pocketDir),manual=path.join(root,"manual"),manualPrimary=path.join(manual,"renamed-pocket.gguf");
  let app,logs="",base;
  t.after(async()=>{
    if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}
    await fs.rm(root,{recursive:true,force:true});
  });
  await fs.mkdir(path.dirname(sidecar),{recursive:true});await fs.mkdir(manual);
  await copyPrefix(path.join(source,alba.relativePath),sidecar+".partial",1024*1024);
  await copyPrefix(path.join(source,pocket.name),primary+".partial",2*1024*1024);
  database(data).config("model",{version:5,dir:models,pending:pocket.id,pendingDirectory:canonical,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[family]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/pocket-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,
      DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_POCKET_FAMILY:family,GUPPY_TEST_POCKET_DIR:source,GUPPY_TEST_POCKET_INSTALLED:canonical,GUPPY_TEST_POCKET_LOG:log},stdio:["ignore","pipe","pipe"],
  });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  async function req(endpoint,body) {
    const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();
  }
  async function ready(phase="ready") {
    let state;
    for(let i=0;i<1000;i++){
      state=await req("/api/status");
      if(state.phase===phase&&!state.changing&&!state.pending)return state;
      if(phase!=="error"&&state.phase==="error")throw Error(state.error+"\n"+logs.slice(-1000));
      await delay(50);
    }
    throw Error("Timed out waiting for "+phase+": "+JSON.stringify(state));
  }
  async function render(lines,modelKey) {
    const take=await req("/api/render",{lines,seed:347,modelKey});
    assert.equal(take.modelKey,modelKey);
    const bytes=await req("/takes/"+take.id+".wav");audio(bytes);
    return {take,bytes};
  }
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    let state=await req("/api/status");assert.equal(state.phase,"paused");assert.equal(state.pendingDirectory,canonical);
    await req("/api/model",{action:"download",id:pocket.id,path:models});state=await ready();
    const item=state.items.find(i=>i.file===primary);assert.ok(item);assert.equal(item.variant,pocket.variant);assert.equal(item.family,family);assert.equal(item.catalogId,pocket.id);
    assert.equal(state.loadMethod,"package");assert.equal(state.packageId,pocket.nativePackage.id);
    assert.equal((await fs.stat(primary)).size,pocket.size);assert.equal((await fs.stat(sidecar)).size,alba.size);
    for(const result of [primary,sidecar])await assert.rejects(fs.stat(result+".partial"),{code:"ENOENT"});
    const ranges=(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);
    assert.deepEqual(ranges[0],{relative:alba.relativePath,start:1024*1024,end:alba.size-1});
    let offset=2*1024*1024;
    for(const r of ranges.slice(1)){assert.equal(r.relative,pocket.name);assert.equal(r.start,offset);offset=r.end+1;}
    assert.equal(offset,pocket.size);
    const sentence="The blue lantern shines beside our quiet window.";
    const stock=await render([{text:sentence}],item.id);
    if(!small&&process.env.GUPPY_TEST_POCKET_PREVIEW_WAV)await fs.writeFile(process.env.GUPPY_TEST_POCKET_PREVIEW_WAV,stock.bytes,{flag:"wx"});
    let ref,voice;
    if(small){
      // Original synthetic speech fixture, never a downloaded voice recording.
      // Exercise the same upload/FFmpeg path as the Clone UI.
      ref={bytes:await fs.readFile(referenceWav)};
      voice=await req("/api/voice",{name:"Synthetic canary",audio:ref.bytes.toString("base64"),text:""});
    }else{
      await req("/api/model",{action:"use",path:path.resolve(tiny)});state=await ready();
      ref=await render([{text:"The little lantern glows beside our quiet window. The morning wind is moving softly through the garden.",voice:"tiny_voca_F2"}],state.active);
      await req("/api/model",{action:"load",id:item.id});state=await ready();assert.equal(state.loadMethod,"package");
      voice=await req("/api/voice",{name:"Synthetic canary",take:ref.take.id,text:""});
    }
    assert.equal(voice.text,"");
    const cloned=await render([{text:sentence,voice:voice.id}],item.id);
    assert.notEqual(sha(stock.bytes),sha(cloned.bytes));
    const mixed=await render([{text:"A little boat crosses the river.",voice:speaker},{text:"The water is calm today.",voice:voice.id}],item.id);
    assert.equal(mixed.take.lines.length,2);assert.equal(mixed.take.lines[0].voice,speaker);assert.equal(mixed.take.lines[1].voice,voice.id);
    const preview=await req("/api/clone-preview",{modelKey:item.id,text:"",sample:"The garden is quiet.",audio:ref.bytes.toString("base64")});audio(preview);
    t.diagnostic(`Native Alba ${audio(stock.bytes).pcm.length/48000}s, cloned ${audio(cloned.bytes).pcm.length/48000}s, dialogue ${audio(mixed.bytes).pcm.length/48000}s, preview clone valid mono 24kHz; no transcript.`);
    // Reject missing/corrupt companion before registering arbitrary renamed
    // imports; when both bytes match, allow exact verified absolute path.
    await fs.copyFile(path.join(source,pocket.name),manualPrimary);
    const before=(await req("/api/status")).items.length;
    await assert.rejects(req("/api/model",{action:"use",path:manualPrimary}),/native package directory|Missing or incomplete/);
    assert.equal((await req("/api/status")).items.length,before);
    const manualSide=path.join(manual,alba.relativePath);await fs.mkdir(path.dirname(manualSide));await fs.copyFile(path.join(source,alba.relativePath),manualSide);
    const old=await flip(manualSide,alba.size-1);
    await assert.rejects(req("/api/model",{action:"use",path:manualPrimary}),/SHA-256 mismatch/);
    assert.equal((await req("/api/status")).items.length,before);
    await restore(manualSide,alba.size-1,old);
    await req("/api/model",{action:"use",path:manualPrimary});state=await ready();
    const imported=state.items.find(i=>i.file===manualPrimary);assert.ok(imported);assert.equal(imported.variant,pocket.variant);assert.equal(imported.family,family);assert.equal(imported.catalogId,pocket.id);
    assert.equal(state.loadMethod,"path");assert.equal(state.packageId,undefined);await render([{text:"The sky is clear.",voice:speaker}],imported.id);
    // Default root changes cannot bypass checks of an installed native package.
    const other=path.join(root,"other");await fs.mkdir(other);
    await req("/api/model",{action:"settings",dir:other,backend:"cpu",auto:false,idle:0});
    const damaged=await flip(sidecar,alba.size-1);
    await req("/api/model",{action:"load",id:item.id});state=await ready("error");
    assert.match(state.error,/SHA-256 mismatch/);assert.equal(state.failedModel,item.id);assert.equal(state.active,imported.id);assert.equal(state.ready,false);
    await restore(sidecar,alba.size-1,damaged);await req("/api/model",{action:"load",id:item.id});state=await ready();
    assert.equal(state.loadMethod,"package");assert.equal(state.dir,other);assert.deepEqual(await req("/api/model",{action:"verify",id:item.id}),{verified:true});
    // An unsupported opaque checkpoint identity cannot be guessed from the
    // shared multilingual family spec; the existing item remains untouched.
    const fd=await fs.open(manualPrimary,"r"),header=Buffer.alloc(1024*1024);try{await fd.read(header,0,header.length,0);}finally{await fd.close();}
    const nameOffset=header.indexOf(Buffer.from(pocket.ggufName));assert.ok(nameOffset>=0);
    const letter=await flip(manualPrimary,nameOffset);
    await assert.rejects(req("/api/model",{action:"use",path:manualPrimary}),unsupported);
    await assert.rejects(req("/api/model",{action:"delete",id:imported.id,confirm:imported.name,confirmPath:manualPrimary}),unsupported);
    await restore(manualPrimary,nameOffset,letter);
    // A broken companion must still block import/load, but cannot trap the
    // explicitly confirmed registered primary. Preserve the damaged companion
    // as-is and keep the path confirmation and primary identity checks.
    const broken=Buffer.from("KEEP damaged companion");await fs.writeFile(manualSide,broken);
    await assert.rejects(req("/api/model",{action:"use",path:manualPrimary}),/Missing or incomplete/);
    await req("/api/model",{action:"load",id:imported.id});state=await ready("error");
    assert.equal(state.failedModel,imported.id);assert.equal(state.active,item.id);
    await assert.rejects(req("/api/model",{action:"delete",id:imported.id,confirm:imported.name,confirmPath:other}),/Protected file/);
    assert.equal((await fs.stat(manualPrimary)).size,pocket.size);
    await req("/api/model",{action:"delete",id:imported.id,confirm:imported.name,confirmPath:manualPrimary});
    await assert.rejects(fs.stat(manualPrimary),{code:"ENOENT"});assert.deepEqual(await fs.readFile(manualSide),broken);
    state=await req("/api/status");assert.equal(state.active,item.id);assert.equal(state.phase,"idle");assert.equal(state.failedModel,undefined);
    // A missing companion on the selected native package must also refuse
    // loading yet allow explicit deletion of only its known primary GGUF.
    const kept=sidecar+".kept";await fs.rename(sidecar,kept);
    await req("/api/model",{action:"load",id:item.id});state=await ready("error");assert.equal(state.failedModel,item.id);
    assert.match(state.error,/Missing or incomplete/);
    await req("/api/model",{action:"delete",id:item.id,confirm:item.name,confirmPath:primary});
    await assert.rejects(fs.stat(primary),{code:"ENOENT"});assert.equal(sha(await fs.readFile(kept)),alba.sha);
    state=await req("/api/status");assert.equal(state.failedModel,undefined);assert.equal(state.error,"");assert.equal(state.ready,false);
    t.diagnostic("Exact nested asset/primary resume, canonical native identity, renamed verified path import, unsupported identity/missing/corrupt sidecar blocked, old-root digest guard; explicit primary deletion works with missing/damaged companion without touching it.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-2500));}catch{}throw e;}
});
}
