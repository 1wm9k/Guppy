import {test} from "node:test";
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
import {createHash,randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {generationRecovery} from "../tts/generation-recovery.mjs";
import {alignmentLineage} from "../alignment-lineage.mjs";
import {alignmentOptions,alignmentWav} from "../alignment-audio.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="qwen3_forced_aligner"),{GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_ALIGNMENT_MODEL:weight,GUPPY_TEST_ALIGNMENT_SPEECH:fixtures}=process.env;
const ownEN="A small boat is on the quiet river today.",ownRU="В тихой реке плывёт маленькая лодка.";
const sources=[
  ["en16_mono.wav","en",ownEN,"27d819192af284c63edbe25872e030d1f8f05100a5d3f4a9953450b835efb39b",9],
  ["en24_odd_stereo.wav","en",ownEN,"d9f266aeb9622ae7cf966634eea9da6952d143a46291dbf2dc660cc7fc291079",9],
  ["ru44_odd_mono.wav","ru","\n  "+ownRU+"\n  ","1dfcc76e1c82a9cd77881ce2e825cba2fd0e4c973f8ef5165cfd7329dfd7d6bb",6]
];
async function freePort(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function shaFile(file){const h=createHash("sha256");for await(const chunk of createReadStream(file))h.update(chunk);return h.digest("hex");}
const sha=b=>createHash("sha256").update(b).digest("hex");
test("real exact Qwen3 Forced Aligner through managed Guppy EN/RU original clock, no duplicate WAV or implicit model action",{
  skip:process.platform!=="linux"||!engine||!weight||!fixtures?"provide exact cached aligner, pinned engine and original Flite/eSpeak speech fixtures":false,timeout:180000
},async t=>{
  const file=path.resolve(weight);assert.equal(path.basename(file),model.name);assert.equal((await fs.stat(file)).size,model.size);assert.equal(await shaFile(file),model.sha);assert.equal(await shaFile(path.resolve(engine)),"d225ef64bf6e7315a7c65aa843c8ab65f9fb3e306c5898d54fd4487dd6fd8266");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-align-native-")),data=path.join(root,"data"),log=path.join(root,"requests.log");let app,logs="";
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  const originals=[];for(const [name,lang,text,hash,count] of sources){const bytes=await fs.readFile(path.join(fixtures,name));assert.equal(sha(bytes),hash);originals.push({name,lang,text,hash,count,bytes,geometry:alignmentWav(bytes)});}
  const store=database(data);store.config("model",{version:5,dir:path.dirname(path.dirname(file)),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[model.family]});
  const port=await freePort();let native=await freePort();while(native===port)native=await freePort();const base="http://127.0.0.1:"+port;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/alignment-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(port),GUPPY_ENGINE_PORT:String(native),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_ALIGNMENT_LOG:log},stdio:["ignore","pipe","pipe"]});
  app.stdout.on("data",b=>logs=(logs+b).slice(-6000));app.stderr.on("data",b=>logs=(logs+b).slice(-6000));
  async function req(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  const status=()=>req("/api/tools/alignment"),action=async(name,args)=>req("/api/tools/alignment/"+name,{...args,draftToken:(await status()).draftToken});
  const wait=async(fn,label)=>{for(let i=0;i<700;i++){if(app.exitCode!==null)throw Error("App exited");const x=await fn();if(x)return x;await delay(60);}throw Error(label);};
  const records=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);}catch{return [];}};
  try{
    await wait(()=>req("/api/install").then(x=>x.ready,()=>false),"Install not ready");
    let draft=await action("upload",{name:originals[0].name,audio:originals[0].bytes.toString("base64")});
    assert.equal((await req("/api/status")).ready,false);await assert.rejects(action("start",{sourceId:draft.source.id,modelKey:"a".repeat(20),text:ownEN,language:"en"}),/load an alignment model/);
    assert.equal((await records()).filter(x=>x.route==="/v1/tasks/run").length,0);
    await wait(async()=>{const s=await req("/api/status");return !s.changing&&!s.busy;},"Startup still busy");
    await req("/api/model",{action:"use",path:file});
    const state=await wait(async()=>{const s=await req("/api/status");if(s.phase==="error")throw Error(s.error);return s.phase==="ready"&&!s.changing?s:null;},"Alignment model not ready"),key=state.active;
    assert.equal(state.task,"align");assert.equal(state.family,model.family);assert.equal(state.items.find(x=>x.id===key).catalogId,model.id);assert.equal(state.items.find(x=>x.id===key).integrity,"verified");assert.equal(state.streamingAvailable,false);
    const load=(await records()).findLast(x=>x.route==="/v1/models/load");assert.deepEqual(load,{route:"/v1/models/load",family:model.family,task:"align",mode:"offline",package_id:model.nativePackage.id,hasPath:false});
    const before=await records(),completed=[];
    for(const [i,fixture] of originals.entries()){
      if(i)draft=await action("upload",{name:fixture.name,audio:fixture.bytes.toString("base64")});
      assert.equal(draft.source.frames,fixture.geometry.frames);assert.equal(draft.source.rate,fixture.geometry.rate);
      await action("start",{sourceId:draft.source.id,modelKey:key,text:fixture.text,language:fixture.lang});
      const done=await wait(async()=>{const s=await status();if(s.draft.job?.state==="error")throw Error(s.draft.job.error);return s.draft.job?.state==="ready"?s:null;},"Alignment request timeout");
      const r=done.result;assert.ok(alignmentLineage(r,draft.source));assert.equal(r.text,fixture.text);assert.equal(r.language,fixture.lang);assert.equal(r.words.length,fixture.count);assert.equal(r.sample_rate,undefined);assert.equal(r.analysis_sample_rate,fixture.geometry.rate);assert.equal(r.analysisFrames,fixture.geometry.frames);
      assert.ok(r.words.every(w=>!Object.hasOwn(w,"confidence")));assert.deepEqual(await req("/tool-inputs/"+r.sourceId+".wav"),fixture.bytes);
      const range=await fetch(base+"/tool-inputs/"+r.sourceId+".wav",{headers:{Range:"bytes=0-43"}});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),fixture.bytes.subarray(0,44));
      await assert.rejects(req("/tool-outputs/"+r.id+".wav"));completed.push(r);
      const overview=await req("/api/jobs-overview");assert.equal(overview.fileRecent.find(x=>x.task==="align").state,"done");assert.equal(overview.fileRecent.find(x=>x.task==="align").persistence,"saved");
      t.diagnostic(JSON.stringify({case:fixture.name,words:r.words.map(w=>w.word),first:r.words[0],last:r.words.at(-1),clock:r.analysis_sample_rate,frames:r.analysisFrames,timing:r.timing,sourceUnchanged:true}));
    }
    const a=completed[0],b=completed[1];assert.deepEqual(a.words.map(w=>w.word),b.words.map(w=>w.word));
    for(let i=0;i<a.words.length;i++)for(const k of ["start_sample","end_sample"])assert.equal(a.words[i][k]/a.analysis_sample_rate,b.words[i][k]/b.analysis_sample_rate);
    assert.ok(completed[2].words.some(w=>w.word.includes("ё")));assert.equal((await req("/api/status")).active,key);
    await assert.rejects(action("start",{sourceId:draft.source.id,modelKey:key,text:ownRU,language:"uk"}),/Russian or English/);
    await assert.rejects(action("start",{sourceId:draft.source.id,modelKey:key,text:"...?!",language:"ru"}),/known transcript/);
    assert.deepEqual((await status()).result,completed[2]);
    const silent=await fs.readFile(path.join(fixtures,"half_second_silence.wav"));assert.equal(sha(silent),"358c6dcef4442790decb0a5c03fb320154f9d1dd5b4618e301f9e6661a413cb5");
    const silence=await action("upload",{name:"Own technical digital silence.wav",audio:silent.toString("base64")});
    await assert.rejects(action("start",{sourceId:silence.source.id,modelKey:key,text:ownEN,language:"en"}),/digital silence/);
    await action("select",{id:completed[2].id});
    const calls=(await records()).slice(before.length);assert.deepEqual(calls,originals.map(x=>({route:"/v1/tasks/run",keys:["audio_base64","language","options","text"],options:alignmentOptions,sourceSha:x.hash,language:x.lang,textSha:sha(Buffer.from(x.text,"utf8"))})));
    const jobs=await req("/api/jobs-overview");assert.equal(jobs.fileRecent.find(x=>x.task==="align"),undefined,"explicit history select does not invent a job");
    const library=await req("/api/media-library?filter=tools");assert.equal(library.items.length,4);for(const r of completed)assert.deepEqual(library.items.find(x=>x.id===r.sourceId).linkedResult,{task:"align",id:r.id});
    assert.equal(store.list("tool-outputs").length,0);assert.equal(store.list("tool-results").filter(r=>r.operation==="forced-alignment").length,3);
    const backup=await store.fullBackup();assert.ok((await fs.stat(path.join(backup,"complete.txt"))).isFile());
    for(const [i,r] of completed.entries())assert.deepEqual(await fs.readFile(path.join(backup,"tool-inputs",r.sourceId+".wav")),originals[i].bytes);
    const db=new DatabaseSync(path.join(backup,"guppy.db"),{readOnly:true});try{assert.equal(db.prepare("SELECT count(*) n FROM media WHERE kind='tool-outputs'").get().n,0);}finally{db.close();}
    const recovery=generationRecovery(store),jobId=randomUUID(),workspace=store.bootstrap({ru:false}).items[0].id;
    store.transaction(()=>{const lease=recovery.acquire(jobId);recovery.unconfirmed(lease);store.saveJob({id:jobId,workspace,state:"error",generationProtocol:1,nativeInFlight:null,stop:true,stopMode:"now",total:1,results:[],copies:1,body:{lines:[{text:"Controlled prior job"}]},dest:"result",error:"Generation stop could not be confirmed; check server"},true);});
    await assert.rejects(action("start",{sourceId:completed[2].sourceId,modelKey:key,text:ownRU,language:"ru"}),/load an alignment model/);
    assert.ok((await req("/api/status")).generationRecovery);assert.deepEqual((await records()).slice(before.length),calls);
    assert.equal(await shaFile(file),model.sha,"shared exact model bytes unchanged");
    t.diagnostic("Actual Q8 managed package: EN16k + odd stereo24k same original-clock offsets, true RU44.1k odd mono with exact surrounding whitespace/newline transcript, no extra native task/load/derived WAV, protected Range, typed Library/backup and durable Stop barrier.");
  }catch(e){throw Error(e.message+"\nApp diagnostics:\n"+logs,{cause:e});}
});
