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
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {turnAudio} from "../performance.mjs";
import catalog from "../catalog.json" with {type:"json"};
const sano=catalog.find(c=>c.family==="sanotts");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_PACKAGE_TINY:tiny,GUPPY_TEST_SANO_DIR:source,GUPPY_TEST_ESPEAK_LIBRARY:lib,GUPPY_TEST_ESPEAK_DATA:lang}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function prefix(src,dest,length){const fd=await fs.open(src,"r"),bytes=Buffer.alloc(length);try{assert.equal((await fd.read(bytes,0,length,0)).bytesRead,length);}finally{await fd.close();}await fs.writeFile(dest,bytes);}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");

test("real sanoTTS RU with isolated eSpeak: optional dependency, verified package, deterministic Cyrillic synthesis",{
  skip:process.platform!=="linux"||!engine||!tiny||!source||!lib||!lang?"provide cached Sano/Tiny, pinned engine and isolated Linux eSpeak paths":false,timeout:240000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-sano-")),data=path.join(root,"data"),models=path.join(root,"models"),target=path.join(models,"sanoTTS-ru-GGUF");
  const primary=path.join(target,sano.name),config=path.join(target,"config.json"),log=path.join(root,"requests.log");
  const cache=path.resolve(source),dependency=path.join(root,"Тест eSpeak 1.52.0"),depData=path.join(dependency,"espeak-ng-data");
  const actualLib=await fs.realpath(path.resolve(lib)),depLib=path.join(dependency,path.basename(actualLib));
  let app,logs="",base;
  async function stop(){if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}app=null;}
  t.after(async()=>{await stop();await fs.rm(root,{recursive:true,force:true});});
  await fs.mkdir(target,{recursive:true});await fs.mkdir(dependency);
  await fs.copyFile(actualLib,depLib);await fs.cp(path.resolve(lang),depData,{recursive:true});
  await prefix(path.join(cache,"config.json"),config+".partial",512);await prefix(path.join(cache,sano.name),primary+".partial",1024*1024);
  const store=database(data);store.config("model",{version:5,dir:models,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["sanotts"]});
  // Only this test child can see the isolated library closure. The product
  // never installs anything or changes global PATH/LD_LIBRARY_PATH.
  const env={...process.env,STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),
    GUPPY_TEST_SANO_DIR:cache,GUPPY_TEST_SANO_INSTALLED:target,GUPPY_TEST_SANO_LOG:log,
    LD_LIBRARY_PATH:path.dirname(actualLib)+":"+(process.env.LD_LIBRARY_PATH||""),
    AUDIOCPP_ESPEAK_LIBRARY:path.join(root,"invalid-inherited-library"),AUDIOCPP_ESPEAK_DATA:path.join(root,"invalid-inherited-data")};
  async function start(){
    const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
    app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/sano-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
      env:{...env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend)},stdio:["ignore","pipe","pipe"],
    });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))return;await delay(30);}
    throw Error("Guppy not ready "+logs);
  }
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
  async function render(text,id,rate,speed=1,seed=347) {
    const take=await req("/api/render",{lines:[{text}],seed,modelKey:id,sampling:{synthesisSpeed:speed}});
    assert.equal(take.modelKey,id);
    const bytes=await req("/takes/"+take.id+".wav"),wav=turnAudio(bytes);
    assert.equal(wav.rate,rate);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(x=>x!==0));
    return {duration:wav.pcm.length/(rate*2),sha:sha(wav.pcm),take};
  }
  const configure=(library,dir)=>req("/api/model",{action:"espeak-settings",library,data:dir});
  const records=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  try{
    await start();let state=await req("/api/status");
    // Auto discovery must not search the isolated QA LD_LIBRARY_PATH or the
    // inherited bogus eSpeak env. A system eSpeak install is not required.
    assert.equal(state.espeak.status,"missing");
    await req("/api/model",{action:"use",path:path.resolve(tiny)});state=await ready();
    const tinyId=state.active;assert.equal(state.espeak.status,"missing");await render("The quiet river shines.",tinyId,24000);
    await req("/api/model",{action:"download",id:sano.id,path:models});state=await ready("error");
    const item=state.items.find(i=>i.file===primary);assert.ok(item);assert.equal(item.variant,"RU");
    assert.equal(state.failedModel,item.id);assert.equal(state.active,tinyId);assert.match(state.error,/eSpeak-ng/);
    const downloads=(await records()).filter(x=>x.range);
    assert.deepEqual(downloads,[{range:"config.json",start:512,end:sano.assets[0].size-1},{range:sano.name,start:1024*1024,end:sano.size-1}]);
    // Detect is read-only and validates known system candidates, not an installer.
    assert.equal((await req("/api/model",{action:"espeak-detect"})).espeak.status,"missing");
    await assert.rejects(configure(depLib,dependency),/espeak-ng-data/);
    await assert.rejects(configure(path.join(root,"missing.so"),depData),/Missing library/);
    const wrong=path.join(root,"wrong");await fs.mkdir(wrong);const wrongLib=path.join(wrong,"libespeak-ng.so.1");
    const badHeader=Buffer.alloc(64);Buffer.from([0x7f,69,76,70,1,1]).copy(badHeader);await fs.writeFile(wrongLib,badHeader);
    await assert.rejects(configure(wrongLib,depData),/architecture/);
    assert.equal((await req("/api/status")).espeak.status,"missing");
    // Forgetting the unrelated active Tiny previously lost the private
    // dependency-failure tag, leaving Sano's stale error after valid config.
    const missingError=state.error;
    await req("/api/model",{action:"forget",id:tinyId});state=await ready("error");
    assert.equal(state.active,undefined);assert.equal(state.failedModel,item.id);assert.equal(state.error,missingError);
    assert.equal((await configure(depLib,depData)).espeak.status,"detected");
    state=await ready("select");assert.equal(state.failedModel,undefined);assert.equal(state.error,"");
    await req("/api/model",{action:"use",path:path.resolve(tiny)});state=await ready();assert.equal(state.active,tinyId);
    assert.equal((await configure("","")).espeak.status,"missing");
    await req("/api/model",{action:"load",id:item.id});state=await ready("error");assert.equal(state.failedModel,item.id);
    assert.equal((await configure(depLib,depData)).espeak.status,"detected");
    state=await req("/api/status");assert.equal(state.active,tinyId);assert.equal(state.phase,"idle");assert.equal(state.failedModel,undefined);
    // Forgetting the failed target clears only its error and keeps package bytes.
    await configure("","");await req("/api/model",{action:"load",id:item.id});state=await ready("error");
    await req("/api/model",{action:"forget",id:item.id});state=await ready("idle");assert.equal(state.failedModel,undefined);assert.equal(state.active,tinyId);
    assert.equal((await fs.stat(primary)).size,sano.size);assert.equal((await fs.stat(config)).size,sano.assets[0].size);
    await configure(depLib,depData);await req("/api/model",{action:"use",path:primary});state=await ready();assert.equal(state.active,item.id);
    assert.equal(state.loadMethod,"package");assert.equal(state.packageId,"sanotts_ru_orig");assert.equal(state.espeak.status,"detected");
    const load=(await records()).filter(x=>x.route==="/v1/models/load"&&x.body.family==="sanotts").at(-1).body;
    assert.equal(load.package_id,"sanotts_ru_orig");assert.equal(Object.hasOwn(load,"path"),false);
    assert.equal(load.session_options["sanotts.espeak_library_path"],depLib);assert.equal(load.session_options["sanotts.espeak_data_path"],depData);
    const text="Сегодня 12 декабря. За окном тихо падает снег!";
    const a=await render(text,item.id,22050,1,347);assert.equal(a.take.seed,null);
    const b=await render(text,item.id,22050,1,1200);assert.equal(b.take.seed,null);assert.equal(a.sha,b.sha,"deterministic Piperlite ignores seed");
    const slow=await render(text,item.id,22050,.75),fast=await render(text,item.id,22050,1.5);
    assert.ok(slow.duration>fast.duration*1.15,[slow.duration,fast.duration]);
    const oov=await render("Гиперзвёздолёт летит к берегу, а чайник уже свистит.",item.id,22050);
    assert.notEqual(a.sha,oov.sha);assert.equal((await req("/api/status")).espeak.status,"ready");
    for(const entry of (await records()).filter(x=>x.route==="/v1/audio/speech"&&x.body.model==="guppy-"+item.id))assert.ok(!Object.hasOwn(entry.body,"seed"));
    await assert.rejects(req("/api/clone-preview",{modelKey:item.id,sample:"Привет.",audio:""}),/Model not ready/);
    t.diagnostic(`Sano RU native ${a.duration}s, OOV ${oov.duration}s, slow ${slow.duration}s > fast ${fast.duration}s, identical PCM across different seeds, mono 22050 Hz.`);
    const savedDb=new DatabaseSync(path.join(data,"guppy.db"),{readOnly:true});
    try{assert.deepEqual(JSON.parse(savedDb.prepare("SELECT value FROM config WHERE key='espeak'").get().value),{library:depLib,data:depData});}finally{savedDb.close();}
    // Missing Russian dictionary invalidates a loaded dependency, but does
    // not stop other models or delete/re-download the Sano package.
    const dict=path.join(depData,"ru_dict"),kept=dict+".kept";await fs.rename(dict,kept);
    state=await req("/api/status");assert.equal(state.espeak.status,"error");assert.equal(state.ready,false);assert.equal(state.failedModel,item.id);
    await assert.rejects(req("/api/render",{lines:[{text:"Привет."}],modelKey:item.id}),/Model not ready/);
    await req("/api/model",{action:"load",id:tinyId});state=await ready();assert.equal(state.espeak.status,"error");await render("A little yellow boat.",tinyId,24000);
    await fs.rename(kept,dict);await req("/api/model",{action:"load",id:item.id});state=await ready();assert.equal(state.espeak.status,"detected");
    await render("Слышно тихий ветер.",item.id,22050);assert.equal((await req("/api/status")).espeak.status,"ready");
    // A structural ELF fixture is not trusted proof of symbols. Only loading
    // the chosen model through the real engine can establish readiness.
    const fake=path.join(wrong,"libespeak-ng.so.1.99"),fakeHeader=Buffer.alloc(128);
    Buffer.from([0x7f,69,76,70,2,1]).copy(fakeHeader);fakeHeader.writeUInt16LE(3,16);fakeHeader.writeUInt16LE(62,18);await fs.writeFile(fake,fakeHeader);
    assert.equal((await configure(fake,depData)).espeak.status,"detected");
    await req("/api/model",{action:"load",id:item.id});state=await ready("error");
    assert.match(state.error,/espeak|phonemiz/i);assert.equal(state.ready,false);assert.equal(state.espeak.status,"error");
    await configure(depLib,depData);await req("/api/model",{action:"load",id:item.id});state=await ready();await render("Всё снова работает.",item.id,22050);
    // Dependency settings must not erase a separate failed model's artifact
    // error, even when changing paths unloads the previous Sano instance.
    const spare=path.join(root,"spare-tiny");await fs.mkdir(spare);const spareFile=path.join(spare,path.basename(tiny));await fs.copyFile(path.resolve(tiny),spareFile);
    await req("/api/model",{action:"use",path:spareFile});state=await ready();const spareId=state.active;
    await req("/api/model",{action:"load",id:item.id});state=await ready();assert.equal(state.active,item.id);
    await fs.truncate(spareFile,128);
    await req("/api/model",{action:"load",id:spareId});state=await ready("error");assert.equal(state.active,item.id);assert.equal(state.failedModel,spareId);
    const artifactError=state.error;assert.doesNotMatch(artifactError,/eSpeak-ng:/);
    await configure("","");state=await ready("error");assert.equal(state.failedModel,spareId);assert.equal(state.error,artifactError);
    await configure(depLib,depData);state=await ready("error");assert.equal(state.failedModel,spareId);assert.equal(state.error,artifactError);
    await req("/api/model",{action:"forget",id:spareId});state=await ready("idle");assert.equal(state.failedModel,undefined);
    await req("/api/model",{action:"load",id:item.id});state=await ready();await render("Проверка завершена.",item.id,22050);
    // A config claiming a different locale must not be registered as RU.
    const manual=path.join(root,"manual"),manualPrimary=path.join(manual,"renamed-ru.gguf"),manualConfig=path.join(manual,"config.json");await fs.mkdir(manual);
    await fs.copyFile(path.join(cache,sano.name),manualPrimary);const correct=await fs.readFile(path.join(cache,"config.json"));
    const wrongConfig=correct.toString("utf8").replace(/"language"\s*:\s*"ru"/,m=>m.replace('"ru"','"en"'));
    assert.notEqual(wrongConfig,correct.toString("utf8"));await fs.writeFile(manualConfig,wrongConfig);
    const count=(await req("/api/status")).items.length;await assert.rejects(req("/api/model",{action:"use",path:manualPrimary}),/Unsupported sanoTTS config/);
    assert.equal((await req("/api/status")).items.length,count);await fs.writeFile(manualConfig,correct);
    await req("/api/model",{action:"use",path:manualPrimary});state=await ready();
    const imported=state.items.find(i=>i.file===manualPrimary);assert.ok(imported);assert.equal(imported.variant,"RU");assert.equal(state.loadMethod,"path");
    await render("В комнате светло.",imported.id,22050);
    assert.equal((await req("/api/status")).espeak.status,"ready");
    await stop();await start();state=await req("/api/status");assert.equal(state.espeak.status,"detected");assert.equal(state.active,imported.id);assert.equal(state.phase,"idle");
    await req("/api/model",{action:"load",id:imported.id});state=await ready();await render("Тест после перезапуска.",imported.id,22050);
    assert.equal((await req("/api/status")).espeak.status,"ready");assert.deepEqual((await records()).filter(x=>x.range),downloads);
    t.diagnostic("Missing/invalid dependency, bad architecture, data change, real engine rejection of fake library, recovered paths, exact renamed RU import, wrong locale rejected, persisted paths (not Ready), other model unaffected, no redownload.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}throw e;}
});
