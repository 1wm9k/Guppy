import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createReadStream} from "node:fs";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn,execFile} from "node:child_process";
import {promisify} from "node:util";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {createHash} from "node:crypto";
import {database} from "../database.mjs";
import {turnAudio,pcmWave} from "../performance.mjs";
import {restorationOptions} from "../restoration-audio.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="overtone"),{GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_OVERTONE_SMALL:weight,GUPPY_TEST_OVERTONE_FLITE_FFMPEG:ffmpeg}=process.env;
async function freePort(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
test("real Guppy pinned Overtone Small F16 managed offline restoration, one protected 48k stereo owner, no isolation/recipe alias",{skip:process.platform!=="linux"||!engine||!weight||!ffmpeg?"provide cached exact F16, pinned server, system Flite FFmpeg":false,timeout:120000},async t=>{
  const file=path.resolve(weight);assert.equal(path.basename(file),model.name);assert.equal((await fs.stat(file)).size,model.size);assert.equal(await shaFile(file),model.sha);assert.equal(await shaFile(path.resolve(engine)),"d225ef64bf6e7315a7c65aa843c8ab65f9fb3e306c5898d54fd4487dd6fd8266");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-overtone-native-")),data=path.join(root,"data"),log=path.join(root,"requests.log"),sample=path.join(root,"flite.wav");let app,logs="";
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  await promisify(execFile)(ffmpeg,["-hide_banner","-loglevel","error","-f","lavfi","-i","flite=text=Hello there. A small boat is on the quiet river today.:voice=slt","-ar","24000","-ac","1","-c:a","pcm_s16le",sample],{timeout:30000});
  const mono=turnAudio(await fs.readFile(sample)),frames=31337;assert.equal(mono.rate,24000);assert.equal(mono.channels,1);assert.ok(mono.pcm.length>=frames*2);
  // A non-identical stereo pair of own technical speech, not music or a real person.
  const pcm=Buffer.alloc(frames*4);for(let i=0;i<frames;i++){const value=mono.pcm.readInt16LE(i*2);pcm.writeInt16LE(Math.round(value*.7),i*4);pcm.writeInt16LE(i<70?0:Math.round(mono.pcm.readInt16LE((i-70)*2)*.5),i*4+2);}const original=pcmWave(pcm,24000,2),originalSha=sha(original);
  const store=database(data);store.config("model",{version:5,dir:path.dirname(path.dirname(file)),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["overtone"]});
  const p=await freePort();let native=await freePort();while(native===p)native=await freePort();const base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/restoration-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(native),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_RESTORATION_LOG:log},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs=(logs+b).slice(-6000));app.stderr.on("data",b=>logs=(logs+b).slice(-6000));
  async function req(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  const status=()=>req("/api/tools/restoration"),action=async(name,args)=>req("/api/tools/restoration/"+name,{...args,draftToken:(await status()).draftToken});
  const loaded=async()=>{for(let i=0;i<400;i++){const s=await req("/api/status");if(s.phase==="ready"&&!s.changing)return s;if(s.phase==="error")throw Error(s.error);await delay(100);}throw Error("Timeout loading Overtone Small");};
  const finished=async()=>{for(let i=0;i<500;i++){const s=await status();if(s.draft.job?.state==="ready")return s;if(s.draft.job?.state==="error")throw Error(s.draft.job.error);await delay(100);}throw Error("Audio restoration timeout");};
  const records=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);}catch{return [];}};
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited");if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    const s=await action("upload",{name:"Original own technical speech.wav",audio:original.toString("base64")});assert.equal((await req("/api/status")).ready,false,"upload must not load a model");await assert.rejects(action("start",{sourceId:s.draft.sourceId,modelKey:"a".repeat(20)}),/load an audio restoration/);assert.equal((await records()).filter(x=>x.route==="/v1/tasks/run").length,0);
    for(let i=0;i<200;i++){const state=await req("/api/status");if(!state.changing&&!state.busy)break;if(i===199)throw Error("Startup still busy");await delay(30);}
    await req("/api/model",{action:"use",path:file});const state=await loaded(),key=state.active;assert.equal(state.task,"s2s");assert.equal(state.family,"overtone");assert.equal(state.items.find(i=>i.id===key).catalogId,model.id);assert.equal(state.items.find(i=>i.id===key).integrity,"verified");assert.equal(state.streamingAvailable,false);
    const load=(await records()).findLast(x=>x.route==="/v1/models/load");assert.deepEqual(load,{route:"/v1/models/load",family:"overtone",task:"s2s",mode:"offline",package_id:"overtone_small_f16",hasPath:false});
    await assert.rejects(req("/api/tools/isolation/start",{sourceId:s.draft.sourceId,modelKey:key}),/load a voice isolation model/);
    const before=await records(),started=performance.now();await action("start",{sourceId:s.draft.sourceId,modelKey:key});const done=await finished(),r=done.result;
    assert.equal(r.sourceId,s.draft.sourceId);assert.equal(r.operation,"audio-restoration");assert.equal(r.task,"s2s");assert.equal(r.output.id,r.id);assert.notEqual(r.id,r.sourceId);
    const output=await req("/tool-outputs/"+r.id+".wav"),wav=turnAudio(output);assert.equal(wav.rate,48000);assert.equal(wav.channels,2);assert.ok(wav.pcm.some(v=>v!==0));assert.equal(sha(output),r.output.sha);assert.equal(wav.pcm.length/4,frames*2);assert.equal(r.output.duration,s.source.duration);
    const partial=await fetch(base+"/tool-outputs/"+r.id+".wav",{headers:{Range:"bytes=0-43"}});assert.equal(partial.status,206);assert.deepEqual(Buffer.from(await partial.arrayBuffer()),output.subarray(0,44));
    await assert.rejects(req("/tool-outputs/"+r.id+".wav?expected_sha="+r.output.sha+"&expected_original="+r.sourceId));
    const selection=await req("/api/asr/selection");await assert.rejects(req("/api/asr/use-isolated",{outputId:r.id,sha:r.output.sha,size:r.output.size,selectionToken:selection.token}));assert.deepEqual(await req("/api/asr/selection"),selection);
    assert.deepEqual(await req("/tool-inputs/"+r.sourceId+".wav"),original);assert.equal(sha(original),originalSha);assert.equal(await shaFile(file),model.sha);
    const entries=await records();assert.deepEqual(entries.slice(before.length),[{route:"/v1/tasks/run",keys:["audio_base64","options"],options:restorationOptions,sourceSha:originalSha}]);assert.equal((await req("/api/status")).active,key);
    const jobs=await req("/api/jobs-overview"),job=jobs.fileRecent.find(x=>x.task==="restore");assert.equal(job.state,"done");assert.equal(job.persistence,"saved");const lib=await req("/api/media-library?filter=tools");assert.equal(lib.items.length,2);for(const item of lib.items){assert.deepEqual(item.linkedResult,{task:"restore",id:r.id});assert.equal(item.task,"restore");assert.equal(item.linkedTranscription,undefined);}assert.equal(store.list("tool-outputs").length,1);assert.deepEqual(store.readRestorationOutputReceipts(),[]);assert.equal((await action("select",{id:r.id})).result.id,r.id);
    const backup=await store.fullBackup();assert.deepEqual(await fs.readFile(path.join(backup,"tool-inputs",r.sourceId+".wav")),original);assert.deepEqual(await fs.readFile(path.join(backup,"tool-outputs",r.id+".wav")),output);assert.ok((await fs.stat(path.join(backup,"complete.txt"))).isFile());
    console.log("ACTUAL_GUPPY_OVERTONE",JSON.stringify({inputSeconds:s.source.duration,inputRate:s.source.rate,inputChannels:s.source.channels,outputSeconds:r.output.duration,outputRate:r.output.rate,outputChannels:r.output.channels,outputFrames:wav.pcm.length/4,sourceSha:originalSha,outputSha:r.output.sha,sourceUnchanged:true,job:job.state,libraryOwners:lib.items.length,elapsedMs:Math.round(performance.now()-started)}));
  }catch(e){throw Error(e.message+"\nApp diagnostics:\n"+logs,{cause:e});}
});
