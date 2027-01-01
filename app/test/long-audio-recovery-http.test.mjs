// Actual stock Guppy HTTP + real SQLite and loopback controlled native
// producer; no model weights or claimed native inference.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:http";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";
import {randomUUID,createHash} from "node:crypto";
import {pcmWave} from "../performance.mjs";
import {nativeLongFetch,drainNativeResponse,nativeDiscardWatchdog} from "../long-audio-stage.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "../tts/stop-generation.mjs";
import {generationRecovery} from "../tts/generation-recovery.mjs";
import {database} from "../database.mjs";
const project=fileURLToPath(new URL("../../",import.meta.url)),key="0123456789abcdef0fed",sourceWav=pcmWave(Buffer.alloc(16000*7*2,9),16000),digest=b=>createHash("sha256").update(b).digest("hex");
async function freePort(){const s=createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
for(const task of ["separation","restoration","isolation"])test("actual "+task+" response EOF owns cancellation, malformed response drain, transport loss/restart/SQLite recovery",{timeout:30000},async t=>{
  const isolating=task==="isolation",duration=isolating?121:7,originalWav=isolating?pcmWave(Buffer.alloc(8000*121*2,9),8000):sourceWav;
  const scope=isolating?"s2s":task==="separation"?"sep":"restore",config="toolDraft:"+task,temp=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-long-recovery-")),data=path.join(temp,"state");fs.mkdirSync(data);
  const calls=[];let mode="valid",app,log="",db;
  const full=task==="separation"?{named_audio_outputs:["speaker_1","speaker_2"].map((id,i)=>({id,sample_rate:16000,channels:1,audio:pcmWave(Buffer.alloc(16000*7*2,i+1),16000).toString("base64")}))}:{sample_rate:48000,channels:isolating?1:2,audio:pcmWave(Buffer.alloc(48000*duration*(isolating?2:4),2),48000,isolating?1:2).toString("base64")};
  const prefix=task==="separation"?'{"named_audio_outputs":[{"id":"speaker_1","sample_rate":16000,"channels":1,"audio":"':'{"sample_rate":48000,"channels":2,"audio":"';
  const native=createServer(async(req,res)=>{try{
    assert.equal(req.url,"/v1/tasks/run");let text="";for await(const chunk of req)text+=chunk;const body=JSON.parse(text).request;
    assert.ok(path.relative(data,body.audio).startsWith(".audio-run-")&&path.basename(body.audio)==="input.wav");assert.equal(digest(fs.readFileSync(body.audio)),digest(originalWav));
    const call={res,file:body.audio,active:true,closed:false,mode};calls.push(call);
    res.on("close",()=>{call.closed=true;});if(mode==="valid"){call.active=false;res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(full));return;}
    if(mode!=="preheaders"){res.writeHead(mode==="http-error"?400:200,{"Content-Type":"application/json"});res.write(mode==="http-error"?'{"error":"':prefix+(mode==="malformed"?"!!!!":""));}
    await new Promise(resolve=>call.release=resolve);call.active=false;if(!res.destroyed)res.end('"}');
  }catch(e){if(!res.destroyed)res.destroy();log+=String(e);}});
  native.listen(0,"127.0.0.1");await once(native,"listening");const port=await freePort(),base="http://127.0.0.1:"+port;
  const stop=async(signal="SIGTERM")=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill(signal);await once(app,"exit");}};t.after(async()=>{for(const c of calls)c.release?.();db?.close();await stop();native.closeAllConnections();await new Promise(r=>native.close(r));fs.rmSync(temp,{recursive:true,force:true});});
  function launch(){app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/long-audio-managed-model.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{cwd:project,env:{...process.env,PORT:String(port),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:"fixture-no-weights",GUPPY_ENGINE_PORT:String(native.address().port)},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>log+=b);app.stderr.on("data",b=>log+=b);}
  async function wait(fn,label){for(let i=0;i<500;i++){if(app.exitCode!==null)throw Error(log);const result=await fn();if(result)return result;await delay(15);}throw Error("Timed out "+label+" "+log.slice(-1200));}
  async function req(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {code:r.status,data:await r.json()};}
  async function ok(route,body){const r=await req(route,body);assert.equal(r.code,200,JSON.stringify(r));return r.data;}
  const state=()=>ok("/api/tools/"+task),status=()=>ok("/api/status"),act=async(action,body)=>req("/api/tools/"+task+"/"+action,{...body,draftToken:(await state()).draftToken});
  const outputs=()=>fs.readdirSync(path.join(data,"tool-outputs")).sort();
  const receipt=()=>JSON.parse(db.prepare("SELECT value FROM config WHERE key='generationStopRecovery'").get()?.value??"null");
  const persisted=()=>JSON.parse(db.prepare("SELECT value FROM config WHERE key=?").get(config).value);
  const install=()=>wait(()=>ok("/api/install").then(x=>x.ready,()=>false),"install");
  launch();await install();db=new DatabaseSync(path.join(data,"guppy.db"));
  const uploaded=await fetch(base+"/api/tools/"+task+"/upload-wav?"+new URLSearchParams({name:"Original synthetic test.wav",draftToken:(await state()).draftToken}),{method:"POST",headers:{"Content-Type":"audio/wav"},body:originalWav});assert.equal(uploaded.status,200);const original=(await uploaded.json()).source,sourceFile=path.join(data,"tool-inputs",original.id+".wav");
  const start=()=>act("start",{modelKey:key,sourceId:original.id});
  assert.equal((await start()).code,200);const prior=await wait(async()=>{const s=await state();return s.draft.job?.state==="ready"?s:null;},"prior result");const priorFiles=outputs();assert.ok(priorFiles.length>0);await wait(()=>receipt()===null,"initial EOF clears lease");
  async function held(next){mode=next;const n=calls.length;const begun=await start();assert.equal(begun.code,200,JSON.stringify(begun));const c=await wait(()=>calls.length===n+1&&calls.at(-1).release?calls.at(-1):null,"native held");assert.equal(receipt().state,"active");assert.equal(receipt().scope,scope);assert.equal(receipt().jobId,begun.data.draft.job.id);assert.ok(fs.existsSync(c.file));return {c,n,job:begun.data.draft.job.id,lease:receipt()};}
  async function protectedActive(h,wanted){await delay(80);assert.equal((await state()).draft.job.state,wanted);assert.ok(h.c.active&&!h.c.closed&&fs.existsSync(h.c.file));assert.equal((await start()).code,409);assert.notEqual((await req("/api/backup",{})).code,200);assert.notEqual((await req("/api/stop-recovery",{id:h.lease.id,confirm:true})).code,200);assert.equal(calls.length,h.n+1);assert.deepEqual(outputs(),priorFiles);assert.deepEqual((await state()).result,prior.result);}
  async function terminal(h,wanted,{keep=false}={}){const s=await wait(async()=>{const x=await state();return x.draft.job.state===wanted?x:null;},"terminal "+wanted);assert.equal(fs.existsSync(h.c.file),keep);assert.deepEqual(s.result,prior.result);assert.deepEqual(outputs(),priorFiles);assert.equal(digest(fs.readFileSync(sourceFile)),original.sha);return s;}
  // Keel's held-body reproduction: ordinary next fragment must not let
  // a cancelling task end the transport or start another native request.
  let h=await held("body");assert.equal((await act("cancel",{id:h.job})).data.draft.job.state,"cancelling");assert.equal((await act("cancel",{id:h.job})).data.draft.job.state,"cancelling");h.c.res.write("AAAA");
  await protectedActive(h,"cancelling");h.c.release();await terminal(h,"cancelled");assert.equal(receipt(),null);
  // Parser rejects malformed base64 while native producer still owns
  // body. Non-2xx similarly drains rather than abort the producer.
  for(const name of ["malformed","http-error"]){h=await held(name);await protectedActive(h,"running");h.c.release();await terminal(h,"error");assert.equal(receipt(),null);}
  // Socket lost before or after headers is not native EOF or cancellation.
  for(const name of ["preheaders","body"]){h=await held(name);assert.equal((await act("cancel",{id:h.job})).data.draft.job.state,"cancelling");h.c.res.destroy();const s=await terminal(h,"error",{keep:true});assert.equal(s.draft.job.error,GENERATION_STOP_UNCONFIRMED);const gate=(await status()).generationRecovery;assert.equal(gate.id,h.lease.id);assert.equal(gate.scope,scope);assert.equal(receipt().state,"unconfirmed");
    assert.ok(h.c.active);assert.equal((await start()).code,409);assert.notEqual((await req("/api/backup",{})).code,200);assert.notEqual((await req("/api/stop-recovery",{id:randomUUID(),confirm:true})).code,200);assert.equal(calls.length,h.n+1);
    h.c.release();await wait(()=>!h.c.active,"operator fixture confirms idle");assert.deepEqual(await ok("/api/stop-recovery",{id:gate.id,confirm:true}),{recovered:true});assert.equal(receipt(),null);assert.equal(fs.existsSync(h.c.file),false);assert.equal((await status()).generationRecovery,null);
  }
  // Real SQL refuses exact terminal job update. Active lease and old
  // running draft remain durable; UI projects uncertainty, not Cancelled.
  h=await held("body");
  db.exec("CREATE TRIGGER long_terminal_refuse BEFORE INSERT ON config WHEN NEW.key='"+config+"' AND json_extract(NEW.value,'$.job.state')='error' BEGIN SELECT RAISE(IGNORE); END");
  h.c.res.destroy();const refused=await terminal(h,"error",{keep:true});assert.equal(refused.draft.job.error,GENERATION_STOP_UNCONFIRMED);assert.deepEqual(receipt(),h.lease);assert.equal(persisted().job.state,"running");const refusedGate=(await status()).generationRecovery;assert.equal(refusedGate.id,h.lease.id);
  h.c.release();await wait(()=>!h.c.active,"operator fixture confirms idle");assert.notEqual((await req("/api/stop-recovery",{id:refusedGate.id,confirm:true})).code,200);assert.deepEqual(receipt(),h.lease);assert.ok(fs.existsSync(h.c.file));assert.equal((await start()).code,409);
  db.exec("DROP TRIGGER long_terminal_refuse");assert.deepEqual(await ok("/api/stop-recovery",{id:refusedGate.id,confirm:true}),{recovered:true});assert.equal(receipt(),null);assert.equal(persisted().job.state,"error");assert.equal(fs.existsSync(h.c.file),false);
  // Real process death during a held response: startup cannot invent EOF
  // or replay. It retains the private input, with durable gate across
  // restart. Explicit ACK after operator check clears only exact receipt;
  // no guessed removal of a prior process' private directory.
  h=await held("body");await stop("SIGKILL");assert.ok(h.c.active&&fs.existsSync(h.c.file));launch();await install();
  const restarted=await wait(async()=>{const v=(await status()).generationRecovery;return v?.id===h.lease.id?v:null;},"durable restart gate");assert.equal(restarted.scope,scope);assert.equal(receipt().state,"unconfirmed");assert.equal((await state()).draft.job.state,"error");assert.equal((await start()).code,409);assert.deepEqual((await state()).result,prior.result);assert.deepEqual(outputs(),priorFiles);assert.equal(calls.length,h.n+1);
  h.c.release();await wait(()=>!h.c.active,"operator fixture confirms idle after restart");assert.deepEqual(await ok("/api/stop-recovery",{id:restarted.id,confirm:true}),{recovered:true});assert.equal(receipt(),null);assert.ok(fs.existsSync(h.c.file));
  const backup=await ok("/api/backup",{});assert.ok(fs.existsSync(path.join(backup.path,"complete.txt")));assert.deepEqual(outputs(),priorFiles);
});
test("discard idle watchdog aborts only the transport, never reports EOF, over actual loopback HTTP",{timeout:5000},async t=>{
  let res,closed=false;
  const native=createServer(async(req,r)=>{for await(const c of req)void c;res=r;r.on("close",()=>closed=true);r.writeHead(200,{"Content-Type":"application/json"});r.write('{"audio":"');});
  native.listen(0,"127.0.0.1");await once(native,"listening");t.after(async()=>{res?.destroy();native.closeAllConnections();await new Promise(r=>native.close(r));});
  const watchdog=nativeDiscardWatchdog({idleMs:40});let eof=false;
  const response=await nativeLongFetch("http://127.0.0.1:"+native.address().port,{request:{audio:"synthetic fixture only"}},{signal:watchdog.signal});
  try{await assert.rejects(drainNativeResponse(response,{onDiscard:watchdog.discard,onProgress:watchdog.progress,onComplete:()=>{eof=true;watchdog.complete();}}),{message:GENERATION_STOP_UNCONFIRMED});assert.equal(eof,false);assert.equal(watchdog.signal.aborted,true);for(let n=0;n<40&&!closed;n++)await delay(5);assert.equal(closed,true);}finally{watchdog.close();}
});

