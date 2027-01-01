import {recordingId} from "./asr-source.mjs";
import {riffMaxBytes} from "./long-wav.mjs";
import {alignmentMin,alignmentMax,alignmentOptions,alignmentText,alignmentDetails,completeAlignmentWords} from "./alignment-audio.mjs";
export const alignmentOperation="forced-alignment",alignmentFamily="qwen3_forced_aligner",alignmentVariant="0.6B",alignmentTask="align";
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),time=t=>Number.isSafeInteger(t)&&t>=0;
const fields=(x,keys)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).every(k=>keys.includes(k));
export function alignmentReceipt(item){
  if(!recordingId(item?.id)||item.operation!==alignmentOperation||!Number.isSafeInteger(item.size)||item.size<44||item.size>riffMaxBytes||typeof item.sha!=="string"||!/^[a-f0-9]{64}$/.test(item.sha)||
    !Number.isInteger(item.rate)||item.rate<8000||item.rate>192000||![1,2].includes(item.channels)||!Number.isSafeInteger(item.frames)||
    item.frames<alignmentMin*item.rate||item.frames>alignmentMax*item.rate||item.duration!==item.frames/item.rate||item.size<44+item.frames*item.channels*2)return null;
  return {id:item.id,size:item.size,sha:item.sha,rate:item.rate,channels:item.channels,frames:item.frames,duration:item.duration};
}
export function alignmentSource(item){return !!alignmentReceipt(item)&&fields(item,["id","operation","name","time","size","sha","rate","channels","frames","duration"])&&typeof item.name==="string"&&item.name.length>0&&item.name.length<=200&&time(item.time);}
export function alignmentLineage(result,source){
  if(!alignmentSource(source)||!fields(result,["id","task","operation","family","variant","modelKey","sourceId","sourceName","sourceReceipt","text","language","textSha","options","time","analysisFrames","analysis_sample_rate","timestamp_rate_source","words","sample_rate","timing","wordCoverage"])||
    !recordingId(result.id)||result.id===source.id||result.task!==alignmentTask||result.operation!==alignmentOperation||result.family!==alignmentFamily||result.variant!==alignmentVariant||
    typeof result.modelKey!=="string"||!/^[a-f0-9]{20}$/.test(result.modelKey)||result.sourceId!==source.id||result.sourceName!==source.name||!equal(result.sourceReceipt,alignmentReceipt(source))||
    !equal(result.options,alignmentOptions)||!time(result.time)||result.analysisFrames!==source.frames||result.analysis_sample_rate!==source.rate||result.timestamp_rate_source!=="original-input")return false;
  try{
    if(alignmentText(result.text,result.language).textSha!==result.textSha)return false;
    const raw={text:result.text,language:result.language,words:result.words,...(result.sample_rate===undefined?{}:{sample_rate:result.sample_rate}),...(result.timing===undefined?{}:{timing:result.timing})};
    const checked=alignmentDetails(raw,source,result.text,result.language);
    return (result.wordCoverage===undefined||result.wordCoverage==="full-transcript"&&completeAlignmentWords(checked.words,result.text))&&equal(checked.words,result.words)&&checked.sample_rate===result.sample_rate&&equal(checked.timing,result.timing);
  }catch{return false;}
}
