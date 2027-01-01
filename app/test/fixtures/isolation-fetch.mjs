// Local real inference fixture; no user data or external model download.
import fs from "node:fs";
import {Readable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import {turnAudio} from "../../performance.mjs";
import catalog from "../../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="voice_isolator"),file=process.env.GUPPY_TEST_ISOLATOR_MODEL,log=process.env.GUPPY_TEST_ISOLATOR_LOG,original=globalThis.fetch;
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");
let lastNative;
globalThis.fetch=async (input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(url===model.url){const match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");if(!match)throw Error("Expected exact Voice Isolator Range");const start=+match[1],end=+match[2];if(start<0||end<start||end>=model.size||fs.statSync(file).size!==model.size)throw Error("Invalid Voice Isolator fixture Range");record({range:[start,end]});return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${model.size}`}});}
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))throw Error("Unexpected external request in offline isolation fixture");
  if(url.endsWith("/v1/models/load")){lastNative=undefined;record({load:JSON.parse(opts.body)});}
  // Deterministic UI cancellation/error gate: replay only the same actual
  // previous native response for the identical request. This is explicitly
  // not a new inference; real CPU proof uses the unmodified path below.
  const replay=process.env.GUPPY_TEST_ISOLATOR_REPLAY_ONCE;
  if(url.endsWith("/v1/tasks/run")&&replay&&fs.existsSync(replay)){
    fs.unlinkSync(replay);if(lastNative?.request!==opts.body)throw Error("No matching actual response to replay");
    record({uiReplay:true});await delay(Number(process.env.GUPPY_TEST_ISOLATOR_DELAY||2500));
    const fail=process.env.GUPPY_TEST_ISOLATOR_ERROR_ONCE;if(fail&&fs.existsSync(fail)){fs.unlinkSync(fail);return Response.json({error:{message:"Voice isolation failed"}},{status:500});}
    return Response.json(lastNative.raw);
  }
  const response=await original(input,opts);
  if(url.endsWith("/v1/tasks/run")){
    const body=JSON.parse(opts.body),inputBytes=Buffer.from(body.request.audio_base64,"base64"),inputAudio=turnAudio(inputBytes),raw=await response.clone().json(),audio=typeof raw.audio==="string"?Buffer.from(raw.audio,"base64"):null;
    let decoded;try{const w=turnAudio(audio);decoded={rate:w.rate,channels:w.channels,frames:w.pcm.length/(2*w.channels),bytes:audio.length};}catch{}
    record({isolation:{model:body.model,keys:Object.keys(body.request).sort(),options:body.request.options,rate:inputAudio.rate,channels:inputAudio.channels,bytes:inputBytes.length},native:{keys:Object.keys(raw).sort(),sample_rate:raw.sample_rate,channels:raw.channels,audioType:typeof raw.audio,declaredTiming:raw.timing,decoded,error:raw.error},status:response.status});
    if(response.ok)lastNative={request:opts.body,raw};
    if(process.env.GUPPY_TEST_ISOLATOR_DELAY)await delay(Number(process.env.GUPPY_TEST_ISOLATOR_DELAY));
    const mutation=process.env.GUPPY_TEST_ISOLATOR_MUTATE_ONCE;if(mutation&&fs.existsSync(mutation)){fs.unlinkSync(mutation);const installed=process.env.GUPPY_TEST_ISOLATOR_INSTALLED;if(!installed||fs.realpathSync(installed)===fs.realpathSync(file))throw Error("Unsafe isolation mutation fixture");const fd=fs.openSync(installed,"r+");try{const byte=Buffer.alloc(1);fs.readSync(fd,byte,0,1,model.size-1);byte[0]^=255;fs.writeSync(fd,byte,0,1,model.size-1);}finally{fs.closeSync(fd);}}
    const fail=process.env.GUPPY_TEST_ISOLATOR_ERROR_ONCE;if(fail&&fs.existsSync(fail)){fs.unlinkSync(fail);return Response.json({error:{message:"Voice isolation failed"}},{status:500});}
  }
  return response;
};
