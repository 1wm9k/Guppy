// Actual engine, isolated Guppy native test. Record only speech/load payloads
// on loopback; never contact an external service or fetch model weights.
import fs from "node:fs";
const original=globalThis.fetch,log=process.env.GUPPY_TEST_COSY_LOG;
globalThis.fetch=async(input,opts={})=>{
  const url=typeof input==="string"?input:input.url;
  if(/^http:\/\/127\.0\.0\.1:\d+\//.test(url)){
    const route=new URL(url).pathname;
    if(log&&["/v1/models/load","/v1/audio/speech"].includes(route))fs.appendFileSync(log,JSON.stringify({route,body:JSON.parse(opts.body)})+"\n");
    return original(input,opts);
  }
  throw Error("Unexpected external request in offline CosyVoice3 mode fixture");
};
