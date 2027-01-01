import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath,pathToFileURL} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {pcmWave,turnAudio} from "../performance.mjs";
import {transcriptDetails} from "../asr.mjs";
import catalog from "../catalog.json" with {type:"json"};
// Focused single-model I05 integration can run with only TinyASR and an
// original English speech fixture after a cloud recovery. The separate
// asr-native.test.mjs retains the full EN/RU/UK and real TTS-switch gate.
const model=catalog.find(c=>c.family==="tinyasr"),{GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_ASR_MODEL:source,GUPPY_TEST_ASR_FLITE:fixture}=process.env;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("real TinyASR single-model I05 integration: immutable source/results, exact snapshot, busy/deletion, verified reload and media failure",{skip:!engine||!source||!fixture?"set GUPPY_TEST_PACKAGE_ENGINE, GUPPY_TEST_ASR_MODEL and GUPPY_TEST_ASR_FLITE directory":false,timeout:120000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-asr-i05-native-")),data=path.join(root,"data"),models=path.join(root,"models"),target=path.join(models,model.nativePackage.directory),primary=path.join(target,model.name),log=path.join(root,"requests.log");
  const src=path.resolve(source),cached=await fs.readFile(src);assert.equal(sha(cached),model.sha);await fs.mkdir(target,{recursive:true});const prefix=1024*1024;await fs.writeFile(primary+".partial",cached.subarray(0,prefix));
  database(data).config("model",{version:5,dir:models,pending:model.id,pendingDirectory:target,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[model.family]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();const base="http://127.0.0.1:"+p;
  const app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/asr-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_ASR_MODEL:src,GUPPY_TEST_ASR_LOG:log,GUPPY_TEST_ASR_MUTATE_ONCE:path.join(root,"mutate"),GUPPY_TEST_ASR_INSTALLED:primary,GUPPY_TEST_ASR_DELAY:"300"},stdio:["ignore","pipe","pipe"]});let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  async function req(endpoint,body){const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(phase="ready"){let s;for(let i=0;i<800;i++){s=await req("/api/status");if(s.phase===phase&&!s.changing&&!s.pending)return s;if(phase!=="error"&&s.phase==="error")throw Error(s.error);await delay(30);}throw Error("Model state timeout "+JSON.stringify(s));}
  const rows=async()=>(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);
  async function settle(){let s;for(let i=0;i<500;i++){s=await req("/api/asr");if(!["running","cancelling"].includes(s.draft.job.state))return s;await delay(20);}throw Error("ASR timeout "+JSON.stringify(s));}
  const results=[];
  async function transcribe(name,bytes,key){
    const draft=await req("/api/asr/upload",{name,audio:bytes.toString("base64")});assert.equal(draft.source.sha,sha(bytes));assert.deepEqual(await req("/asr-inputs/"+draft.source.id+".wav"),bytes);
    const range=await fetch(base+"/asr-inputs/"+draft.source.id+".wav",{headers:{Range:"bytes=2-10"}});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),bytes.subarray(2,11));
    assert.equal((await req("/api/asr/start",{modelKey:key,sourceId:draft.source.id,language:"en"})).draft.job.state,"running");
    if(name==="speech.wav"){await assert.rejects(req("/api/model",{action:"delete",id:key,confirm:model.name,voiceIds:[]}),/Busy/);await assert.rejects(req("/api/backup",{}),/Busy/);}
    const state=await settle();assert.equal(state.draft.job.state,"ready",JSON.stringify(state.draft.job));const out=state.result,actual=(await rows()).filter(r=>r.asr).at(-1);
    assert.equal(out.task,"asr");assert.equal(out.sourceId,draft.source.id);assert.equal(out.requestLanguage,"en");assert.equal(actual.asr.bytes,bytes.length);assert.equal(actual.status,200);assert.deepEqual(transcriptDetails(out),transcriptDetails(actual.native));
    if(out.words?.length){assert.ok(out.sample_rate);for(const word of out.words)assert.ok(word.end_sample/out.sample_rate<=draft.source.duration+.2);}
    results.push({bytes,source:draft.source,out});t.diagnostic(`${name}: native text ${JSON.stringify(out.text)}, words=${out.words?.length??"absent"}, sample rate=${out.sample_rate??"absent"}; input ${turnAudio(bytes).rate} Hz/${turnAudio(bytes).channels}ch`);return out;
  }
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(20);}
    assert.equal((await req("/api/status")).phase,"paused");await req("/api/model",{action:"download",id:model.id,path:models});const state=await ready(),key=state.active;assert.equal(state.task,"asr");assert.equal(state.loadMethod,"package");assert.equal(state.packageId,model.nativePackage.id);assert.equal(state.gpu.backend,"cpu");assert.equal(sha(await fs.readFile(primary)),model.sha);
    const requests=await rows();assert.equal(requests[0].range[0],prefix);const load=requests.find(r=>r.load).load;assert.equal(load.task,"asr");assert.equal(load.mode,"offline");assert.equal(load.package_id,model.nativePackage.id);
    const native=await fetch("http://127.0.0.1:"+backend+"/v1/models").then(x=>x.json());assert.equal(native.data.find(m=>m.loaded).task,"asr");assert.equal(native.data.find(m=>m.loaded).path,primary);
    const first=await transcribe("speech.wav",await fs.readFile(path.join(fixture,"speech.wav")),key),stereo=await transcribe("speech-stereo24.wav",await fs.readFile(path.join(fixture,"speech-stereo24.wav")),key),silence=await transcribe("silence.wav",pcmWave(Buffer.alloc(64000),16000),key);
    for(const result of [first,stereo]){assert.match(result.text.toLowerCase(),/hello|boat|river/);assert.ok(result.words.length&&result.segments.length);}
    assert.equal(silence.text.trim(),"");const selected=await req("/api/asr/select",{id:first.id});await req("/api/asr/edit",{id:first.id,text:"Edited text"});
    await assert.rejects(req("/api/enqueue",{modelKey:key}),/Select a speech synthesis model/);await assert.rejects(req("/api/render",{modelKey:key,lines:[{text:"Hello"}]}),/Model not ready|Select a speech synthesis model/);
    const before=(await req("/api/asr")).recent.length;await fs.writeFile(path.join(root,"mutate"),"one");await req("/api/asr/start",{modelKey:key,sourceId:selected.source.id,language:"en"});const failed=await settle();assert.equal(failed.draft.job.state,"error");assert.equal(failed.result.id,first.id);assert.equal(failed.recent.length,before);assert.equal((await req("/api/status")).phase,"error");
    const fd=await fs.open(primary,"r+");try{await fd.write(cached.subarray(-1),0,1,model.size-1);}finally{await fd.close();}await req("/api/model",{action:"load",id:key});await ready();
    const original=path.join(data,"asr-inputs",selected.source.id+".wav"),kept=original+".retained",bytes=results[0].bytes;await fs.rename(original,kept);assert.equal((await fetch(base+"/asr-inputs/"+selected.source.id+".wav")).status,404);await assert.rejects(req("/api/asr/start",{modelKey:key,sourceId:selected.source.id,language:"en"}),/Recording changed/);assert.equal((await req("/api/asr")).result.id,first.id);await fs.rename(kept,original);
    const removed=await req("/api/model",{action:"delete",id:key,confirm:model.name,voiceIds:[]});assert.equal(removed.removedModel,key);assert.deepEqual(removed.removedVoices,[]);await assert.rejects(fs.stat(primary),{code:"ENOENT"});assert.equal((await req("/api/asr")).result.editedText,"Edited text");assert.equal((await req("/api/data")).takes.length,0);assert.equal((await req("/api/status")).recoveryPending,false);
    const backup=(await req("/api/backup",{})).path;for(const {source,bytes} of results)assert.deepEqual(await fs.readFile(path.join(backup,"asr-inputs",source.id+".wav")),bytes);
    const dbUrl=pathToFileURL(path.join(backup,"guppy.db"));dbUrl.searchParams.set("immutable","1");const db=new DatabaseSync(dbUrl.href,{readOnly:true});try{assert.equal(db.prepare("PRAGMA quick_check").get().quick_check,"ok");assert.equal(db.prepare("SELECT COUNT(*) AS n FROM deletion_journal").get().n,0);const saved=JSON.parse(db.prepare("SELECT value FROM media WHERE kind='transcripts' AND id=?").get(first.id).value);assert.equal(saved.text,first.text);assert.equal(saved.editedText,"Edited text");assert.equal(db.prepare("SELECT COUNT(*) AS n FROM media WHERE kind='asr-inputs'").get().n,3);}finally{db.close();}
    assert.equal((await req("/api/backup-info",{})).location,backup);assert.equal((await fs.readdir(path.join(data,"backups"))).filter(n=>n.startsWith(".guppy-snapshot-")).length,0);
    const stored=path.join(backup,"asr-inputs",selected.source.id+".wav");await fs.writeFile(stored,Buffer.concat([bytes.subarray(0,-1),Buffer.from([bytes.at(-1)^255])]));assert.equal((await req("/api/backup-info",{})).location,undefined);await fs.writeFile(stored,bytes);assert.equal((await req("/api/backup-info",{})).location,backup);
    t.diagnostic("Actual 16k mono + 24k stereo ASR and silence, raw native offset/clock preservation; model corruption after native response refused; missing source blocked without discarding result; I05 busy delete/backup excluded, authorized primary deletion retained typed results, exact snapshot+hash and source integrity, no pending/private stage.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-2500));}catch{}t.diagnostic(logs.slice(-3000));throw e;}
});
