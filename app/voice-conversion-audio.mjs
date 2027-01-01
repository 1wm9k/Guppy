import {maxRecordingBytes} from "./asr-source.mjs";
import {containsSignal,requireDisk,riffMaxBytes} from "./long-wav.mjs";
import {availableNativeMemory} from "./long-audio-stage.mjs";
import {turnAudio} from "./performance.mjs";
export const conversionMinSeconds=0.5, conversionRate=16000;
export const conversionResponseLimit=3*1024*1024;
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const finite=n=>typeof n==="number"&&Number.isFinite(n);
function legacyWav(payload){
  if(typeof payload!=="string"||payload.length>Math.ceil(maxRecordingBytes/3)*4||payload.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(payload))throw fault("Choose a PCM16 WAV file up to 25 MB");
  const bytes=Buffer.from(payload,"base64");if(!bytes.length||bytes.length>maxRecordingBytes||bytes.toString("base64")!==payload)throw fault("Choose a PCM16 WAV file up to 25 MB");
  let wav;try{wav=turnAudio(bytes);}catch{throw fault("Choose a valid PCM16 WAV recording");}return {bytes,rate:wav.rate,channels:wav.channels,duration:wav.pcm.length/(2*wav.channels*wav.rate)};
}
export function validateConversionInput(fd,audio){if(audio.duration<conversionMinSeconds)throw fault("Voice conversion requires recordings of at least 0.5 seconds");if(!containsSignal(fd,audio))throw fault("Choose a recording containing a voice, not silence");}
// Pinned source frontend consumes consecutive 160 ms windows. Its aggregate
// features/mel/output scale with source duration. The reference WavLM consumes
// its exact full clip, retaining 25 layers and 16-head attention geometry.
// Estimate RAM from those actual dimensions plus native HTTP serialization;
// native GPU/graph limits still apply and are not represented as a time cap.
export function conversionBudget(root,source,target){
  const frames=Math.round(source.frames*conversionRate/source.rate),referenceFrames=Math.ceil(target.frames*conversionRate/target.rate/320),
    maxAudioBytes=44+(frames+Math.ceil(conversionRate*.5)+1)*2,encoded=Math.ceil(maxAudioBytes/3)*4;
  if(maxAudioBytes>riffMaxBytes)throw fault("Result exceeds the standard RIFF WAV format; split the recording explicitly",409);
  const estimate=(source.frames*source.channels+target.frames*target.channels)*8+frames*12+Math.ceil(frames/160)*(256+80)*8+
    referenceFrames*1024*25*4+referenceFrames*referenceFrames*16*4+maxAudioBytes*3+encoded*5;
  if(!Number.isFinite(estimate)||estimate>availableNativeMemory()*.8)throw fault("Not enough available RAM for the native long audio operation",409);
  requireDisk(root,source.size+target.size+maxAudioBytes*2);return {maxAudioBytes};
}
export function conversionInput(payload){
  const parsed=legacyWav(payload),wav=turnAudio(parsed.bytes);
  if(parsed.duration<conversionMinSeconds)throw fault("Voice conversion requires recordings of at least 0.5 seconds");
  if(!wav.pcm.some(byte=>byte!==0))throw fault("Choose a recording containing a voice, not silence");
  return parsed;
}
export function conversionSeed(seed=42){
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff)throw fault("Invalid voice conversion seed");
  return seed;
}
// Start with the documented 16 kHz mono geometry and a strict bounded file.
// A real native canary must demonstrate the maximum codec padding before this
// parser is connected to Studio. No guessed timestamps or path outputs.
export function convertedAudio(raw,sourceDuration){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||!finite(sourceDuration)||sourceDuration<conversionMinSeconds)throw fault("Invalid voice conversion response");
  if(raw.text!==undefined&&raw.text!==""||["error","words","segments","speaker_turns","named_audio_outputs","artifacts","custom_schema_output"].some(k=>raw[k]!==undefined))throw fault("Unexpected voice conversion output");
  let parsed;try{parsed=legacyWav(raw.audio);}catch{throw fault("Invalid converted WAV");}
  if(parsed.rate!==conversionRate||parsed.channels!==1||raw.sample_rate!==undefined&&raw.sample_rate!==parsed.rate||raw.channels!==undefined&&raw.channels!==parsed.channels)throw fault("Invalid converted audio format");
  if(Math.abs(parsed.duration-sourceDuration)>0.5||parsed.duration<sourceDuration/2)throw fault("Unexpected converted audio length");
  if(!turnAudio(parsed.bytes).pcm.some(byte=>byte!==0))throw fault("Converted audio is silent");
  const timing={};if(raw.timing&&typeof raw.timing==="object"&&!Array.isArray(raw.timing))for(const k of ["wall_ms","audio_duration_ms","rtf","ttft_ms"])if(finite(raw.timing[k])&&raw.timing[k]>=0)timing[k]=raw.timing[k];
  return {...parsed,...(raw.sample_rate!==undefined?{sample_rate:parsed.rate}:{}),...(raw.channels!==undefined?{native_channels:parsed.channels}:{}),...(Object.keys(timing).length?{timing}:{})};
}
export function convertedStagedAudio(stage,{raw,outputs},sourceDuration){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||!finite(sourceDuration)||sourceDuration<conversionMinSeconds)throw fault("Invalid voice conversion response");
  if(Object.keys(raw).some(k=>!["audio","text","sample_rate","channels","timing"].includes(k))||raw.text!==undefined&&raw.text!==""||outputs.length!==1||!raw.audio||Object.keys(raw.audio).length!==1||raw.audio.guppyStage!==0)throw fault("Unexpected voice conversion output");
  const owner=stage.verify(outputs[0],{hash:true}),a=owner.audio;
  if(a.rate!==conversionRate||a.channels!==1||a.dataOffset!==44||a.size!==44+a.dataBytes||raw.sample_rate!==undefined&&raw.sample_rate!==a.rate||raw.channels!==undefined&&raw.channels!==a.channels)throw fault("Invalid converted audio format");
  if(Math.abs(a.duration-sourceDuration)>.5||a.duration<sourceDuration/2)throw fault("Unexpected converted audio length");
  if(!containsSignal(owner.fd,a))throw fault("Converted audio is silent");
  const timing={};if(raw.timing&&typeof raw.timing==="object"&&!Array.isArray(raw.timing))for(const k of ["wall_ms","audio_duration_ms","rtf","ttft_ms"])if(finite(raw.timing[k])&&raw.timing[k]>=0)timing[k]=raw.timing[k];
  return {owner,...(Object.keys(timing).length?{timing}:{})};
}
export async function readConversionResponse(response){
  const reader=response.body?.getReader();if(!reader)throw fault("Invalid voice conversion response");
  let total=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;if((total+=value.byteLength)>conversionResponseLimit){await reader.cancel();throw fault("Voice conversion response is too large");}chunks.push(value);}}
  finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,total).toString("utf8"));}catch{throw fault("Invalid voice conversion response");}
}
