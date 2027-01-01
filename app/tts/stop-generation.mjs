import http from "node:http";
export const GENERATION_STOP_UNCONFIRMED="Generation stop could not be confirmed; check server";
export class GenerationStopped extends Error {
  constructor(){super("Stopped");this.name="GenerationStopped";this.code="JOB_STOPPED";}
}
export const throwIfGenerationStopped=signal=>{if(signal?.aborted)throw new GenerationStopped();};
// Only Guppy's own exact pinned managed offline audio.cpp uses this path.
// A TCP write-half close requests cancellation while keeping the read-half
// open for the real terminal HTTP response. Never use fetch abort as proof of
// native settlement; never close another request or an external server.
// Normal responses are the same PCM16 WAV/JSON bytes as the existing request.
const MAX_NATIVE_WAV=128*1024*1024,MAX_ERROR=64*1024;
export function managedOfflineSpeech(url,body,{stop,signal}={}){
  const target=new URL(url);
  if(target.protocol!=="http:"||target.hostname!=="127.0.0.1"||target.username||target.password||target.pathname!=="/v1/audio/speech"||target.search||target.hash)throw Error("Invalid managed speech endpoint");
  throwIfGenerationStopped(stop);signal?.throwIfAborted();const payload=JSON.stringify(body);
  return new Promise((resolve,reject)=>{
    let socket,sent=false,finished=false,response,fin=false,total=0,chunks=[];
    function cleanup(){stop?.removeEventListener("abort",requestStop);signal?.removeEventListener("abort",abort);}
    function fail(error){if(finished)return;finished=true;cleanup();reject(error);}
    function requestStop(){
      // Sending FIN before the full HTTP body is flushed would be a broken
      // request, not the native cancel-on-disconnect acknowledgement path.
      if(!sent||!socket||fin||finished)return;
      if(response){if(response.statusCode===200){chunks=[];total=0;}return;}
      if(socket.writable){try{fin=true;socket.end();}catch(e){req.destroy(e);}}
    }
    function abort(){req.destroy(signal.reason instanceof Error?signal.reason:Error("Native speech request interrupted"));}
    const req=http.request(target,{method:"POST",agent:false,headers:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload),Connection:"close"}},res=>{
      response=res;
      const limit=res.statusCode===200?MAX_NATIVE_WAV:MAX_ERROR;
      res.on("data",chunk=>{
        // If a non-cancellable model finished before the FIN took effect,
        // consume its response without retaining a cancelled WAV.
        if(stop?.aborted&&res.statusCode===200){chunks=[];total=0;return;}
        if((total+=chunk.length)>limit){req.destroy(Error("Native speech response is too large"));return;}
        chunks.push(chunk);
      });
      res.on("error",fail);res.on("aborted",()=>fail(Error("Native speech response interrupted")));
      res.on("end",()=>{
        if(finished)return;
        if(!res.complete){fail(Error("Native speech response interrupted"));return;}
        finished=true;cleanup();
        const status=res.statusCode,bytes=Buffer.concat(chunks,total);
        if(stop?.aborted&&status===499){
          // Source and actual CPU preflight show this is sent only after the
          // canceled run releases its native BusyGuard; unknown 499s fail.
          let error;try{error=JSON.parse(bytes.toString("utf8")).error;}catch{}
          if(error?.type!=="client_disconnected"){reject(Error(GENERATION_STOP_UNCONFIRMED));return;}
        }
        try{resolve(new Response([204,205,304].includes(status)?null:bytes,{status,headers:{"Content-Type":res.headers["content-type"]||"application/octet-stream"}}));}catch(e){reject(e);}
      });
    });
    req.on("socket",s=>{socket=s;});req.on("error",fail);req.on("finish",()=>{sent=true;if(stop?.aborted)requestStop();});
    stop?.addEventListener("abort",requestStop,{once:true});signal?.addEventListener("abort",abort,{once:true});
    if(signal?.aborted){abort();return;}req.end(payload);
  });
}
