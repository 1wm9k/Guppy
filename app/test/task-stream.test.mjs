import test from "node:test";
import assert from "node:assert/strict";
import {pcmWave,turnAudio} from "../performance.mjs";
import {readQwenTaskStream} from "../tts/task-stream.mjs";

const a=Buffer.from([1,0,2,0]), b=Buffer.from([3,0,4,0]);
const wav=(pcm=a,rate=24000,channels=1)=>pcmWave(pcm,rate,channels).toString("base64");
const event=(audio=wav())=>({type:"task.stream.event",event:{audio}});
const final=(audio=wav(Buffer.concat([a,b])),rate=24000,channels=1)=>({type:"task.stream.done",result:{audio,sample_rate:rate,channels}});
const sse=(...objects)=>objects.map(o=>`data: ${typeof o==="string"?o:JSON.stringify(o)}\r\n\r\n`).join("");
const response=(text,{cut=13}={})=>{const bytes=Buffer.from(text);let offset=0;return new Response(new ReadableStream({pull(c){if(offset===bytes.length){c.close();return;}c.enqueue(bytes.subarray(offset,offset+cut));offset=Math.min(bytes.length,offset+cut);}}),{headers:{"content-type":"text/event-stream; charset=utf-8"}});};

test("task SSE accepts fragmented UTF8/CRLF and only emits validated 24k mono PCM; final exact native WAV",async()=>{
  const parts=[],result=await readQwenTaskStream(response(sse({type:"task.stream.event",event:{text:"Привет"}},event(),event(wav(b)),final(),"[DONE]"),{cut:1}),{emit:p=>parts.push(p)});
  assert.deepEqual(parts,[{pcm:a.toString("base64"),rate:24000,channels:1},{pcm:b.toString("base64"),rate:24000,channels:1}]);
  assert.deepEqual(result,pcmWave(Buffer.concat([a,b]),24000));
});
test("task SSE rejects error, premature EOF, missing [DONE], post-terminal records, malformed text, and empty completion",async()=>{
  const cases=[sse(event(),{type:"error",error:{message:"native failure"}}),sse(event()),sse(event(),final(wav())),sse(event(),"[DONE]"),sse(event(),final(wav()),final(wav()),"[DONE]"),sse(event(),final(wav()),"[DONE]",event()),sse(event())+'data: {',sse(final(wav()),"[DONE]"),sse(event(),"{x", "[DONE]"),sse({type:"unknown"}),sse({type:"task.stream.event",event:{audio:wav(),named_audio_outputs:[{}]}})];
  for(const body of cases)await assert.rejects(readQwenTaskStream(response(body)));
  await assert.rejects(readQwenTaskStream(new Response("",{headers:{"content-type":"application/octet-stream"}})),/Expected task SSE/);
});
test("task SSE rejects invalid WAV, geometry, final metadata, inconsistent samples, and bounds",async()=>{
  const bad=Buffer.from(wav(),"base64");bad.writeUInt32LE(999,4);
  const duplicate=Buffer.concat([Buffer.from(wav(),"base64"),Buffer.from(wav(),"base64").subarray(36)]);duplicate.writeUInt32LE(duplicate.length-8,4);
  const junk=Buffer.alloc(8+65536);junk.write("JUNK");junk.writeUInt32LE(65536,4);const inflated=Buffer.concat([Buffer.from(wav(),"base64"),junk]);inflated.writeUInt32LE(inflated.length-8,4);
  for(const item of [wav(a,44100),wav(a,24000,2),bad.toString("base64"),duplicate.toString("base64"),inflated.toString("base64"),wav(Buffer.from([1,0])).replace(/=+$/,"")])await assert.rejects(readQwenTaskStream(response(sse(event(item),final(wav()),"[DONE]"))));
  for(const result of [final(wav(b)),final(wav(),44100),final(wav(),24000,2),final(),{type:"task.stream.done",result:{audio:wav(),sample_rate:24000,channels:1,named_audio_outputs:[{}]}}])await assert.rejects(readQwenTaskStream(response(sse(event(),result,"[DONE]"))));
  await assert.rejects(readQwenTaskStream(response(sse(event(),event(),final(),"[DONE]")),{maxAudioBytes:6}));
  await assert.rejects(readQwenTaskStream(response(sse(event(),event(),final(),"[DONE]")),{maxEvents:1}));
  const malformed=Buffer.concat([Buffer.from('data: {"type":"task.stream.event","event":{"text":"'),Buffer.from([0xff]),Buffer.from('"}}\n\n')]);
  await assert.rejects(readQwenTaskStream(new Response(malformed,{headers:{"content-type":"text/event-stream"}})));
});
test("render guard cancellation discards incomplete task stream, stops reading and never emits invalidated audio",async()=>{
  let cancelled=false,emitted=0,invalid=false;
  const r=new Response(new ReadableStream({start(c){c.enqueue(Buffer.from(sse(event())));},cancel(){cancelled=true;}}),{headers:{"content-type":"text/event-stream"}});
  await assert.rejects(readQwenTaskStream(r,{guard(){if(invalid)throw Error("Package changed");},emit(){emitted++;invalid=true;}}),/Package changed/);
  assert.equal(emitted,1);assert.equal(cancelled,true);assert.equal(r.body.locked,false);
});

test("take-wide remaining PCM budget rejects before retaining or emitting the excess event",async()=>{
  const parts=[];
  await assert.rejects(readQwenTaskStream(response(sse(event(),event(wav(b)),final(),"[DONE]")),{takeRemainingBytes:6,emit:part=>parts.push(part)}),/Task SSE take audio limit exceeded/);
  assert.deepEqual(parts,[{pcm:a.toString("base64"),rate:24000,channels:1}]);
  const exact=await readQwenTaskStream(response(sse(event(),event(wav(b)),final(),"[DONE]")),{takeRemainingBytes:8});
  assert.deepEqual(exact,pcmWave(Buffer.concat([a,b]),24000));
});
