// Real separate Node/SQLite context, no native engine/model or external calls.
import {database} from "../../database.mjs";
import {pcmWave} from "../../performance.mjs";
import {toolStudio} from "../../tools.mjs";
import {setTimeout as delay} from "node:timers/promises";
const root=process.argv[2],store=database(root),lock={busy:false,queued:()=>false},key="1234567890abcdef1234";let resolveReply;
const api=toolStudio({root,store,lock,models:{active:()=>key,canDetectSpeech:()=>true,engineId:()=>"fixture"},base:"http://fixture",fetchImpl:()=>new Promise(resolve=>{resolveReply=resolve;})});
const a=api.upload({name:"Own synthetic original.wav",audio:pcmWave(Buffer.alloc(32000,1),16000).toString("base64"),draftToken:api.status().draftToken}).source;
async function start(){const result=api.start({modelKey:key,sourceId:a.id,draftToken:api.status().draftToken});for(let i=0;i<200&&!resolveReply;i++)await delay(5);if(!resolveReply)throw Error("No controlled request");process.send({kind:"running",id:result.draft.job.id});}
process.on("message",async ({action})=>{
  if(action==="finish"){const r=resolveReply;resolveReply=null;r(Response.json({segments:[{start_sample:100,end_sample:4000}]}));for(let i=0;i<200&&lock.busy;i++)await delay(5);process.send({kind:"ready",id:api.status().result.id});}
  if(action==="start")await start();
  if(action==="cancel"){const state=api.status();api.cancel({id:state.activeJob.id,draftToken:state.draftToken});process.send({kind:"cancelling",id:state.activeJob.id});}
  if(action==="exit")process.exit(0);
});
await start();
