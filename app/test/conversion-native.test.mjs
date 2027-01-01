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
import {turnAudio,pcmWave} from "../performance.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="meanvc2"),{GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_MEANVC2:weight,GUPPY_TEST_MEANVC2_A:source,GUPPY_TEST_MEANVC2_B:voice}=process.env;
async function freePort(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
test("real MeanVC2 Q4 offline Guppy source and target ownership, native task request, derived WAV and saved seed",{skip:process.platform!=="linux"||!engine||!weight||!source||!voice?"provide cached authentic Q4_K, pinned server, two original synthetic speech fixtures":false,timeout:180000},async t=>{
  const file=path.resolve(weight);assert.equal(path.basename(file),model.name);assert.equal((await fs.stat(file)).size,model.size);assert.equal(await shaFile(file),model.sha);assert.equal(await shaFile(path.resolve(engine)),"d225ef64bf6e7315a7c65aa843c8ab65f9fb3e306c5898d54fd4487dd6fd8266");
  const A=await fs.readFile(source),B=await fs.readFile(voice);assert.notEqual(sha(A),sha(B));
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-meanvc2-native-")),data=path.join(root,"data"),log=path.join(root,"requests.log");let app,logs="";
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  database(data).config("model",{version:5,dir:path.dirname(path.dirname(file)),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["meanvc2"]});
  const p=await freePort();let native=await freePort();while(native===p)native=await freePort();const base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/conversion-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(native),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_CONVERSION_LOG:log},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs=(logs+b).slice(-6000));app.stderr.on("data",b=>logs=(logs+b).slice(-6000));
  async function req(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  const status=()=>req("/api/tools/conversion"),action=async(name,args)=>req("/api/tools/conversion/"+name,{...args,draftToken:(await status()).draftToken});
  const loaded=async()=>{for(let i=0;i<1200;i++){const s=await req("/api/status");if(s.phase==="ready"&&!s.changing)return s;if(s.phase==="error")throw Error(s.error);await delay(100);}throw Error("Timeout loading MeanVC2");};
  const finished=async()=>{for(let i=0;i<1200;i++){const s=await status();if(s.draft.job?.state==="ready")return s;if(s.draft.job?.state==="error")throw Error(s.draft.job.error);await delay(100);}throw Error("Voice conversion timeout");};
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited");if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    await action("upload",{slot:"a",name:"Source A.wav",audio:A.toString("base64")});const s=await action("upload",{slot:"b",name:"Target B.wav",audio:B.toString("base64")});assert.equal((await req("/api/status")).ready,false,"upload must not load a model");
    const inputs={sourceAId:s.draft.sourceAId,sourceBId:s.draft.sourceBId};await assert.rejects(action("start",{...inputs,modelKey:"a".repeat(20),seed:42}),/load a voice conversion/);
    await req("/api/model",{action:"use",path:file});const state=await loaded(),key=state.active;assert.equal(state.task,"vc");assert.equal(state.family,"meanvc2");assert.equal(state.items.find(i=>i.id===key).catalogId,model.id);assert.equal(state.streamingAvailable,false);
    await action("start",{...inputs,modelKey:key,seed:42});const done=await finished(),r=done.result;assert.equal(r.seed,42);assert.equal(r.sourceAId,inputs.sourceAId);assert.equal(r.sourceBId,inputs.sourceBId);const output=await req("/tool-outputs/"+r.id+".wav"),wav=turnAudio(output);assert.equal(wav.rate,16000);assert.equal(wav.channels,1);assert.ok(wav.pcm.some(b=>b!==0));assert.equal(sha(output),r.output.sha);assert.deepEqual(await req("/tool-inputs/"+inputs.sourceAId+".wav"),A);assert.deepEqual(await req("/tool-inputs/"+inputs.sourceBId+".wav"),B);
    const entries=(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);assert.equal(entries.length,1);assert.deepEqual(entries[0].keys,["audio_base64","options","voice_ref"]);assert.deepEqual(entries[0].options,["seed"]);assert.equal(entries[0].sourceSha,sha(A));assert.equal(entries[0].refSha,sha(B));assert.equal(entries[0].seed,42);assert.equal(await fs.stat(entries[0].ref).then(()=>true,()=>false),false);
    const jobs=await req("/api/jobs-overview"),job=jobs.fileRecent.find(x=>x.task==="vc");assert.equal(job.state,"done");assert.equal(job.persistence,"saved");const lib=await req("/api/media-library?filter=tools");assert.equal(lib.items.length,3);for(const item of lib.items)assert.deepEqual(item.linkedResult,{task:"vc",id:r.id});await assert.rejects(req("/tool-outputs/"+r.id+".wav?expected_sha="+r.output.sha+"&expected_original="+inputs.sourceAId));
    console.log("ACTUAL_GUPPY_MEANVC2",JSON.stringify({sourceSeconds:s.sourceA.duration,targetSeconds:s.sourceB.duration,outputSeconds:r.output.duration,rate:wav.rate,channels:wav.channels,sha:r.output.sha,seed:r.seed,sourceUnchanged:true,targetUnchanged:true,job:job.state,libraryOwners:lib.items.length}));
    // Real short-boundary canary using only supplied synthetic source fragments.
    // Duplicate each original 16k sample at 32k stereo; source and target
    // both use a different geometry, without external material or FFmpeg.
    const stereoShort=original=>{const pcm=turnAudio(original).pcm.subarray(0,16000),out=Buffer.alloc(pcm.length*4);for(let i=0;i<pcm.length;i+=2){for(let j=0;j<4;j++)pcm.copy(out,i*4+j*2,i,i+2);}return pcmWave(out,32000,2);};
    const clip=stereoShort(A),ref=stereoShort(B);
    await action("upload",{slot:"a",name:"Short source.wav",audio:clip.toString("base64")});const short=await action("upload",{slot:"b",name:"Short target.wav",audio:ref.toString("base64")});await action("start",{sourceAId:short.draft.sourceAId,sourceBId:short.draft.sourceBId,modelKey:key,seed:0});const end=await finished();assert.equal(end.result.seed,0);assert.equal(end.result.output.rate,16000);assert.equal(end.result.output.channels,1);console.log("ACTUAL_GUPPY_MEANVC2_SHORT",JSON.stringify({inputSeconds:short.sourceA.duration,inputRate:short.sourceA.rate,inputChannels:short.sourceA.channels,targetSeconds:short.sourceB.duration,outputSeconds:end.result.output.duration,seed:0}));
    const historic=await action("select",{id:r.id});assert.equal(historic.result.id,r.id);assert.equal(historic.draft.seed,42);assert.deepEqual(await req("/tool-outputs/"+r.id+".wav"),output);
  }catch(e){throw Error(e.message+"\nApp diagnostics:\n"+logs,{cause:e});}
});