test("scoped file lease cannot be overridden or acknowledged by an unrelated retained TTS job",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-scoped-native-lease-")),store=database(root),owner=generationRecovery(store),other=generationRecovery(store);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const workspace=store.bootstrap({ru:false}).items[0].id,oldJob={id:randomUUID(),workspace,state:"running",stop:true,stopMode:"now",total:1,results:[],copies:1,body:{lines:[{text:"Retained synthetic fixture"}]},dest:"result"};
  const fileJob={id:randomUUID(),state:"running",ownerPid:process.pid,ownerToken:randomUUID()},draft={sourceId:randomUUID(),job:fileJob},lease=store.transaction(()=>{const r=owner.acquire(fileJob.id,{scope:"sep",fileOwnerToken:fileJob.ownerToken});store.config("toolDraft:separation",draft);return r;});
  store.saveJob(oldJob,true);assert.equal(other.status().scope,"sep");assert.equal(other.status().active,true);assert.throws(()=>other.acknowledge({id:lease.id,confirm:true}),{message:GENERATION_STOP_UNCONFIRMED});assert.throws(()=>owner.acquire(oldJob.id),{message:GENERATION_STOP_UNCONFIRMED});
  assert.equal(owner.noteLegacy(oldJob),false);assert.deepEqual(store.readGenerationRecovery(),lease);
  const uncertain=store.transaction(()=>owner.unconfirmed(lease));assert.equal(owner.noteLegacy(oldJob),false);assert.deepEqual(store.readGenerationRecovery(),uncertain);
  assert.throws(()=>owner.acknowledge({id:oldJob.id,confirm:true}),{message:GENERATION_STOP_UNCONFIRMED});
  assert.deepEqual(owner.acknowledge({id:lease.id,confirm:true}),{recovered:true});
  assert.equal(store.config("toolDraft:separation").sourceId,draft.sourceId);assert.equal(store.config("toolDraft:separation").job.state,"error");
  assert.deepEqual(store.readJob(oldJob.id),oldJob);
  const next=owner.status();assert.equal(next.jobId,oldJob.id);assert.notEqual(next.id,lease.id);assert.equal(next.scope,undefined);
  assert.deepEqual(owner.acknowledge({id:next.id,confirm:true}),{recovered:true});assert.equal(store.readJob(oldJob.id).state,"error");assert.equal(owner.status(),null);
});
