import {riffMaxBytes} from "./long-wav.mjs";
import {recordingId} from "./asr-source.mjs";
import {separationMin,separationMax,separationRate,separationLanes,separationOptions,separationLongOptions,validSeparationSource} from "./separation-audio.mjs";
export const separationOperation="speech-separation",separationFamily="mossformer2",separationVariant="SS-16K";
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),time=t=>Number.isSafeInteger(t)&&t>=0;
const fields=(x,keys)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.includes(k));
export function separationReceipt(item){
  if(!recordingId(item?.id)||item.operation!==separationOperation||!Number.isSafeInteger(item.size)||item.size<44||item.size>riffMaxBytes||typeof item.sha!=="string"||!/^[a-f0-9]{64}$/.test(item.sha)||!Number.isInteger(item.rate)||item.rate<8000||item.rate>192000||![1,2].includes(item.channels)||typeof item.duration!=="number"||!Number.isFinite(item.duration)||item.duration<=0||Math.abs(item.duration*item.rate-Math.round(item.duration*item.rate))>1e-6||item.size<44+Math.round(item.duration*item.rate)*item.channels*2)return null;
  return {id:item.id,size:item.size,sha:item.sha,rate:item.rate,channels:item.channels,duration:item.duration};
}
export function separationSource(item){const r=separationReceipt(item);return !!r&&validSeparationSource({frames:Math.round(r.duration*r.rate),rate:r.rate})&&fields(item,["id","operation","name","time","size","sha","rate","channels","duration"])&&typeof item.name==="string"&&item.name.length>0&&item.name.length<=200&&time(item.time);}
// Pair identity is independent from either physical WAV owner. Both exact
// rows and one original receipt must be present in the same DB snapshot.
// This validates metadata, not on-disk presence of either individual stem.
export function separationLineage(result,source,outputs){
  if(!separationSource(source)||!fields(result,["id","task","operation","family","variant","modelKey","sourceId","sourceName","sourceReceipt","options","time","outputs","timing"])||!recordingId(result.id)||result.id===source.id||result.task!=="sep"||result.operation!==separationOperation||result.family!==separationFamily||result.variant!==separationVariant||typeof result.modelKey!=="string"||!/^[a-f0-9]{20}$/.test(result.modelKey)||result.sourceId!==source.id||result.sourceName!==source.name||!equal(result.sourceReceipt,separationReceipt(source))||!equal(result.options,source.duration>separationMax||source.duration<separationMin||source.size>25*1024*1024?separationLongOptions:separationOptions)||!time(result.time)||!Array.isArray(result.outputs)||result.outputs.length!==2||!Array.isArray(outputs)||outputs.length!==2)return false;
  if(result.timing!==undefined&&(!fields(result.timing,["wall_ms"])||typeof result.timing.wall_ms!=="number"||!Number.isFinite(result.timing.wall_ms)||result.timing.wall_ms<0))return false;
  const ids=new Set([source.id,result.id]);let frames;
  for(let i=0;i<2;i++){
    const item=outputs[i],r=separationReceipt(item);
    if(!r||!fields(item,["id","operation","resultId","lane","time","size","sha","rate","channels","duration"])||ids.has(r.id)||item.resultId!==result.id||item.lane!==separationLanes[i]||item.time!==result.time||r.rate!==separationRate||r.channels!==1||r.size!==44+Math.round(r.duration*separationRate)*2||Math.abs(r.duration-source.duration)>1/separationRate+1e-9||frames!==undefined&&frames!==r.duration||!equal(item,result.outputs[i]))return false;
    ids.add(r.id);frames=r.duration;
  }
  return true;
}
