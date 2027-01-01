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
const model=catalog.find(c=>c.id==="cosyvoice3_q8_0");
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_COSYVOICE3:source,GUPPY_TEST_COSY_REF:reference}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
function audio(bytes){const wav=turnAudio(bytes);assert.equal(wav.rate,24000);assert.equal(wav.channels,1);assert.ok(wav.pcm.length>0&&wav.pcm.some(v=>v!==0));return wav;}
const text="Hello there. A small boat is on the quiet river today.";
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");

test("real CosyVoice3 Q8 CPU: explicit WAV-only cross-lingual vs legacy zero-shot, independent style, preview, mixed dialogue and queue",{
  skip:process.platform!=="linux"||!engine||!source||!reference?"provide cached authentic CosyVoice3 Q8 GGUF, pinned engine and original speech WAV":false,timeout:600000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-cosy-cross-")),data=path.join(root,"data"),log=path.join(root,"requests.log"),file=path.resolve(source);
  let app,logs="";t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  const b64=(await fs.readFile(reference)).toString("base64");assert.equal(path.basename(file),model.name);assert.equal((await fs.stat(file)).size,model.size);assert.equal(await shaFile(file),model.sha);assert.equal(await shaFile(path.resolve(engine)),"d225ef64bf6e7315a7c65aa843c8ab65f9fb3e306c5898d54fd4487dd6fd8266");
  database(data).config("model",{version:5,dir:path.join(root,"models"),items:[],auto:false,idle:0,backend:"cpu",knownFamilies:["cosyvoice3"]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();const base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/cosy-mode-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_COSY_LOG:log},stdio:["ignore","pipe","pipe"],
  });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  async function req(endpoint,body) {const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(){let state;for(let i=0;i<2400;i++){state=await req("/api/status");if(state.phase==="ready"&&!state.changing)return state;if(state.phase==="error")throw Error(state.error+"\n"+logs.slice(-2000));await delay(100);}throw Error("Timed out waiting for model: "+JSON.stringify(state));}
  const rows=async()=>{try{return (await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);}catch{return [];}};
  const speech=async()=> (await rows()).filter(x=>x.route==="/v1/audio/speech").map(x=>x.body);
  const options=mode=>({num_inference_steps:3,synthesisSpeed:1,top_k:25,...(mode===undefined?{}:{cross_lingual:mode})});
  const assertRequest=(r,template,words,instruct)=>{assert.equal(r.options.template_name,template);assert.equal(typeof r.voice_ref,"string");assert.equal(Object.hasOwn(r.options,"cross_lingual"),false);assert.equal(Object.hasOwn(r,"cross_lingual"),false);assert.equal(Object.hasOwn(r.options,"ultimate_clone"),false);assert.equal(Object.hasOwn(r.options,"x_vector_only_mode"),false);if(words!==undefined)assert.equal(r.reference_text,words);else assert.equal(Object.hasOwn(r,"reference_text"),false);if(instruct!==undefined)assert.equal(r.options.instruct,instruct);else assert.equal(Object.hasOwn(r.options,"instruct"),false);assert.equal(r.response_format,"wav");};
  async function render(lines,sampling,modelKey){const take=await req("/api/render",{lines,seed:431,sampling,modelKey});return {take,wav:audio(await req("/takes/"+take.id+".wav"))};}
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    await req("/api/model",{action:"use",path:file});const state=await ready(),modelKey=state.active;assert.equal(state.family,"cosyvoice3");assert.equal(state.items.find(i=>i.id===modelKey).catalogId,model.id);assert.equal(state.streamingAvailable,false);
    // Real import/default and explicit mode gate; text remains library data.
    const start=(await req("/api/data")).voices.length;
    await assert.rejects(req("/api/voice",{name:"Zero-shot requires text",text:"",audio:b64}),/Проверьте/);
    await assert.rejects(req("/api/voice",{name:"Bad flag",text:"",audio:b64,sampling:{cross_lingual:"true"}}),/Invalid clone mode/);
    const bare=await req("/api/voice",{name:"Speaker only",text:"  \n",audio:b64,sampling:{cross_lingual:true}});assert.equal(bare.text,"");
    const full=await req("/api/voice",{name:"Reference with transcript",text,audio:b64,sampling:{cross_lingual:true}});assert.equal(full.text,text);
    await assert.rejects(req("/api/clone-preview",{modelKey,text:"",sample:"Hello.",audio:b64}),/Проверьте/);assert.equal((await speech()).length,0);
    const preview=await req("/api/clone-preview",{modelKey,text:"",sample:"Hello.",audio:b64,sampling:{cross_lingual:true}});audio(preview);assertRequest((await speech()).at(-1),"cross_lingual");assert.equal((await req("/api/data")).voices.length,start+2);
    const zero=await render([{text:"Hello there.",voice:full.id}],options(undefined),modelKey);assert.equal(zero.take.sampling.cross_lingual,false);assertRequest((await speech()).at(-1),"zero_shot",text);
    const cross=await render([{text:"Hello there.",voice:full.id}],options(true),modelKey);assert.equal(cross.take.sampling.cross_lingual,true);assertRequest((await speech()).at(-1),"cross_lingual");
    console.log("ACTUAL_COSY_ZERO_CROSS_PREVIEW",JSON.stringify({previewSeconds:audio(preview).pcm.length/48000,zeroSeconds:zero.wav.pcm.length/48000,zeroPcmSha:sha(zero.wav.pcm),crossSeconds:cross.wav.pcm.length/48000,crossPcmSha:sha(cross.wav.pcm),rate:24000,channels:1,explicitNativeRequests:true}));
    const count=(await speech()).length;await assert.rejects(render([{text:"Hello.",voice:bare.id}],options(false),modelKey),/расшифровку/);await assert.rejects(render([{text:"Hello."}],options(true),modelKey),/requires a reference/);assert.equal((await speech()).length,count);
    // The historical style-only reference path is unchanged, even if an
    // existing audio-only voice is used with the default ordinary clone mode.
    const styled=await render([{text:"Hello.",voice:bare.id,instruct:" Speak warmly. "}],options(false),modelKey);assertRequest((await speech()).at(-1),"instruct",undefined,"Speak warmly.");assert.equal(styled.take.sampling.cross_lingual,false);
    const mixed=await render([{text:"Добрый день.",voice:bare.id},{text:"Hello.",voice:bare.id,instruct:"Speak softly."}],options(true),modelKey);const mixedRequests=(await speech()).slice(-2);assertRequest(mixedRequests[0],"cross_lingual");assertRequest(mixedRequests[1],"instruct",undefined,"Speak softly.");assert.equal(mixed.take.lines.length,2);assert.equal(mixed.take.sampling.cross_lingual,true);assert.equal((await req("/api/data")).voices.find(v=>v.id===full.id).text,text);
    console.log("ACTUAL_COSY_STYLE_MIXED",JSON.stringify({styleSeconds:styled.wav.pcm.length/48000,mixedSeconds:mixed.wav.pcm.length/48000,rate:24000,channels:1,independentInstruct:true,storedTranscriptRetained:true}));
    // Actual queue retry uses saved per-take mode rather than current settings.
    const workspace=(await req("/api/bootstrap",{ru:false})).items[0].id,id=randomUUID();await req("/api/enqueue",{id,workspace,body:{modelKey,lines:cross.take.lines,sampling:cross.take.sampling},copies:1,first:431,retry:cross.take.id,dest:"result"});const retry=await req("/api/job-take",{id,index:0,live:false});assert.equal(retry.sampling.cross_lingual,true);audio(await req("/takes/"+retry.id+".wav"));assertRequest((await speech()).at(-1),"cross_lingual");
    // Remaining native controls from interrupted standalone preflight. Native
    // may permit empty zero-shot text via its prompt boundary; Guppy does not
    // silently reinterpret that as cross-lingual. No outputs saved by probes.
    const loaded=(await rows()).findLast(x=>x.route==="/v1/models/load").body.id,ref=path.join(data,"voices",full.id+".wav"),baseNative={model:loaded,input:"Hello.",voice_ref:ref,seed:431,response_format:"wav",options:{num_inference_steps:3,speed:1,top_k:25,min_tokens:4,max_tokens:32}};
    const callNative=body=>fetch("http://127.0.0.1:"+backend+"/v1/audio/speech",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(240000)});
    const missing={...baseNative,options:{...baseNative.options,template_name:"cross_lingual"}};delete missing.voice_ref;const noRef=await callNative(missing);assert.equal(noRef.ok,false);assert.match(await noRef.text(),/reference/i);
    const wrong=await callNative({...baseNative,options:{...baseNative.options,template_name:"no_such_template"}});assert.equal(wrong.ok,false);assert.match(await wrong.text(),/template/i);
    const empty=await callNative({...baseNative,options:{...baseNative.options,template_name:"zero_shot"}});let emptyResult;if(empty.ok){const wav=audio(Buffer.from(await empty.arrayBuffer()));emptyResult=`native permissive 24k mono ${wav.pcm.length/48000}s`; }else emptyResult=`native rejects (${empty.status} ${(await empty.text()).slice(0,200)})`;
    console.log("ACTUAL_COSY_RETRY_NATIVE_CONTROLS",JSON.stringify({originalRetryMode:retry.sampling.cross_lingual,noReferenceStatus:noRef.status,unknownTemplateStatus:wrong.status,missingZeroShotTranscript:emptyResult}));
    t.diagnostic(`Exact CosyVoice3 Q8 real CPU: preview ${audio(preview).pcm.length/48000}s, legacy zero-shot ${zero.wav.pcm.length/48000}s, cross ${cross.wav.pcm.length/48000}s (different PCM ${sha(zero.wav.pcm)!==sha(cross.wav.pcm)}), style ${styled.wav.pcm.length/48000}s, mixed cross RU/instruct ${mixed.wav.pcm.length/48000}s; exact template/request flags, no silent fallback, stored transcript preserved, queue retry. Native missing reference and unknown template reject; missing zero-shot transcript observed: ${emptyResult}. Guppy remains strict. No actual F32 inference or voice-quality claim.`);
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-4000));}catch{}t.diagnostic(logs.slice(-3000));throw e;}
});
