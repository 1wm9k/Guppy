// Actual local embeddings on synthetic voices. Log only shape/norm/score,
// never vectors or source audio; leave raw payloads inside the native call.
import fs from "node:fs";
import {Readable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import {turnAudio} from "../../performance.mjs";
import catalog from "../../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="wespeaker"),file=process.env.GUPPY_TEST_SIM_MODEL,log=process.env.GUPPY_TEST_SIM_LOG,original=globalThis.fetch;
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");let previous,latest=new Map();
const transient=raw=>{const a=raw.artifacts?.[0],bytes=typeof a?.payload==="string"?Buffer.from(a.payload,"base64"):null;if(bytes?.length!==1024)return null;const v=Array.from({length:256},(_,i)=>bytes.readFloatLE(i*4));bytes.fill(0);return v;};
globalThis.fetch=async (input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(url===model.url){const match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");if(!match)throw Error("Expected exact WeSpeaker Range");const start=+match[1],end=+match[2];if(start<0||end<start||end>=model.size||fs.statSync(file).size!==model.size)throw Error("Invalid WeSpeaker fixture Range");record({range:[start,end]});return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${model.size}`}});}
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))throw Error("Unexpected external request in offline similarity fixture");
  if(url.endsWith("/v1/models/load")){previous=undefined;latest.clear();record({load:JSON.parse(opts.body)});}
  // GUI cancellation replay, only exact previous actual request bytes.
  const replay=process.env.GUPPY_TEST_SIM_REPLAY_ONCE;if(url.endsWith("/v1/tasks/run")&&replay&&fs.existsSync(replay)){fs.unlinkSync(replay);const raw=latest.get(opts.body);if(!raw)throw Error("No matching actual response to replay");record({uiReplay:true});await delay(Number(process.env.GUPPY_TEST_SIM_DELAY||2000));const fail=process.env.GUPPY_TEST_SIM_ERROR_ONCE;if(fail&&fs.existsSync(fail)){fs.unlinkSync(fail);return Response.json({error:{message:"Voice comparison failed"}},{status:500});}return Response.json(raw);}
  const response=await original(input,opts);
  if(url.endsWith("/v1/tasks/run")){
    const request=JSON.parse(opts.body),bytes=Buffer.from(request.request.audio_base64,"base64"),wav=turnAudio(bytes),raw=await response.clone().json(),a=raw.artifacts?.[0],v=transient(raw),norm=v?Math.sqrt(v.reduce((sum,x)=>sum+x*x,0)):null;
    record({embedding:{model:request.model,keys:Object.keys(request.request).sort(),options:request.request.options,rate:wav.rate,channels:wav.channels,frames:wav.pcm.length/(2*wav.channels)},native:{keys:Object.keys(raw).sort(),id:a?.id,kind:a?.kind,meta:a?.meta,payloadLength:typeof a?.payload==="string"?a.payload.length:null,norm},status:response.status});
    if(v){if(previous){const dot=previous.reduce((sum,x,i)=>sum+x*v[i],0),na=Math.sqrt(previous.reduce((sum,x)=>sum+x*x,0));record({cosine:Math.max(-1,Math.min(1,dot/(na*norm)))});previous.fill(0);v.fill(0);previous=undefined;}else previous=v;}
    if(response.ok&&replay){latest.set(opts.body,raw);if(latest.size>4)latest.delete(latest.keys().next().value);}
    if(process.env.GUPPY_TEST_SIM_DELAY)await delay(Number(process.env.GUPPY_TEST_SIM_DELAY));
    const mutate=process.env.GUPPY_TEST_SIM_MUTATE_ONCE;if(mutate&&fs.existsSync(mutate)){fs.unlinkSync(mutate);const installed=process.env.GUPPY_TEST_SIM_INSTALLED;if(!installed||fs.realpathSync(installed)===fs.realpathSync(file))throw Error("Unsafe similarity mutation fixture");const fd=fs.openSync(installed,"r+");try{const byte=Buffer.alloc(1);fs.readSync(fd,byte,0,1,model.size-1);byte[0]^=255;fs.writeSync(fd,byte,0,1,model.size-1);}finally{fs.closeSync(fd);}}
  }return response;
};
