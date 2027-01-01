import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {Readable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import {alignmentStudio} from "../alignment.mjs";
import {alignmentLineage} from "../alignment-lineage.mjs";
import {generationRecovery} from "../tts/generation-recovery.mjs";
import {GENERATION_STOP_UNCONFIRMED} from "../tts/stop-generation.mjs";
import {recordingHash as sha} from "../asr-source.mjs";

const key="1234567890abcdef1234",rate=48000,seconds=140,WAV=pcmWave(Buffer.alloc(seconds*rate*4,1),rate,2);
const words=Array.from({length:620},(_,i)=>({word:"проверка"+i,start_sample:i*1000,end_sample:i*1000+960}));
const text="  "+words.map(w=>w.word).join(", ")+"!\n",lang="ru",raw={text,language:lang,words,timing:{wall_ms:2}};
async function waitFor(fn){for(let i=0;i<500;i++){if(fn())return;await delay(8);}throw Error("Timed out waiting for long alignment fixture");}
test("binary WAV over 25MiB, 140s and 620 whole-transcript alignments: exact path/clock, partial refusal, backup, held cancel and uncertain native ownership",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-long-align-")),store=database(root),lock={busy:false,queued:()=>false},recovery=generationRecovery(store);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));let pending=[];
  const models={active:()=>key,canAlignText:()=>true,engineId:()=>"aligner"};
  const studio=alignmentStudio({root,store,models,base:"http://engine",lock,recovery,longFetchImpl:(base,body)=>new Promise(resolve=>pending.push({body,resolve}))});
  let state=await studio.uploadWav({name:"Original 140s.wav",draftToken:studio.status().draftToken},Readable.from((function*(){for(let i=0;i<WAV.length;i+=65536)yield WAV.subarray(i,i+65536)})()),{contentLength:WAV.length});
  assert.equal(state.source.duration,seconds);assert.equal(state.source.frames,seconds*rate);assert.equal(state.source.sha,sha(WAV));assert.ok(WAV.length>25*1024*1024);assert.ok(text.length>4000);
  const id=state.source.id,start=()=>studio.start({modelKey:key,sourceId:id,text,language:lang,draftToken:studio.status().draftToken});
  const get=async()=>{await waitFor(()=>pending.length===1);return pending.shift();};
  const resolve=async r=>{(await get()).resolve(Response.json(r));await waitFor(()=>!lock.busy);return studio.status();};
  start();let p=await get();assert.equal(p.body.request.text,text);assert.equal(p.body.request.language,lang);assert.deepEqual(p.body.request.options,{clamp_timestamps_to_audio:true});assert.deepEqual(Object.keys(p.body.request).sort(),["audio","language","options","text"]);assert.ok(p.body.request.audio.startsWith(root+path.sep+".audio-run-"));assert.equal(sha(fs.readFileSync(p.body.request.audio)),sha(WAV));p.resolve(Response.json(raw));await waitFor(()=>!lock.busy);
  state=studio.status();const result=state.result;assert.equal(state.draft.job.state,"ready");assert.equal(result.words.length,620);assert.equal(result.analysis_sample_rate,rate);assert.equal(result.analysisFrames,seconds*rate);assert.equal(result.wordCoverage,"full-transcript");assert.equal(result.text,text);assert.ok(alignmentLineage(result,state.source));assert.equal(fs.existsSync(p.body.request.audio),false);
  const open=await studio.sourceFile(id);try{assert.equal(open.audio.duration,seconds);assert.equal(open.item.sha,sha(WAV));}finally{open.close();}
  const backup=await store.fullBackup();assert.ok(fs.existsSync(path.join(backup,"complete.txt")));assert.equal(sha(fs.readFileSync(path.join(backup,"tool-inputs",id+".wav"))),sha(WAV));
  start();state=await resolve({...raw,words:words.slice(0,-1)});assert.equal(state.draft.job.error,"Alignment returned only part of the transcript");assert.equal(state.result.id,result.id);
  start();p=await get();let controller;p.resolve(new Response(new ReadableStream({start(c){controller=c;c.enqueue(Buffer.from('{"text":'));}})));studio.cancel({id:studio.status().activeJob.id,draftToken:studio.status().draftToken});assert.equal(lock.busy,true);controller.enqueue(Buffer.from('"ignored"}'));controller.close();await waitFor(()=>!lock.busy);assert.equal(studio.status().draft.job.state,"cancelled");assert.equal(studio.status().result.id,result.id);
  start();p=await get();p.resolve(new Response(new ReadableStream({start(c){c.error(Error("fixture interrupted native transport"));}})));await waitFor(()=>!lock.busy);assert.equal(studio.status().draft.job.error,GENERATION_STOP_UNCONFIRMED);assert.ok(recovery.blocked());assert.ok(fs.existsSync(p.body.request.audio));assert.throws(start,/unconfirmed|check server/i);await assert.rejects(store.fullBackup(),/pending|in progress/i);
  recovery.acknowledge({id:recovery.status().id,confirm:true});assert.equal(recovery.blocked(),false);assert.equal(fs.existsSync(p.body.request.audio),false);assert.equal(studio.status().result.id,result.id);
});
