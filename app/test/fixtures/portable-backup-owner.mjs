// A distinct process owns a real durable production job. Only the native
// response is controlled; these fixtures never load a model or use a network.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {createInterface} from "node:readline";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../../database.mjs";
import {alignmentStudio} from "../../alignment.mjs";
import {generationQueue} from "../../queue.mjs";
import {generationRecovery} from "../../tts/generation-recovery.mjs";
import {pcmWave} from "../../performance.mjs";

const [task,root]=process.argv.slice(2),store=database(root),key="1234567890abcdef1234",lock={busy:false,queued:()=>false};
const timeout=async predicate=>{for(let i=0;i<500;i++){if(predicate())return;await delay(20);}throw Error("Owner fixture timed out");};
let release,settle;
const send=process.send?message=>process.send(message):message=>console.log(JSON.stringify(message));
if(task==="alignment"){
  const studio=alignmentStudio({root,store,models:{active:()=>key,canAlignText:()=>true,engineId:()=>"fixture"},base:"http://127.0.0.1",lock,fetchImpl:()=>new Promise(r=>release=r)});
  const text="Тест речи.",language="ru",audio=pcmWave(Buffer.alloc(32000,1),16000);
  const u=studio.upload({name:"Reference.wav",audio:audio.toString("base64"),draftToken:studio.status().draftToken});
  studio.start({modelKey:key,sourceId:u.source.id,text,language,draftToken:u.draftToken});
  await timeout(()=>!!release);
  settle=async()=>{release(Response.json({text,language,words:[{word:"Тест",start_sample:100,end_sample:4000,confidence:0},{word:"речи",start_sample:4000,end_sample:9000,confidence:0}],timing:{wall_ms:2}}));
    await timeout(()=>!lock.busy);const s=studio.status();return {state:s.draft.job.state,result:s.result?.id};};
  send({stage:"running",job:store.config("toolDraft:alignment").job,source:u.source.id});
}else if(task==="tts"){
  const workspace=store.bootstrap({ru:false}).items[0].id,id=randomUUID(),recovery=generationRecovery(store,{external:true});
  const models={status:async()=>({phase:"ready"}),canRender:()=>true,streaming:()=>false};
  const render=async(body,_emit,_trial,_ref,commit)=>{await new Promise(r=>release=r);const item={id:randomUUID(),time:Date.now(),lines:body.lines,metrics:{duration:1,elapsed:1,rtf:1}};
    fs.mkdirSync(path.join(root,"takes"),{recursive:true});fs.writeFileSync(path.join(root,"takes",item.id+".wav"),pcmWave(Buffer.alloc(48000,1),24000));return commit(item);};
  generationQueue(store,models,render,lock,{recovery}).submit({id,workspace,body:{lines:[{text:"Controlled"}]},copies:1,first:null,dest:"result",interruptible:true});
  await timeout(()=>!!release);
  settle=async()=>{release();await timeout(()=>store.readJob(id).state==="done");return {state:store.readJob(id).state,result:store.readJob(id).results[0].id};};
  send({stage:"running",job:store.readJob(id),lease:store.readGenerationRecovery()});
}else throw Error("Unknown fixture");
const receive=async m=>{if(m==="settle"){const result=await settle();send({stage:"settled",...result});}};
if(process.send)process.on("message",receive);else createInterface({input:process.stdin}).on("line",receive);
