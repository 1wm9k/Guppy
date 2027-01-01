// Real file-tool services and SQLite; only native replies are controlled.
import {createServer} from "node:http";
import {database} from "../../database.mjs";
import {toolStudio} from "../../tools.mjs";
import {isolationStudio} from "../../isolation.mjs";
import {similarityStudio} from "../../similarity.mjs";
import {pcmWave} from "../../performance.mjs";
import {setTimeout as delay} from "node:timers/promises";
const root=process.argv[2],store=database(root),lock={busy:false,queued:()=>false},key="1234567890abcdef1234";
const vector=Buffer.alloc(1024);vector.writeFloatLE(1,0);
const replies={vad:{segments:[{start_sample:100,end_sample:4000}]},diar:{speaker_turns:[{speaker_id:"speaker_0",start_sample:100,end_sample:4000}]},s2s:{audio:pcmWave(Buffer.alloc(96000,1),48000).toString("base64"),sample_rate:48000,channels:1},spk:{artifacts:[{id:"speaker_embedding",kind:"speaker_embedding",meta:{mime:"application/octet-stream",extension:"f32",source_family:"wespeaker",embedding_dim:"256",normalization:"l2"},payload:vector.toString("base64")}]}};
let calls=0;const pending=[];
const opts=kind=>({root,store,lock,models:{active:()=>key,canDetectSpeech:()=>true,canDiarize:()=>true,canIsolateVoice:()=>true,canCompareVoices:()=>true,engineId:()=>"fixture"},base:"http://fixture",fetchImpl:()=>new Promise(resolve=>{calls++;pending.push({kind,resolve});})});
const services={vad:toolStudio(opts("vad")),diar:toolStudio({...opts("diar"),kind:"diar"}),s2s:isolationStudio(opts("s2s")),spk:similarityStudio(opts("spk"))};
const routes={"/api/tools":"vad","/api/tools/isolation":"s2s","/api/tools/diarization":"diar","/api/tools/similarity":"spk"};
function reply(res,status,data){res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(data));}
async function body(req){const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString("utf8")||"{}");}
createServer(async(req,res)=>{try{
 const u=new URL(req.url,"http://127.0.0.1"),route=u.pathname;
 if(req.method==="GET"&&route==="/fixture/calls")return reply(res,200,{calls,pending:pending.length});
 if(req.method==="GET"&&route==="/api/jobs-overview")return reply(res,200,store.jobsOverview({speech:[],files:Object.entries(services).map(([task,api])=>({task,...api.jobSnapshot()})),busy:lock.busy},u.searchParams));
 if(req.method==="POST"&&route==="/fixture/settle"){
   const {bad=false}=await body(req);if(pending.length!==1)throw Error("No controlled request");
   let current=pending.shift();current.resolve(bad?Response.json({error:{message:"Controlled failure"}},{status:500}):Response.json(replies[current.kind]));
   for(let i=0;i<200&&lock.busy;i++){if(pending.length){current=pending.shift();current.resolve(Response.json(replies[current.kind]));}await delay(5);}
   if(lock.busy)throw Error("Controlled request did not settle");return reply(res,200,{calls});
 }
 for(const prefix of Object.keys(routes).sort((a,b)=>b.length-a.length)){
   const api=services[routes[prefix]];
   if(req.method==="GET"&&route===prefix)return reply(res,200,api.status());
   if(req.method==="POST"&&route.startsWith(prefix+"/")){const action=route.slice(prefix.length+1);if(["upload","select","start","cancel"].includes(action))return reply(res,200,api[action](await body(req)));}
 }
 reply(res,404,{error:"Unknown fixture route"});
}catch(e){reply(res,e.status||400,{error:e.message});}}).listen(Number(process.argv[3]),"127.0.0.1");
