// Actual pinned local engine unless the disposable failure marker is present.
// Faults deliberately emit structurally valid PCM before an error, incomplete
// EOF, or a terminal WAV inconsistent with emitted PCM. Never use network.
import fs from "node:fs";
import {pcmWave} from "../../performance.mjs";
const original=globalThis.fetch,log=process.env.GUPPY_TEST_QWEN_LOG,marker=process.env.GUPPY_TEST_QWEN_FAULT;
globalThis.fetch=async(input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))throw Error("Unexpected external request in Qwen stream fixture");
  const route=new URL(url).pathname;
  let fault;
  if(route==="/v1/tasks/stream"&&marker&&fs.existsSync(marker)){fault=fs.readFileSync(marker,"utf8");fs.unlinkSync(marker);}
  if(log&&["/v1/models/load","/v1/audio/speech","/v1/tasks/stream"].includes(route))fs.appendFileSync(log,JSON.stringify({route,body:JSON.parse(opts.body),fault})+"\n");
  if(!fault)return original(input,opts);
  const pcm=Buffer.alloc(3840,7),wav=pcmWave(pcm,24000).toString("base64"),encoder=new TextEncoder();
  const sse=o=>encoder.encode(`data: ${typeof o==="string"?o:JSON.stringify(o)}\n\n`);
  let timer;
  return new Response(new ReadableStream({start(c){c.enqueue(sse({type:"task.stream.event",event:{audio:wav}}));timer=setTimeout(()=>{
    if(fault==="error")c.enqueue(sse({type:"error",error:{message:"Controlled native failure"}}));
    if(fault==="mismatch"){c.enqueue(sse({type:"task.stream.done",result:{audio:pcmWave(Buffer.alloc(3840,8),24000).toString("base64"),sample_rate:24000,channels:1}}));c.enqueue(sse("[DONE]"));}
    c.close();
  },750);},cancel(){clearTimeout(timer);}}),{headers:{"content-type":"text/event-stream"}});
};
