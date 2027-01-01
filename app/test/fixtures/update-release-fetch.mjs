// Test preload only: controlled responses for the exact official URLs; block
// all other non-loopback network traffic. No actual release/download/model.
import fs from "node:fs";
import {createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
const api="https://api.github.com/repos/1wm9k/Guppy/releases/latest",page="https://github.com/1wm9k/Guppy/releases",tag="v"+(process.env.GUPPY_TEST_UPDATE_VERSION||"1.4.4"),asset=page+"/download/"+tag+"/Guppy-x64.zip";
const bytes=fs.readFileSync(process.env.GUPPY_TEST_UPDATE_ZIP),sha=createHash("sha256").update(bytes).digest("hex"),log=process.env.GUPPY_TEST_UPDATE_LOG,control=process.env.GUPPY_TEST_UPDATE_CONTROL,real=globalThis.fetch;
const read=()=>JSON.parse(fs.readFileSync(control,"utf8"));
globalThis.fetch=async (input,options={})=>{
  const url=typeof input==="string"?input:input instanceof URL?input.href:input.url;
  if(url===api||url===asset){fs.appendFileSync(log,JSON.stringify({url})+"\n");const c=read();
    if(url===api){if(c.rateLimit)return new Response(null,{status:403});return Response.json({tag_name:tag,html_url:page+"/tag/"+tag,draft:false,prerelease:false,body:"SHA-256 for Guppy-x64.zip\n\n`"+sha+"`",assets:[{name:"Guppy-x64.zip",state:"uploaded",browser_download_url:asset,size:bytes.length,digest:"sha256:"+sha}]});}
    if(c.delay)await delay(c.delay,undefined,{signal:options.signal});return new Response(c.bad?Buffer.alloc(bytes.length):bytes,{headers:{"content-type":"application/octet-stream","content-length":String(bytes.length)}});
  }
  if(/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/.test(url))return real(input,options);
  throw Error("External network blocked by update test fixture");
};
