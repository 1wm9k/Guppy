// Test-only mutation of a temporary GGUF's timestamp after a real engine
// response, or after the real WAV body is read. Model bytes never change.
import fs from "node:fs";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
const root=process.env.GUPPY_TEST_RENDER_REVISION_ROOT,file=process.env.GUPPY_TEST_RENDER_REVISION_FILE,
  log=path.join(root,"speech.log"),control=path.join(root,"mutate"),original=globalThis.fetch;
if(!file.startsWith(root+path.sep))throw Error("Unsafe render revision fixture");
let calls=0;
function record(data){fs.appendFileSync(log,JSON.stringify(data)+"\n");}
function change(){const s=fs.statSync(file);fs.utimesSync(file,s.atime,new Date(s.mtimeMs+10000));record({changedRevision:calls});fs.unlinkSync(control);}
globalThis.fetch=async (input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))throw Error("Unexpected external request in render revision test");
  if(!url.endsWith("/v1/audio/speech"))return original(input,opts);
  const n=++calls;record({speech:n});const response=await original(input,opts);
  if(response.ok&&fs.existsSync(control)) {
    const trigger=JSON.parse(fs.readFileSync(control,"utf8"));
    if(trigger.call===n) {
      if(trigger.when==="body"){
        const read=response.arrayBuffer.bind(response);response.arrayBuffer=async()=>{const bytes=await read();change();await delay(80);return bytes;};
      }else if(trigger.when==="headers"){change();await delay(80);}
    }
  }
  return response;
};

// Also exercise replacement after an exclusive WAV write but before receipt
// capture. Support the actual descriptor-based and old path-based forms.
const open=fs.openSync,close=fs.closeSync,write=fs.writeFileSync,targets=new Map(),dir=path.join(root,"data","takes");
const isTarget=p=>typeof p==="string"&&path.dirname(p)===dir&&p.endsWith(".wav");
fs.openSync=function(target,...args){const fd=open.call(this,target,...args);if(isTarget(target))targets.set(fd,target);return fd;};
fs.closeSync=function(fd){targets.delete(fd);return close.call(this,fd);};
fs.writeFileSync=function(target,...args){
  const result=write.call(this,target,...args),dest=isTarget(target)?target:targets.get(target);
  if(dest&&fs.existsSync(control)) {
    const trigger=JSON.parse(fs.readFileSync(control,"utf8"));
    if(trigger.call===calls&&["write","replaceOnly"].includes(trigger.when)) {
      fs.renameSync(dest,dest+".fixture-original");write.call(this,dest,"KEEP replacement sentinel",{flag:"wx"});
      record({racedPath:dest});
      if(trigger.when==="write")change();else fs.unlinkSync(control);
    }
  }
  return result;
};
