// Controlled PCM only and explicit synthetic analysis receipts, persisted by
// the actual task services. No model weights, engines, voices or personal data.
import {database} from "../../database.mjs";
import {pcmWave} from "../../performance.mjs";
import {toolStudio} from "../../tools.mjs";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID} from "node:crypto";
const root=process.argv[2],store=database(root),key="0123456789abcdef0fed",lock={busy:false,queued:()=>false};
const models={active:()=>key,canDetectSpeech:()=>true,canDiarize:()=>true,engineId:()=>"technical-test"};
const rate=24000,duration=4,pcm=Buffer.alloc(rate*duration*4);
for(let i=0;i<rate*duration;i++){
  // Distinct deterministic stereo PCM levels, including silence, to expose
  // fabricated peaks, mono conversion or incorrect frame offsets.
  const level=[0,8192,16384,4096,12000,5000,2000,0][Math.floor(i/rate*2)];
  pcm.writeInt16LE(i%2?-level:level,i*4);pcm.writeInt16LE(i%3?-level/2:level/2,i*4+2);
}
const input=pcmWave(pcm,rate,2).toString("base64"),analysisFrames=16000*duration;
const normalize=async()=>({wav:pcmWave(Buffer.alloc(analysisFrames*2),16000),frames:analysisFrames});
const result={};
for(const kind of ["vad","diar"]){
  const first=kind==="vad"?{segments:[{start_sample:4001,end_sample:16001},{start_sample:28000,end_sample:40000}]}:{speaker_turns:[
    {speaker_id:"speaker_1",start_sample:12000,end_sample:28000},
    {speaker_id:"speaker_0",start_sample:4001,end_sample:16001},
    {speaker_id:"speaker_0",start_sample:32000,end_sample:44000},
    {speaker_id:"speaker_7",start_sample:13000,end_sample:21000}
  ]};
  const studio=toolStudio({root,store,models,base:"http://controlled-local-fixture",lock,kind,normalize,fetchImpl:async()=>Response.json(first)});
  const action=(method,fields)=>studio[method]({...fields,draftToken:studio.status().draftToken});
  const owner=action("upload",{name:kind+" stereo technical.wav",audio:input}).source;
  action("start",{modelKey:key,sourceId:owner.id});
  for(let i=0;i<200&&lock.busy;i++)await delay(5);
  const completed=studio.status().result;if(!completed)throw Error(kind+" fixture failed");
  const alternate={...completed,id:randomUUID(),time:completed.time+1,...(kind==="vad"?{segments:[{start_sample:18000,end_sample:26000}]}:{speaker_turns:[{speaker_id:"speaker_2",start_sample:18000,end_sample:26000}]})};
  store.save("tool-results",alternate);
  const empty={...completed,id:randomUUID(),time:completed.time+2,...(kind==="vad"?{segments:[]}:{speaker_turns:[]})};
  store.save("tool-results",empty);
  const many={...completed,id:randomUUID(),time:completed.time+3,...(kind==="vad"?{segments:Array.from({length:205},(_,i)=>({start_sample:i*200,end_sample:i*200+100}))}:{speaker_turns:Array.from({length:205},(_,i)=>({start_sample:i*200,end_sample:i*200+100,speaker_id:"speaker_"+i%8}))})};store.save("tool-results",many);
  result[kind]={owner:owner.id,completed:completed.id,alternate:alternate.id,empty:empty.id,many:many.id};
}
console.log(JSON.stringify(result));
