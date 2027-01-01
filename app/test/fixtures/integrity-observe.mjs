// Test-only observation of actual local hash reads and native engine requests.
// A gate slows only an explicitly selected temporary fixture, not production.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
const root=process.env.GUPPY_TEST_INTEGRITY_ROOT,log=process.env.GUPPY_TEST_INTEGRITY_LOG,gate=path.join(root,"slow");
const open=fsp.open,original=globalThis.fetch;
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");
fsp.open=async function(file,...args){
  const fh=await open.call(this,file,...args);
  if(typeof file==="string"&&file.startsWith(root+path.sep)&&file.endsWith(".gguf")) {
    record({hashOpen:file});const read=fh.read.bind(fh);
    fh.read=async(...readArgs)=>{if(fs.existsSync(gate))await delay(5);return read(...readArgs);};
  }
  return fh;
};
globalThis.fetch=async(input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) {
    const mutate=path.join(root,"mutate-at-health");
    if(url.endsWith("/health")&&fs.existsSync(mutate)) {
      const target=fs.readFileSync(mutate,"utf8");
      if(!target.startsWith(root+path.sep)||!target.endsWith(".gguf"))throw Error("Unsafe integrity fixture path");
      fs.unlinkSync(mutate);const h=fs.openSync(target,"r+"),byte=Buffer.alloc(1),pos=fs.fstatSync(h).size-1;
      try{fs.readSync(h,byte,0,1,pos);byte[0]^=255;fs.writeSync(h,byte,0,1,pos);}finally{fs.closeSync(h);}
      record({changedBeforeLoad:target});
    }
    if(url.endsWith("/v1/models/load"))record({load:JSON.parse(opts.body)});
    return original(input,opts);
  }
  throw Error("Unexpected external request in offline integrity test");
};
