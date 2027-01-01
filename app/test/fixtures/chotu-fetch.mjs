// Real engine, controlled local package transfer. Record only the explicit
// eSpeak keys and route payloads needed by this test, never the full environment.
import fs from "node:fs";
import path from "node:path";
import {Readable} from "node:stream";
import childProcess from "node:child_process";
import {syncBuiltinESMExports} from "node:module";
import catalog from "../../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family===(process.env.GUPPY_TEST_ESPEAK_FAMILY||"chotu_tts")),source=process.env.GUPPY_TEST_ESPEAK_FIXTURE_DIR||process.env.GUPPY_TEST_CHOTU_DIR;
const log=process.env.GUPPY_TEST_ESPEAK_FIXTURE_LOG||process.env.GUPPY_TEST_CHOTU_LOG,original=globalThis.fetch,spawn=childProcess.spawn;
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");
childProcess.spawn=function(file,args,opts){
  if(path.resolve(file)===path.resolve(process.env.DRAMA_BIN))record({engineSpawn:true,library:opts.env.AUDIOCPP_ESPEAK_LIBRARY??null,data:opts.env.AUDIOCPP_ESPEAK_DATA??null,parentLibrary:process.env.AUDIOCPP_ESPEAK_LIBRARY,parentData:process.env.AUDIOCPP_ESPEAK_DATA});
  return spawn.apply(this,arguments);
};
syncBuiltinESMExports();
globalThis.fetch=async(input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(url===model.url){
    const file=path.join(source,model.name),match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");
    if(!match)throw Error("Expected exact eSpeak-model fixture Range");
    const start=+match[1],end=+match[2];
    if(start<0||end<start||end>=model.size||fs.statSync(file).size!==model.size)throw Error("Invalid eSpeak-model fixture range");
    record({range:model.name,start,end});
    return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${model.size}`}});
  }
  if(/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) {
    if(url.endsWith("/v1/models/load")||url.endsWith("/v1/audio/speech"))record({route:new URL(url).pathname,body:JSON.parse(opts.body)});
    return original(input,opts);
  }
  throw Error("Unexpected external request in offline eSpeak-model test");
};
