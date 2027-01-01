import {recordingId} from "./asr-source.mjs";
import {riffMaxBytes} from "./long-wav.mjs";
export const conversionOperation="voice-conversion";
export const conversionFamily="meanvc2";
export const conversionVariant="120ms-40ms";
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const validSeed=seed=>Number.isSafeInteger(seed)&&seed>=0&&seed<=0xffffffff;
export function conversionReceipt(item){
  if(!recordingId(item?.id)||item.operation!==conversionOperation||!Number.isSafeInteger(item.size)||item.size<=0||item.size>riffMaxBytes||typeof item.sha!=="string"||!/^[a-f0-9]{64}$/.test(item.sha)||!Number.isInteger(item.rate)||item.rate<8000||item.rate>192000||![1,2].includes(item.channels)||typeof item.duration!=="number"||!Number.isFinite(item.duration)||item.duration<=0||!Number.isSafeInteger(Math.round(item.duration*item.rate))||Math.abs(item.duration-Math.round(item.duration*item.rate)/item.rate)>1e-10||item.size<44+Math.round(item.duration*item.rate)*item.channels*2)return null;
  return {id:item.id,size:item.size,sha:item.sha,rate:item.rate,channels:item.channels,duration:item.duration};
}
// All projections must use the exact registered result, physical owner, and
// both original metadata receipts; no optional or inferred source identity.
export function conversionLineage(output,result,a,b){
  const r=conversionReceipt(output),ar=conversionReceipt(a),br=conversionReceipt(b);
  return !!r&&!!ar&&!!br&&r.rate===16000&&r.channels===1&&ar.duration>=0.5&&br.duration>=0.5&&Math.abs(r.duration-ar.duration)<=0.5&&r.duration>=ar.duration/2&&
    result?.id===r.id&&result.task==="vc"&&result.operation===conversionOperation&&result.family===conversionFamily&&result.variant===conversionVariant&&typeof result.modelKey==="string"&&/^[a-f0-9]{20}$/.test(result.modelKey)&&validSeed(result.seed)&&result.sourceAId===ar.id&&result.sourceBId===br.id&&equal(result.sourceAReceipt,ar)&&equal(result.sourceBReceipt,br)&&equal(result.output,output);
}
