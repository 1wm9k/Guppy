// Offline test: serve only the verified TinyASR Range fixture. Let Guppy talk
// to the actual local engine; record the exact model load and ASR response.
import fs from "node:fs";
import {Readable} from "node:stream";
import {setTimeout as delay} from "node:timers/promises";
import catalog from "../../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="tinyasr"),file=process.env.GUPPY_TEST_ASR_MODEL,log=process.env.GUPPY_TEST_ASR_LOG,original=globalThis.fetch;
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");
globalThis.fetch=async (input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(url===model.url){
    const match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");if(!match)throw Error("Expected exact TinyASR Range");
    const start=+match[1],end=+match[2];if(start<0||end<start||end>=model.size||fs.statSync(file).size!==model.size)throw Error("Invalid TinyASR fixture Range");
    record({range:[start,end]});return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${model.size}`}});
  }
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))throw Error("Unexpected external request in offline ASR fixture");
  if(url.endsWith("/v1/models/load"))record({load:JSON.parse(opts.body)});
  const response=await original(input,opts);
  if(url.endsWith("/v1/audio/transcriptions/details")){
    const fields=opts.body;record({asr:{model:fields.get("model"),language:fields.get("language"),options:JSON.parse(fields.get("options")),bytes:fields.get("file").size},native:await response.clone().json(),status:response.status});
    if(process.env.GUPPY_TEST_ASR_DELAY)await delay(Number(process.env.GUPPY_TEST_ASR_DELAY));
    const mutation=process.env.GUPPY_TEST_ASR_MUTATE_ONCE;
    if(mutation&&fs.existsSync(mutation)){
      fs.unlinkSync(mutation);const installed=process.env.GUPPY_TEST_ASR_INSTALLED;
      if(!installed||fs.realpathSync(installed)===fs.realpathSync(file))throw Error("Unsafe ASR mutation fixture");
      const fd=fs.openSync(installed,"r+");try{const byte=Buffer.alloc(1);fs.readSync(fd,byte,0,1,model.size-1);byte[0]^=255;fs.writeSync(fd,byte,0,1,model.size-1);}finally{fs.closeSync(fd);}
    }
    const fail=process.env.GUPPY_TEST_ASR_ERROR_ONCE;if(fail&&fs.existsSync(fail)){fs.unlinkSync(fail);return Response.json({error:{message:"Transcription failed"}},{status:500});}
  }
  return response;
};
