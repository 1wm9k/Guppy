// Real restorationStudio/store/Jobs with a controlled native response.
// Short non-musical diagnostic PCM, not a model inference or audio quality test.
import {createServer} from "node:http";
import {randomUUID} from "node:crypto";
import {database} from "../../database.mjs";
import {restorationStudio} from "../../restoration.mjs";
import {pcmWave,turnAudio} from "../../performance.mjs";
import {setTimeout as delay} from "node:timers/promises";
import {seedJobs} from "./jobs-overview-state.mjs";
const root=process.argv[2],key="0123456789abcdef0fed";
const seeded=seedJobs(root,3),store=database(root),lock={busy:false,queued:()=>false};let ready=false;const pending=[];
store.config("toolDraft:conversion",{operation:"voice-conversion",sourceAId:seeded.files.simA.id,sourceBId:seeded.files.simB.id,job:{id:randomUUID(),state:"cancelled",time:Date.now(),modelKey:key,sourceAId:seeded.files.simA.id,sourceBId:seeded.files.simB.id}});
const studio=restorationStudio({root,store,models:{active:()=>key,canRestoreAudio:()=>ready,engineId:()=>"fixture-overtone"},base:"http://fixture",lock,fetchImpl:(url,options)=>new Promise(resolve=>pending.push({url,body:JSON.parse(options.body),resolve}))});
const fileKeys={asr:"asrDraft",vad:"toolDraft:vad",s2s:"toolDraft:isolation",diar:"toolDraft:diar",spk:"toolDraft:similarity",vc:"toolDraft:conversion"};
function overview(params){const files=Object.entries(fileKeys).map(([task,config])=>{const d=store.config(config);return {task,job:d?.job??null,resultId:d?.resultId??null,activeId:null};});return store.jobsOverview({speech:[],files:[...files,{task:"restore",...studio.jobSnapshot()}],busy:lock.busy},params);}
function reply(res,status,data){res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(data));}
async function body(req){const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString("utf8")||"{}");}
createServer(async(req,res)=>{try{
  const url=new URL(req.url,"http://127.0.0.1"),route=url.pathname;
  if(req.method==="GET"&&route==="/api/tools/restoration")return reply(res,200,studio.status());
  if(req.method==="GET"&&route==="/api/jobs-overview")return reply(res,200,overview(url.searchParams));
  if(req.method==="POST"&&route==="/fixture/model"){ready=(await body(req)).ready===true;return reply(res,200,{ready});}
  if(req.method==="POST"&&route==="/fixture/settle"){
    const {bad=false,silent=false}=await body(req);if(pending.length!==1)throw Error("No controlled native request");
    const call=pending.shift(),wav=turnAudio(Buffer.from(call.body.request.audio_base64,"base64")),frames=Math.round(wav.pcm.length/(2*wav.channels*wav.rate)*48000),pcm=Buffer.alloc(frames*4);
    for(let i=0;i<frames;i++){pcm.writeInt16LE(silent?0:(i%71<30?600:-400),i*4);pcm.writeInt16LE(silent?0:(i%83<30?300:-200),i*4+2);}
    const audio=pcmWave(pcm,48000,2).toString("base64");
    call.resolve(Response.json({audio,sample_rate:48000,channels:bad?1:2,timing:{wall_ms:2}}));
    for(let i=0;i<200&&lock.busy;i++)await delay(5);if(lock.busy)throw Error("Fixture did not settle");return reply(res,200,studio.status());
  }
  if(req.method==="POST"&&route.startsWith("/api/tools/restoration/")){
    const action=route.split("/").at(-1);if(!["upload","select","start","cancel"].includes(action))return reply(res,404,{error:"Unknown route"});return reply(res,200,studio[action](await body(req)));
  }
  reply(res,404,{error:"Unknown fixture route"});
}catch(e){reply(res,e.status||400,{error:e.message});}}).listen(Number(process.argv[3]),"127.0.0.1");
