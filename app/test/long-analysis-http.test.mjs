// Real Guppy HTTP/storage/FFmpeg and synthetic loopback native protocol.
// Technical PCM only, no user audio, no weights or real inference.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";
import {inspectWavDescriptor,hashDescriptor} from "../long-wav.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "../tts/stop-generation.mjs";
const project=fileURLToPath(new URL("../../",import.meta.url)),key="0123456789abcdef0fed";
function sparse(file,rate,channels,seconds){const frames=rate*seconds,size=frames*channels*2,h=Buffer.alloc(44);h.write("RIFF");h.writeUInt32LE(size+36,4);h.write("WAVEfmt ",8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(channels,22);h.writeUInt32LE(rate,24);h.writeUInt32LE(rate*channels*2,28);h.writeUInt16LE(channels*2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(size,40);const fd=fs.openSync(file,"wx+");try{fs.writeSync(fd,h);fs.writeSync(fd,Buffer.from([1,2]),0,2,44);fs.ftruncateSync(fd,44+size);fs.writeSync(fd,Buffer.from([2,1]),0,2,44+size-2);return {file,size:44+size,sha:hashDescriptor(fd,44+size),seconds,rate,channels};}finally{fs.closeSync(fd);}}
const shaFile=file=>{const fd=fs.openSync(file,"r");try{return hashDescriptor(fd,fs.fstatSync(fd).size);}finally{fs.closeSync(fd);}};
async function freePort(){const s=createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
import {multipart} from "./fixtures/long-multipart.mjs";
test("actual ASR >10min and >25MiB, VAD >10min, diar >2min, private FFmpeg analysis clock, exact metadata/EOF recovery/Subtitles/backup",{timeout:90000},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-long-analysis-")),data=path.join(temp,"state");fs.mkdirSync(data);
  const large=sparse(path.join(temp,"wide.wav"),192000,2,36),long=sparse(path.join(temp,"long.wav"),16000,1,601),medium=sparse(path.join(temp,"diar.wav"),24000,2,121);assert.ok(large.size>25*1024*1024);
  let mode="ready",task="asr",app,log="",db;const calls=[];
  const native=createServer(async(req,res)=>{try{
    let call;
    if(req.url==="/v1/audio/transcriptions/details"){assert.equal(task,"asr");call={...await multipart(req),task,mode,res};}
    else{assert.equal(req.url,"/v1/tasks/run");let text="";for await(const c of req)text+=c;const body=JSON.parse(text).request;assert.deepEqual(Object.keys(body).sort(),["audio","options"]);assert.deepEqual(body.options,{});assert.ok(path.relative(data,body.audio).startsWith(".audio-run-")&&path.basename(body.audio)==="analysis.wav");const fd=fs.openSync(body.audio,"r");try{const meta=inspectWavDescriptor(fd,fs.fstatSync(fd).size);assert.equal(meta.rate,16000);assert.equal(meta.channels,1);call={...meta,sha:hashDescriptor(fd,meta.size),file:body.audio,task,mode,res};}finally{fs.closeSync(fd);}}
    calls.push(call);call.closed=false;res.on("close",()=>call.closed=true);
    const end=call.frames,start=end-Math.min(call.rate,call.frames);
    const result=task==="asr"?{text:"Начало и конец.",language:"ru",sample_rate:call.rate,words:[{word:"конец",start_sample:start,end_sample:end}],segments:[{text:"Конец.",start_sample:start,end_sample:end}],timing:{wall_ms:2}}:task==="vad"?{segments:[{start_sample:start,end_sample:end}],timing:{wall_ms:2}}:{sample_rate:16000,speaker_turns:[{speaker_id:"speaker_1",start_sample:start,end_sample:end},{speaker_id:"speaker_0",start_sample:start+100,end_sample:end-100}],timing:{wall_ms:2}};
    call.result=result;
    if(mode==="held"){res.writeHead(200,{"Content-Type":"application/json"});res.write("{");await new Promise(r=>call.release=r);if(!res.destroyed)res.end(JSON.stringify(result).slice(1));return;}
    res.writeHead(200,{"Content-Type":"application/json"});res.end(JSON.stringify(result));
  }catch(e){if(!res.destroyed)res.destroy();log+=String(e);}});
  native.listen(0,"127.0.0.1");await once(native,"listening");const port=await freePort(),base="http://127.0.0.1:"+port;
  const stop=async(signal="SIGTERM")=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill(signal);await once(app,"exit");}};t.after(async()=>{for(const c of calls)c.release?.();db?.close();await stop();native.closeAllConnections();await new Promise(r=>native.close(r));fs.rmSync(temp,{recursive:true,force:true});});
  function launch(){app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/long-audio-managed-model.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{cwd:project,env:{...process.env,PORT:String(port),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:"fixture-no-weights",GUPPY_ENGINE_PORT:String(native.address().port)},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>log+=b);app.stderr.on("data",b=>log+=b);}
  async function wait(fn,label){for(let i=0;i<1000;i++){if(app.exitCode!==null)throw Error(log);const result=await fn();if(result)return result;await delay(15);}throw Error("Timed out "+label+" "+log.slice(-1500));}
  async function req(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {code:r.status,data:await r.json()};}
  async function ok(route,body){const r=await req(route,body);assert.equal(r.code,200,JSON.stringify(r));return r.data;}
  const endpoint=k=>k==="asr"?"/api/asr":k==="vad"?"/api/tools":"/api/tools/diarization",binary=k=>k==="vad"?"/api/tools/vad/upload-wav":endpoint(k)+"/upload-wav";
  const state=k=>ok(endpoint(k)),receipt=()=>JSON.parse(db.prepare("SELECT value FROM config WHERE key='generationStopRecovery'").get()?.value??"null");
  const act=async(k,action,body)=>req(endpoint(k)+"/"+action,{...body,...(k==="asr"?{}:{draftToken:(await state(k)).draftToken})});
  const start=(k,id)=>act(k,"start",{modelKey:key,sourceId:id,...(k==="asr"?{sourceKind:"asr-inputs",language:"ru"}:{})});
  const settle=k=>wait(async()=>{const s=await state(k);return ["ready","error","cancelled"].includes(s.draft.job?.state)?s:null;},"settled "+k);
  launch();await wait(()=>ok("/api/install").then(x=>x.ready,()=>false),"install");db=new DatabaseSync(path.join(data,"guppy.db"));
  const retained=[];
  async function upload(k,fixture){const curr=await state(k),token=k==="asr"?"selectionToken":"draftToken",r=await fetch(base+binary(k)+"?"+new URLSearchParams({name:path.basename(fixture.file),[token]:curr[token]}),{method:"POST",headers:{"Content-Type":"audio/wav"},body:await fs.openAsBlob(fixture.file)});const result=await r.json();assert.equal(r.status,200,JSON.stringify(result));assert.equal(result.source.size,fixture.size);assert.equal(result.source.sha,fixture.sha);assert.equal(result.source.duration,fixture.seconds);const kind=k==="asr"?"asr-inputs":"tool-inputs",file=path.join(data,kind,result.source.id+".wav");assert.equal(shaFile(file),fixture.sha);retained.push({file,fixture});const range=await fetch(base+"/"+kind+"/"+result.source.id+".wav",{headers:{Range:"bytes=-2"}});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),Buffer.from([2,1]));return result.source;}
  async function run(k,fixture){task=k;mode="ready";const n=calls.length,source=await upload(k,fixture);assert.equal(calls.length,n);const begun=await start(k,source.id);assert.equal(begun.code,200,JSON.stringify(begun));const s=await settle(k);assert.equal(s.draft.job.state,"ready",JSON.stringify(s));assert.equal(calls.length,n+1);assert.equal(receipt(),null);const c=calls.at(-1),result=s.result;
    if(k==="asr"){assert.equal(c.sha,fixture.sha);assert.equal(c.size,fixture.size);assert.equal(result.sample_rate,fixture.rate);assert.deepEqual(result.segments,c.result.segments);assert.deepEqual(result.words,c.result.words);assert.equal(result.subtitleSource.sha,fixture.sha);const sub=await fetch(base+"/api/asr/subtitles?"+new URLSearchParams({id:result.id,format:"srt"}));assert.equal(sub.status,200,await sub.clone().text());assert.match(await sub.text(),/Конец\./);}
    else{assert.equal(c.rate,16000);assert.equal(c.channels,1);assert.ok(Math.abs(c.frames-fixture.seconds*16000)<=2);assert.equal(result.analysisFrames,c.frames);assert.equal(result.analysis_sample_rate,16000);assert.deepEqual(k==="vad"?result.segments:result.speaker_turns,k==="vad"?c.result.segments:c.result.speaker_turns);}
    return {source,result};
  }
  await run("asr",large);const asr=await run("asr",long);assert.equal(asr.result.segments[0].end_sample,16000*601);
  await run("vad",large);const vad=await run("vad",long);assert.equal(vad.result.segments[0].end_sample,16000*601);
  const diar=await run("diar",medium);assert.equal(diar.result.speaker_turns[0].end_sample,16000*121);assert.ok(diar.result.speaker_turns[1].start_sample<diar.result.speaker_turns[0].end_sample);
  // A stale displayed token or ignored binary owner insert must preserve
  // the exact selected source/result and not leave an ordinary partial file.
  for(const k of ["asr","vad","diar"]){
    const token=k==="asr"?"selectionToken":"draftToken",kind=k==="asr"?"asr-inputs":"tool-inputs",names=()=>fs.readdirSync(path.join(data,kind)).sort(),before=names(),prev=await state(k);
    async function attempt(value){const r=await fetch(base+binary(k)+"?"+new URLSearchParams({name:"refused.wav",[token]:value}),{method:"POST",headers:{"Content-Type":"audio/wav"},body:await fs.openAsBlob(medium.file)});const result=await r.json();return {code:r.status,result};}
    assert.equal((await attempt("0".repeat(64))).code,409);assert.deepEqual(names(),before);assert.deepEqual(await state(k),prev);
    db.exec("CREATE TRIGGER long_analysis_refuse BEFORE INSERT ON media WHEN NEW.kind='"+kind+"' BEGIN SELECT RAISE(IGNORE); END");
    try{assert.notEqual((await attempt(prev[token])).code,200);assert.deepEqual(names(),before);assert.deepEqual(await state(k),prev);}finally{db.exec("DROP TRIGGER long_analysis_refuse");}
  }
  // Held response bodies exercise the new exact scoped file ownership
  // (prior #84 proof is separate). A second request is never dispatched.
  for(const [k,old] of [["asr",asr],["vad",vad],["diar",diar]]){
    task=k;mode="held";const n=calls.length,begun=await start(k,old.source.id);assert.equal(begun.code,200,JSON.stringify(begun));const c=await wait(()=>calls.length===n+1&&calls.at(-1).release?calls.at(-1):null,"held "+k),lease=receipt();assert.equal(lease.scope,k);
    assert.equal((await act(k,"cancel",{id:begun.data.draft.job.id})).data.draft.job.state,"cancelling");assert.equal((await act(k,"cancel",{id:begun.data.draft.job.id})).data.draft.job.state,"cancelling");c.res.write(" ");await delay(70);
    assert.equal((await state(k)).draft.job.state,"cancelling");assert.equal(c.closed,false);if(c.file)assert.ok(fs.existsSync(c.file));assert.equal((await start(k,old.source.id)).code,409);assert.equal(calls.length,n+1);
    c.release();const cancelled=await settle(k);assert.equal(cancelled.draft.job.state,"cancelled");assert.deepEqual(cancelled.result,old.result);assert.equal(receipt(),null);
    const n2=calls.length;assert.equal((await start(k,old.source.id)).code,200);const d=await wait(()=>calls.length===n2+1&&calls.at(-1).release?calls.at(-1):null,"lost "+k);const heldLease=receipt();d.res.destroy();const failed=await settle(k);assert.equal(failed.draft.job.state,"error");assert.equal(failed.draft.job.error,GENERATION_STOP_UNCONFIRMED);assert.deepEqual(failed.result,old.result);assert.equal((await ok("/api/status")).generationRecovery.id,heldLease.id);assert.equal(receipt().state,"unconfirmed");if(d.file)assert.ok(fs.existsSync(d.file));assert.equal((await start(k,old.source.id)).code,409);assert.notEqual((await req("/api/backup",{})).code,200);d.release();await delay(30);
    assert.deepEqual(await ok("/api/stop-recovery",{id:heldLease.id,confirm:true}),{recovered:true});assert.equal(receipt(),null);if(d.file)assert.equal(fs.existsSync(d.file),false);assert.deepEqual((await state(k)).result,old.result);
    // Actual ignored terminal draft writer restores old durable running
    // state, but status truthfully projects the scoped unconfirmed receipt.
    assert.equal((await start(k,old.source.id)).code,200);// request may not yet reach loopback
    const f=await wait(()=>calls.at(-1)?.mode==="held"&&calls.at(-1)!==d&&calls.at(-1).release?calls.at(-1):null,"terminal refusal "+k),oldLease=receipt(),cfg=k==="asr"?"asrDraft":k==="vad"?"toolDraft:vad":"toolDraft:diar";
    db.exec("CREATE TRIGGER long_result_refuse BEFORE INSERT ON config WHEN NEW.key='"+cfg+"' AND json_extract(NEW.value,'$.job.state')='error' BEGIN SELECT RAISE(IGNORE); END");
    try{f.res.destroy();const refused=await settle(k);assert.equal(refused.draft.job.error,GENERATION_STOP_UNCONFIRMED);assert.deepEqual(receipt(),oldLease);assert.equal(JSON.parse(db.prepare("SELECT value FROM config WHERE key=?").get(cfg).value).job.state,"running");const gate=(await ok("/api/status")).generationRecovery;assert.equal(gate.id,oldLease.id);
      f.release();await delay(30);assert.notEqual((await req("/api/stop-recovery",{id:oldLease.id,confirm:true})).code,200);assert.deepEqual(receipt(),oldLease);assert.equal((await start(k,old.source.id)).code,409);
    }finally{db.exec("DROP TRIGGER long_result_refuse");}
    assert.deepEqual(await ok("/api/stop-recovery",{id:oldLease.id,confirm:true}),{recovered:true});assert.equal(receipt(),null);assert.deepEqual((await state(k)).result,old.result);
  }
  // ASR previously lacked a live foreign owner check at startup. A new
  // actual process now must not overwrite an active long ASR draft/lease.
  task="asr";mode="held";const beforeCrash=calls.length;assert.equal((await start("asr",asr.source.id)).code,200);const crash=await wait(()=>calls.length===beforeCrash+1&&calls.at(-1).release?calls.at(-1):null,"ASR crash owner"),crashedLease=receipt(),privateInput=fs.readdirSync(data).filter(x=>x.startsWith(".audio-run-")).map(x=>path.join(data,x,"input.wav")).find(x=>fs.existsSync(x));assert.ok(privateInput);
  const otherPort=await freePort(),otherBase="http://127.0.0.1:"+otherPort,other=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/long-audio-managed-model.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{cwd:project,env:{...process.env,PORT:String(otherPort),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:"fixture-no-weights",GUPPY_ENGINE_PORT:String(native.address().port)},stdio:"ignore"});
  try{
    await wait(async()=>{try{return (await (await fetch(otherBase+"/api/install")).json()).ready;}catch{return false;}},"foreign attach");
    const observed=await (await fetch(otherBase+"/api/asr")).json();assert.equal(observed.draft.job.state,"running");assert.equal(observed.canCancel,false);assert.equal((await (await fetch(otherBase+"/api/status")).json()).generationRecovery.active,true);assert.equal(receipt().id,crashedLease.id);
    assert.equal((await fetch(otherBase+"/api/asr/start",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({modelKey:key,sourceId:asr.source.id,sourceKind:"asr-inputs",language:"ru"})})).status,409);
  }finally{if(other.exitCode===null){other.kill();await once(other,"exit");}}
  await stop("SIGKILL");assert.ok(fs.existsSync(privateInput));launch();await wait(()=>ok("/api/install").then(x=>x.ready,()=>false),"ASR restart");
  const recovered=await wait(async()=>{const v=(await ok("/api/status")).generationRecovery;return v?.id===crashedLease.id?v:null;},"ASR durable restart gate");
  assert.equal(recovered.scope,"asr");assert.equal(receipt().state,"unconfirmed");assert.equal((await state("asr")).draft.job.state,"error");assert.equal((await start("asr",asr.source.id)).code,409);assert.deepEqual((await state("asr")).result,asr.result);assert.equal(calls.length,beforeCrash+1);
  crash.release();await delay(30);assert.deepEqual(await ok("/api/stop-recovery",{id:recovered.id,confirm:true}),{recovered:true});assert.equal(receipt(),null);assert.ok(fs.existsSync(privateInput));
  for(const f of retained)assert.equal(shaFile(f.file),f.fixture.sha);
  const media=await ok("/api/media-library?limit=48");assert.ok(media.items.some(x=>x.id===vad.source.id&&x.state==="unchecked"));assert.ok(media.items.some(x=>x.id===asr.source.id&&x.state==="unchecked"));
  const backup=await ok("/api/backup",{});assert.ok(fs.existsSync(path.join(backup.path,"complete.txt")));for(const f of retained)assert.equal(shaFile(path.join(backup.path,path.relative(data,f.file))),f.fixture.sha);
  await stop();launch();await wait(()=>ok("/api/install").then(x=>x.ready,()=>false),"restart");for(const [k,old] of [["asr",asr],["vad",vad],["diar",diar]])assert.deepEqual((await state(k)).result,old.result);
});
