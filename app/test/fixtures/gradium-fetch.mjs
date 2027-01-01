// Test preload serves only the exact pinned local Gradium package files.
// A primary Range request is invalid until the prepared voice is published.
import fs from "node:fs";
import path from "node:path";
import {Readable} from "node:stream";
import catalog from "../../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="gradium_phonon"),root=process.env.GUPPY_TEST_GRADIUM_DIR;
const installed=process.env.GUPPY_TEST_GRADIUM_INSTALLED,original=globalThis.fetch;
globalThis.fetch=async(input,opts={})=>{
  const url=typeof input==="string"?input:input.url,part=[...model.assets,model].find(p=>p.url===url);
  if(part){
    const relative=part.relativePath||part.name,file=path.join(root,relative);
    const match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");
    if(!match)throw Error("Expected exact Gradium fixture Range");
    const start=+match[1],end=+match[2];
    if(start<0||end<start||end>=part.size||fs.statSync(file).size!==part.size)throw Error("Invalid Gradium fixture range");
    if(part===model&&fs.statSync(path.join(installed,model.assets[0].name)).size!==model.assets[0].size)
      throw Error("Prepared voice must be published before primary transfer");
    fs.appendFileSync(process.env.GUPPY_TEST_GRADIUM_LOG,JSON.stringify({relative,start,end})+"\n");
    return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${part.size}`}});
  }
  if(/^http:\/\/127\.0\.0\.1:\d+\//.test(url))return original(input,opts);
  throw Error("Unexpected external request in offline Gradium fixture");
};
