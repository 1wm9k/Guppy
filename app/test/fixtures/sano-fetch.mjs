// Test preload serves only the exact pinned local Sano package. Loopback
// model-load/speech request records let the test verify session paths, native
// identity and omission of a deterministic model's seed (no external fetch).
import fs from "node:fs";
import path from "node:path";
import {Readable} from "node:stream";
import catalog from "../../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="sanotts"),source=process.env.GUPPY_TEST_SANO_DIR;
const installed=process.env.GUPPY_TEST_SANO_INSTALLED,log=process.env.GUPPY_TEST_SANO_LOG,original=globalThis.fetch;
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");
globalThis.fetch=async(input,opts={})=>{
  const url=typeof input==="string"?input:input.url,part=[...model.assets,model].find(p=>p.url===url);
  if(part){
    const relative=part.relativePath||part.name,file=path.join(source,relative);
    const match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");
    if(!match)throw Error("Expected exact Sano fixture Range");
    const start=+match[1],end=+match[2];
    if(start<0||end<start||end>=part.size||fs.statSync(file).size!==part.size)throw Error("Invalid Sano fixture range");
    if(part===model&&fs.statSync(path.join(installed,"config.json")).size!==model.assets[0].size)throw Error("Config must be published before primary transfer");
    record({range:relative,start,end});
    return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${part.size}`}});
  }
  if(/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) {
    if(url.endsWith("/v1/models/load")||url.endsWith("/v1/audio/speech"))record({route:new URL(url).pathname,body:JSON.parse(opts.body)});
    return original(input,opts);
  }
  throw Error("Unexpected external request in offline Sano test");
};
