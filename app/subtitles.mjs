import {availableNativeMemory} from "./long-audio-stage.mjs";
import {constants as bufferLimits} from "node:buffer";
// Text-bearing native ASR segments only. Never infer timings from text,
// words, edits or a presumed model sample rate.
const maxSpans=20000,maxCueText=200000,maxBytes=2*1024*1024;
const fault=(message,status=422)=>Object.assign(Error(message),{status});
const unusable=()=>fault("Original recognition has no usable segment timestamps");
const mismatch=()=>fault("Original recognition timing does not match the recording",409);
export const subtitleFormats=Object.freeze({srt:"application/x-subrip;charset=utf-8",vtt:"text/vtt;charset=utf-8"});
function stamp(ms,separator){
  const hours=Math.floor(ms/3600000),minutes=Math.floor(ms/60000)%60,seconds=Math.floor(ms/1000)%60;
  return [hours,minutes,seconds].map(n=>String(n).padStart(2,"0")).join(":")+separator+String(ms%1000).padStart(3,"0");
}
function cueText(value,format,limit=maxCueText){
  // A blank line ends a cue. Collapse blank lines, retaining the actual
  // recognized words and punctuation; VTT treats markup as literal text.
  if(typeof value!=="string"||value.length>limit||!value.isWellFormed()||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))throw unusable();
  const clean=value.replace(/\r\n?/g,"\n").trim().replace(/\n(?:[^\S\n]*\n)+/g,"\n");
  if(!clean)throw unusable();
  return format==="vtt"?clean.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;"):clean;
}
export function rawSubtitleFile(record,{rate,frames},format){
  if(!Object.hasOwn(subtitleFormats,format))throw fault("Invalid subtitle format",400);
  if(!Number.isSafeInteger(rate)||rate<8000||rate>192000||!Number.isSafeInteger(frames)||frames<=0||record.sample_rate!==rate)throw mismatch();
  const spans=record.segments,long=record.longRecording===true,limit=long?Math.min(bufferLimits.MAX_STRING_LENGTH,Math.floor(availableNativeMemory()/8)):maxBytes;
  if(!Array.isArray(spans)||spans.length<1||spans.length>(long?frames:maxSpans))throw unusable();
  const parts=[];let size=0,lastFrame=0,lastMs=0;
  function append(value){const bytes=Buffer.from(value,"utf8");if((size+=bytes.length)>limit)throw fault("Subtitle export is too large");parts.push(bytes);}
  if(format==="vtt")append("WEBVTT\n\n");
  const separator=format==="srt"?",":".";
  for(const [index,span] of spans.entries()){
    const start=span?.start_sample,end=span?.end_sample;
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<lastFrame||end<=start||end>frames)throw unusable();
    const startMs=Math.round(start*1000/rate),endMs=Math.round(end*1000/rate);
    // SRT/VTT cannot represent a positive sub-millisecond interval that
    // rounds to zero. Reject the file rather than extend or move the cue.
    if(startMs<lastMs||endMs<=startMs)throw unusable();
    append(`${format==="srt"?`${index+1}\n`:""}${stamp(startMs,separator)} --> ${stamp(endMs,separator)}\n${cueText(span.text,format,long?limit:maxCueText)}\n\n`);
    lastFrame=end;lastMs=endMs;
  }
  return Buffer.concat(parts,size);
}
