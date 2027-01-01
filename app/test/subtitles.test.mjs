import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {rawSubtitleFile} from "../subtitles.mjs";
import {recordingHash as sha} from "../asr-source.mjs";
import {subtitleFixture,native,srtExpected,vttExpected} from "./fixtures/subtitles-state.mjs";
const text=(r,rate,frames,format="srt")=>rawSubtitleFile(r,{rate,frames},format).toString("utf8");
test("raw native source-clock segment export exact Unicode SRT/VTT and no edited/word timing",()=>{
  for(const rate of [16000,24000,48000]){
    const record={...native(rate),editedText:"Completely different edit",text:"Do not use the aggregate",words:[{word:"Do not use words",start_sample:0,end_sample:rate*3}]};
    assert.equal(text(record,rate,3*rate),srtExpected);assert.equal(text(record,rate,3*rate,"vtt"),vttExpected);
  }
  const r={sample_rate:8000,segments:[{text:"  A\r\n\r\n B  ",start_sample:479996,end_sample:480000},{text:"C",start_sample:480000,end_sample:480008}]};
  assert.throws(()=>text(r,8000,480008),/usable/); // first positive frame span rounds to zero duration
  r.segments[0].start_sample=479988;
  assert.equal(text(r,8000,480008),"1\n00:00:59,999 --> 00:01:00,000\nA\n B\n\n2\n00:01:00,000 --> 00:01:00,001\nC\n\n");
  for(const bad of [null,[],[{text:"x",start_sample:-1,end_sample:6}], [{text:"x",start_sample:1,end_sample:1}], [{text:"x",start_sample:1,end_sample:16001}], [{text:"x",start_sample:1.5,end_sample:200}], [{text:"x",start_sample:20,end_sample:200},{text:"y",start_sample:199,end_sample:400}], [{text:"x",start_sample:400,end_sample:500},{text:"y",start_sample:0,end_sample:200}], [{start_sample:0,end_sample:200}], [{text:"   ",start_sample:0,end_sample:200}], [{text:"x\u0000y",start_sample:0,end_sample:200}], [{text:"\ud800",start_sample:0,end_sample:200}], [{text:"x",start_sample:0,end_sample:1}]])assert.throws(()=>text({sample_rate:16000,segments:bad},16000,16000),/usable/);
  assert.throws(()=>text(native(16000),24000,72000),/match/);
  assert.throws(()=>text(native(16000),16000,0),/match/);
  assert.equal(text(native(16000),16000,16000*601),text(native(16000),16000,16000*3));
  assert.throws(()=>text({sample_rate:16000,words:native(16000).words,text:"words only"},16000,48000),/usable/);
  assert.throws(()=>text({sample_rate:16000,segments:Array.from({length:20},(_,i)=>({text:"а".repeat(200000),start_sample:i*100,end_sample:(i+1)*100}))},16000,48000),/too large/);
  const large=text({longRecording:true,sample_rate:16000,segments:Array.from({length:20},(_,i)=>({text:"а".repeat(60000),start_sample:i*100,end_sample:(i+1)*100}))},16000,16000*601);
  assert.ok(Buffer.byteLength(large)>2*1024*1024);assert.ok(large.includes("а".repeat(60000)));
  assert.throws(()=>text(native(16000),16000,48000,"txt"),/Invalid subtitle format/);
});
test("real local ASR studio: exact source receipt, legacy owner, cleaned clock, immutable edits and malformed failure",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-subtitles-state-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const f=await subtitleFixture(root),{store,asr,ordinary,result,legacy,silent,malformed,cleaned,iso,inputBytes,cleanedBytes}=f;
  const draft=store.config("asrDraft"),all=store.list("transcripts"),before=f.calls();
  assert.equal(before,3);assert.equal(asr.subtitles(result.id,"srt").toString(),srtExpected);assert.equal(asr.subtitles(legacy.id,"vtt").toString(),vttExpected);assert.equal(asr.subtitles(cleaned.id,"srt").toString(),srtExpected);
  assert.equal(result.sample_rate,24000);assert.equal(cleaned.sample_rate,48000);assert.equal(result.subtitleSource.sha,ordinary.sha);assert.equal(result.subtitleSource.id,ordinary.id);assert.equal(cleaned.sourceReceipt.sha,iso.output.sha);assert.equal(f.calls(),before);assert.deepEqual(store.config("asrDraft"),draft);assert.deepEqual(store.list("transcripts"),all);
  assert.throws(()=>asr.subtitles(silent.id,"vtt"),/usable/);assert.throws(()=>asr.subtitles(malformed.id,"srt"),/usable/);assert.throws(()=>asr.subtitles(ordinary.id,"srt"),/Unknown/);assert.throws(()=>asr.subtitles("../not-a-recording","srt"),/Unknown/);
  const file=path.join(root,"asr-inputs",ordinary.id+".wav"),other=path.join(root,"tool-outputs",iso.id+".wav"),damaged=Buffer.from(inputBytes);damaged[damaged.length-1]^=1;
  fs.writeFileSync(file,damaged);assert.throws(()=>asr.subtitles(result.id,"srt"),/Recording changed/);assert.throws(()=>asr.subtitles(legacy.id,"srt"),/Recording changed/);
  // Even a well-formed replacement metadata row with matching new bytes
  // no longer matches an explicitly bound newly recognized source.
  store.save("asr-inputs",{...ordinary,sha:sha(damaged)});assert.throws(()=>asr.subtitles(result.id,"srt"),/Recording changed/);store.save("asr-inputs",ordinary);fs.writeFileSync(file,inputBytes);
  const sameBytesOwner={...ordinary,id:randomUUID()};store.save("asr-inputs",sameBytesOwner);fs.writeFileSync(path.join(root,"asr-inputs",sameBytesOwner.id+".wav"),inputBytes);
  const swapped={...result,id:randomUUID(),sourceId:sameBytesOwner.id};store.save("transcripts",swapped);assert.throws(()=>asr.subtitles(swapped.id,"srt"),/Recording changed/);
  fs.renameSync(file,file+".kept");assert.throws(()=>asr.subtitles(result.id,"srt"),/Recording changed/);fs.renameSync(file+".kept",file);
  store.save("asr-inputs",{...ordinary,rate:16000});assert.throws(()=>asr.subtitles(result.id,"srt"),/Recording changed/);assert.throws(()=>asr.subtitles(legacy.id,"srt"),/Recording changed/);store.save("asr-inputs",ordinary);
  fs.writeFileSync(other,Buffer.concat([cleanedBytes.subarray(0,-1),Buffer.from([1])]));assert.throws(()=>asr.subtitles(cleaned.id,"vtt"),/Recording changed/);fs.writeFileSync(other,cleanedBytes);
  const wrongKind={...result,id:randomUUID(),sourceKind:"tool-outputs",sourceId:iso.id,sourceReceipt:{...cleaned.sourceReceipt,sha:"a".repeat(64)}};store.save("transcripts",wrongKind);assert.throws(()=>asr.subtitles(wrongKind.id,"vtt"),/Recording changed/);
  const wrongModel={...result,id:randomUUID(),variant:"unsupported"};store.save("transcripts",wrongModel);assert.throws(()=>asr.subtitles(wrongModel.id,"vtt"),/Unknown/);
  const wrongClock={...cleaned,id:randomUUID(),sample_rate:16000};store.save("transcripts",wrongClock);assert.throws(()=>asr.subtitles(wrongClock.id,"vtt"),/match/);
  assert.equal(asr.subtitles(result.id,"srt").toString(),srtExpected);assert.deepEqual(store.config("asrDraft"),draft);assert.equal(f.calls(),before);
});
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("real Guppy HTTP original recognition subtitle export: strict request, no draft/media writes, independent result IDs",{timeout:30000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-subtitles-http-")),f=await subtitleFixture(root),{store,result,cleaned,ordinary,silent,malformed,inputBytes}=f;
  const p=await port(),backend=await port(),base="http://127.0.0.1:"+p,server=process.env.GUPPY_TEST_SUBTITLE_SERVER||fileURLToPath(new URL("../server.mjs",import.meta.url));let logs="";
  const app=spawn(process.execPath,[server],{env:{...process.env,PORT:String(p),STUDIO_DATA:root,GUPPY_ENGINE_PORT:String(backend),DRAMA_URL:"",DRAMA_BIN:path.join(root,"no-engine")},stdio:["ignore","pipe","pipe"]});
  app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}fs.rmSync(root,{recursive:true,force:true});});
  for(let i=0;i<200;i++){if(await fetch(base+"/api/install").then(r=>r.json()).then(r=>r.ready,()=>false))break;if(i===199)throw Error(logs);await delay(20);}
  const before=store.config("asrDraft"),rows=store.list("transcripts"),route=(id,format)=>`/api/asr/subtitles?${new URLSearchParams({id,format})}`;
  for(const [id,format,expected,mime] of [[result.id,"srt",srtExpected,"application/x-subrip;charset=utf-8"],[cleaned.id,"vtt",vttExpected,"text/vtt;charset=utf-8"]]){
    const r=await fetch(base+route(id,format));assert.equal(r.status,200);assert.equal(r.headers.get("content-type"),mime);assert.equal(r.headers.get("cache-control"),"no-store");assert.equal(+r.headers.get("content-length"),Buffer.byteLength(expected));assert.equal(await r.text(),expected);
  }
  for(const url of [route(result.id,"txt"),route(result.id,"srt")+"&id="+cleaned.id,route(result.id,"srt")+"&format=vtt",route(result.id,"srt")+"&extra=1","/api/asr/subtitles",`/api/asr/subtitles?id=${result.id}`])assert.equal((await fetch(base+url)).status,400);
  assert.equal((await fetch(base+route(ordinary.id,"srt"))).status,404);assert.equal((await fetch(base+route("../escape","srt"))).status,404);assert.equal((await fetch(base+route(silent.id,"srt"))).status,422);assert.equal((await fetch(base+route(malformed.id,"vtt"))).status,422);assert.equal((await fetch(base+route(result.id,"srt"),{method:"POST"})).status,405);
  const file=path.join(root,"asr-inputs",ordinary.id+".wav");fs.renameSync(file,file+".kept");const missing=await fetch(base+route(result.id,"srt"));assert.notEqual(missing.status,200);assert.equal((await missing.json()).error,"Recording changed; choose the original file again");fs.renameSync(file+".kept",file);
  assert.deepEqual(store.config("asrDraft"),before);assert.deepEqual(store.list("transcripts"),rows);assert.deepEqual(fs.readFileSync(file),inputBytes);assert.equal((await fetch(base+"/api/asr").then(r=>r.json())).result.id,result.id);
});
