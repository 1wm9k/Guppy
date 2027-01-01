// Real persisted local owners from existing services, controlled technical
// PCM/results only. No weights, inference, protected music or external I/O.
import {database} from "../../database.mjs";
import {seedJobs} from "./jobs-overview-state.mjs";
import {pcmWave} from "../../performance.mjs";
import {conversionStudio} from "../../conversion.mjs";
import {separationStudio} from "../../separation.mjs";
import {restorationStudio} from "../../restoration.mjs";
import {alignmentStudio} from "../../alignment.mjs";
import {toolStudio} from "../../tools.mjs";
import {setTimeout as delay} from "node:timers/promises";
const root=process.argv[2],key="0123456789abcdef0fed";
seedJobs(root,0);const store=database(root),lock={busy:false,queued:()=>false};
function waveform(rate,channels=1,silent=false){
  const pcm=Buffer.alloc(rate*2*channels);
  for(let i=0;i<rate;i++)for(let ch=0;ch<channels;ch++){
    // Four exact amplitude steps make fake/normalized peaks detectable.
    const level=silent?0:[0,8192,16384,4096][Math.min(3,Math.floor(i/rate*4))];
    pcm.writeInt16LE((i%2?-1:1)*level*(ch===0?1:.5),(i*channels+ch)*2);
  }
  return pcmWave(pcm,rate,channels);
}
const input=waveform(16000).toString("base64"),out=waveform(16000).toString("base64");
const model={active:()=>key,canDetectSpeech:()=>true,canConvertVoice:()=>true,canSeparateSpeech:()=>true,canRestoreAudio:()=>true,canAlignText:()=>true,engineId:()=>"layout-technical"};
const common={root,store,models:model,base:"http://fixture",lock};
const action=(studio,method,fields)=>studio[method]({...fields,draftToken:studio.status().draftToken});
async function settled(studio){for(let i=0;i<200&&lock.busy;i++)await delay(5);const s=studio.status();if(lock.busy||!s.result)throw Error("Fixture did not publish: "+s.draft?.job?.error);return s.result;}
const vad=toolStudio({...common,fetchImpl:async()=>Response.json({sample_rate:16000,segments:[{start_sample:4000,end_sample:8000},{start_sample:8500,end_sample:12000}]})});
const vadInput=action(vad,"upload",{name:"VAD technical.wav",audio:input}).source;action(vad,"start",{modelKey:key,sourceId:vadInput.id});await settled(vad);
const conversion=conversionStudio({...common,fetchImpl:async()=>Response.json({audio:out,sample_rate:16000,channels:1})});
const a=action(conversion,"upload",{slot:"a",name:"Original technical.wav",audio:input}).sourceA;
const b=action(conversion,"upload",{slot:"b",name:"Reference technical.wav",audio:input}).sourceB;
action(conversion,"start",{modelKey:key,sourceAId:a.id,sourceBId:b.id,seed:42});await settled(conversion);
const separation=separationStudio({...common,fetchImpl:async()=>Response.json({named_audio_outputs:[{id:"speaker_1",audio:out,sample_rate:16000,channels:1},{id:"speaker_2",audio:waveform(16000,1,true).toString("base64"),sample_rate:16000,channels:1}]})});
const sep=action(separation,"upload",{name:"Mixed technical.wav",audio:input}).source;action(separation,"start",{modelKey:key,sourceId:sep.id});await settled(separation);
const restoration=restorationStudio({...common,fetchImpl:async()=>Response.json({audio:waveform(48000,2).toString("base64"),sample_rate:48000,channels:2})});
const restore=action(restoration,"upload",{name:"Bandwidth test.wav",audio:input}).source;action(restoration,"start",{modelKey:key,sourceId:restore.id});await settled(restoration);
const text="Local technical signal only.",words=text.split(" ").map((word,i)=>({word:word.replace(".",""),start_sample:i*4000,end_sample:(i+1)*4000,confidence:0}));
const alignment=alignmentStudio({...common,fetchImpl:async()=>Response.json({text,language:"en",words})});
const align=action(alignment,"upload",{name:"Alignment technical.wav",audio:input}).source;action(alignment,"start",{modelKey:key,sourceId:align.id,text,language:"en"});await settled(alignment);
console.log(JSON.stringify({conversion:a.id,separation:sep.id,restoration:restore.id,alignment:align.id}));
