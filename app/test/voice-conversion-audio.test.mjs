import test from "node:test";
import assert from "node:assert/strict";
import {pcmWave} from "../performance.mjs";
import {conversionInput,conversionSeed,convertedAudio,readConversionResponse,conversionResponseLimit} from "../voice-conversion-audio.mjs";
const wav=(seconds,rate=16000,channels=1,byte=1)=>pcmWave(Buffer.alloc(seconds*rate*channels*2,byte),rate,channels);
const payload=wav=>wav.toString("base64"),actual=wav(2),raw={audio:payload(actual),sample_rate:16000,channels:1,timing:{wall_ms:2,rtf:0.1}};
test("voice conversion input and seed bounds, no text or arbitrary parameters",()=>{
  assert.equal(conversionInput(payload(wav(0.5))).duration,0.5);assert.equal(conversionInput(payload(wav(30,24000,2))).channels,2);
  for(const bad of [payload(wav(0.25)),payload(wav(1,16000,1,0)),"not wav",0,null])assert.throws(()=>conversionInput(bad));
  assert.equal(conversionSeed(),42);assert.equal(conversionSeed(0),0);assert.equal(conversionSeed(0xffffffff),0xffffffff);
  for(const bad of [null,1.5,-1,"42",false,0x100000000])assert.throws(()=>conversionSeed(bad),/seed/);
});
test("voice conversion validates bounded PCM16 output, declared metadata and rejects multiple outputs or paths",()=>{
  const out=convertedAudio(raw,2);assert.deepEqual(out.bytes,actual);assert.equal(out.rate,16000);assert.equal(out.channels,1);assert.equal(out.duration,2);assert.equal(out.timing.wall_ms,2);
  assert.equal(convertedAudio({audio:payload(wav(2.5))},2).duration,2.5);
  for(const bad of [{},{...raw,audio:"/path/secret.wav"},{...raw,channels:2},{...raw,sample_rate:24000},{...raw,audio:payload(wav(2,24000))},{...raw,audio:payload(wav(2,16000,2))},{...raw,audio:payload(wav(3))},{...raw,audio:payload(wav(0.5))},{...raw,text:"invented"},{...raw,error:{message:"native failure"}},{...raw,named_audio_outputs:[]},{...raw,artifacts:[]},{...raw,words:[]}])assert.throws(()=>convertedAudio(bad,2));
  assert.equal(conversionInput(payload(wav(31))).duration,31);assert.equal(convertedAudio({audio:payload(wav(31))},31).duration,31);assert.throws(()=>convertedAudio(raw,31),/length/);
  assert.throws(()=>convertedAudio({audio:payload(wav(0.01))},0.5),/length/);
  assert.throws(()=>convertedAudio({audio:payload(wav(2,16000,1,0))},2),/silent/);
});
test("bounded native JSON body accepts only complete parseable response",async()=>{
  const response=new Response(JSON.stringify(raw));assert.deepEqual(await readConversionResponse(response),raw);
  await assert.rejects(readConversionResponse(new Response('{"audio":')),/Invalid/);
  let cancelled=false;const over=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(conversionResponseLimit));c.enqueue(new Uint8Array(1));},cancel(){cancelled=true;}}));
  await assert.rejects(readConversionResponse(over),/too large/);assert.equal(cancelled,true);
});
