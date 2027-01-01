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
import {profileFor} from "../tts/registry.mjs";
import {turnAudio} from "../performance.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="kokoro_tts"),profile=profileFor(model),other=catalog.find(c=>c.family==="kale_tts");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_KOKORO_DIR:source,GUPPY_TEST_ESPEAK_LIBRARY:lib,GUPPY_TEST_ESPEAK_DATA:lang,GUPPY_TEST_KALE_DIR:otherSource}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
const samples={"en-US":"The river is calm today.","en-GB":"The garden is quiet today.",es:"La casa está cerca del río.","fr-FR":"La rivière est calme aujourd'hui.",hi:"आज नदी के किनारे शांति है।",it:"Il fiume è tranquillo oggi.","pt-BR":"O rio está calmo hoje.",zh:"今天河边很安静。"};
const canaries=["af_heart","am_michael","bf_emma","bm_lewis","ef_dora","ff_siwis","hf_alpha","if_sara","pf_dora","zf_xiaobei","zm_yunxi"];
test("real Kokoro 82M Q8: eight locale canaries, exact voice route, speed/seed, multilingual eSpeak and bundled Mandarin",{
  skip:process.platform!=="linux"||!engine||!source||!lib||!lang?"provide cached pinned Kokoro, engine and isolated Linux eSpeak paths":false,timeout:300000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-kokoro-")),data=path.join(root,"data"),models=path.join(root,"models"),target=path.join(models,model.nativePackage.directory),primary=path.join(target,model.name),cache=path.resolve(source),log=path.join(root,"requests.log");
  const dependency=path.join(root,"Тест eSpeak 1.52.0"),depData=path.join(dependency,"espeak-ng-data"),actualLib=await fs.realpath(path.resolve(lib)),depLib=path.join(dependency,path.basename(actualLib));
  const invalidLibrary=path.join(root,"invalid-inherited-library"),invalidData=path.join(root,"invalid-inherited-data");let app,logs="",base;
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  await fs.mkdir(target,{recursive:true});await fs.mkdir(dependency);await fs.copyFile(actualLib,depLib);await fs.cp(path.resolve(lang),depData,{recursive:true});
  const exact=path.join(cache,model.name);assert.equal((await fs.stat(exact)).size,model.size);assert.equal(await shaFile(exact),model.sha);
  const prefix=Buffer.alloc(1024*1024),fd=await fs.open(exact,"r");try{assert.equal((await fd.read(prefix,0,prefix.length,0)).bytesRead,prefix.length);}finally{await fd.close();}await fs.writeFile(primary+".partial",prefix);
  database(data).config("model",{version:5,dir:models,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["kokoro_tts","kale_tts"]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/chotu-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_ESPEAK_FAMILY:"kokoro_tts",GUPPY_TEST_ESPEAK_FIXTURE_DIR:cache,GUPPY_TEST_ESPEAK_FIXTURE_LOG:log,LD_LIBRARY_PATH:path.dirname(actualLib)+":"+(process.env.LD_LIBRARY_PATH||""),AUDIOCPP_ESPEAK_LIBRARY:invalidLibrary,AUDIOCPP_ESPEAK_DATA:invalidData},stdio:["ignore","pipe","pipe"],
  });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  async function req(endpoint,body) {const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(phase="ready") {let state;for(let i=0;i<1200;i++){state=await req("/api/status");if(state.phase===phase&&!state.changing&&!state.pending)return state;if(phase!=="error"&&state.phase==="error")throw Error(state.error+"\n"+logs.slice(-1000));await delay(50);}throw Error("Timed out waiting for "+phase+": "+JSON.stringify(state));}
  async function render(text,id,voice,seed=381,speed=1){const take=await req("/api/render",{lines:[{text,...(voice?{voice}:{})}],seed,modelKey:id,sampling:{synthesisSpeed:speed,language:"ja",temperature:0.3}});const wav=turnAudio(await req("/takes/"+take.id+".wav"));assert.equal(take.modelKey,id);assert.equal(wav.rate,24000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(x=>x!==0));return {duration:wav.pcm.length/48000,sha:sha(wav.pcm),take};}
  const configure=(library,dir,language="kokoro")=>req("/api/model",{action:"espeak-settings",library,data:dir,language});
  const records=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    let state=await req("/api/status");assert.equal(state.espeakByLanguage.kokoro.status,"missing");
    await req("/api/model",{action:"download",id:model.id,path:models});state=await ready("error");const item=state.items.find(i=>i.file===primary);assert.ok(item);assert.equal(item.variant,"82M");assert.equal(item.catalogId,model.id);assert.equal(state.failedModel,item.id);assert.equal(state.espeakLanguage,"kokoro");assert.equal(state.espeak.status,"missing");
    const ranges=(await records()).filter(x=>x.range);let offset=1024*1024;for(const range of ranges){assert.equal(range.range,model.name);assert.equal(range.start,offset);offset=range.end+1;}assert.equal(offset,model.size);
    const fr=path.join(depData,"lang/roa/fr");await fs.rename(fr,fr+".kept");await assert.rejects(configure(depLib,depData),/lang\/roa\/fr/);await configure(depLib,depData,"en");state=await ready("error");assert.equal(state.failedModel,item.id);assert.equal(state.espeakByLanguage.en.status,"detected");assert.equal(state.espeakByLanguage.kokoro.status,"error");await fs.rename(fr+".kept",fr);
    await configure(depLib,depData);await req("/api/model",{action:"load",id:item.id});state=await ready();assert.equal(state.packageId,model.nativePackage.id);assert.equal(state.loadMethod,"package");assert.equal(state.espeak.status,"detected");
    const load=(await records()).filter(x=>x.route==="/v1/models/load"&&x.body.family==="kokoro_tts").at(-1).body;assert.equal(load.package_id,model.nativePackage.id);assert.deepEqual(load.session_options,{});
    const launch=(await records()).filter(x=>x.engineSpawn).at(-1);assert.equal(launch.library,depLib);assert.equal(launch.data,depData);assert.equal(launch.parentLibrary,invalidLibrary);assert.equal(launch.parentData,invalidData);
    const ids=process.env.GUPPY_TEST_KOKORO_ALL_VOICES==="1"?Object.values(profile.speakers).map(v=>v.voiceId):canaries;
    const digests=new Set(),langProof=new Set();for(const id of ids){const voice=profile.speakers["kokoro_"+id],sample=samples[voice.language],v=await render(sample,item.id,"kokoro_"+id);assert.equal(v.take.lines[0].voice,"kokoro_"+id);assert.ok(v.duration>0.15&&v.duration<20);digests.add(v.sha);langProof.add(voice.language);}
    assert.equal(langProof.size,8);assert.equal(digests.size,ids.length);assert.equal((await req("/api/status")).espeak.status,"detected","one locale (or bundled Mandarin) does not verify the whole group");
    const speech=(await records()).filter(x=>x.route==="/v1/audio/speech"&&x.body.model==="guppy-"+item.id).map(x=>x.body);assert.deepEqual(speech.map(x=>x.voice),ids);for(const x of speech){assert.equal(x.seed,381);assert.deepEqual(x.options,{speed:1});assert.equal(Object.hasOwn(x,"voice_ref"),false);}
    const sentence="There are 42 lanterns on the river today.";const normal=await render(sentence,item.id,"kokoro_af_heart",381,1),same=await render(sentence,item.id,"kokoro_af_heart",381,1),different=await render(sentence,item.id,"kokoro_af_heart",382,1),fast=await render(sentence,item.id,"kokoro_af_heart",381,1.5);assert.equal(normal.sha,same.sha);assert.notEqual(normal.sha,different.sha);assert.ok(fast.duration<normal.duration,"speed shortens actual speech");
    await assert.rejects(req("/api/clone-preview",{modelKey:item.id,sample:"Hello",audio:""}),/Model not ready/);
    // Mixed-language dialogue uses one voice-derived frontend per independent
    // line, no user-chosen contradictory locale or stale reference path.
    const duo=await req("/api/render",{lines:[{text:"The sky is clear.",voice:"kokoro_af_heart"},{text:"La casa es tranquila.",voice:"kokoro_ef_dora"},{text:"今天很安静。",voice:"kokoro_zf_xiaobei"}],seed:381,modelKey:item.id});assert.deepEqual(duo.lines.map(line=>line.voice),["kokoro_af_heart","kokoro_ef_dora","kokoro_zf_xiaobei"]);const mixed=turnAudio(await req("/takes/"+duo.id+".wav"));assert.equal(mixed.rate,24000);assert.equal(mixed.channels,1);assert.ok(mixed.pcm.some(x=>x!==0));
    // Missing French data invalidates this multilingual model, not the
    // English-only dependency group. Other installed models remain usable.
    await fs.rename(fr,fr+".kept");state=await req("/api/status");assert.equal(state.ready,false);assert.equal(state.espeakByLanguage.kokoro.status,"error");assert.equal(state.espeakByLanguage.en.status,"detected");
    if(otherSource){await req("/api/model",{action:"use",path:path.resolve(otherSource,other.name)});state=await ready();await render("A calm river.",state.active,"kale_kenzie");const otherLoad=(await records()).filter(x=>x.route==="/v1/models/load"&&x.body.family==="kale_tts").at(-1).body;assert.deepEqual(otherLoad.session_options,{"kale_tts.espeak_library_path":depLib,"kale_tts.espeak_data_path":depData});}
    await fs.rename(fr+".kept",fr);await configure(depLib,depData);await req("/api/model",{action:"load",id:item.id});state=await ready();await render(samples["fr-FR"],item.id,"kokoro_ff_siwis");
    // Real runtime must reject a structurally plausible but unloadable eSpeak.
    const wrong=path.join(dependency,"libespeak-ng.so.1.99"),header=Buffer.alloc(128);Buffer.from([0x7f,69,76,70,2,1]).copy(header);header.writeUInt16LE(3,16);header.writeUInt16LE(62,18);await fs.writeFile(wrong,header);
    await configure(wrong,depData);await req("/api/model",{action:"load",id:item.id});let bad;for(let i=0;i<500;i++){bad=await req("/api/status");if(!bad.changing&&["error","ready"].includes(bad.phase))break;await delay(30);}if(bad.phase==="ready")await assert.rejects(render("There are 42 tokens.",item.id,"kokoro_af_heart"),/espeak|phonemiz/i);
    state=await ready("error");assert.match(state.error,/espeak|phonemiz/i);assert.equal(state.espeak.status,"error");assert.equal(state.ready,false);
    await configure(depLib,depData);await req("/api/model",{action:"load",id:item.id});state=await ready();await render("There are 42 tokens.",item.id,"kokoro_af_heart");
    const manual=path.join(root,"manual-kokoro.gguf");await fs.copyFile(exact,manual);await req("/api/model",{action:"use",path:manual});state=await ready();assert.equal(state.loadMethod,"path");await render(samples["en-GB"],state.active,"kokoro_bf_emma");
    const handle=await fs.open(manual,"r+");try{const byte=Buffer.alloc(1);await handle.read(byte,0,1,model.size-1);byte[0]^=1;await handle.write(byte,0,1,model.size-1);}finally{await handle.close();}await assert.rejects(req("/api/model",{action:"use",path:manual}),/SHA-256 mismatch/);
    assert.equal(await shaFile(primary),model.sha);t.diagnostic(`${ids.length} exact Kokoro preset voices, all eight locale frontends mono24k; speed1.0 ${normal.duration}s →1.5 ${fast.duration}s, seed repeat identical/change distinct; mixed-language dialogue, group checks and fake library recovery, verified native and renamed path; no cloning or Japanese promises.`);
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}throw e;}
});
