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
const chotu=catalog.find(c=>c.family==="chotu_tts"),sano=catalog.find(c=>c.family==="sanotts");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_PACKAGE_TINY:tiny,GUPPY_TEST_CHOTU_DIR:source,GUPPY_TEST_SANO_DIR:sanoSource,GUPPY_TEST_ESPEAK_LIBRARY:lib,GUPPY_TEST_ESPEAK_DATA:lang}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");

test("real Chotu 0.3 native package: eight English voices, verified child-only eSpeak env and Sano switching",{
  skip:process.platform!=="linux"||!engine||!tiny||!source||!sanoSource||!lib||!lang?"provide cached Chotu/Sano/Tiny, pinned engine and isolated Linux eSpeak paths":false,timeout:240000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-chotu-")),data=path.join(root,"data"),models=path.join(root,"models"),target=path.join(models,chotu.nativePackage.directory),sanoTarget=path.join(models,sano.nativePackage.directory);
  const primary=path.join(target,chotu.name),log=path.join(root,"requests.log"),cache=path.resolve(source);
  const dependency=path.join(root,"eSpeak Тест 1.52.0"),depData=path.join(dependency,"espeak-ng-data");
  const actualLib=await fs.realpath(path.resolve(lib)),depLib=path.join(dependency,path.basename(actualLib));
  const invalidLibrary=path.join(root,"invalid-inherited-library"),invalidData=path.join(root,"invalid-inherited-data");
  let app,logs="",base;
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  await fs.mkdir(target,{recursive:true});await fs.mkdir(sanoTarget);await fs.mkdir(dependency);
  await fs.copyFile(actualLib,depLib);await fs.cp(path.resolve(lang),depData,{recursive:true});
  const sourceBytes=await fs.readFile(path.join(cache,chotu.name));assert.equal(sourceBytes.length,chotu.size);assert.equal(sha(sourceBytes),chotu.sha);
  await fs.writeFile(primary+".partial",sourceBytes.subarray(0,1024*1024));
  for(const file of [sano.name,...sano.assets.map(a=>a.name)])await fs.copyFile(path.join(sanoSource,file),path.join(sanoTarget,file));
  database(data).config("model",{version:5,dir:models,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["chotu_tts","sanotts","tiny_voca"]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/chotu-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),
      GUPPY_TEST_CHOTU_DIR:cache,GUPPY_TEST_CHOTU_LOG:log,LD_LIBRARY_PATH:path.dirname(actualLib)+":"+(process.env.LD_LIBRARY_PATH||""),
      AUDIOCPP_ESPEAK_LIBRARY:invalidLibrary,AUDIOCPP_ESPEAK_DATA:invalidData},stdio:["ignore","pipe","pipe"],
  });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  async function req(endpoint,body) {
    const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();
  }
  async function ready(phase="ready") {
    let state;for(let i=0;i<1200;i++){
      state=await req("/api/status");if(state.phase===phase&&!state.changing&&!state.pending)return state;
      if(phase!=="error"&&state.phase==="error")throw Error(state.error+"\n"+logs.slice(-1000));await delay(50);
    }throw Error("Timed out waiting for "+phase+": "+JSON.stringify(state));
  }
  async function render(text,id,voice,rate=24000) {
    const take=await req("/api/render",{lines:[{text,...(voice?{voice}:{})}],seed:381,modelKey:id,sampling:{temperature:0.3,synthesisSpeed:1.2}});
    assert.equal(take.modelKey,id);
    const bytes=await req("/takes/"+take.id+".wav"),wav=turnAudio(bytes);
    assert.equal(wav.rate,rate);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(x=>x!==0));
    return {duration:wav.pcm.length/(rate*2),sha:sha(wav.pcm),take};
  }
  const configure=(library,dir,language)=>req("/api/model",{action:"espeak-settings",library,data:dir,language});
  const records=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    let state=await req("/api/status");assert.equal(state.espeakByLanguage.en.status,"missing");
    await req("/api/model",{action:"use",path:path.resolve(tiny)});state=await ready();const tinyId=state.active;await render("The quiet river shines.",tinyId);
    await req("/api/model",{action:"download",id:chotu.id,path:models});state=await ready("error");
    const item=state.items.find(i=>i.file===primary);assert.ok(item);assert.equal(item.variant,"v0.3");assert.equal(state.active,tinyId);assert.equal(state.failedModel,item.id);assert.equal(state.espeakLanguage,"en");assert.equal(state.espeak.status,"missing");
    const downloads=(await records()).filter(x=>x.range);assert.deepEqual(downloads,[{range:chotu.name,start:1024*1024,end:chotu.size-1}]);
    // Missing English data does not prevent configuring Russian data, and
    // Russian data alone must not clear the failed Chotu model dependency.
    const enUS=path.join(depData,"lang/gmw/en-US");await fs.rename(enUS,enUS+".kept");
    await assert.rejects(configure(depLib,depData,"en"),/en-US/);
    await configure(depLib,depData,"ru");state=await ready("error");assert.equal(state.failedModel,item.id);assert.equal(state.espeakByLanguage.ru.status,"detected");assert.equal(state.espeakByLanguage.en.status,"error");
    await fs.rename(enUS+".kept",enUS);await configure(depLib,depData,"en");
    await req("/api/model",{action:"load",id:item.id});state=await ready();assert.equal(state.active,item.id);assert.equal(state.loadMethod,"package");assert.equal(state.packageId,chotu.nativePackage.id);assert.equal(state.gpu.backend,"cpu");assert.equal(state.espeakByLanguage.en.status,"detected");
    const current=(await records()).filter(x=>x.route==="/v1/models/load"&&x.body.family==="chotu_tts").at(-1).body;
    assert.equal(current.package_id,chotu.nativePackage.id);assert.equal(Object.hasOwn(current,"path"),false);assert.deepEqual(current.session_options,{});
    const ids=["af_heart","af_bella","af_nicole","am_adam","am_fenrir","am_michael","bf_emma","bm_lewis"],digests=[];
    for(const voice of ids){const a=await render("Hello! The little boat is ready at noon.",item.id,"chotu_"+voice);assert.equal(a.take.seed,null);assert.ok(a.duration>0.15&&a.duration<15);digests.push(a.sha);}
    assert.ok(new Set(digests).size>=6,"different preset voices produce different audio");
    state=await req("/api/status");assert.equal(state.espeak.status,"ready");assert.equal(state.espeakByLanguage.ru.status,"detected");
    const speech=(await records()).filter(x=>x.route==="/v1/audio/speech"&&x.body.model==="guppy-"+item.id).map(x=>x.body);
    assert.deepEqual(speech.map(x=>x.voice),ids);for(const x of speech){assert.ok(!Object.hasOwn(x,"seed"));assert.deepEqual(x.options,{});assert.ok(!Object.hasOwn(x,"voice_ref"));}
    const launch=(await records()).filter(x=>x.engineSpawn).at(-1);assert.equal(launch.library,depLib);assert.equal(launch.data,depData);assert.equal(launch.parentLibrary,invalidLibrary);assert.equal(launch.parentData,invalidData);
    // English dependency mutation invalidates only the affected model; Sano
    // can still run through the same shared install using its own session route.
    await fs.rename(enUS,enUS+".kept");state=await req("/api/status");assert.equal(state.espeakByLanguage.en.status,"error");assert.equal(state.espeakByLanguage.ru.status,"detected");assert.equal(state.ready,false);
    await req("/api/model",{action:"use",path:path.join(sanoTarget,sano.name)});state=await ready();const sanoId=state.active;assert.equal(state.packageId,sano.nativePackage.id);await render("За окном тихо падает снег.",sanoId,null,22050);
    const sanoLoad=(await records()).filter(x=>x.route==="/v1/models/load"&&x.body.family==="sanotts").at(-1).body;assert.equal(sanoLoad.session_options["sanotts.espeak_library_path"],depLib);assert.equal(sanoLoad.session_options["sanotts.espeak_data_path"],depData);
    const sanoLaunch=(await records()).filter(x=>x.engineSpawn).at(-1);assert.equal(sanoLaunch.library,null);assert.equal(sanoLaunch.data,null);
    await req("/api/model",{action:"load",id:item.id});state=await ready("error");assert.equal(state.active,sanoId);assert.equal(state.failedModel,item.id);
    await fs.rename(enUS+".kept",enUS);await configure(depLib,depData,"en");await req("/api/model",{action:"load",id:item.id});state=await ready();await render("One more different sentence, please.",item.id,"chotu_bf_emma");assert.equal((await req("/api/status")).espeakByLanguage.en.status,"ready");
    // Structural library inspection is not synthesis proof (Chotu may load
    // lazily before trying the phonemizer on text). Error must be recoverable.
    const wrong=path.join(dependency,"libespeak-ng.so.1.99"),header=Buffer.alloc(128);Buffer.from([0x7f,69,76,70,2,1]).copy(header);header.writeUInt16LE(3,16);header.writeUInt16LE(62,18);await fs.writeFile(wrong,header);
    await configure(wrong,depData,"en");await req("/api/model",{action:"load",id:item.id});
    let bad;for(let i=0;i<500;i++){bad=await req("/api/status");if(!bad.changing&&["error","ready"].includes(bad.phase))break;await delay(50);}
    if(bad.ready)await assert.rejects(req("/api/render",{lines:[{text:"A fresh sentence."}],modelKey:item.id}),/espeak|phonemiz/i);
    state=await ready("error");assert.equal(state.espeakByLanguage.en.status,"error");
    await configure(depLib,depData,"en");await req("/api/model",{action:"load",id:item.id});state=await ready();await render("Working again.",item.id,"chotu_af_heart");
    // Renamed exact artifact remains usable via explicit path, corrupted copy
    // must not enter the model collection even if bounded metadata still fits.
    const manual=path.join(root,"renamed.gguf"),corrupt=path.join(root,"corrupt.gguf");await fs.copyFile(primary,manual);
    const bytes=Buffer.from(sourceBytes);bytes[bytes.length-1]^=1;await fs.writeFile(corrupt,bytes);
    const before=(await req("/api/status")).items.length;await assert.rejects(req("/api/model",{action:"use",path:corrupt}),/checksum|hash|integrity|SHA-256/i);assert.equal((await req("/api/status")).items.length,before);
    await req("/api/model",{action:"use",path:manual});state=await ready();assert.equal(state.loadMethod,"path");await render("Renamed model still works.",state.active,"chotu_am_adam");
    assert.deepEqual((await records()).filter(x=>x.range),downloads);t.diagnostic("All 8 Chotu native preset voices, 24k mono PCM; distinct outputs, exact resumable package, English/Russian dependency isolation, canonical child-only env, actual Sano 22.05k switch, fake lib rejected, recovered, renamed exact import; no redownload.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}throw e;}
});
