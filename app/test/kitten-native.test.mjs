import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createReadStream} from "node:fs";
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
const kitten=catalog.find(c=>c.family==="kitten_tts"),pocket=catalog.find(c=>c.family==="pocket_tts_small");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_KITTEN_DIR:source,GUPPY_TEST_ESPEAK_LIBRARY:lib,GUPPY_TEST_ESPEAK_DATA:lang,GUPPY_TEST_POCKET_SMALL_DIR:otherSource}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}

test("real KittenTTS Mini 0.8: all eight English preset aliases, native seed/speed and scoped mandatory eSpeak recovery",{
  skip:process.platform!=="linux"||!engine||!source||!lib||!lang?"provide cached pinned Kitten, engine and isolated Linux eSpeak paths":false,timeout:180000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-kitten-")),data=path.join(root,"data"),models=path.join(root,"models"),target=path.join(models,kitten.nativePackage.directory),primary=path.join(target,kitten.name),cache=path.resolve(source),log=path.join(root,"requests.log");
  const dependency=path.join(root,"eSpeak Тест 1.52.0"),depData=path.join(dependency,"espeak-ng-data"),actualLib=await fs.realpath(path.resolve(lib)),depLib=path.join(dependency,path.basename(actualLib));
  const invalidLibrary=path.join(root,"invalid-inherited-library"),invalidData=path.join(root,"invalid-inherited-data");let app,logs="",base;
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  await fs.mkdir(target,{recursive:true});await fs.mkdir(dependency);await fs.copyFile(actualLib,depLib);await fs.cp(path.resolve(lang),depData,{recursive:true});
  const exact=path.join(cache,kitten.name);assert.equal((await fs.stat(exact)).size,kitten.size);assert.equal(await shaFile(exact),kitten.sha);const prefix=Buffer.alloc(1024*1024),fd=await fs.open(exact,"r");try{assert.equal((await fd.read(prefix,0,prefix.length,0)).bytesRead,prefix.length);}finally{await fd.close();}await fs.writeFile(primary+".partial",prefix);
  database(data).config("model",{version:5,dir:models,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["kitten_tts","pocket_tts_small"]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/chotu-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_ESPEAK_FAMILY:"kitten_tts",GUPPY_TEST_ESPEAK_FIXTURE_DIR:cache,GUPPY_TEST_ESPEAK_FIXTURE_LOG:log,LD_LIBRARY_PATH:path.dirname(actualLib)+":"+(process.env.LD_LIBRARY_PATH||""),AUDIOCPP_ESPEAK_LIBRARY:invalidLibrary,AUDIOCPP_ESPEAK_DATA:invalidData},stdio:["ignore","pipe","pipe"],
  });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  async function req(endpoint,body) {const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(phase="ready") {let state;for(let i=0;i<1200;i++){state=await req("/api/status");if(state.phase===phase&&!state.changing&&!state.pending)return state;if(phase!=="error"&&state.phase==="error")throw Error(state.error+"\n"+logs.slice(-1000));await delay(50);}throw Error("Timed out waiting for "+phase+": "+JSON.stringify(state));}
  async function render(text,id,voice,seed=381,speed=1){const take=await req("/api/render",{lines:[{text,...(voice?{voice}:{})}],seed,modelKey:id,sampling:{synthesisSpeed:speed,temperature:0.3}});const wav=turnAudio(await req("/takes/"+take.id+".wav"));assert.equal(take.modelKey,id);assert.equal(wav.rate,24000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(x=>x!==0));return {duration:wav.pcm.length/48000,sha:sha(wav.pcm),take};}
  const configure=(library,dir,language="en")=>req("/api/model",{action:"espeak-settings",library,data:dir,language});
  const records=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    let state=await req("/api/status");assert.equal(state.espeakByLanguage.en.status,"missing");
    await req("/api/model",{action:"download",id:kitten.id,path:models});state=await ready("error");const item=state.items.find(i=>i.file===primary);assert.ok(item);assert.equal(item.variant,"Mini-0.8");assert.equal(state.failedModel,item.id);assert.equal(state.espeakLanguage,"en");assert.equal(state.espeak.status,"missing");
    const ranges=(await records()).filter(x=>x.range);let offset=1024*1024;for(const range of ranges){assert.equal(range.range,kitten.name);assert.equal(range.start,offset);offset=range.end+1;}assert.equal(offset,kitten.size);
    const us=path.join(depData,"lang/gmw/en-US");await fs.rename(us,us+".kept");await assert.rejects(configure(depLib,depData),/en-US/);await fs.rename(us+".kept",us);
    await configure(depLib,depData);await req("/api/model",{action:"load",id:item.id});state=await ready();assert.equal(state.packageId,kitten.nativePackage.id);assert.equal(state.loadMethod,"package");assert.equal(state.espeak.status,"detected");
    const load=(await records()).filter(x=>x.route==="/v1/models/load"&&x.body.family==="kitten_tts").at(-1).body;
    assert.equal(load.package_id,kitten.nativePackage.id);assert.deepEqual(load.session_options,{"kitten_tts.espeak_library_path":depLib,"kitten_tts.espeak_data_path":depData});
    const launch=(await records()).filter(x=>x.engineSpawn).at(-1);assert.equal(launch.library,null);assert.equal(launch.data,null);assert.equal(launch.parentLibrary,invalidLibrary);assert.equal(launch.parentData,invalidData);
    const ids=["Bella","Jasper","Luna","Bruno","Rosie","Hugo","Kiki","Leo"],digests=[];
    for(const voice of ids){const a=await render("The quiet river shines.",item.id,"kitten_"+voice.toLowerCase());assert.equal(a.take.seed,381);assert.ok(a.duration>0.15&&a.duration<15);digests.push(a.sha);}
    assert.equal(new Set(digests).size,8);assert.equal((await req("/api/status")).espeak.status,"ready");
    const speech=(await records()).filter(x=>x.route==="/v1/audio/speech"&&x.body.model==="guppy-"+item.id).map(x=>x.body);
    assert.deepEqual(speech.map(x=>x.voice),ids);for(const x of speech){assert.equal(x.seed,381);assert.deepEqual(x.options,{speed:1});assert.equal(Object.hasOwn(x,"voice_ref"),false);}
    const sentence="There are 42 lanterns on the river today.";
    const normal=await render(sentence,item.id,"kitten_bella",381,1),same=await render(sentence,item.id,"kitten_bella",381,1),different=await render(sentence,item.id,"kitten_bella",382,1),fast=await render(sentence,item.id,"kitten_bella",381,1.5);
    assert.equal(normal.sha,same.sha);assert.notEqual(normal.sha,different.sha);assert.ok(fast.duration<normal.duration,"speed shortens actual speech");
    await assert.rejects(req("/api/clone-preview",{modelKey:item.id,sample:"Hello",audio:""}),/Model not ready/);
    // Structural ELF metadata is not a proof of working eSpeak.
    const wrong=path.join(dependency,"libespeak-ng.so.1.99"),header=Buffer.alloc(128);Buffer.from([0x7f,69,76,70,2,1]).copy(header);header.writeUInt16LE(3,16);header.writeUInt16LE(62,18);await fs.writeFile(wrong,header);
    assert.equal((await configure(wrong,depData)).espeak.status,"detected");await req("/api/model",{action:"load",id:item.id});
    let bad;for(let i=0;i<500;i++){bad=await req("/api/status");if(!bad.changing&&["error","ready"].includes(bad.phase))break;await delay(30);}if(bad.phase==="ready")await assert.rejects(render("There are 42 zorpquax tokens.",item.id,"kitten_bella"),/espeak|phonemiz/i);
    state=await ready("error");assert.equal(state.ready,false);assert.equal(state.espeak.status,"error");
    if(otherSource){await req("/api/model",{action:"use",path:path.resolve(otherSource,pocket.name)});state=await ready();await render("A calm river.",state.active,null);const otherLoad=(await records()).filter(x=>x.route==="/v1/models/load"&&x.body.family==="pocket_tts_small").at(-1).body;assert.deepEqual(otherLoad.session_options,{});}
    await configure(depLib,depData);await req("/api/model",{action:"load",id:item.id});state=await ready();await render("There are 42 zorpquax tokens.",item.id,"kitten_bella");assert.equal((await req("/api/status")).espeak.status,"ready");
    // Dependency revision invalidates the active model without deleting GGUF.
    await fs.rename(us,us+".kept");state=await req("/api/status");assert.equal(state.ready,false);assert.equal(state.espeak.status,"error");await fs.rename(us+".kept",us);
    await configure(depLib,depData);await req("/api/model",{action:"load",id:item.id});state=await ready();
    const manual=path.join(root,"manual-kitten.gguf");await fs.copyFile(path.join(cache,kitten.name),manual);await req("/api/model",{action:"use",path:manual});state=await ready();assert.equal(state.loadMethod,"path");await render("The quiet river shines.",state.active,"kitten_jasper");
    const handle=await fs.open(manual,"r+");try{const byte=Buffer.alloc(1);await handle.read(byte,0,1,kitten.size-1);byte[0]^=1;await handle.write(byte,0,1,kitten.size-1);}finally{await handle.close();}await assert.rejects(req("/api/model",{action:"use",path:manual}),/SHA-256 mismatch/);
    assert.equal(await shaFile(primary),kitten.sha);t.diagnostic(`8 native distinct preset digests mono 24k; same-seed identical, different-seed distinct, speed 1.0 ${normal.duration}s → 1.5 ${fast.duration}s; numeric/OOV eSpeak dependency failure and recovery, child-only exact session paths, verified resume and renamed import; no clone/streaming.`);
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}throw e;}
});
