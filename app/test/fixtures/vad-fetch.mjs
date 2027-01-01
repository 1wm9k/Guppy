// Serve the exact pinned local model as Range data; native recognition stays real.
import fs from "node:fs";
import {Readable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import catalog from "../../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="pulsevad"),file=process.env.GUPPY_TEST_VAD_MODEL,log=process.env.GUPPY_TEST_VAD_LOG,original=globalThis.fetch;
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");
globalThis.fetch=async(input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(url===model.url){const match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");if(!match)throw Error("Expected exact PulseVAD Range");const start=+match[1],end=+match[2];if(start<0||end<start||end>=model.size||fs.statSync(file).size!==model.size)throw Error("Invalid VAD fixture range");record({range:[start,end]});return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${model.size}`}});}
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))throw Error("Unexpected external request in offline VAD fixture");
  if(url.endsWith("/v1/models/load"))record({load:JSON.parse(opts.body)});
  const response=await original(input,opts);
  if(url.endsWith("/v1/tasks/run")){
    const body=JSON.parse(opts.body),wav=Buffer.from(body.request.audio_base64,"base64");
    record({vad:{model:body.model,options:body.request.options,keys:Object.keys(body.request),bytes:wav.length,rate:wav.readUInt32LE(24),channels:wav.readUInt16LE(22)},native:await response.clone().json(),status:response.status});
    if(process.env.GUPPY_TEST_VAD_DELAY)await delay(Number(process.env.GUPPY_TEST_VAD_DELAY));
    const mutation=process.env.GUPPY_TEST_VAD_MUTATE_ONCE;
    if(mutation&&fs.existsSync(mutation)){fs.unlinkSync(mutation);const installed=process.env.GUPPY_TEST_VAD_INSTALLED;if(!installed||fs.realpathSync(installed)===fs.realpathSync(file))throw Error("Unsafe VAD mutation fixture");const fd=fs.openSync(installed,"r+");try{const byte=Buffer.alloc(1);fs.readSync(fd,byte,0,1,model.size-1);byte[0]^=255;fs.writeSync(fd,byte,0,1,model.size-1);}finally{fs.closeSync(fd);}}
    const fail=process.env.GUPPY_TEST_VAD_ERROR_ONCE;if(fail&&fs.existsSync(fail)){fs.unlinkSync(fail);return Response.json({error:{message:"Speech detection failed"}},{status:500});}
  }
  return response;
};
