import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Readable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import {conversionStudio} from "../conversion.mjs";
import {conversionLineage} from "../conversion-lineage.mjs";
import {generationRecovery} from "../tts/generation-recovery.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "../tts/stop-generation.mjs";
import {recordingHash as sha} from "../asr-source.mjs";

const key="1234567890abcdef1234",rate=16000;
async function waitFor(fn){for(let i=0;i<800;i++){if(fn())return;await delay(8);}throw Error("Timed out waiting for long conversion fixture");}
function wav(seconds,rate=16000,channels=1,byte=1){return pcmWave(Buffer.alloc(seconds*rate*channels*2,byte),rate,channels);}
function responseBytes(out){const encoded=out.toString("base64");let offset=0;return new Response(new ReadableStream({pull(c){if(offset===0)c.enqueue(Buffer.from('{"audio":"'));if(offset<encoded.length){const end=Math.min(encoded.length,offset+65535);c.enqueue(Buffer.from(encoded.slice(offset,end)));offset=end;}else{c.enqueue(Buffer.from('","sample_rate":16000,"channels":1,"timing":{"wall_ms":2}}'));c.close();}}}));}
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-long-convert-")),store=database(root),lock={busy:false,queued:()=>false},recovery=generationRecovery(store);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));let pending=[];
  const models={active:()=>key,canConvertVoice:()=>true,engineId:()=>"meanvc2"};
  const studio=conversionStudio({root,store,models,base:"http://engine",lock,recovery,longFetchImpl:(base,body)=>new Promise(resolve=>pending.push({body,resolve}))});
  const upload=(slot,bytes)=>studio.uploadWav({slot,name:slot+".wav",draftToken:studio.status().draftToken},Readable.from((function*(){for(let i=0;i<bytes.length;i+=65536)yield bytes.subarray(i,i+65536)})()),{contentLength:bytes.length});
  const start=()=>{const {draft,draftToken}=studio.status();return studio.start({modelKey:key,sourceAId:draft.sourceAId,sourceBId:draft.sourceBId,seed:42,draftToken});};
  const get=async()=>{await waitFor(()=>pending.length===1);return pending.shift();};
  const resolve=async response=>{(await get()).resolve(response);await waitFor(()=>!lock.busy);return studio.status();};
  return {root,store,lock,recovery,studio,upload,start,get,resolve};
}
test("MeanVC2 >25MiB source and >30s target, actual private path bytes, streamed >3MiB output, backup, cancel and uncertain native ownership",async t=>{
  const f=fixture(t),A=wav(140,48000,2),B=wav(31,16000,1,2),OUT=wav(140,16000,1,3);
  assert.ok(A.length>25*1024*1024);assert.ok(OUT.length>3*1024*1024);
  await f.upload("a",A);const s=await f.upload("b",B);assert.equal(s.sourceA.duration,140);assert.equal(s.sourceB.duration,31);
  f.start();let p=await f.get(),req=p.body.request;assert.deepEqual(Object.keys(req).sort(),["audio","options","voice_ref"]);assert.equal(req.options.seed,42);
  assert.notEqual(req.audio,req.voice_ref);assert.equal(sha(fs.readFileSync(req.audio)),sha(A));assert.equal(sha(fs.readFileSync(req.voice_ref)),sha(B));assert.ok(req.audio.startsWith(f.root+path.sep+".audio-run-"));assert.ok(req.voice_ref.startsWith(f.root+path.sep+".audio-run-"));
  p.resolve(responseBytes(OUT));await waitFor(()=>!f.lock.busy);
  const done=f.studio.status(),result=done.result;assert.equal(done.draft.job.state,"ready");assert.equal(result.output.duration,140);assert.equal(result.output.sha,sha(OUT));assert.ok(conversionLineage(result.output,result,s.sourceA,s.sourceB));assert.equal(fs.existsSync(req.audio),false);assert.equal(fs.existsSync(req.voice_ref),false);assert.deepEqual(f.store.readConversionOutputReceipts(),[]);
  const o=await f.studio.outputFile(result.id);try{assert.equal(o.item.sha,sha(OUT));assert.equal(o.audio.duration,140);}finally{o.close();}
  const backup=await f.store.fullBackup();assert.ok(fs.existsSync(path.join(backup,"complete.txt")));assert.equal(sha(fs.readFileSync(path.join(backup,"tool-inputs",s.sourceA.id+".wav"))),sha(A));assert.equal(sha(fs.readFileSync(path.join(backup,"tool-inputs",s.sourceB.id+".wav"))),sha(B));assert.equal(sha(fs.readFileSync(path.join(backup,"tool-outputs",result.id+".wav"))),sha(OUT));
  f.start();const bad=await f.resolve(responseBytes(wav(1)));assert.equal(bad.draft.job.state,"error");assert.equal(bad.result.id,result.id);
  f.start();p=await f.get();let ctl;p.resolve(new Response(new ReadableStream({start(c){ctl=c;c.enqueue(Buffer.from('{"audio":"'));}})));f.studio.cancel({id:f.studio.status().draft.job.id,draftToken:f.studio.status().draftToken});assert.equal(f.lock.busy,true);ctl.enqueue(Buffer.from('discard"}'));ctl.close();await waitFor(()=>!f.lock.busy);assert.equal(f.studio.status().draft.job.state,"cancelled");assert.equal(f.studio.status().result.id,result.id);
  f.start();p=await f.get();req=p.body.request;p.resolve(new Response(new ReadableStream({start(c){c.error(Error("fixture interrupted native transport"));}})));await waitFor(()=>!f.lock.busy);assert.equal(f.studio.status().draft.job.error,GENERATION_STOP_UNCONFIRMED);assert.ok(f.recovery.blocked());assert.ok(fs.existsSync(req.audio));assert.ok(fs.existsSync(req.voice_ref));assert.throws(f.start,/unconfirmed|check server/i);await assert.rejects(f.store.fullBackup(),/pending|in progress/i);
  f.recovery.acknowledge({id:f.recovery.status().id,confirm:true});assert.equal(f.recovery.blocked(),false);assert.equal(fs.existsSync(req.audio),false);assert.equal(fs.existsSync(req.voice_ref),false);assert.equal(f.studio.status().result.id,result.id);
});
test("MeanVC2 15min source and >25MiB output processed as one staged owner, no artificial ten-minute legacy cap",async t=>{
  const f=fixture(t),A=wav(900,8000),B=wav(1,16000,1,2),OUT=wav(900,16000,1,3);
  const a=f.studio.upload({slot:"a",name:"900 seconds.wav",audio:A.toString("base64"),draftToken:f.studio.status().draftToken});assert.equal(a.sourceA.duration,900);await f.upload("b",B);
  f.start();const p=await f.get();assert.equal(sha(fs.readFileSync(p.body.request.audio)),sha(A));p.resolve(responseBytes(OUT));await waitFor(()=>!f.lock.busy);const s=f.studio.status();assert.equal(s.draft.job.state,"ready");assert.equal(s.result.output.duration,900);assert.ok(s.result.output.size>25*1024*1024);assert.equal(s.result.output.sha,sha(OUT));const o=await f.studio.outputFile(s.result.id);try{assert.equal(o.audio.duration,900);assert.equal(o.audio.size,OUT.length);}finally{o.close();}
});
