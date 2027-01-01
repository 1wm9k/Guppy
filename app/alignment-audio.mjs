import {maxRecordingBytes,recordingHash} from "./asr-source.mjs";
import {pcmWave} from "./performance.mjs";

// Qwen's published standalone limit is one matched pair up to five
// minutes. The model's 8192 context positions include two timestamp
// placeholders per word plus audio/text tokens. Native tokenization decides
// the actual context usage; character count is not a token count.
export const alignmentMin=0.5,alignmentMax=300,alignmentMaxWords=4096,alignmentTextTransportBytes=37_000_000;
const alignable=text=>text.replace(/[^\p{L}\p{N}']/gu,"");
export function completeAlignmentWords(words,text){return Array.isArray(words)&&words.every(w=>typeof w.word==="string"&&w.word===alignable(w.word))&&words.map(w=>w.word).join("")===alignable(text);}
export function alignmentGeometry(audio){return Number.isSafeInteger(audio?.frames)&&audio.frames>=alignmentMin*audio.rate&&audio.frames<=alignmentMax*audio.rate&&Number.isInteger(audio.rate)&&audio.rate>=8000&&audio.rate<=192000&&[1,2].includes(audio.channels)&&audio.duration===audio.frames/audio.rate;}
export const alignmentLanguages=Object.freeze(["ru","en"]),alignmentOptions=Object.freeze({clamp_timestamps_to_audio:true});
const responseLimit=1024*1024;
const fault=message=>Object.assign(Error(message),{status:400});
const finite=n=>typeof n==="number"&&Number.isFinite(n);
const controls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
export function alignmentText(text,language){
  if(!alignmentLanguages.includes(language))throw fault("Choose Russian or English for alignment");
  if(typeof text!=="string"||Buffer.byteLength(text)>alignmentTextTransportBytes||
    controls.test(text)||text.isWellFormed?.()===false||!/[\p{L}\p{N}]/u.test(text))
    throw fault("Enter the known transcript for alignment");
  // ASCII whitespace is guaranteed to split the pinned RU/EN native
  // aligner words. Each non-empty alignable unit costs two timestamp slots;
  // reject only this provable lower bound, never a character-token guess.
  let units=0;for(const m of text.matchAll(/[^ \t\n\r]+/gu))if(alignable(m[0])&&++units>=alignmentMaxWords)throw fault("Transcript exceeds the alignment model context");
  return {text,language,textSha:recordingHash(Buffer.from(text,"utf8"))};
}
export function alignmentWav(bytes){
  const bad=()=>fault("Choose a valid PCM16 WAV file up to 25 MB");
  if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.length>maxRecordingBytes||bytes.toString("ascii",0,4)!=="RIFF"||bytes.toString("ascii",8,12)!=="WAVE"||bytes.readUInt32LE(4)!==bytes.length-8)throw bad();
  let fmt,pcm;
  for(let offset=12;offset<bytes.length;){
    if(offset+8>bytes.length)throw bad();
    const key=bytes.toString("ascii",offset,offset+4),size=bytes.readUInt32LE(offset+4),start=offset+8,end=start+size,next=end+(size%2);
    if(next>bytes.length)throw bad();
    if(key==="fmt "){if(fmt)throw bad();fmt=bytes.subarray(start,end);}
    else if(key==="data"){if(pcm)throw bad();pcm=bytes.subarray(start,end);}
    offset=next;
  }
  if(!fmt||fmt.length<16||!pcm||!pcm.length||fmt.readUInt16LE(0)!==1||fmt.readUInt16LE(14)!==16)throw bad();
  const channels=fmt.readUInt16LE(2),rate=fmt.readUInt32LE(4);
  if(![1,2].includes(channels)||rate<8000||rate>192000||fmt.readUInt16LE(12)!==channels*2||fmt.readUInt32LE(8)!==rate*channels*2||pcm.length%(channels*2))throw bad();
  const frames=pcm.length/(channels*2),duration=frames/rate;
  if(duration<alignmentMin||duration>alignmentMax)throw fault("Alignment requires a recording from 0.5 seconds to 5 minutes");
  return {bytes,pcm,rate,channels,frames,duration};
}
export function alignmentInput(payload){
  if(typeof payload!=="string"||payload.length>Math.ceil(maxRecordingBytes/3)*4||payload.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(payload))throw fault("Choose a valid PCM16 WAV file up to 25 MB");
  const bytes=Buffer.from(payload,"base64");
  if(bytes.length>maxRecordingBytes||bytes.toString("base64")!==payload)throw fault("Choose a valid PCM16 WAV file up to 25 MB");
  return alignmentWav(bytes);
}
// Only remove container-specific chunks in memory. Do not resample/downmix or
// alter any source PCM sample, so the pinned model returns original-clock offsets.
export function alignmentNativeWav(audio){return pcmWave(audio.pcm,audio.rate,audio.channels);}
export function alignmentDetails(raw,source,text,language){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!["text","language","words","timing","sample_rate"].includes(k))||
    raw.text!==text||raw.language!==language||!Number.isSafeInteger(source?.frames)||source.frames<1||!Number.isSafeInteger(source.rate)||source.rate<8000||source.rate>192000||
    raw.sample_rate!==undefined&&raw.sample_rate!==source.rate)throw fault("Invalid alignment response");
  if(raw.words===undefined||Array.isArray(raw.words)&&!raw.words.length)throw fault("No usable alignment timings");
  if(!Array.isArray(raw.words)||raw.words.length>alignmentMaxWords)throw fault("Invalid alignment response");
  let last=0;
  const words=raw.words.map(w=>{
    if(!w||typeof w!=="object"||Array.isArray(w)||Object.keys(w).some(k=>!["word","start_sample","end_sample","confidence"].includes(k))||
      typeof w.word!=="string"||!w.word.trim()||Buffer.byteLength(w.word)>alignmentTextTransportBytes||controls.test(w.word)||w.word.isWellFormed?.()===false||
      !Number.isSafeInteger(w.start_sample)||!Number.isSafeInteger(w.end_sample)||w.start_sample<last||w.end_sample<=w.start_sample||w.end_sample>source.frames||
      w.confidence!==undefined&&w.confidence!==0)throw fault("Invalid alignment response");
    last=w.end_sample;
    // The pinned implementation emits placeholder confidence 0, not a
    // calibrated score. Do not expose it as reliability or accuracy.
    return {word:w.word,start_sample:w.start_sample,end_sample:w.end_sample};
  });
  if(words.every(w=>w.end_sample-w.start_sample===1))throw fault("No usable alignment timings");
  const result={words};
  if(raw.sample_rate!==undefined)result.sample_rate=raw.sample_rate;
  if(raw.timing!==undefined&&raw.timing!==null){
    if(typeof raw.timing!=="object"||Array.isArray(raw.timing)||!finite(raw.timing.wall_ms)||raw.timing.wall_ms<0)throw fault("Invalid alignment response");
    result.timing={wall_ms:raw.timing.wall_ms};
  }
  return result;
}
export async function readAlignmentResponse(response){
  const reader=response.body?.getReader();if(!reader)throw fault("Invalid alignment response");let total=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;if((total+=value.byteLength)>responseLimit){await reader.cancel();throw fault("Alignment response is too large");}chunks.push(value);}}
  finally{reader.releaseLock();}
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks,total)));}catch{throw fault("Invalid alignment response");}
}
