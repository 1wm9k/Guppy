import {copyFixtureFrontendAssets} from "./fixtures/frontend-assets.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {spawn,execFile} from "node:child_process";
import {promisify} from "node:util";
import {createServer} from "node:net";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {markInstalled} from "../runtime-integrity.mjs";
import {unpack} from "../install.mjs";
import {pcmWave,turnAudio} from "../performance.mjs";
import catalog from "../catalog.json" with {type:"json"};
import dependencies from "../dependencies.json" with {type:"json"};
const archive=process.env.GUPPY_TEST_QUICK_ENGINE_ARCHIVE,asrWeight=process.env.GUPPY_TEST_QUICK_ASR_MODEL,tinyWeight=process.env.GUPPY_TEST_QUICK_TTS_MODEL,ffmpeg=process.env.GUPPY_TEST_QUICK_FLITE_FFMPEG;
const asr=catalog.find(c=>c.id==="tinyasr-en-ru-uk-q4_0"),tiny=catalog.find(c=>c.id==="tiny_voca-orig"),sha=b=>createHash("sha256").update(b).digest("hex"),run=promisify(execFile);
async function freePort(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}

test("actual managed pinned audio CLI transcribes while real Tiny-voca remains resident; no new media/draft or model switch",{skip:process.platform!=="linux"||!archive||!asrWeight||!tinyWeight||!ffmpeg?"provide cached exact engine archive, TinyASR/Tiny-voca and system Flite FFmpeg":false,timeout:180000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-quick-actual-")),fixture=path.join(root,"fixture"),source=fileURLToPath(new URL("../",import.meta.url)),data=path.join(root,"data"),runtime=path.join(root,"runtime"),models=path.join(root,"models"),scratch=path.join(root,"scratch"),log=path.join(root,"native-http.log");
  let app,logs="";t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  assert.equal(sha(await fs.readFile(archive)),dependencies.linux.components.audio.sha256);assert.equal((await fs.stat(archive)).size,dependencies.linux.components.audio.size);
  for(const [entry,weight] of [[asr,asrWeight],[tiny,tinyWeight]]){assert.equal((await fs.stat(weight)).size,entry.size);assert.equal(sha(await fs.readFile(weight)),entry.sha);}
  await fs.mkdir(fixture);await fs.cp(source,path.join(fixture,"app"),{recursive:true,filter:f=>!["test","node_modules"].includes(path.basename(f))});await copyFixtureFrontendAssets(fixture);await fs.mkdir(models);await fs.mkdir(scratch,{mode:0o700});
  // The actual official, verified audio archive is extracted independently.
  // Only the unrelated FFmpeg setup group is synthetic in this isolated test
  // manifest. System FFmpeg below generates our own Flite test WAV, not app inference.
  const deps=structuredClone(dependencies),audio=deps.linux.components.audio,ff=deps.linux.components.ffmpeg,ffBytes=Buffer.from("#!/bin/sh\necho 'ffmpeg version controlled setup fixture'\n");ff.sha256=sha(ffBytes);ff.size=ffBytes.length;ff.url="https://fixture.invalid/unused";
  const audioDir=path.join(runtime,"audio-"+audio.sha256.slice(0,12)),ffDir=path.join(runtime,"ffmpeg-"+ff.sha256.slice(0,12));await fs.mkdir(audioDir,{recursive:true});await unpack(path.resolve(archive),audioDir,new AbortController().signal);await fs.mkdir(path.join(ffDir,"package"),{recursive:true});await fs.writeFile(path.join(ffDir,"package","ffmpeg"),ffBytes,{mode:0o755});
  assert.equal(sha(await fs.readFile(path.join(audioDir,"audiocpp_server"))),"d225ef64bf6e7315a7c65aa843c8ab65f9fb3e306c5898d54fd4487dd6fd8266");assert.equal(sha(await fs.readFile(path.join(audioDir,"audiocpp_cli"))),"2fceca9f2db260a47371f2688292e708d666ccd53576f1c54f0510443910e3b9");
  const receipts=[];for(const [key,dir,entry,exe] of [["audio",audioDir,audio,"audiocpp_server"],["ffmpeg",ffDir,ff,"package/ffmpeg"]]){const opts={required:entry.files,archives:[[key,entry.sha256]],executable:exe,kind:key,marker:".guppy-runtime-v2.json",legacy:false};receipts.push({root:await fs.realpath(dir),archives:opts.archives,markerSha256:await markInstalled(dir,opts)});}
  await fs.writeFile(path.join(fixture,"app","dependencies.json"),JSON.stringify(deps));await fs.copyFile(asrWeight,path.join(models,asr.name));await fs.copyFile(tinyWeight,path.join(models,tiny.name));
  const store=database(data);store.config("runtime",{dir:runtime});store.config("runtime-receipts-v2",receipts);store.config("model",{version:5,dir:models,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[]});
  const wav=path.join(root,"speech.wav");await run(ffmpeg,["-hide_banner","-loglevel","error","-f","lavfi","-i","flite=text=Hello there. A small boat is on the quiet river today.:voice=slt","-ar","16000","-ac","1","-c:a","pcm_s16le",wav]);const speech=await fs.readFile(wav);assert.ok(turnAudio(speech).pcm.some(x=>x!==0));
  const p=await freePort();let native=await freePort();while(native===p)native=await freePort();const base="http://127.0.0.1:"+p,nativeBase="http://127.0.0.1:"+native,preload=path.join(root,"local-only.mjs");
  await fs.writeFile(preload,`import fs from 'node:fs';const original=globalThis.fetch;globalThis.fetch=(input,opts)=>{const u=new URL(typeof input==='string'?input:input.url);if(u.hostname!=='127.0.0.1')throw Error('Non-loopback fixture request refused');if(u.origin===${JSON.stringify(nativeBase)})fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({route:u.pathname,method:opts?.method||'GET'})+'\\n');return original(input,opts);};`);
  const env={...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(native),STUDIO_DATA:data,TMPDIR:scratch};delete env.DRAMA_BIN;delete env.DRAMA_URL;
  app=spawn(process.execPath,["--import",preload,path.join(fixture,"app","server.mjs")],{env,stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  const req=(route,body,signal)=>fetch(base+route,body===undefined?{signal}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal});
  async function json(route,body){const r=await req(route,body);if(!r.ok)assert.fail(await r.text());return r.json();}
  async function wait(fn){for(let i=0;i<1200;i++){if(app.exitCode!==null)assert.fail(logs);const result=await fn();if(result)return result;await delay(25);}assert.fail("Timed out "+logs.slice(-1500));}
  const readSnapshot=()=>{const db=new DatabaseSync(path.join(data,"guppy.db"),{readOnly:true});try{return {config:db.prepare("SELECT key,value FROM config WHERE key IN ('model','asrDraft') ORDER BY key").all(),media:db.prepare("SELECT * FROM media ORDER BY kind,id").all(),jobs:db.prepare("SELECT * FROM jobs ORDER BY id").all()};}finally{db.close();}};
  const rows=async()=>JSON.stringify((await fs.readFile(log,"utf8")).trim().split("\n").filter(Boolean).map(JSON.parse).filter(x=>x.method==="POST"&&["/v1/models/load","/v1/models/unload"].includes(x.route)));
  try{
    const initial=await wait(async()=>{try{const s=await json("/api/status");return !s.changing&&s.items.some(i=>i.catalogId===asr.id)&&s.items.some(i=>i.catalogId===tiny.id)?s:false;}catch{return false;}});assert.equal((await json("/api/diagnostics")).guppy.setupOverride,false);
    const key=initial.items.find(i=>i.catalogId===tiny.id).id;await json("/api/model",{action:"load",id:key});const ready=await wait(async()=>{const s=await json("/api/status");if(s.phase==="error")assert.fail(s.error);return s.ready&&!s.changing&&s.active===key?s:false;});
    const resident=async()=>(await fetch(nativeBase+"/v1/models").then(r=>r.json())).data.filter(m=>m.loaded).map(m=>({id:m.id,path:m.path,task:m.task,mode:m.mode,loaded:m.loaded}));const before=await resident();assert.equal(before.length,1);assert.equal(before[0].task,"tts");assert.equal(before[0].id,"guppy-"+key);
    const render=await json("/api/render",{modelKey:key,lines:[{text:"A quiet river today.",voice:"M2"}],seed:347});assert.ok(turnAudio(Buffer.from(await (await req("/takes/"+render.id+".wav")).arrayBuffer())).pcm.some(x=>x!==0));
    const snapshot=readSnapshot(),nativeActions=await rows();assert.equal((await json("/api/voice-transcript")).available,true);assert.equal((await json("/api/asr")).source,null);
    const pending=req("/api/voice-transcript",{audio:speech.toString("base64"),language:"en"});await wait(async()=>{const s=await json("/api/status");return s.busy?s:false;});
    assert.equal((await json("/api/voice-transcript")).reason,"busy");const duplicate=await req("/api/voice-transcript",{audio:speech.toString("base64"),language:"en"});assert.equal(duplicate.status,409);
    const blocked=await req("/api/model",{action:"unload"});assert.equal(blocked.ok,false);assert.match((await blocked.json()).error,/Busy/);
    const backup=await req("/api/backup",{});assert.equal(backup.ok,false);assert.match((await backup.json()).error,/Busy/);
    const response=await pending;assert.equal(response.status,200,await response.clone().text());const transcript=await response.json();assert.equal(transcript.sourceSha,sha(speech));assert.equal(transcript.language,"en");assert.match(transcript.text.toLowerCase(),/hello|boat|river/);assert.deepEqual(await resident(),before);assert.equal(await rows(),nativeActions);assert.deepEqual(readSnapshot(),snapshot);assert.ok(!(await fs.readdir(scratch)).some(name=>name.startsWith("guppy-voice-asr-")),"owned Quick transcript scratch must be removed");
    // Silence, request disconnect, and post-verification corruption are
    // separate paths. None publish a history entry or change TTS selection.
    const silence=await json("/api/voice-transcript",{audio:pcmWave(Buffer.alloc(32000),16000).toString("base64"),language:"en"});assert.equal(silence.text,"");
    const ctl=new AbortController(),cancelled=req("/api/voice-transcript",{audio:speech.toString("base64"),language:"en"},ctl.signal).catch(e=>e);await wait(async()=>{const s=await json("/api/status");return s.busy?s:false;});ctl.abort();await cancelled;await wait(async()=>!(await json("/api/status")).busy);assert.ok(!(await fs.readdir(scratch)).some(name=>name.startsWith("guppy-voice-asr-")),"owned Quick transcript scratch must be removed");assert.deepEqual(await resident(),before);assert.deepEqual(readSnapshot(),snapshot);assert.equal(await rows(),nativeActions);
    const wrong=await req("/api/voice",{name:"Never save",text:"Fixture words",audio:speech.toString("base64"),referenceSha:"0".repeat(64)});assert.equal(wrong.ok,false);assert.equal((await wrong.json()).error,"Reference WAV changed; transcribe again");assert.deepEqual(readSnapshot(),snapshot);
    const file=path.join(models,asr.name),fd=await fs.open(file,"r+");try{const b=Buffer.alloc(1);await fd.read(b,0,1,asr.size-1);await fd.write(Buffer.from([b[0]^255]),0,1,asr.size-1);}finally{await fd.close();}
    const rejected=await req("/api/voice-transcript",{audio:speech.toString("base64"),language:"en"});assert.equal(rejected.ok,false);assert.equal((await json("/api/voice-transcript")).reason,"tinyasr-invalid");assert.deepEqual(await resident(),before);assert.equal(await rows(),nativeActions);
    const final=await json("/api/status");assert.equal(final.active,key);assert.equal(final.ready,true);assert.equal(final.family,ready.family);const second=await json("/api/render",{modelKey:key,lines:[{text:"The boat is still here.",voice:"M2"}],seed:347});assert.ok(turnAudio(Buffer.from(await (await req("/takes/"+second.id+".wav")).arrayBuffer())).pcm.some(x=>x!==0));assert.equal(await rows(),nativeActions);
    t.diagnostic(`Actual official audio runtime/CLI receipt + pinned TinyASR and resident Tiny-voca, synthetic unrelated FFmpeg setup group, own Flite -> ${transcript.text}; exact TTS native entry unchanged, no extra load/unload/media/ASR draft, busy/abort/receipt checks and TTS after success.`);
  }catch(e){t.diagnostic(logs.slice(-3000));try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-2500));}catch{}throw e;}
});
