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
import {createHash,randomUUID} from "node:crypto";
import {database} from "../database.mjs";
import {turnAudio} from "../performance.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.id==="qwen3-tts-12hz-0.6b-base-q8_0");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_QWEN_BASE:source,GUPPY_TEST_QWEN_REF:reference}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
function audio(bytes){const wav=turnAudio(bytes);assert.equal(wav.rate,24000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(v=>v!==0));return wav;}
const text="Hello there. A small boat is on the quiet river today.";

test("real Qwen 0.6B Base Q8 CPU: explicit streaming, verified PCM and final WAV, stop-after-take, failure nonpublication",{
  skip:process.platform!=="linux"||!engine||!source||!reference?"provide cached authentic Qwen 0.6B Base GGUF, pinned engine and original speech WAV":false,timeout:600000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-qwen-stream-")),data=path.join(root,"data"),log=path.join(root,"requests.log"),marker=path.join(root,"fault"),file=path.resolve(source);
  const b64=(await fs.readFile(reference)).toString("base64");assert.equal(path.basename(file),model.name);assert.equal((await fs.stat(file)).size,model.size);assert.equal(await shaFile(file),model.sha);
  const db=database(data);db.config("model",{version:5,dir:path.join(root,"models"),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["qwen3_tts"]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();const base="http://127.0.0.1:"+p;
  const app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/qwen-task-stream-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_QWEN_LOG:log,GUPPY_TEST_QWEN_FAULT:marker},stdio:["ignore","pipe","pipe"],
  });let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  const post=body=>({method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  async function req(endpoint,body) {const r=await fetch(base+endpoint,body===undefined?{}:post(body));if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(){let state;for(let i=0;i<2400;i++){state=await req("/api/status");if(state.phase==="ready"&&!state.changing)return state;if(state.phase==="error")throw Error(state.error+"\n"+logs.slice(-2000));await delay(100);}throw Error("Timed out waiting for model: "+JSON.stringify(state));}
  const rows=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  const streamRows=async()=> (await rows()).filter(x=>x.route==="/v1/tasks/stream");
  const options=mode=>({language:"en",max_tokens:96,x_vector_only_mode:mode});
  const waveFor=async item=>audio(await req("/takes/"+item.id+".wav"));
  const live=async(id,index,onFirst)=>{
    const r=await fetch(base+"/api/job-take",post({id,index,live:true}));
    assert.match(r.headers.get("content-type"),/application\/x-ndjson/);assert.equal(r.status,200);
    const reader=r.body.getReader(),dec=new TextDecoder(),parts=[];let pending="",first;
    for(;;){const {value,done}=await reader.read();if(done)break;pending+=dec.decode(value,{stream:true});let pos;while((pos=pending.indexOf("\n"))>=0){const line=pending.slice(0,pos);pending=pending.slice(pos+1);if(!line)continue;const part=JSON.parse(line);parts.push(part);if(part.pcm&&!first){first=performance.now();await onFirst?.();}}}
    pending+=dec.decode();assert.equal(pending.trim(),"");return {parts,first,ended:performance.now()};
  };
  const verify=async result=>{assert.ok(result.first<result.ended);const take=result.parts.at(-1).take;assert.ok(take?.id);const parts=result.parts.slice(0,-1);assert.ok(parts.length>=2);for(const p of parts){assert.equal(p.rate,24000);assert.equal(p.channels,1);assert.ok(Buffer.from(p.pcm,"base64").length>0);}const output=await waveFor(take);assert.deepEqual(Buffer.concat(parts.map(p=>Buffer.from(p.pcm,"base64"))),output.pcm);return {take,duration:output.pcm.length/48000,parts:parts.length};};
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    await req("/api/model",{action:"use",path:file});let state=await ready(),modelKey=state.active;assert.equal(state.streamingAvailable,true);assert.equal(state.tuning.stream,false);assert.equal(state.items.find(i=>i.id===modelKey).catalogId,model.id);
    const full=await req("/api/voice",{name:"Reference",text,audio:b64}),bare=await req("/api/voice",{name:"WAV-only",text:"",audio:b64,sampling:options(true)});
    const body=(lines,mode)=>({lines,sampling:options(mode),modelKey,seed:431});
    const offline=await req("/api/render",body([{text:"Hello, my friend.",voice:full.id}],false));await waveFor(offline);assert.equal((await streamRows()).length,0);assert.equal((await rows()).findLast(x=>x.route==="/v1/audio/speech").body.response_format,"wav");
    await req("/api/model",{action:"tune",id:modelKey,tuning:{...state.tuning,stream:true}});state=await ready();assert.equal(state.tuning.stream,true);assert.equal((await rows()).findLast(x=>x.route==="/v1/models/load").body.mode,"streaming");
    const workspace=(await req("/api/bootstrap",{ru:false})).items[0].id;
    const enqueue=async(lines,mode,copies=1)=>{const id=randomUUID();await req("/api/enqueue",{id,workspace,body:body(lines,mode),copies,first:431,dest:"result"});return id;};
    const iclId=await enqueue([{text:"Hello, my friend.",voice:full.id},{text:"Good morning.",voice:full.id}],false);const icl=await verify(await live(iclId,0));assert.equal(icl.take.lines.length,2);assert.equal(icl.take.sampling.x_vector_only_mode,false);
    const reqs=await streamRows();assert.equal(reqs.length,2);for(const row of reqs){assert.equal(row.body.stream_format,"sse");assert.equal(row.body.request.options.x_vector_only_mode,false);assert.equal(row.body.request.reference_text,text);assert.equal(typeof row.body.request.voice_ref,"string");}
    // Stop permits the current valid take to finish, never interrupts or saves
    // a partial WAV and prevents subsequent copies. WAV only uses no transcript.
    const sid=await enqueue([{text:"Hello, my friend.",voice:bare.id}],true,2);const speaker=await verify(await live(sid,0,()=>req("/api/stop",{id:sid})));assert.equal(speaker.take.sampling.x_vector_only_mode,true);await assert.rejects(req("/api/job-take",{id:sid,index:1,live:false}),/Stopped/);
    const speakerRows=await streamRows();assert.equal(speakerRows.length,3);assert.equal(speakerRows.at(-1).body.request.options.x_vector_only_mode,true);assert.equal(Object.hasOwn(speakerRows.at(-1).body.request,"reference_text"),false);
    const savedCount=async()=> (await req("/api/data")).takes.length;
    const files=async()=> (await fs.readdir(path.join(data,"takes"))).sort();const initial=await savedCount(),initialFiles=await files();
    await assert.rejects(req("/api/render",body([{text:"Hello.",voice:bare.id}],false)),/расшифровку/);assert.equal((await streamRows()).length,3);
    // Controlled local response faults AFTER a valid PCM event must not save
    // a partial take or WAV through the shared render/queue path.
    for(const fault of ["error","eof","mismatch"]){await fs.writeFile(marker,fault);const id=await enqueue([{text:"Hello.",voice:full.id}],false);const result=await live(id,0);assert.ok(result.parts[0].pcm);assert.match(result.parts.at(-1).error,fault==="error"?/Controlled native failure/:fault==="eof"?/interrupted/:/differs/);assert.equal(result.parts.some(x=>x.take),false);assert.equal(await savedCount(),initial);assert.deepEqual(await files(),initialFiles);}
    await fs.writeFile(marker,"error");const lateId=await enqueue([{text:"Hello.",voice:full.id}],false);while(await fs.stat(marker).then(()=>true,()=>false))await delay(10);await delay(100);const late=await live(lateId,0);assert.equal(late.parts[0].pcm,Buffer.alloc(3840,7).toString("base64"));assert.match(late.parts.at(-1).error,/Controlled native failure/);assert.equal(await savedCount(),initial);assert.deepEqual(await files(),initialFiles);
    await req("/api/model",{action:"tune",id:modelKey,tuning:{...state.tuning,stream:false}});state=await ready();assert.equal(state.tuning.stream,false);assert.equal((await rows()).findLast(x=>x.route==="/v1/models/load").body.mode,"offline");
    t.diagnostic(`Pinned real Qwen0.6B Base Q8 CPU: offline default, ICL ${icl.parts} live PCM events/${icl.duration}s exact final WAV, WAV-only ${speaker.parts} events/${speaker.duration}s exact final WAV; stop-after-take retains one complete copy, strict ICL and exact requests, 4 controlled error/truncation/mismatch/late-replay failures saved no WAV/take; offline reload. No 1.7B or other streaming claim.`);
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}t.diagnostic(logs.slice(-3000));throw e;}
});
