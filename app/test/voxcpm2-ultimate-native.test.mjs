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
const model=catalog.find(c=>c.id==="voxcpm2_q8_0");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_VOXCPM2:source,GUPPY_TEST_VOXCPM2_REF:reference}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
function audio(bytes){const wav=turnAudio(bytes);assert.equal(wav.rate,48000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>9600);assert.ok(wav.pcm.some(v=>v!==0));return wav;}
const text="Hello there. A small boat is on the quiet river today.";
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");

test("real VoxCPM2 Q8 CPU: ordinary/legacy parity, Ultimate Clone, style, preview, mixed dialogue and queue",{
  skip:process.platform!=="linux"||!engine||!source||!reference?"provide cached authentic VoxCPM2 Q8 GGUF, pinned engine and original speech WAV":false,timeout:600000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-voxcpm2-mode-")),data=path.join(root,"data"),log=path.join(root,"requests.log"),file=path.resolve(source);
  const fixture=await fs.readFile(reference),b64=fixture.toString("base64");assert.equal(path.basename(file),model.name);assert.equal((await fs.stat(file)).size,model.size);assert.equal(await shaFile(file),model.sha);
  database(data).config("model",{version:5,dir:path.join(root,"models"),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["voxcpm2"]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();const base="http://127.0.0.1:"+p;
  // Reuse the existing offline speech/load capture. This fixture sends the
  // same real API requests and blocks any non-loopback networking.
  const app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/qwen-mode-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_QWEN_LOG:log},stdio:["ignore","pipe","pipe"],
  });let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  async function req(endpoint,body) {const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(){let state;for(let i=0;i<2400;i++){state=await req("/api/status");if(state.phase==="ready"&&!state.changing)return state;if(state.phase==="error")throw Error(state.error+"\n"+logs.slice(-2000));await delay(100);}throw Error("Timed out waiting for model: "+JSON.stringify(state));}
  const speech=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse).filter(x=>x.route==="/v1/audio/speech").map(x=>x.body);}catch{return [];}};
  const options=mode=>({num_inference_steps:10,guidance_scale:2,ultimate_clone:mode});
  const assertRequest=(r,ultimate,hasReference=true)=>{
    assert.deepEqual(r.options,{num_inference_steps:10,guidance_scale:2,...(ultimate&&hasReference?{ultimate_clone:true}:{})});
    if(hasReference)assert.equal(typeof r.voice_ref,"string");else assert.ok(!Object.hasOwn(r,"voice_ref"));
    if(ultimate&&hasReference)assert.equal(r.reference_text,text);else assert.ok(!Object.hasOwn(r,"reference_text"));
    for(const key of ["ultimate_clone","x_vector_only_mode","reference_wav_only"])assert.ok(!Object.hasOwn(r,key));
  };
  async function render(lines,sampling,modelKey){const take=await req("/api/render",{lines,seed:431,sampling,modelKey});return {take,wav:audio(await req("/takes/"+take.id+".wav"))};}
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    await req("/api/model",{action:"use",path:file});const state=await ready(),modelKey=state.active;assert.equal(state.family,"voxcpm2");assert.equal(state.items.find(i=>i.id===modelKey).catalogId,model.id);
    // Ordinary WAV-only import is valid by default. Explicit Ultimate needs
    // exact words, and never silently falls back or overwrites saved text.
    const start=(await req("/api/data")).voices.length;
    await assert.rejects(req("/api/voice",{name:"Ultimate must fail",text:"",audio:b64,sampling:{ultimate_clone:true}}),/Проверьте/);
    await assert.rejects(req("/api/voice",{name:"Bad flag",text:"",audio:b64,sampling:{ultimate_clone:"true"}}),/Invalid clone mode/);
    assert.equal((await req("/api/data")).voices.length,start);
    const bare=await req("/api/voice",{name:"WAV only",text:"  \n",audio:b64});assert.equal(bare.text,"");
    const full=await req("/api/voice",{name:"Reference with transcript",text,audio:b64,sampling:{ultimate_clone:true}});assert.equal(full.text,text);
    await assert.rejects(req("/api/clone-preview",{modelKey,text:"",sample:"Hello there.",audio:b64,sampling:{ultimate_clone:true}}),/Проверьте/);assert.equal((await speech()).length,0);
    const preview=await req("/api/clone-preview",{modelKey,text,sample:"Hello there.",audio:b64,sampling:{ultimate_clone:true}});audio(preview);assertRequest((await speech()).at(-1),true);assert.equal((await req("/api/data")).voices.length,start+2);
    const ordinary=await render([{text:"Hello, my friend.",voice:full.id}],{},modelKey);assert.equal(ordinary.take.sampling.ultimate_clone,false);const currentRequest=(await speech()).at(-1);assertRequest(currentRequest,false);
    // Send the exact prior Guppy wire shape (same verified model, normalized
    // library WAV, options, text, seed) directly to the live pinned engine.
    // Old code sent reference_text but no ultimate flag; verify output parity.
    const prior=await fetch("http://127.0.0.1:"+backend+"/v1/audio/speech",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...currentRequest,reference_text:text})});
    if(!prior.ok)throw Error("Legacy native wire failed "+await prior.text());
    const legacy=audio(Buffer.from(await prior.arrayBuffer()));assert.equal(sha(legacy.pcm),sha(ordinary.wav.pcm),"Legacy output differs from ordinary reference-only for matched seed and WAV");
    const styled=await render([{text:"Hello, my friend.",voice:bare.id,instruct:"slightly faster, cheerful tone"}],options(false),modelKey);assertRequest((await speech()).at(-1),false);assert.equal((await speech()).at(-1).input,"(slightly faster, cheerful tone)Hello, my friend.");assert.notEqual(sha(styled.wav.pcm),sha(ordinary.wav.pcm));
    const count=(await speech()).length;
    await assert.rejects(render([{text:"Hello.",voice:bare.id}],options(true),modelKey),/расшифровку/);
    await assert.rejects(render([{text:"Hello.",voice:full.id},{text:"Hello.",voice:full.id,instruct:"Cheerful tone"}],options(true),modelKey),/Ultimate Clone: remove style/);
    await assert.rejects(req("/api/render",{modelKey,lines:[{text:"Hello.",voice:full.id}],description:"A warm voice",sampling:options(true)}),/Ultimate Clone: remove style/);
    assert.equal((await speech()).length,count,"Invalid mixed request reached native engine");
    // A take can mix an Ultimate reference with an ordinary auto/design line;
    // only the actual voice reference gets the native flag or transcript.
    const ultimate=await render([{text:"Hello, my friend.",voice:full.id},{text:"Hello.",voice:"",instruct:"Warm tone"}],options(true),modelKey);assert.equal(ultimate.take.sampling.ultimate_clone,true);assert.equal(ultimate.take.lines.length,2);
    const calls=(await speech()).slice(-2);assertRequest(calls[0],true);assertRequest(calls[1],true,false);assert.equal(calls[1].input,"(Warm tone)Hello.");
    assert.equal((await req("/api/data")).voices.find(v=>v.id===full.id).text,text);
    // Queue retry uses saved mode, not the current editor preference; the
    // final mixed audio remains a valid mono48k WAV. No unsafe fallback.
    const boot=await req("/api/bootstrap",{ru:false}),workspace=boot.items[0].id,id=randomUUID();
    await req("/api/enqueue",{id,workspace,body:{modelKey,lines:ultimate.take.lines,sampling:ultimate.take.sampling},copies:1,first:431,retry:ultimate.take.id,dest:"result"});
    const retried=await req("/api/job-take",{id,index:0,live:false});assert.equal(retried.sampling.ultimate_clone,true);audio(await req("/takes/"+retried.id+".wav"));const retryCalls=(await speech()).slice(-2);assertRequest(retryCalls[0],true);assertRequest(retryCalls[1],true,false);
    const before=(await speech()).length,bad=randomUUID();await req("/api/enqueue",{id:bad,workspace,body:{modelKey,lines:[{text:"Hello.",voice:bare.id}],sampling:options(true)},copies:1,first:431,dest:"result"});await assert.rejects(req("/api/job-take",{id:bad,index:0,live:false}),/расшифровку/);assert.equal((await speech()).length,before);
    t.diagnostic(`Exact VoxCPM2 Q8 real mono48k WAVs: Ultimate preview ${audio(preview).pcm.length/96000}s, ordinary ${ordinary.wav.pcm.length/96000}s and same-seed legacy PCM byte parity SHA ${sha(ordinary.wav.pcm)}, styled WAV-only ${styled.wav.pcm.length/96000}s, mixed Ultimate/reference+design dialogue ${ultimate.wav.pcm.length/96000}s. Exact request flag only on actual references, strict errors before engine, stored transcript unchanged, queue retry retains mode. BF16/original separate inference not tested.`);
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}throw e;}
});
