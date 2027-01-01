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
import {openAsBlob} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {inspectWavDescriptor,hashDescriptor} from "../long-wav.mjs";
import {separationLongOptions} from "../separation-audio.mjs";
import {multipart} from "./fixtures/long-multipart.mjs";
import {restorationOptions} from "../restoration-audio.mjs";

const project=fileURLToPath(new URL("../../",import.meta.url)),key="0123456789abcdef0fed";
const header=(rate,channels,frames)=>{const h=Buffer.alloc(44),size=frames*channels*2;h.write("RIFF");h.writeUInt32LE(size+36,4);h.write("WAVEfmt ",8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(channels,22);h.writeUInt32LE(rate,24);h.writeUInt32LE(rate*channels*2,28);h.writeUInt16LE(channels*2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(size,40);return h;};
function sparse(file,rate,channels,seconds){const frames=rate*seconds,h=header(rate,channels,frames),fd=fs.openSync(file,"wx+");try{fs.writeSync(fd,h);fs.writeSync(fd,Buffer.from([1,2]),0,2,44);fs.ftruncateSync(fd,44+frames*channels*2);fs.writeSync(fd,Buffer.from([2,1]),0,2,44+frames*channels*2-2);return {size:44+frames*channels*2,sha:hashDescriptor(fd,44+frames*channels*2)};}finally{fs.closeSync(fd);}}
const shaFile=file=>{const fd=fs.openSync(file,"r");try{return hashDescriptor(fd,fs.fstatSync(fd).size);}finally{fs.closeSync(fd);}};
async function freePort(){const s=createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function write(res,bytes){if(res.destroyed)throw Error("client closed");if(!res.write(bytes))await new Promise((resolve,reject)=>{const done=()=>{res.off("close",closed);resolve();},closed=()=>{res.off("drain",done);reject(Error("client closed"));};res.once("drain",done);res.once("close",closed);});}
async function wav64(res,rate,channels,frames,fill){const size=44+frames*channels*2,h=header(rate,channels,frames),hash=createHash("sha256");for(let off=0;off<size;){const n=Math.min(65535,size-off),buf=Buffer.alloc(n,fill);if(off===0)h.copy(buf);hash.update(buf);await write(res,buf.toString("base64"));off+=n;}return hash.digest("hex");}
test("actual Guppy HTTP binary upload >25 MiB, native one-request staged long WAVs, checked range/Library and portable restart; cancellation and malformed response preserve owners",{timeout:90000},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-long-http-")),data=path.join(temp,"state");fs.mkdirSync(data);const input=path.join(temp,"input.wav"),inputReceipt=sparse(input,192000,2,36);assert.ok(inputReceipt.size>25*1024*1024);
  const extended=path.join(temp,"low-rate.wav"),extendedReceipt=sparse(extended,8000,1,145);
  const seen=[];let mode="success",release,received=null;
  const native=createServer(async(req,res)=>{try{
    assert.equal(req.url,"/v1/tasks/run");let body="";for await(const chunk of req)body+=chunk;const request=JSON.parse(body).request;
    assert.deepEqual(Object.keys(request).sort(),["audio","options"]);assert.ok(path.relative(data,request.audio).startsWith(".audio-run-"));assert.equal(path.basename(request.audio),"input.wav");
    const fd=fs.openSync(request.audio,"r");let wav,digest;try{const size=fs.fstatSync(fd).size;wav=inspectWavDescriptor(fd,size);digest=hashDescriptor(fd,size);}finally{fs.closeSync(fd);}
    const sep=request.options.normalize_output===true;assert.deepEqual(request.options,sep?separationLongOptions:restorationOptions);
    const call={sep,digest,duration:wav.duration,path:request.audio,outputSHA:[]};seen.push(call);received=call;
    if(mode==="held")await new Promise(r=>release=r);
    if(mode==="invalid"){res.writeHead(200,{"Content-Type":"application/json"});res.end('{"audio":"!!!!!","sample_rate":48000,"channels":2}');return;}
    res.writeHead(200,{"Content-Type":"application/json"});
    if(sep){await write(res,'{"named_audio_outputs":[{"id":"speaker_2","sample_rate":16000,"channels":1,"audio":"');call.outputSHA.push(await wav64(res,16000,1,Math.round(wav.duration*16000),2));await write(res,'"},{"id":"speaker_1","audio":"');call.outputSHA.push(await wav64(res,16000,1,Math.round(wav.duration*16000),3));res.end('","sample_rate":16000,"channels":1}]}');}
    else{await write(res,'{"sample_rate":48000,"audio":"');call.outputSHA.push(await wav64(res,48000,2,Math.round(wav.duration*48000),4));res.end('","channels":2}');}
  }catch(e){if(!res.destroyed){res.destroy();if(mode!=="held")console.error(e);}}});
  native.listen(0,"127.0.0.1");await once(native,"listening");let app,logs="",port=await freePort(),base="http://127.0.0.1:"+port;
  const stop=async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}};
  t.after(async()=>{release?.();await stop();native.closeAllConnections();await new Promise(r=>native.close(r));fs.rmSync(temp,{recursive:true,force:true});});
  function launch(){app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/long-audio-managed-model.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{cwd:project,env:{...process.env,PORT:String(port),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:"fixture-no-weights",GUPPY_ENGINE_PORT:String(native.address().port)},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);}
  async function wait(fn){for(let i=0;i<1000;i++){if(app.exitCode!==null)throw Error(logs);const result=await fn();if(result)return result;await delay(15);}throw Error("timed out "+logs);}
  async function json(route,body){const res=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const result=await res.json();assert.equal(res.status,200,JSON.stringify(result));return result;}
  const state=task=>json("/api/tools/"+task);
  const act=async(task,action,body)=>json("/api/tools/"+task+"/"+action,{...body,draftToken:(await state(task)).draftToken});
  async function upload(task,file,receipt){const draftToken=(await state(task)).draftToken,blob=await openAsBlob(file),r=await fetch(base+"/api/tools/"+task+"/upload-wav?"+new URLSearchParams({name:path.basename(file),draftToken}),{method:"POST",headers:{"Content-Type":"audio/wav"},body:blob});const st=await r.json();assert.equal(r.status,200,JSON.stringify(st));assert.equal(st.source.sha,receipt.sha);assert.equal(st.source.size,receipt.size);assert.equal(shaFile(path.join(data,"tool-inputs",st.source.id+".wav")),receipt.sha);return st;}
  const outputs=()=>fs.readdirSync(path.join(data,"tool-outputs")).sort(),stages=()=>fs.readdirSync(data).filter(x=>x.startsWith(".audio-run-"));
  const start=async task=>act(task,"start",{modelKey:key,sourceId:(await state(task)).source.id});
  const settle=async task=>wait(async()=>{const st=await state(task);return ["ready","error","cancelled"].includes(st.draft.job?.state)&&stages().length===0?st:null;});
  launch();await wait(()=>json("/api/install").then(x=>x.ready,()=>false));
  const sep=await upload("separation",input,inputReceipt);assert.equal(sep.source.duration,36);assert.equal(seen.length,0);await start("separation");const separated=await settle("separation");assert.equal(separated.draft.job.state,"ready",JSON.stringify(separated));assert.equal(seen.length,1);assert.equal(seen[0].digest,inputReceipt.sha);assert.equal(seen[0].duration,36);assert.deepEqual(separated.result.options,separationLongOptions);
  assert.deepEqual(separated.result.outputs.map(x=>x.sha),seen[0].outputSHA.slice().reverse());assert.ok(separated.result.outputs.every(x=>x.duration===36&&x.rate===16000&&x.channels===1));
  assert.equal(shaFile(input),inputReceipt.sha);assert.equal(shaFile(path.join(data,"tool-inputs",sep.source.id+".wav")),inputReceipt.sha);
  // Long source exact range and output complete read streamed on actual HTTP.
  const sourceRange=await fetch(base+"/tool-inputs/"+sep.source.id+".wav",{headers:{Range:"bytes=-2"}});assert.equal(sourceRange.status,206);assert.deepEqual(Buffer.from(await sourceRange.arrayBuffer()),Buffer.from([2,1]));
  const restore=await upload("restoration",extended,extendedReceipt);assert.equal(seen.length,1);await start("restoration");const restored=await settle("restoration");assert.equal(restored.draft.job.state,"ready",JSON.stringify(restored));assert.equal(seen.length,2);assert.equal(restored.result.output.sha,seen[1].outputSHA[0]);assert.equal(restored.result.output.duration,145);assert.ok(restored.result.output.size>25*1024*1024);
  const media=restored.result.output,outPath=path.join(data,"tool-outputs",media.id+".wav");assert.equal(shaFile(outPath),media.sha);const full=await fetch(base+"/tool-outputs/"+media.id+".wav"),hash=createHash("sha256");assert.equal(Number(full.headers.get("content-length")),media.size);for await(const c of full.body)hash.update(c);assert.equal(hash.digest("hex"),media.sha);
  // Actual SQLite refusal during the registered-row writer cannot save or
  // leak an initially unregistered binary upload or change the prior draft.
  const inputNames=()=>fs.readdirSync(path.join(data,"tool-inputs")).sort(),priorInputs=inputNames(),db=new DatabaseSync(path.join(data,"guppy.db"));
  try{
    db.exec("CREATE TRIGGER long_upload_refuse BEFORE INSERT ON media WHEN NEW.kind='tool-inputs' BEGIN SELECT RAISE(IGNORE); END");
    const refusal=await fetch(base+"/api/tools/restoration/upload-wav?"+new URLSearchParams({name:"refused.wav",draftToken:restored.draftToken}),{method:"POST",headers:{"Content-Type":"audio/wav"},body:await openAsBlob(input)});
    assert.notEqual(refusal.status,200);await refusal.text();assert.deepEqual(inputNames(),priorInputs);assert.deepEqual(await state("restoration"),restored);
  }finally{db.exec("DROP TRIGGER long_upload_refuse");db.close();}
  const before=outputs();mode="held";received=null;await start("restoration");await wait(()=>received&&release);await act("restoration","cancel",{id:(await state("restoration")).draft.job.id});assert.equal((await state("restoration")).draft.job.state,"cancelling");assert.deepEqual(outputs(),before);release();const cancelled=await settle("restoration");assert.equal(cancelled.draft.job.state,"cancelled");assert.deepEqual(cancelled.result,restored.result);assert.deepEqual(outputs(),before);
  mode="invalid";await start("restoration");const failed=await settle("restoration");assert.equal(failed.draft.job.state,"error");assert.deepEqual(failed.result,restored.result);assert.deepEqual(outputs(),before);assert.deepEqual(stages(),[]);
  const backup=await json("/api/backup",{});assert.equal(shaFile(path.join(backup.path,"tool-outputs",media.id+".wav")),media.sha);assert.equal(shaFile(path.join(backup.path,"tool-inputs",sep.source.id+".wav")),inputReceipt.sha);assert.ok(fs.existsSync(path.join(backup.path,"complete.txt")));
  await stop();launch();await wait(()=>json("/api/install").then(x=>x.ready,()=>false));assert.deepEqual((await state("restoration")).result,restored.result);assert.deepEqual((await state("separation")).result,separated.result);const range=await fetch(base+"/tool-outputs/"+media.id+".wav",{headers:{Range:"bytes=0-43"}});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),header(48000,2,145*48000));assert.equal(seen.length,4);assert.equal(shaFile(extended),extendedReceipt.sha);
});
test("actual Isolation 301 seconds >25 MiB both owners: exact EOF, untouched original, 48k mono tail, ASR handoff/clock, Library and restored backup",{timeout:90000},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-long-isolation-")),data=path.join(temp,"state");fs.mkdirSync(data);
  const input=path.join(temp,"original.wav"),orig=sparse(input,24000,2,301);assert.ok(orig.size>25*1024*1024);
  let calls=0,asrCalls=0,nativeSHA,asrReceipt,mode="valid",app,log="",db;
  const native=createServer(async(req,res)=>{try{
    if(req.url==="/v1/audio/transcriptions/details"){
      asrCalls++;asrReceipt=await multipart(req);const n=301*48000;
      res.setHeader("Content-Type","application/json");res.end(JSON.stringify({text:"Конец.",language:"ru",sample_rate:48000,words:[{word:"Конец.",start_sample:n-48000,end_sample:n}],segments:[{text:"Конец.",start_sample:n-48000,end_sample:n}]}));return;
    }
    assert.equal(req.url,"/v1/tasks/run");calls++;let text="";for await(const c of req)text+=c;
    const payload=JSON.parse(text);assert.equal(payload.model,"synthetic-local");assert.deepEqual(Object.keys(payload.request).sort(),["audio","options"]);assert.deepEqual(payload.request.options,{});assert.equal(path.basename(payload.request.audio),"input.wav");
    assert.ok(path.relative(data,payload.request.audio).startsWith(".audio-run-"));assert.equal(shaFile(payload.request.audio),orig.sha);
    res.writeHead(200,{"Content-Type":"application/json"});await write(res,'{"sample_rate":48000,"channels":1,"audio":"');
    nativeSHA=await wav64(res,48000,1,301*48000+(mode==="extra"?1:mode==="short"?-1:0),4);res.end('","timing":{"wall_ms":2}}');
  }catch(e){log+=String(e);res.destroy();}});
  native.listen(0,"127.0.0.1");await once(native,"listening");
  const port=await freePort(),base="http://127.0.0.1:"+port;function launch(){app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/long-audio-managed-model.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{cwd:project,env:{...process.env,PORT:String(port),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:"fixture-no-weights",GUPPY_ENGINE_PORT:String(native.address().port)},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>log+=b);app.stderr.on("data",b=>log+=b);}
  async function stop(){if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}}t.after(async()=>{await stop();db?.close();native.closeAllConnections();await new Promise(r=>native.close(r));fs.rmSync(temp,{recursive:true,force:true});});
  async function json(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});const out=await r.json();assert.equal(r.status,200,JSON.stringify(out));return out;}
  async function wait(fn){for(let i=0;i<800;i++){if(app.exitCode!==null)throw Error(log);const out=await fn();if(out)return out;await delay(15);}throw Error("isolation timeout "+log);}
  const install=()=>wait(()=>json("/api/install").then(x=>x.ready,()=>false)),route="/api/tools/isolation",state=()=>json(route),settle=(r=route)=>wait(async()=>{const s=await json(r);return ["ready","error","cancelled"].includes(s.draft.job?.state)?s:null;});
  launch();await install();db=new DatabaseSync(path.join(data,"guppy.db"));
  const upload=await fetch(base+route+"/upload-wav?"+new URLSearchParams({name:"original.wav",draftToken:(await state()).draftToken}),{method:"POST",headers:{"Content-Type":"audio/wav"},body:await openAsBlob(input)});assert.equal(upload.status,200,await upload.clone().text());
  const original=(await upload.json()).source,sourceFile=path.join(data,"tool-inputs",original.id+".wav");assert.deepEqual([original.size,original.sha,original.duration,shaFile(sourceFile),calls],[orig.size,orig.sha,301,orig.sha,0]);
  const start=async()=>json(route+"/start",{modelKey:key,sourceId:original.id,draftToken:(await state()).draftToken});await start();const done=await settle();assert.equal(done.draft.job.state,"ready",JSON.stringify(done));const r=done.result,o=r.output,initialSHA=nativeSHA;
  assert.equal(calls,1);assert.deepEqual([r.sourceId,r.sourceReceipt.sha,o.size,o.sha,o.rate,o.channels,o.duration],[original.id,orig.sha,44+48000*301*2,initialSHA,48000,1,301]);assert.ok(o.size>25*1024*1024);
  const bound="/tool-outputs/"+o.id+".wav?"+new URLSearchParams({expected_sha:o.sha,expected_original:original.id});const rEnd=await fetch(base+bound,{headers:{Range:"bytes=-2"}});assert.equal(rEnd.status,206);assert.deepEqual(Buffer.from(await rEnd.arrayBuffer()),Buffer.from([4,4]));
  assert.equal((await fetch(base+bound.replace(o.sha,"0".repeat(64)))).status,404);
  const pathOut=path.join(data,"tool-outputs",o.id+".wav");assert.equal(shaFile(pathOut),o.sha);const full=await fetch(base+bound);const hash=createHash("sha256");for await(const part of full.body)hash.update(part);assert.equal(hash.digest("hex"),o.sha);
  const sel=await json("/api/asr/selection"),asr=await json("/api/asr/use-isolated",{selectionToken:sel.token,outputId:o.id,size:o.size,sha:o.sha});assert.equal(asrCalls,0);assert.equal(asr.draft.sourceKind,"tool-outputs");assert.equal(asr.draft.sourceReceipt.originalId,original.id);assert.equal(asr.source.sha,initialSHA);
  await json("/api/asr/start",{modelKey:key,sourceId:o.id,sourceKind:"tool-outputs",language:"ru"});const trans=await settle("/api/asr");assert.equal(trans.draft.job.state,"ready",JSON.stringify(trans));assert.equal(asrCalls,1);assert.deepEqual(asrReceipt,{sha:o.sha,size:o.size,rate:48000,channels:1,frames:301*48000});assert.equal(trans.result.sourceReceipt.sha,o.sha);assert.equal(trans.result.words.at(-1).end_sample,301*48000);
  const library=await json("/api/media-library?limit=48"),row=library.items.find(x=>x.id===o.id);assert.deepEqual(row.linkedResult,{task:"s2s",id:o.id});assert.deepEqual(row.linkedTranscription,{task:"asr",id:trans.result.id});
  for(mode of ["short","extra","refusal"]){
    if(mode==="refusal")db.exec("CREATE TRIGGER refusal BEFORE INSERT ON media WHEN new.kind='tool-results' BEGIN SELECT RAISE(IGNORE); END");
    await start();const bad=await settle();assert.equal(bad.draft.job.state,"error");assert.deepEqual(bad.result,r);assert.deepEqual(fs.readdirSync(path.join(data,"tool-outputs")),[o.id+".wav"]);assert.equal(shaFile(pathOut),initialSHA);
    if(mode==="refusal")db.exec("DROP TRIGGER refusal");
  }
  // Replacing registered input metadata cannot rebind the long result, even if its own WAV is unmodified.
  const sourceJSON=db.prepare("SELECT value FROM media WHERE kind='tool-inputs' AND id=?").get(original.id).value,replace=db.prepare("UPDATE media SET value=? WHERE kind='tool-inputs' AND id=?");
  replace.run(JSON.stringify({...JSON.parse(sourceJSON),sha:"0".repeat(64)}),original.id);assert.equal((await fetch(base+bound)).status,404);
  const unavailable=await state();assert.equal(unavailable.result,null);assert.equal(unavailable.resultUnavailable,true);assert.equal(unavailable.recent.length,0);
  const wrong=(await json("/api/media-library?limit=48")).items.find(x=>x.id===o.id);assert.equal(wrong.linkedResult,undefined);assert.equal(wrong.linkedTranscription,undefined);assert.equal((await json("/api/asr")).sourceUnavailable,true);replace.run(sourceJSON,original.id);
  const backup=await json("/api/backup",{});assert.ok(fs.existsSync(path.join(backup.path,"complete.txt")));assert.equal(shaFile(path.join(backup.path,"tool-inputs",original.id+".wav")),orig.sha);assert.equal(shaFile(path.join(backup.path,"tool-outputs",o.id+".wav")),initialSHA);
  await stop();launch();await install();assert.deepEqual((await state()).result,r);assert.deepEqual((await json("/api/asr")).result,trans.result);assert.equal(calls,4);assert.equal(asrCalls,1);assert.equal(shaFile(input),orig.sha);
});
