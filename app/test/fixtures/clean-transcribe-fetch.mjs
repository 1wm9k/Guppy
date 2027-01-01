// Test-only proof of the actual local engine input/output and explicit
// load requests. No mock inference, external requests or model downloads.
import fs from "node:fs";
import {createHash} from "node:crypto";
import {turnAudio} from "../../performance.mjs";
const original=globalThis.fetch,log=process.env.GUPPY_TEST_RECIPE_LOG;
const sha=b=>createHash("sha256").update(b).digest("hex");
function receipt(bytes){const wav=turnAudio(bytes);return {sha:sha(bytes),bytes:bytes.length,rate:wav.rate,channels:wav.channels,frames:wav.pcm.length/(2*wav.channels)};}
const record=entry=>fs.appendFileSync(log,JSON.stringify(entry)+"\n");
globalThis.fetch=async (input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(!/^http:\/\/127\.0\.0\.1:\d+\//.test(url))throw Error("Unexpected external request in offline handoff fixture");
  if(url.endsWith("/v1/models/load")||url.endsWith("/v1/models/unload"))record({modelAction:url.endsWith("/load")?"load":"unload",request:opts.body?JSON.parse(opts.body):null});
  const response=await original(input,opts);
  if(url.endsWith("/v1/tasks/run")){
    const body=JSON.parse(opts.body),inputBytes=Buffer.from(body.request.audio_base64,"base64"),raw=await response.clone().json(),audio=typeof raw.audio==="string"?Buffer.from(raw.audio,"base64"):null;
    record({isolation:{model:body.model,input:receipt(inputBytes),output:audio?receipt(audio):null,sample_rate:raw.sample_rate,channels:raw.channels},status:response.status});
  }
  if(url.endsWith("/v1/audio/transcriptions/details")){
    const fields=opts.body,bytes=Buffer.from(await fields.get("file").arrayBuffer()),native=await response.clone().json();
    record({asr:{model:fields.get("model"),language:fields.get("language"),input:receipt(bytes),options:JSON.parse(fields.get("options"))},native,status:response.status});
  }
  return response;
};
