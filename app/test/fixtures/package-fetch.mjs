// Test preload: the only non-loopback request allowed is the exact pinned
// Tiny-voca URL, served from the user-independent cached QA file with Range.
import fs from "node:fs";
import {Readable} from "node:stream";
import catalog from "../../catalog.json" with {type:"json"};
const tiny=catalog.find(c=>c.id==="tiny_voca-orig"),file=process.env.GUPPY_TEST_PACKAGE_TINY;
const original=globalThis.fetch;
globalThis.fetch=async (input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(url===tiny.url) {
    const range=opts.headers?.Range||opts.headers?.range;
    const match=/^bytes=(\d+)-(\d+)$/.exec(range||"");
    if(!match)throw Error("Expected exact fixture Range");
    const start=+match[1],end=+match[2];
    if(start<0||end<start||end>=tiny.size||fs.statSync(file).size!==tiny.size)throw Error("Invalid fixture range");
    fs.appendFileSync(process.env.GUPPY_TEST_PACKAGE_LOG,JSON.stringify({start,end})+"\n");
    return new Response(Readable.toWeb(fs.createReadStream(file,{start,end})),{
      status:206,headers:{"Content-Range":`bytes ${start}-${end}/${tiny.size}`},
    });
  }
  if(/^http:\/\/127\.0\.0\.1:\d+\//.test(url))return original(input,opts);
  throw Error("Unexpected external request in offline fixture");
};
