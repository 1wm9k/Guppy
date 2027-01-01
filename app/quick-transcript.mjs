import {fork} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import os from "node:os";
import {uploadedWav} from "./asr.mjs";
import {quickChildEnv,createQuickScratch,cleanupQuickScratch,retainQuickScratch} from "./quick-transcript-worker.mjs";
import {setTimeout as delay} from "node:timers/promises";
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const workerFile=fileURLToPath(new URL("./quick-transcript-worker.mjs",import.meta.url));
const posix=process.platform!=="win32";
const unsafe=()=>Object.assign(fault("Quick transcript cleanup failed",409),{ownershipUnconfirmed:true});
async function groupStopped(id){
  // Read only: never signal a remembered PID or group from this supervisor.
  // The in-group guardian performs the kill while its group is still owned.
  for(let i=0;i<200;i++){try{process.kill(-id,0);}catch(e){if(e.code==="ESRCH")return true;return false;}await delay(25);}
  return false;
}
export function runQuickTranscriptWorker(job,signal){
  signal.throwIfAborted();return new Promise((resolve,reject)=>{
    let scratch,retained,worker;
    try{scratch=createQuickScratch();retained=retainQuickScratch(scratch);worker=fork(workerFile,[],{execArgv:[],serialization:"advanced",stdio:["ignore","ignore","pipe","ipc"],env:quickChildEnv(process.cwd()),windowsHide:true,detached:true});}
    catch(e){
      try{if(scratch){cleanupQuickScratch(scratch);if(retained&&!retained.unlinked())throw unsafe();}}
      catch{return reject(unsafe());}finally{retained?.close();}
      return reject(e?.code==="cleanup"?unsafe():fault("Quick transcript failed"));
    }
    worker.stderr?.resume();let reply,error,finished=false,watchdog,grace;
    const finish=async(code,crashed=false)=>{
      if(finished)return;finished=true;clearTimeout(watchdog);clearTimeout(grace);signal.removeEventListener("abort",cancel);
      // A detached POSIX worker is an isolated session; after its exit, its
      // group must actually disappear before we trust cleanup or release the
      // shared engine lock. On Windows we don't claim a crash-safe kill from
      // libuv's optional Job Object: unproved abrupt exits fail closed.
      const id=worker.pid;
      try{
        if(id&&(posix?!await groupStopped(id):crashed||code!==0||!reply))throw unsafe();
        cleanupQuickScratch(scratch);if(!retained.unlinked())throw unsafe();
      }catch{return reject(unsafe());}finally{retained.close();}
      if(signal.aborted)return reject(fault("Quick transcript cancelled",409));
      if(error||code!==0||!reply)return reject(error||fault("Quick transcript failed"));
      if(reply.error){const message={cancelled:"Quick transcript cancelled",timeout:"Quick transcript timed out",runtime:"Quick transcript runtime unavailable",changed:"Quick transcript files changed",cleanup:"Quick transcript cleanup failed","invalid-result":"Quick transcript invalid result"}[reply.error]||"Quick transcript failed";return reject(fault(message,409));}
      if(typeof reply.text!=="string"||reply.text.length>4000)return reject(fault("Quick transcript invalid result"));resolve(reply.text);
    };
    const cancel=()=>{
      try{if(worker.connected)worker.send({type:"cancel"},()=>{});}catch{}
      watchdog??=setTimeout(()=>{if(worker.exitCode===null&&worker.signalCode===null)try{worker.kill("SIGKILL");}catch{};grace=setTimeout(()=>{if(!finished){finished=true;signal.removeEventListener("abort",cancel);retained.close();reject(unsafe());}},10000);},5000);
    };
    signal.addEventListener("abort",cancel,{once:true});
    worker.on("message",message=>{if(!reply)reply=message;else error=fault("Quick transcript failed");});
    worker.once("error",()=>{error=fault("Quick transcript failed");cancel();});
    // An inherited stderr handle may remain open after an abnormal worker
    // exit. Observe exit independently; never wait forever on its close.
    worker.once("exit",(code,sig)=>{if(sig||code!==0)void finish(code,true);});
    worker.once("close",code=>void finish(code,code!==0));
    try{worker.send({type:"run",job:{...job,scratch}},err=>{if(err){error=fault("Quick transcript failed");cancel();}});}catch{error=fault("Quick transcript failed");cancel();}
    if(signal.aborted)cancel();
  });
}
export function quickTranscriptService({models,setup,lock,recovery=()=>false,generationBlocked=()=>false,runWorker=runQuickTranscriptWorker,freeMemory=os.freemem}){
  let running=false,ownershipUnconfirmed=false;
  const blocked=()=>{try{return !!generationBlocked();}catch{return true;}},generationFault=()=>fault("Quick transcript unavailable: generation-recovery",409);
  function status(){
    if(ownershipUnconfirmed)return {available:false,reason:"cleanup-required"};
    if(blocked())return {available:false,reason:"generation-recovery"};
    let runtime,model;try{runtime=setup.quickCliStatus();if(!runtime.available)return runtime;model=models.quickAsrStatus();if(!model.available)return model;}catch{return {available:false,reason:"runtime-required"};}
    if(recovery())return {available:false,reason:"recovery"};
    if(running||lock.busy||lock.queued())return {available:false,reason:"busy"};
    if(freeMemory()<512*1024*1024)return {available:false,reason:"memory"};
    return {available:true};
  }
  async function transcribe(body,connectionSignal){
    if(!body||Object.keys(body).some(k=>!["audio","language"].includes(k))||!["ru","en","uk"].includes(body.language))throw fault("Choose Russian, English or Ukrainian");
    let input;try{input=uploadedWav(body.audio);if(input.duration>30||input.bytes.length>25_000_000)throw Error();}catch{throw fault("Choose a PCM16 WAV up to 30 seconds and 25 MB");}
    const availability=status();if(!availability.available)throw fault("Quick transcript unavailable: "+availability.reason,409);
    // Shared lock covers verification, child lifetime AND exact cleanup.
    // Existing queue and primary runtime remain unchanged, not auto-loaded.
    running=true;lock.busy=true;
    const signal=connectionSignal?AbortSignal.any([connectionSignal,AbortSignal.timeout(120000)]):AbortSignal.timeout(120000);
    try{
      signal.throwIfAborted();let runtime,model;
      try{runtime=await setup.verifyQuickCli(signal);model=await models.verifyQuickAsr(signal);}catch{throw fault("Quick transcript files changed",409);}
      await runtime.ensure(signal);model.ensure();signal.throwIfAborted();if(blocked())throw generationFault();
      const text=await runWorker({cli:runtime.cli,cliSha:runtime.sha,model:model.file,modelSha:model.sha,modelSize:model.size,audio:input.bytes,language:body.language,threads:Math.max(1,Math.min(4,os.availableParallelism()))},signal);
      await runtime.ensure(signal);model.ensure();signal.throwIfAborted();if(blocked())throw generationFault();
      if(typeof text!=="string"||text.length>4000||text.includes("\u0000"))throw fault("Quick transcript invalid result");
      return {text,language:body.language,sourceSha:createHash("sha256").update(input.bytes).digest("hex")};
    }catch(e){if(e?.ownershipUnconfirmed){ownershipUnconfirmed=true;throw fault("Quick transcript unavailable: cleanup-required",409);}if(signal.aborted)throw fault(connectionSignal?.aborted?"Quick transcript cancelled":"Quick transcript timed out",409);
      if(e?.message==="Quick transcript unavailable: generation-recovery")throw generationFault();
      if(typeof e?.message==="string"&&/^(?:Quick transcript (?:failed|files changed|runtime unavailable|cleanup failed|invalid result|cancelled|timed out))$/.test(e.message))throw fault(e.message,409);
      throw fault("Quick transcript failed",409);
    }finally{running=false;if(!ownershipUnconfirmed)lock.busy=false;}
  }
  return {status,transcribe};
}
