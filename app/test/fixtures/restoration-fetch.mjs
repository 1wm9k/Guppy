import fs from "node:fs";
import {createHash} from "node:crypto";
const original=globalThis.fetch,hash=b=>createHash("sha256").update(b).digest("hex"),log=process.env.GUPPY_TEST_RESTORATION_LOG;
// Native request observations only: no physical paths or audio/text payloads.
globalThis.fetch=(url,options)=>{
  const u=typeof url==="string"?url:url.url;
  if(log&&typeof options?.body==="string"&&/^http:\/\/127\.0\.0\.1:\d+\/v1\/(tasks\/run|models\/load|models\/unload)$/.test(u)){
    const value=JSON.parse(options.body),route=new URL(u).pathname;
    const event=route==="/v1/tasks/run"?{route,keys:Object.keys(value.request||{}).sort(),options:value.request?.options,sourceSha:hash(Buffer.from(value.request?.audio_base64||"","base64"))}:{route,family:value.family,task:value.task,mode:value.mode,package_id:value.package_id,hasPath:Object.hasOwn(value,"path")};
    fs.appendFileSync(log,JSON.stringify(event)+"\n");
  }
  return original(url,options);
};
