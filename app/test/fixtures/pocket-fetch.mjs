// Test preload serves only the exact pinned Pocket package files from a
// local QA cache. It enforces asset publication before any primary transfer.
import fs from "node:fs";
import path from "node:path";
import {Readable} from "node:stream";
import catalog from "../../catalog.json" with {type:"json"};
const pocket=catalog.find(c=>c.family===(process.env.GUPPY_TEST_POCKET_FAMILY||"pocket_tts")),source=process.env.GUPPY_TEST_POCKET_DIR;
const installed=process.env.GUPPY_TEST_POCKET_INSTALLED;
const original=globalThis.fetch;
globalThis.fetch=async(input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  const part=[...pocket.assets,pocket].find(p=>p.url===url);
  if(part){
    const relative=part.relativePath||part.name,file=path.join(source,relative);
    const match=/^bytes=(\d+)-(\d+)$/.exec(opts.headers?.Range||opts.headers?.range||"");
    if(!match)throw Error("Expected exact Pocket fixture Range");
    const start=+match[1],end=+match[2];
    if(start<0||end<start||end>=part.size||fs.statSync(file).size!==part.size)throw Error("Invalid Pocket fixture range");
    if(part===pocket)for(const asset of pocket.assets){
      const target=path.join(installed,asset.relativePath||asset.name);
      if(fs.statSync(target).size!==asset.size)throw Error("Pocket sidecar must be published before primary transfer");
    }
    fs.appendFileSync(process.env.GUPPY_TEST_POCKET_LOG,JSON.stringify({relative,start,end})+"\n");
    return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{
      status:206,headers:{"Content-Range":`bytes ${start}-${end}/${part.size}`},
    });
  }
  if(/^http:\/\/127\.0\.0\.1:\d+\//.test(url))return original(input,opts);
  throw Error("Unexpected external request in offline Pocket fixture");
};
