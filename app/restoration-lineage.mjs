import {riffMaxBytes} from "./long-wav.mjs";
import {recordingId} from "./asr-source.mjs";
import {restorationMin,restorationMax,restorationRate,restorationOptions,validRestorationSource} from "./restoration-audio.mjs";
export const restorationOperation="audio-restoration",restorationFamily="overtone",restorationVariant="Small",restorationTask="s2s";
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),time=t=>Number.isSafeInteger(t)&&t>=0;
const fields=(x,keys)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.includes(k));
export function restorationReceipt(item){
  if(!recordingId(item?.id)||item.operation!==restorationOperation||!Number.isSafeInteger(item.size)||item.size<44||item.size>riffMaxBytes||typeof item.sha!=="string"||!/^[a-f0-9]{64}$/.test(item.sha)||!Number.isInteger(item.rate)||item.rate<8000||item.rate>192000||![1,2].includes(item.channels)||typeof item.duration!=="number"||!Number.isFinite(item.duration)||item.duration<=0||Math.abs(item.duration*item.rate-Math.round(item.duration*item.rate))>1e-6||item.size<44+Math.round(item.duration*item.rate)*item.channels*2)return null;
  return {id:item.id,size:item.size,sha:item.sha,rate:item.rate,channels:item.channels,duration:item.duration};
}
export function restorationSource(item){const r=restorationReceipt(item);return !!r&&validRestorationSource({frames:Math.round(r.duration*r.rate),rate:r.rate})&&fields(item,["id","operation","name","time","size","sha","rate","channels","duration"])&&typeof item.name==="string"&&item.name.length>0&&item.name.length<=200&&time(item.time);}
// Exact single physical output owner and source receipt; native task is s2s,
// never conflated with voice-isolation by the operation or workspace key.
export function restorationLineage(result,source,output){
  if(!restorationSource(source)||!fields(result,["id","task","operation","family","variant","modelKey","sourceId","sourceName","sourceReceipt","options","time","output","timing"])||!recordingId(result.id)||result.id===source.id||result.task!==restorationTask||result.operation!==restorationOperation||result.family!==restorationFamily||result.variant!==restorationVariant||typeof result.modelKey!=="string"||!/^[a-f0-9]{20}$/.test(result.modelKey)||result.sourceId!==source.id||result.sourceName!==source.name||!equal(result.sourceReceipt,restorationReceipt(source))||!equal(result.options,restorationOptions)||!time(result.time))return false;
  if(result.timing!==undefined&&(!fields(result.timing,["wall_ms"])||typeof result.timing.wall_ms!=="number"||!Number.isFinite(result.timing.wall_ms)||result.timing.wall_ms<0))return false;
  const r=restorationReceipt(output);
  if(!r||!fields(output,["id","operation","time","size","sha","rate","channels","duration"])||r.id!==result.id||output.time!==result.time||r.rate!==restorationRate||r.channels!==2||r.size!==44+Math.round(r.duration*restorationRate)*4||Math.abs(Math.round(r.duration*restorationRate)-Math.round(source.duration*source.rate)*restorationRate/source.rate)>1||!equal(output,result.output))return false;
  return true;
}
