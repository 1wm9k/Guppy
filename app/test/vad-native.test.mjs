import {test} from "node:test";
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
import {vadDetails} from "../tools.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="pulsevad"),{GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_VAD_MODEL:source,GUPPY_TEST_VAD_SPEECH:fixtures}=process.env;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("real PulseVAD offline package, native intervals, verified 16k clock, distinct source and I05 guards",{skip:!engine||!source||!fixtures?"set GUPPY_TEST_PACKAGE_ENGINE, GUPPY_TEST_VAD_MODEL and GUPPY_TEST_VAD_SPEECH":false,timeout:120000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-vad-native-")),data=path.join(root,"data"),models=path.join(root,"models"),target=path.join(models,model.nativePackage.directory),primary=path.join(target,model.name),log=path.join(root,"requests.log");
  const src=path.resolve(source),originalWeight=await fs.readFile(src);assert.equal(sha(originalWeight),model.sha);await fs.mkdir(target,{recursive:true});const prefix=32768;await fs.writeFile(primary+".partial",originalWeight.subarray(0,prefix));
  database(data).config("model",{version:5,dir:models,pending:model.id,pendingDirectory:target,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[model.family]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();const base="http://127.0.0.1:"+p;
  const app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/vad-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_VAD_MODEL:src,GUPPY_TEST_VAD_LOG:log,GUPPY_TEST_VAD_MUTATE_ONCE:path.join(root,"mutate"),GUPPY_TEST_VAD_INSTALLED:primary,GUPPY_TEST_VAD_DELAY:"300"},stdio:["ignore","pipe","pipe"]});let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  async function req(endpoint,body){const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(phase="ready"){let s;for(let i=0;i<800;i++){s=await req("/api/status");if(s.phase===phase&&!s.changing&&!s.pending)return s;if(phase!=="error"&&s.phase==="error")throw Error(s.error);await delay(30);}throw Error("Model state timeout "+JSON.stringify(s));}
  const rows=async()=>(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);
  async function settle(){let state;for(let i=0;i<500;i++){state=await req("/api/tools");if(!["running","cancelling"].includes(state.draft.job.state))return state;await delay(20);}throw Error("VAD timeout "+JSON.stringify(state));}
  const results=[];
  async function detect(name,key){
    const bytes=await fs.readFile(path.join(fixtures,name)),draft=await req("/api/tools/upload",{name,audio:bytes.toString("base64")});
    assert.equal(draft.source.sha,sha(bytes));assert.deepEqual(await req("/tool-inputs/"+draft.source.id+".wav"),bytes);
    const range=await fetch(base+"/tool-inputs/"+draft.source.id+".wav",{headers:{Range:"bytes=2-10"}});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),bytes.subarray(2,11));
    assert.equal((await req("/api/tools/start",{modelKey:key,sourceId:draft.source.id})).draft.job.state,"running");
    if(name==="mixed.wav"){await assert.rejects(req("/api/model",{action:"delete",id:key,confirm:model.name,voiceIds:[]}),/Busy/);await assert.rejects(req("/api/backup",{}),/Busy/);}
    const state=await settle();assert.equal(state.draft.job.state,"ready",JSON.stringify(state.draft.job));const result=state.result,raw=(await rows()).filter(x=>x.vad).at(-1);
    assert.equal(result.task,"vad");assert.equal(result.sourceId,draft.source.id);assert.equal(result.analysis_sample_rate,16000);assert.equal(result.analysisFrames,Math.round(draft.source.duration*16000));assert.equal(result.timestamp_rate_source,raw.native.sample_rate===undefined?"normalized-input":"native");assert.equal(result.sample_rate,raw.native.sample_rate);
    assert.deepEqual(vadDetails(result,result.analysisFrames),vadDetails(raw.native,result.analysisFrames));assert.equal(raw.vad.rate,16000);assert.equal(raw.vad.channels,1);assert.deepEqual(raw.vad.options,{});assert.deepEqual(raw.vad.keys,["audio_base64","options"]);assert.equal(raw.status,200);assert.equal(raw.vad.bytes,result.analysisFrames*2+44);
    results.push({bytes,source:draft.source,result});t.diagnostic(`${name}: input ${turnAudio(bytes).rate} Hz/${turnAudio(bytes).channels}ch; native ${JSON.stringify(raw.native)}; analysis clock ${result.analysis_sample_rate} (${result.timestamp_rate_source})`);return result;
  }
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(20);}
    assert.equal((await req("/api/status")).phase,"paused");await req("/api/model",{action:"download",id:model.id,path:models});const state=await ready(),key=state.active;assert.equal(state.task,"vad");assert.equal(state.loadMethod,"package");assert.equal(state.packageId,model.nativePackage.id);assert.equal(state.gpu.backend,"cpu");assert.equal(sha(await fs.readFile(primary)),model.sha);const records=await rows();assert.deepEqual(records[0].range,[prefix,model.size-1]);const loaded=records.find(r=>r.load).load;assert.equal(loaded.task,"vad");assert.equal(loaded.mode,"offline");assert.equal(loaded.package_id,model.nativePackage.id);
    const native=await fetch("http://127.0.0.1:"+backend+"/v1/models").then(x=>x.json());assert.equal(native.data.find(m=>m.loaded).task,"vad");assert.equal(native.data.find(m=>m.loaded).path,primary);
    const first=await detect("mixed.wav",key),stereo=await detect("mixed-stereo24.wav",key),silence=await detect("silence.wav",key),short=await detect("short.wav",key);
    assert.equal(first.segments.length,2);assert.equal(stereo.segments.length,2);
    const phrase=turnAudio(await fs.readFile(path.join(fixtures,"speech.wav"))).pcm.length/2;for(const output of [first,stereo])for(let i=0;i<2;i++){const start=32000+i*(phrase+32000),end=start+phrase,s=output.segments[i];assert.ok(s.start_sample>=start-3200&&s.start_sample<start+8000&&s.end_sample<=end+3200&&s.end_sample>=end-8000);}
    assert.ok(!silence.segments?.length);for(const span of short.segments||[])assert.ok(span.end_sample<=short.analysisFrames);
    const asr=await req("/api/asr/upload",{name:"asr-independent.wav",audio:results[0].bytes.toString("base64")});assert.notEqual(asr.source.id,results[0].source.id);assert.deepEqual(await req("/asr-inputs/"+asr.source.id+".wav"),results[0].bytes);await assert.rejects(req("/api/asr/start",{modelKey:key,sourceId:asr.source.id,language:"en"}),/Select and load/);await assert.rejects(req("/api/enqueue",{modelKey:key}),/Select a speech synthesis model/);await assert.rejects(req("/api/render",{modelKey:key,lines:[{text:"Hello"}]}),/Model not ready|Select a speech synthesis model/);
    const selected=await req("/api/tools/select",{id:first.id}),before=selected.recent.length;await fs.writeFile(path.join(root,"mutate"),"one");await req("/api/tools/start",{modelKey:key,sourceId:selected.source.id});const failed=await settle();assert.equal(failed.draft.job.state,"error");assert.equal(failed.result.id,first.id);assert.equal(failed.recent.length,before);assert.equal((await req("/api/status")).phase,"error");
    const fd=await fs.open(primary,"r+");try{await fd.write(originalWeight.subarray(-1),0,1,model.size-1);}finally{await fd.close();}await req("/api/model",{action:"load",id:key});await ready();
    const media=path.join(data,"tool-inputs",selected.source.id+".wav"),bytes=results[0].bytes;await fs.writeFile(media,Buffer.concat([bytes.subarray(0,-1),Buffer.from([bytes.at(-1)^255])]));assert.equal((await fetch(base+"/tool-inputs/"+selected.source.id+".wav")).status,404);await assert.rejects(req("/api/tools/start",{modelKey:key,sourceId:selected.source.id}),/Recording changed/);await fs.writeFile(media,bytes);
    const removed=await req("/api/model",{action:"delete",id:key,confirm:model.name,voiceIds:[]});assert.equal(removed.removedModel,key);assert.deepEqual(removed.removedVoices,[]);await assert.rejects(fs.stat(primary),{code:"ENOENT"});assert.equal((await req("/api/tools")).result.id,first.id);assert.equal((await req("/api/asr")).source.id,asr.source.id);assert.deepEqual((await req("/api/data")).takes,[]);assert.equal((await req("/api/status")).recoveryPending,false);
    const backup=(await req("/api/backup",{})).path;assert.deepEqual(await fs.readFile(path.join(backup,"tool-inputs",selected.source.id+".wav")),bytes);assert.deepEqual(await fs.readFile(path.join(backup,"asr-inputs",asr.source.id+".wav")),bytes);const db=new DatabaseSync(path.join(backup,"guppy.db"),{readOnly:true});try{assert.equal(db.prepare("SELECT COUNT(*) AS n FROM media WHERE kind='tool-results'").get().n,4);assert.equal(db.prepare("SELECT COUNT(*) AS n FROM deletion_journal").get().n,0);}finally{db.close();}
    t.diagnostic("Exact package+SHA, two speech regions separated by 2s silence, 24k stereo normalization, silence and short clip, native offsets and absent rate preserved with separate validated 16k provenance, model mutation after native response refused, original-source integrity and I05 shared lock/deletion/backup; separate ASR draft retained.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-2500));}catch{}t.diagnostic(logs.slice(-3000));throw e;}
});
