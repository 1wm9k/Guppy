import fs from "node:fs";
import {createHash} from "node:crypto";
const original=globalThis.fetch,sha=bytes=>createHash("sha256").update(bytes).digest("hex"),log=process.env.GUPPY_TEST_CONVERSION_LOG;
globalThis.fetch=async (input,opts={})=>{
  const url=typeof input==="string"?input:input?.url;
  if(log&&url?.endsWith("/v1/tasks/run")&&typeof opts.body==="string"){
    const body=JSON.parse(opts.body),req=body.request;
    if(req?.voice_ref&&req.audio_base64)fs.appendFileSync(log,JSON.stringify({model:body.model,keys:Object.keys(req).sort(),seed:req.options?.seed,options:Object.keys(req.options||{}),sourceSha:sha(Buffer.from(req.audio_base64,"base64")),refSha:sha(fs.readFileSync(req.voice_ref)),ref:req.voice_ref})+"\n");
  }
  return original(input,opts);
};
