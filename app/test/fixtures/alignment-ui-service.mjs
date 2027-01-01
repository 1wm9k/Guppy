// Real alignment Studio + SQLite, deliberately controlled native replies.
import {createServer} from "node:http";
import {database} from "../../database.mjs";
import {generationRecovery} from "../../tts/generation-recovery.mjs";
import {alignmentStudio} from "../../alignment.mjs";
import {alignmentWav} from "../../alignment-audio.mjs";
import {setTimeout as delay} from "node:timers/promises";
const root=process.argv[2],key="0123456789abcdef0fed",store=database(root),lock={busy:false,queued:()=>false},recovery=generationRecovery(store);
let ready=false,calls=0;const pending=[];
const studio=alignmentStudio({root,store,models:{active:()=>key,canAlignText:()=>ready&&!recovery.blocked(),engineId:()=>"fixture-align"},base:"http://fixture",lock,fetchImpl:(url,options)=>new Promise(resolve=>{calls++;pending.push({url,body:JSON.parse(options.body),resolve});})});
function reply(res,status,data){res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(data));}
async function body(req){const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString("utf8")||"{}");}
createServer(async(req,res)=>{try{
  const url=new URL(req.url,"http://127.0.0.1"),route=url.pathname;
  if(req.method==="GET"&&route==="/api/tools/alignment")return reply(res,200,studio.status());
  if(req.method==="GET"&&route==="/api/jobs-overview")return reply(res,200,store.jobsOverview({speech:[],files:[{task:"align",...studio.jobSnapshot()}],busy:lock.busy},url.searchParams));
  if(req.method==="GET"&&route==="/fixture/calls")return reply(res,200,{calls});
  if(req.method==="POST"&&route==="/fixture/model"){ready=(await body(req)).ready===true;return reply(res,200,{ready});}
  if(req.method==="POST"&&route==="/fixture/settle"){
    const {bad=false}=await body(req);if(pending.length!==1)throw Error("No controlled native request");
    const call=pending.shift(),reqBody=call.body.request,wav=alignmentWav(Buffer.from(reqBody.audio_base64,"base64"));
    const words=reqBody.text.trim().split(/\s+/).map((w,i)=>({word:w.replace(/[.!?]/g,""),start_sample:i*Math.round(wav.frames/4),end_sample:(i+1)*Math.round(wav.frames/4),confidence:0}));
    if(bad)words[0].end_sample=wav.frames+1;
    call.resolve(Response.json({text:reqBody.text,language:reqBody.language,words,timing:{wall_ms:2}}));
    for(let i=0;i<200&&lock.busy;i++)await delay(5);if(lock.busy)throw Error("Fixture did not settle");return reply(res,200,studio.status());
  }
  if(req.method==="POST"&&route.startsWith("/api/tools/alignment/")){const action=route.split("/").at(-1);if(!["upload","select","start","cancel"].includes(action))return reply(res,404,{error:"Unknown route"});return reply(res,200,studio[action](await body(req)));}
  reply(res,404,{error:"Unknown fixture route"});
}catch(e){reply(res,e.status||400,{error:e.message});}}).listen(Number(process.argv[3]),"127.0.0.1");
