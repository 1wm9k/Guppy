import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {pcmWave} from "../performance.mjs";
const script=fs.readFileSync(new URL("../../public/tool-layout.js",import.meta.url),"utf8");
const ctx=vm.createContext({Uint8Array,DataView,Float32Array,AbortController,Map,Math,Number,Blob});
vm.runInContext(script,ctx);
const overview=ctx.toolPcmOverview;
test("real PCM waveform has exact absolute stereo peaks across frames, no per-clip normalization",()=>{
  const pcm=Buffer.alloc(16);[-32768,100,0,8192,16384,512,0,0].forEach((value,i)=>pcm.writeInt16LE(value,i*2));
  const result=overview(pcmWave(pcm,16000,2));
  assert.equal(result.frames,4);assert.equal(result.rate,16000);assert.equal(result.duration,4/16000);
  assert.deepEqual([...result.peaks],[1,.25,.5,0]);
  const quiet=overview(pcmWave(Buffer.alloc(1024),16000));
  assert.equal(quiet.peaks.length,256);assert.ok(quiet.peaks.every(x=>x===0));
  const stepped=Buffer.alloc(16000*2);
  for(let i=0;i<16000;i++)stepped.writeInt16LE([0,8192,16384,4096][Math.floor(i/4000)],i*2);
  assert.deepEqual([...overview(pcmWave(stepped,16000)).peaks],Array.from({length:256},(_,i)=>[0,.25,.5,.125][Math.floor(i/64)]));
});
test("parse padded non-data WAV chunks without mistaking payload bytes for samples, reject bad format/length",()=>{
  const ordinary=pcmWave(Buffer.alloc(32,5),16000);
  const extra=Buffer.from([74,85,78,75,1,0,0,0,0x33,0]),withExtra=Buffer.concat([ordinary.subarray(0,12),extra,ordinary.subarray(12)]);withExtra.writeUInt32LE(withExtra.length-8,4);
  assert.deepEqual([...overview(withExtra).peaks],[...overview(ordinary).peaks]);
  for(const make of [wav=>wav.subarray(0,-1),wav=>{wav.writeUInt16LE(3,20);return wav;},wav=>{wav.writeUInt32LE(999999,40);return wav;},wav=>{wav.writeUInt16LE(1,32);return wav;},wav=>{wav.writeUInt32LE(1,28);return wav;}])assert.throws(()=>overview(make(Buffer.from(ordinary))),/Invalid waveform/);
  assert.throws(()=>overview(new Uint8Array(25*1024*1024+1)),/Invalid waveform/);
});
test("waveform obtains only exact same-origin verified WAV, rejects declared/streamed overflow and missing media",async()=>{
  const url="/tool-inputs/01234567-89ab-cdef-0123-456789abcdef.wav",data=pcmWave(Buffer.alloc(1024),16000);
  let calls=0;
  ctx.fetch=async(u,opts)=>{
    calls++;assert.equal(u,url);assert.equal(opts.cache,"no-store");assert.equal(opts.redirect,"error");assert.ok(opts.signal instanceof AbortSignal);
    return new Response(data,{headers:{"Content-Type":"audio/wav","Content-Length":String(data.length)}});
  };
  const signal=new AbortController().signal;
  assert.equal((await ctx.fetchToolWave(url,signal)).frames,512);
  for(const other of ["https://example.com/file.wav","/takes/01234567-89ab-cdef-0123-456789abcdef.wav",url+"?other=1"])await assert.rejects(ctx.fetchToolWave(other,signal),/Invalid waveform URL/);
  assert.equal(calls,1);
  for(const example of [
    new Response("",{status:404}),
    new Response(data,{headers:{"Content-Type":"audio/wav","Content-Length":String(25*1024*1024+1)}}),
    new Response(data,{headers:{"Content-Type":"audio/wav","Content-Length":String(data.length-1)}}),
    new Response(data,{headers:{"Content-Type":"audio/wav","Content-Length":String(data.length+1)}}),
    new Response(data,{headers:{"Content-Type":"application/json","Content-Length":String(data.length)}}),
  ]){
    ctx.fetch=async()=>example;await assert.rejects(ctx.fetchToolWave(url,signal),/Waveform unavailable|Invalid waveform length/);
  }
});

test("marked excerpts contain exact original stereo frames on the analysis clock, not a resampled or timer-stopped clip",async()=>{
  const pcm=Buffer.alloc(10*4);for(let i=0;i<20;i++)pcm.writeInt16LE(i*100-1000,i*2);
  const wav=overview(pcmWave(pcm,24000,2),true);
  const clip=ctx.markedPcmClip(wav,{start:1,end:5},16000);
  assert.equal(clip.start,2/24000);assert.equal(clip.end,8/24000);
  const bytes=Buffer.from(await clip.blob.arrayBuffer()),parsed=overview(bytes,true);
  assert.equal(parsed.rate,24000);assert.equal(parsed.pcm.channels,2);assert.equal(parsed.frames,6);
  assert.deepEqual(Buffer.from(parsed.pcm.bytes),pcm.subarray(8,32));
  const tail=ctx.markedPcmClip(wav,{start:5,end:7},16000);
  assert.equal(tail.end,10/24000);assert.deepEqual(Buffer.from(overview(Buffer.from(await tail.blob.arrayBuffer()),true).pcm.bytes),pcm.subarray(32));
  assert.equal(ctx.markedPcmClip(wav,{start:10,end:15},16000),null);
  assert.equal(ctx.markedPcmClip(overview(pcmWave(pcm,24000,2)),{start:1,end:5},16000),null);
});
