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
const model=catalog.find(c=>c.family==="qwen3_tts"&&c.variant==="0.6B-Base");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_QWEN_BASE:source,GUPPY_TEST_QWEN_REF:reference}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
function audio(bytes){const wav=turnAudio(bytes);assert.equal(wav.rate,24000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>8000);assert.ok(wav.pcm.some(v=>v!==0));return wav;}
const text="Hello there. A small boat is on the quiet river today.";
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");

test("real Qwen 0.6B Base CPU: explicit WAV-only speaker embedding vs exact transcript ICL, preview, dialogue and queue",{
  skip:process.platform!=="linux"||!engine||!source||!reference?"provide cached authentic Qwen 0.6B Base GGUF, pinned engine and original speech WAV":false,timeout:600000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-qwen-mode-")),data=path.join(root,"data"),log=path.join(root,"requests.log"),file=path.resolve(source);
  const fixture=await fs.readFile(reference),b64=fixture.toString("base64");assert.equal(path.basename(file),model.name);assert.equal((await fs.stat(file)).size,model.size);assert.equal(await shaFile(file),model.sha);
  database(data).config("model",{version:5,dir:path.join(root,"models"),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["qwen3_tts"]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();const base="http://127.0.0.1:"+p;
  const app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/qwen-mode-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_QWEN_LOG:log},stdio:["ignore","pipe","pipe"],
  });let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  async function req(endpoint,body) {const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(){let state;for(let i=0;i<2400;i++){state=await req("/api/status");if(state.phase==="ready"&&!state.changing)return state;if(state.phase==="error")throw Error(state.error+"\n"+logs.slice(-2000));await delay(100);}throw Error("Timed out waiting for model: "+JSON.stringify(state));}
  const speech=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse).filter(x=>x.route==="/v1/audio/speech").map(x=>x.body);}catch{return [];}};
  const options=mode=>({language:"en",max_tokens:96,x_vector_only_mode:mode});
  const assertRequest=(r,mode,expectedText)=>{assert.equal(r.options.x_vector_only_mode,mode);assert.equal(typeof r.voice_ref,"string");if(mode)assert.equal(Object.hasOwn(r,"reference_text"),false);else assert.equal(r.reference_text,expectedText);};
  async function render(lines,sampling,modelKey){const take=await req("/api/render",{lines,seed:431,sampling,modelKey});return {take,wav:audio(await req("/takes/"+take.id+".wav"))};}
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    await req("/api/model",{action:"use",path:file});const state=await ready(),modelKey=state.active;assert.equal(state.family,"qwen3_tts");assert.equal(state.items.find(i=>i.id===modelKey).variant,"0.6B-Base");assert.equal(state.items.find(i=>i.id===modelKey).catalogId,model.id);
    // Import with no explicit choice remains ICL and refuses missing words;
    // no voice or work item may appear. Explicit speaker mode accepts WAV.
    const start=(await req("/api/data")).voices.length;
    await assert.rejects(req("/api/voice",{name:"ICL must fail",text:"",audio:b64}),/Проверьте/);
    await assert.rejects(req("/api/voice",{name:"Bad flag",text:"",audio:b64,sampling:{x_vector_only_mode:"true"}}),/Invalid clone mode/);
    assert.equal((await req("/api/data")).voices.length,start);
    const bare=await req("/api/voice",{name:"Speaker only",text:"  \n",audio:b64,sampling:{x_vector_only_mode:true}});assert.equal(bare.text,"");
    const full=await req("/api/voice",{name:"Reference with transcript",text,audio:b64,sampling:{x_vector_only_mode:true}});assert.equal(full.text,text);
    // Preview uses its own explicit mode, not the editor's sampling; failure
    // does not synthesize or register a temporary voice in the library.
    await assert.rejects(req("/api/clone-preview",{modelKey,text:"",sample:"Hello there.",audio:b64}),/Проверьте/);assert.equal((await speech()).length,0);
    const preview=await req("/api/clone-preview",{modelKey,text:"",sample:"Hello there.",audio:b64,sampling:{x_vector_only_mode:true}});audio(preview);assertRequest((await speech()).at(-1),true);assert.equal((await req("/api/data")).voices.length,start+2);
    // Same stored audio and transcript used deliberately in both modes. Old
    // missing mode (not a false/true property) stays transcript ICL.
    const icl=await render([{text:"Hello, my friend.",voice:full.id}],{language:"en",max_tokens:96},modelKey);assert.equal(icl.take.sampling.x_vector_only_mode,false);assertRequest((await speech()).at(-1),false,text);
    const speaker=await render([{text:"Hello, my friend.",voice:full.id}],options(true),modelKey);assert.equal(speaker.take.sampling.x_vector_only_mode,true);assertRequest((await speech()).at(-1),true);assert.notEqual(sha(icl.wav.pcm),sha(speaker.wav.pcm));
    const count=(await speech()).length;await assert.rejects(render([{text:"Hello.",voice:bare.id}],options(false),modelKey),/расшифровку/);assert.equal((await speech()).length,count);
    // Dialogue uses one explicit mode for the whole take, including both a
    // transcribed and an audio-only reference. ICL still refuses the latter.
    const dialogue=await render([{text:"Hello there.",voice:bare.id},{text:"Good morning.",voice:full.id}],options(true),modelKey);assert.equal(dialogue.take.lines.length,2);for(const r of (await speech()).slice(-2))assertRequest(r,true);
    assert.equal((await req("/api/data")).voices.find(v=>v.id===full.id).text,text);
    // Actual queue retry accepts the saved per-take mode, not a mutable live
    // editor preference. Queue result remains a validated WAV and saved take.
    const boot=await req("/api/bootstrap",{ru:false}),workspace=boot.items[0].id,id=randomUUID();
    await req("/api/enqueue",{id,workspace,body:{modelKey,lines:speaker.take.lines,sampling:speaker.take.sampling},copies:1,first:431,retry:speaker.take.id,dest:"result"});
    const retried=await req("/api/job-take",{id,index:0,live:false});assert.equal(retried.sampling.x_vector_only_mode,true);audio(await req("/takes/"+retried.id+".wav"));assertRequest((await speech()).at(-1),true);
    // Failure is before the engine request for an invalid ICL queue item.
    const before=(await speech()).length,bad=randomUUID();await req("/api/enqueue",{id:bad,workspace,body:{modelKey,lines:[{text:"Hello.",voice:bare.id}],sampling:options(false)},copies:1,first:431,dest:"result"});await assert.rejects(req("/api/job-take",{id:bad,index:0,live:false}),/расшифровку/);assert.equal((await speech()).length,before);
    t.diagnostic(`Exact Qwen0.6B Base real mono24k WAVs: preview speaker ${audio(preview).pcm.length/48000}s, ICL ${icl.wav.pcm.length/48000}s, explicit speaker-only ${speaker.wav.pcm.length/48000}s, 2-line dialogue ${dialogue.wav.pcm.length/48000}s; distinct digest; strict missing transcript, exact request flags, saved mode/queue retry, temporary preview not registered. 1.7B shares proven unit contract only; no 1.7B inference claim.`);
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}throw e;}
});
