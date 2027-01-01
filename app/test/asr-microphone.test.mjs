import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import vm from "node:vm";
import {database} from "../database.mjs";
import {asrStudio} from "../asr.mjs";
import {pcmWave} from "../performance.mjs";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
const worklet=fs.readFileSync(new URL("../../public/asr-mic-worklet.js",import.meta.url),"utf8");
function simulate(limit){
  const messages=[];let Processor;
  class Base{constructor(){this.port={postMessage:m=>messages.push(m)};}}
  const context={AudioWorkletProcessor:Base,registerProcessor:(name,p)=>{assert.equal(name,"guppy-mic-capture");Processor=p;},ArrayBuffer,DataView,Math,Number};
  vm.runInNewContext(worklet,context);return {p:new Processor({processorOptions:{maxFrames:limit}}),messages};
}
function pcm(messages){return Buffer.concat(messages.filter(m=>m.type==="pcm").map(m=>Buffer.from(m.data)));}
test("microphone worklet converts actual stereo to bounded mono PCM16 LE, flushes exactly on Stop/limit, emits no speaker audio",()=>{
  const {p,messages}=simulate(5),out=new Float32Array(4).fill(.8);
  assert.equal(p.process([[Float32Array.from([-1,.5,1,.25]),Float32Array.from([-1,-.5,1,.75])]],[[out]]),true);
  assert.deepEqual([...out],[0,0,0,0]);assert.equal(messages.length,0);
  assert.equal(p.process([[Float32Array.from([-.5,.8,.2])]],[[new Float32Array(3)]]),false);
  const actual=pcm(messages);assert.equal(actual.length,10);assert.deepEqual([0,2,4,6,8].map(i=>actual.readInt16LE(i)),[-32768,0,32767,16384,-16384]);assert.equal(messages.at(-1).type,"done");assert.equal(messages.at(-1).frames,5);assert.equal(messages.at(-1).reason,"limit");
  p.port.onmessage({data:"stop"});assert.equal(messages.filter(m=>m.type==="done").length,1);
  const s=simulate(20000),data=new Float32Array(4100).fill(.25);s.p.process([[data]],[[new Float32Array(4100)]]);assert.equal(s.messages[0].data.byteLength,8192);s.p.port.onmessage({data:"stop"});assert.equal(pcm(s.messages).length,8200);assert.equal(s.messages.at(-1).frames,4100);assert.equal(s.messages.at(-1).reason,"stop");
  const no=simulate(100);no.p.port.onmessage({data:"stop"});assert.equal(no.messages.at(-1).frames,0);assert.equal(pcm(no.messages).length,0);
  const bad=simulate(10);assert.equal(bad.p.process([[Float32Array.from([.4,NaN])]],[[new Float32Array(2)]]),false);assert.equal(bad.messages.at(-1).type,"error");bad.p.port.onmessage({data:"stop"});assert.equal(bad.messages.filter(x=>x.type==="done").length,0);
  assert.throws(()=>simulate((25*1024*1024-44)/2+1),/frame limit/);
});
test("explicit microphone WAV upload CAS: stale draft/second writer leaves no new file or row; exact token retains prior source",()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-mic-cas-"));try{
    const store=database(root),other=database(root),lock={busy:false,queued:()=>false};let native=0;
    const service=asrStudio({root,store,models:{},base:"",lock,fetchImpl:()=>{native++;throw Error("Unexpected inference");}}),audio=pcmWave(Buffer.alloc(96000),48000).toString("base64");
    const empty=service.status().selectionToken;assert.equal(empty,service.selection().token);
    const first=service.upload({name:"microphone first.wav",audio,selectionToken:empty});assert.equal(first.source.rate,48000);assert.equal(first.source.duration,1);assert.equal(first.selectionToken,service.selection().token);
    const original=service.sourceBytes(first.source.id),files=()=>fs.readdirSync(path.join(root,"asr-inputs")).sort();const before=files();
    other.config("asrDraft",{...first.draft,language:"en"});assert.equal(service.status().selectionToken,first.selectionToken);assert.notEqual(service.selection().token,first.selectionToken);
    assert.throws(()=>service.upload({name:"stale.wav",audio,selectionToken:first.selectionToken}),/draft changed/);assert.throws(()=>service.upload({name:"malformed token.wav",audio,selectionToken:"wrong"}),/draft changed/);assert.deepEqual(files(),before);assert.equal(store.list("asr-inputs").length,1);assert.equal(other.config("asrDraft").language,"en");
    other.config("asrDraft",{...first.draft,job:{state:"running"}});assert.throws(()=>service.upload({name:"busy.wav",audio,selectionToken:service.selection().token}),/in progress/);assert.deepEqual(files(),before);
    other.config("asrDraft",first.draft);const second=service.upload({name:"second.wav",audio,selectionToken:first.selectionToken});assert.notEqual(second.source.id,first.source.id);assert.equal(store.list("asr-inputs").length,2);assert.deepEqual(service.sourceBytes(first.source.id),original);assert.equal(native,0);
    const manual=service.upload({name:"manual WAV.wav",audio});assert.equal(manual.source.name,"manual WAV.wav");assert.equal(store.list("asr-inputs").length,3);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("actual Guppy HTTP microphone worklet asset and guarded upload, no inference or stale file publication",{timeout:30000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-mic-http-")),store=database(root),p=await port(),backend=await port(),base="http://127.0.0.1:"+p;
  const server=process.env.GUPPY_TEST_MIC_SERVER||fileURLToPath(new URL("../server.mjs",import.meta.url));let logs="";
  const app=spawn(process.execPath,[server],{env:{...process.env,PORT:String(p),STUDIO_DATA:root,GUPPY_ENGINE_PORT:String(backend),DRAMA_URL:"",DRAMA_BIN:path.join(root,"no-engine")},stdio:["ignore","pipe","pipe"]});
  app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}fs.rmSync(root,{recursive:true,force:true});});
  for(let i=0;i<200;i++){if(await fetch(base+"/api/install").then(r=>r.json()).then(r=>r.ready,()=>false))break;if(i===199)throw Error(logs);await delay(20);}
  const asset=await fetch(base+"/asr-mic-worklet.js");assert.equal(asset.status,200);assert.match(asset.headers.get("content-type"),/javascript/);assert.equal(await asset.text(),worklet);
  const get=()=>fetch(base+"/api/asr").then(r=>r.json()),post=(route,b)=>fetch(base+"/api/asr/"+route,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)}),token=(await get()).selectionToken,audio=pcmWave(Buffer.alloc(48000),24000).toString("base64");
  const first=await post("upload",{name:"microphone.wav",audio,selectionToken:token});assert.equal(first.status,200);const saved=await first.json();assert.equal(saved.source.rate,24000);assert.equal(saved.draft.job,null);assert.equal(store.list("asr-inputs").length,1);
  const stale=await post("upload",{name:"stale.wav",audio,selectionToken:token});assert.equal(stale.status,409);assert.match((await stale.json()).error,/draft changed/);assert.equal(store.list("asr-inputs").length,1);assert.deepEqual(fs.readdirSync(path.join(root,"asr-inputs")),[saved.source.id+".wav"]);assert.equal((await get()).source.id,saved.source.id);
});
