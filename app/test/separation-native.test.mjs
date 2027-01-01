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
import {separationOptions} from "../separation-audio.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="mossformer2"),{GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_MOSSFORMER2:weight,GUPPY_TEST_MOSSFORMER2_A:sourceA,GUPPY_TEST_MOSSFORMER2_B:sourceB}=process.env;
async function freePort(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
test("real Guppy MossFormer2 SS F16 offline separation on original overlapping speech: protected independent lanes and exact owner pair",{skip:process.platform!=="linux"||!engine||!weight||!sourceA||!sourceB?"provide cached authentic SS F16, pinned server, two original synthetic speech fixtures":false,timeout:180000},async t=>{
  const file=path.resolve(weight);assert.equal(path.basename(file),model.name);assert.equal((await fs.stat(file)).size,model.size);assert.equal(await shaFile(file),model.sha);assert.equal(await shaFile(path.resolve(engine)),"d225ef64bf6e7315a7c65aa843c8ab65f9fb3e306c5898d54fd4487dd6fd8266");
  const A=await fs.readFile(sourceA),B=await fs.readFile(sourceB),a=turnAudio(A),b=turnAudio(B);assert.notEqual(sha(A),sha(B));assert.equal(a.rate,16000);assert.equal(b.rate,16000);assert.equal(a.channels,1);assert.equal(b.channels,1);
  const pcm=Buffer.alloc(a.pcm.length);for(let i=0;i<pcm.length;i+=2)pcm.writeInt16LE(Math.round(a.pcm.readInt16LE(i)*0.48+b.pcm.readInt16LE(i%b.pcm.length)*0.43),i);const original=pcmWave(pcm,16000);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-mossformer2-native-")),data=path.join(root,"data"),log=path.join(root,"requests.log");let app,logs="";
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  const store=database(data);store.config("model",{version:5,dir:path.dirname(path.dirname(file)),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["mossformer2"]});
  const p=await freePort();let native=await freePort();while(native===p)native=await freePort();const base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/separation-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(native),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_SEPARATION_LOG:log},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs=(logs+b).slice(-6000));app.stderr.on("data",b=>logs=(logs+b).slice(-6000));
  async function req(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  const status=()=>req("/api/tools/separation"),action=async(name,args)=>req("/api/tools/separation/"+name,{...args,draftToken:(await status()).draftToken});
  const loaded=async()=>{for(let i=0;i<1200;i++){const s=await req("/api/status");if(s.phase==="ready"&&!s.changing)return s;if(s.phase==="error")throw Error(s.error);await delay(100);}throw Error("Timeout loading MossFormer2");};
  const finished=async()=>{for(let i=0;i<1200;i++){const s=await status();if(s.draft.job?.state==="ready")return s;if(s.draft.job?.state==="error")throw Error(s.draft.job.error);await delay(100);}throw Error("Speech separation timeout");};
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited");if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    const s=await action("upload",{name:"Original overlapping synthetic speech.wav",audio:original.toString("base64")});assert.equal((await req("/api/status")).ready,false,"upload must not load a model");await assert.rejects(action("start",{sourceId:s.draft.sourceId,modelKey:"a".repeat(20)}),/load a speech separation/);
    // Startup discovery may still be verifying catalog state after installer
    // readiness; use the same idle gate the Studio UI exposes.
    for(let i=0;i<200;i++){const state=await req("/api/status");if(!state.changing&&!state.busy)break;if(i===199)throw Error("Startup still busy");await delay(30);}
    await req("/api/model",{action:"use",path:file});const state=await loaded(),key=state.active;assert.equal(state.task,"sep");assert.equal(state.family,"mossformer2");assert.equal(state.items.find(i=>i.id===key).catalogId,model.id);assert.equal(state.streamingAvailable,false);
    const started=performance.now();await action("start",{sourceId:s.draft.sourceId,modelKey:key});const done=await finished(),r=done.result;assert.equal(r.sourceId,s.draft.sourceId);assert.equal(r.outputs.length,2);assert.equal(new Set([r.id,r.sourceId,...r.outputs.map(o=>o.id)]).size,4);const hashes=[];
    for(const o of r.outputs){const output=await req("/tool-outputs/"+o.id+".wav"),wav=turnAudio(output);assert.equal(wav.rate,16000);assert.equal(wav.channels,1);assert.ok(wav.pcm.some(v=>v!==0));assert.equal(sha(output),o.sha);assert.equal(wav.pcm.length/32000,s.source.duration);hashes.push(o.sha);const partial=await fetch(base+"/tool-outputs/"+o.id+".wav",{headers:{Range:"bytes=0-43"}});assert.equal(partial.status,206);assert.deepEqual(Buffer.from(await partial.arrayBuffer()),output.subarray(0,44));await assert.rejects(req("/tool-outputs/"+o.id+".wav?expected_sha="+o.sha+"&expected_original="+r.sourceId));}
    assert.notEqual(hashes[0],hashes[1]);await assert.rejects(req("/tool-outputs/"+r.id+".wav"));assert.deepEqual(await req("/tool-inputs/"+r.sourceId+".wav"),original);assert.equal(await shaFile(sourceA),sha(A));assert.equal(await shaFile(sourceB),sha(B));
    const entries=(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);assert.equal(entries.length,1);assert.deepEqual(entries[0],{keys:["audio_base64","options"],options:separationOptions,sourceSha:sha(original)});
    const jobs=await req("/api/jobs-overview"),job=jobs.fileRecent.find(x=>x.task==="sep");assert.equal(job.state,"done");assert.equal(job.persistence,"saved");const lib=await req("/api/media-library?filter=tools");assert.equal(lib.items.length,3);for(const item of lib.items)assert.deepEqual(item.linkedResult,{task:"sep",id:r.id});assert.deepEqual(lib.items.filter(x=>x.kind==="tool-outputs").map(x=>x.lane).sort(),["speaker_1","speaker_2"]);assert.equal(store.list("tool-outputs").length,2);assert.deepEqual(store.readSeparationOutputReceipts(),[]);assert.equal((await action("select",{id:r.id})).result.id,r.id);
    console.log("ACTUAL_GUPPY_MOSSFORMER2",JSON.stringify({sourceSeconds:s.source.duration,sourceSha:sha(original),outputSeconds:r.outputs.map(o=>o.duration),rates:r.outputs.map(o=>o.rate),channels:r.outputs.map(o=>o.channels),outputShas:hashes,sourceUnchanged:true,job:job.state,libraryOwners:lib.items.length,elapsedMs:Math.round(performance.now()-started)}));
  }catch(e){throw Error(e.message+"\nApp diagnostics:\n"+logs,{cause:e});}
});
