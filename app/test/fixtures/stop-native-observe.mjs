// Test-only observation of the exact native HTTP transport, no private text.
import http from "node:http";
import fs from "node:fs";
const log=process.env.GUPPY_TEST_STOP_NATIVE_LOG,request=http.request;let index=0;
http.request=function(input,opts,callback){
  const url=input instanceof URL?input:typeof input==="string"?new URL(input):null;
  if(!log||!url||url.hostname!=="127.0.0.1"||url.pathname!=="/v1/audio/speech")return request.call(this,input,opts,callback);
  const id=++index,record=data=>fs.appendFileSync(log,JSON.stringify({id,time:Date.now(),...data})+"\n");
  const req=request.call(this,input,opts,res=>{record({event:"response",status:res.statusCode});callback?.(res);res.on("end",()=>record({event:"complete",complete:res.complete}));});
  req.on("finish",()=>record({event:"sent"}));req.on("error",()=>record({event:"error"}));return req;
};
