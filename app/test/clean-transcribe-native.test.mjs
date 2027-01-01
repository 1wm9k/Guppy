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
import {createReadStream} from "node:fs";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {turnAudio} from "../performance.mjs";
import {transcriptDetails} from "../asr.mjs";
import catalog from "../catalog.json" with {type:"json"};
const isolator=catalog.find(c=>c.family==="voice_isolator"),tiny=catalog.find(c=>c.family==="tinyasr");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_ISOLATOR_MODEL:isoPath,GUPPY_TEST_ASR_MODEL:asrPath,GUPPY_TEST_ISOLATOR_SPEECH:fixtures}=process.env;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function fileHash(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("actual offline Voice Isolator→explicit zero-copy handoff→manual TinyASR CPU, same verified output bytes and native clock",{
  skip:!engine||!isoPath||!asrPath||!fixtures?"provide the two cached authentic weights, pinned runtime and own noisy speech fixture":false,timeout:180000,
},async t=>{
  // Existing shared authenticated cache is used read-only. No second copy,
  // no model deletion, no mutation or download in this native fixture.
  const iso=await fs.realpath(isoPath),asr=await fs.realpath(asrPath),models=path.dirname(path.dirname(iso));
  assert.equal(path.dirname(path.dirname(asr)),models);
  for(const [file,manifest] of [[iso,isolator],[asr,tiny]]){
    assert.equal(path.basename(file),manifest.name);assert.equal(path.basename(path.dirname(file)),manifest.nativePackage.directory);
    assert.equal((await fs.stat(file)).size,manifest.size);assert.equal(await fileHash(file),manifest.sha);
  }
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-recipe-native-")),data=path.join(root,"data"),log=path.join(root,"native.log");
  const p=await port();let backend=await port();while(backend===p)backend=await port();const base="http://127.0.0.1:"+p;
  const app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/clean-transcribe-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_RECIPE_LOG:log},stdio:["ignore","pipe","pipe"]});let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  async function req(endpoint,body){const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(task){let s;for(let i=0;i<1200;i++){s=await req("/api/status");if(s.phase==="ready"&&s.task===task&&!s.changing)return s;if(s.phase==="error")throw Error(s.error);await delay(50);}throw Error("Model state timeout "+JSON.stringify(s));}
  async function settle(endpoint){for(let i=0;i<1200;i++){const s=await req(endpoint);if(!["running","cancelling"].includes(s.draft.job?.state))return s;await delay(50);}throw Error("Job timed out");}
  const rows=async()=>(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);
  try{
    for(let i=0;i<200;i++){if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    await req("/api/model",{action:"settings",dir:models,backend:"cpu",auto:false,idle:0});
    await req("/api/model",{action:"use",path:iso});const cleanModel=await ready("s2s");assert.equal(cleanModel.loadMethod,"package");assert.equal(cleanModel.packageId,isolator.nativePackage.id);assert.equal(cleanModel.gpu.backend,"cpu");
    const name="noisy-stereo24.wav",original=await fs.readFile(path.join(fixtures,name)),d=await req("/api/tools/isolation/upload",{name,audio:original.toString("base64")});
    await req("/api/tools/isolation/start",{modelKey:cleanModel.active,sourceId:d.source.id});
    const clean=await settle("/api/tools/isolation");assert.equal(clean.draft.job.state,"ready",JSON.stringify(clean.draft.job));const out=clean.result,derived=await req("/tool-outputs/"+out.id+".wav"),geometry=turnAudio(derived);
    assert.equal(geometry.rate,48000);assert.equal(geometry.channels,1);assert.equal(out.output.sha,sha(derived));assert.ok(!original.equals(derived));
    const nativeIso=(await rows()).find(r=>r.isolation);assert.equal(nativeIso.status,200);assert.equal(nativeIso.isolation.input.sha,sha(original));assert.equal(nativeIso.isolation.output.sha,sha(derived));
    const before=(await rows()).length,selection=await req("/api/asr/selection");
    const draft=await req("/api/asr/use-isolated",{outputId:out.id,sha:out.output.sha,size:out.output.size,selectionToken:selection.token});
    assert.equal(draft.draft.sourceKind,"tool-outputs");assert.equal(draft.source.id,out.id);assert.equal(draft.draft.sourceReceipt.originalId,d.source.id);assert.equal(draft.draft.job,null);
    assert.deepEqual(await fs.readdir(path.join(data,"asr-inputs")),[]);
    assert.equal((await req("/api/status")).active,cleanModel.active);
    await assert.rejects(req("/api/asr/start",{sourceKind:"tool-outputs",sourceId:out.id,modelKey:cleanModel.active,language:"en"}),/Select and load/);
    assert.equal((await rows()).length,before,"handoff did not load/unload/infer or download a model");
    // Only the following explicit model selection switches the loaded model.
    await req("/api/model",{action:"use",path:asr});const speechModel=await ready("asr");assert.equal(speechModel.loadMethod,"package");assert.equal(speechModel.packageId,tiny.nativePackage.id);assert.equal(speechModel.gpu.backend,"cpu");
    await req("/api/asr/start",{sourceKind:"tool-outputs",sourceId:out.id,modelKey:speechModel.active,language:"en"});
    const finished=await settle("/api/asr");assert.equal(finished.draft.job.state,"ready",JSON.stringify(finished.draft.job));const result=finished.result;
    assert.equal(result.sourceKind,"tool-outputs");assert.equal(result.sourceId,out.id);assert.deepEqual(result.sourceReceipt,draft.draft.sourceReceipt);assert.ok(result.text.trim());assert.match(result.text.toLowerCase(),/hello|boat|river|quiet|there/);
    const actual=(await rows()).filter(x=>x.asr).at(-1);assert.equal(actual.status,200);assert.equal(actual.asr.input.sha,sha(derived));assert.equal(actual.asr.input.bytes,derived.length);assert.equal(actual.asr.input.rate,48000);assert.equal(actual.asr.input.channels,1);assert.deepEqual(actual.asr.options,{return_timestamps:true});
    assert.deepEqual(transcriptDetails(result),transcriptDetails(actual.native));assert.ok(result.sample_rate>0);assert.deepEqual(await req("/tool-inputs/"+d.source.id+".wav"),original);assert.deepEqual(await req("/tool-outputs/"+out.id+".wav"),derived);assert.deepEqual(await fs.readdir(path.join(data,"asr-inputs")),[]);
    assert.equal((await fetch(base+"/asr-inputs/"+out.id+".wav")).status,404);
    const protectedURL="/tool-outputs/"+out.id+".wav?expected_sha="+out.output.sha+"&expected_original="+d.source.id;
    assert.deepEqual(await req(protectedURL),derived);
    const library=(await req("/api/media-library?limit=48")).items;assert.equal(library.length,2);
    const output=library.find(x=>x.kind==="tool-outputs");assert.deepEqual(output.linkedResult,{task:"s2s",id:out.id});assert.deepEqual(output.linkedTranscription,{task:"asr",id:result.id});
    const jobs=await req("/api/jobs-overview");assert.equal(jobs.fileRecent.find(x=>x.task==="asr").state,"done");assert.equal(jobs.fileRecent.find(x=>x.task==="asr").sourceKind,"tool-outputs");
    const backup=(await req("/api/backup",{})).path;assert.ok(await fs.stat(path.join(backup,"complete.txt")));assert.deepEqual(await fs.readFile(path.join(backup,"tool-inputs",d.source.id+".wav")),original);assert.deepEqual(await fs.readFile(path.join(backup,"tool-outputs",out.id+".wav")),derived);assert.deepEqual(await fs.readdir(path.join(backup,"asr-inputs")),[]);
    const db=new DatabaseSync(path.join(backup,"guppy.db"),{readOnly:true});try{assert.equal(db.prepare("PRAGMA quick_check").get().quick_check,"ok");assert.equal(db.prepare("SELECT COUNT(*) AS n FROM media WHERE kind='tool-outputs'").get().n,1);assert.equal(db.prepare("SELECT COUNT(*) AS n FROM media WHERE kind='asr-inputs'").get().n,0);}finally{db.close();}
    const trace=await rows();assert.equal(trace.filter(x=>x.isolation).length,1);assert.equal(trace.filter(x=>x.asr).length,1);assert.equal(trace.filter(x=>x.modelAction==="load").length,2);
    assert.equal(await fileHash(iso),isolator.sha);assert.equal(await fileHash(asr),tiny.sha);
    t.diagnostic("Actual 24k stereo original → 48k mono cleaned bytes SHA "+sha(derived)+" → exact same 48k ASR input, native sample_rate="+result.sample_rate+", text="+JSON.stringify(result.text)+"; words="+(result.words?.length??0)+"; no copies, no inferred timestamps, exactly two explicit model loads.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-3500));}catch{}t.diagnostic(logs.slice(-3000));throw e;}
});
