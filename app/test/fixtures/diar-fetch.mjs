// Actual local native responses on original synthetic speech; no external calls.
import fs from "node:fs";
import {Readable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import {turnAudio} from "../../performance.mjs";
import catalog from "../../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="nemotron_3_diar"),file=process.env.GUPPY_TEST_DIAR_MODEL,log=process.env.GUPPY_TEST_DIAR_LOG,original=globalThis.fetch;
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");let lastNative;
globalThis.fetch=async (input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(url===model.url){const match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");if(!match)throw Error("Expected exact Nemotron Range");const start=+match[1],end=+match[2];if(start<0||end<start||end>=model.size||fs.statSync(file).size!==model.size)throw Error("Invalid Nemotron fixture Range");record({range:[start,end]});return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${model.size}`}});}
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))throw Error("Unexpected external request in offline diarization fixture");
  if(url.endsWith("/v1/models/load")){lastNative=undefined;record({load:JSON.parse(opts.body)});}
  // Deterministic GUI cancellation/error with identical actual preceding
  // response, explicitly marked as replay rather than new native inference.
  const replay=process.env.GUPPY_TEST_DIAR_REPLAY_ONCE;
  if(url.endsWith("/v1/tasks/run")&&replay&&fs.existsSync(replay)){
    fs.unlinkSync(replay);if(lastNative?.request!==opts.body)throw Error("No matching actual diarization response to replay");record({uiReplay:true});await delay(Number(process.env.GUPPY_TEST_DIAR_DELAY||2500));const fail=process.env.GUPPY_TEST_DIAR_ERROR_ONCE;if(fail&&fs.existsSync(fail)){fs.unlinkSync(fail);return Response.json({error:{message:"Speaker diarization failed"}},{status:500});}return Response.json(lastNative.raw);
  }
  const response=await original(input,opts);
  if(url.endsWith("/v1/tasks/run")){
    const body=JSON.parse(opts.body),bytes=Buffer.from(body.request.audio_base64,"base64"),wav=turnAudio(bytes),raw=await response.clone().json();
    record({diar:{model:body.model,keys:Object.keys(body.request).sort(),options:body.request.options,rate:wav.rate,channels:wav.channels,frames:wav.pcm.length/(2*wav.channels),bytes:bytes.length},native:{keys:Object.keys(raw).sort(),speaker_turns:raw.speaker_turns,sample_rate:raw.sample_rate,timing:raw.timing,text:raw.text,error:raw.error},status:response.status});if(response.ok)lastNative={request:opts.body,raw};
    if(process.env.GUPPY_TEST_DIAR_DELAY)await delay(Number(process.env.GUPPY_TEST_DIAR_DELAY));
    const mutation=process.env.GUPPY_TEST_DIAR_MUTATE_ONCE;if(mutation&&fs.existsSync(mutation)){fs.unlinkSync(mutation);const installed=process.env.GUPPY_TEST_DIAR_INSTALLED;if(!installed||fs.realpathSync(installed)===fs.realpathSync(file))throw Error("Unsafe diarization mutation fixture");const fd=fs.openSync(installed,"r+");try{const byte=Buffer.alloc(1);fs.readSync(fd,byte,0,1,model.size-1);byte[0]^=255;fs.writeSync(fd,byte,0,1,model.size-1);}finally{fs.closeSync(fd);}}
  }
  return response;
};
