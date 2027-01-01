import {maxRecordingBytes} from "./asr-source.mjs";
// Historical short inline request/response transport bounds, not upload admission limits.
export const separationMin=0.5,separationMax=6,separationRate=16000,separationResponseLimit=1024*1024;
export const separationLanes=Object.freeze(["speaker_1","speaker_2"]);
export const separationOptions=Object.freeze({audio_chunk_duration_sec:0,normalize_output:true});
export const separationLongOptions=Object.freeze({...separationOptions,audio_chunk_duration_sec:2});
export function validSeparationSource(audio){return audio.frames>=1&&audio.frames*separationRate/audio.rate>=1;}
const fault=message=>Object.assign(Error(message),{status:400});
const finite=v=>typeof v==="number"&&Number.isFinite(v);
function decode(value,cap){
  if(typeof value!=="string"||value.length>Math.ceil(cap/3)*4||value.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw fault("Invalid separation WAV");
  const bytes=Buffer.from(value,"base64");if(bytes.length>cap||bytes.toString("base64")!==value)throw fault("Invalid separation WAV");return bytes;
}
// Check the complete RIFF (including padding) rather than accepting a valid
// first data chunk followed by a truncated/duplicate/foreign chunk.
function pcm16(bytes){
  const bad=()=>fault("Invalid separation WAV");
  if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.length>maxRecordingBytes||bytes.toString("ascii",0,4)!=="RIFF"||bytes.toString("ascii",8,12)!=="WAVE"||bytes.readUInt32LE(4)!==bytes.length-8)throw bad();
  let fmt,pcm;for(let offset=12;offset<bytes.length;){if(offset+8>bytes.length)throw bad();const key=bytes.toString("ascii",offset,offset+4),size=bytes.readUInt32LE(offset+4),start=offset+8,end=start+size,next=end+(size%2);if(next>bytes.length)throw bad();if(key==="fmt "){if(fmt)throw bad();fmt=bytes.subarray(start,end);}else if(key==="data"){if(pcm)throw bad();pcm=bytes.subarray(start,end);}offset=next;}
  if(!fmt||fmt.length<16||!pcm||!pcm.length||fmt.readUInt16LE(0)!==1||fmt.readUInt16LE(14)!==16)throw bad();const channels=fmt.readUInt16LE(2),rate=fmt.readUInt32LE(4);
  if(![1,2].includes(channels)||rate<8000||rate>192000||fmt.readUInt16LE(12)!==channels*2||fmt.readUInt32LE(8)!==rate*channels*2||pcm.length%(channels*2))throw bad();
  const frames=pcm.length/(channels*2);return {bytes,pcm,rate,channels,frames,duration:frames/rate};
}
export function separationInput(payload){
  let parsed;try{parsed=pcm16(decode(payload,maxRecordingBytes));}catch{throw fault("Choose a valid PCM16 WAV file up to 25 MB");}
  if(!validSeparationSource(parsed))throw fault("Recording is too short for the native separation sample rate");
  if(!parsed.pcm.some(byte=>byte!==0))throw fault("Choose a recording containing speech, not silence");return parsed;
}
export function separationOutputWav(bytes){
  const parsed=pcm16(bytes);
  // Pinned server serializes canonical 44-byte PCM16 WAV. Reject any other
  // container/extra chunk or inconsistent stored receipt, not just its hash.
  if(parsed.rate!==separationRate||parsed.channels!==1||parsed.bytes.length!==44+parsed.pcm.length||parsed.bytes.toString("ascii",12,16)!=="fmt "||parsed.bytes.toString("ascii",36,40)!=="data"||parsed.frames<1)throw fault("Unexpected separation track format or length");
  return parsed;
}
export function separatedAudio(raw,source){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!["named_audio_outputs","timing"].includes(k))||!Array.isArray(raw.named_audio_outputs)||raw.named_audio_outputs.length!==2)throw fault("Expected exactly two separation tracks");
  const outputs=new Map(),expected=source.frames*separationRate/source.rate;
  if(!finite(expected)||expected<separationMin*separationRate||expected>separationMax*separationRate)throw fault("Invalid separation response");
  for(const item of raw.named_audio_outputs){
    if(!item||typeof item!=="object"||Array.isArray(item)||Object.keys(item).some(k=>!["id","audio","sample_rate","channels"].includes(k))||!separationLanes.includes(item.id)||outputs.has(item.id)||item.sample_rate!==separationRate||item.channels!==1)throw fault("Invalid separation track");
    const parsed=separationOutputWav(decode(item.audio,separationMax*separationRate*2+46));if(Math.abs(parsed.frames-expected)>1)throw fault("Unexpected separation track format or length");
    // One lane may legitimately be silent. The model's two lanes are not
    // guaranteed two speakers, and are not persistent speaker identities.
    outputs.set(item.id,{id:item.id,...parsed});
  }
  if(outputs.get(separationLanes[0]).frames!==outputs.get(separationLanes[1]).frames)throw fault("Unexpected separation track format or length");
  const timing={};if(raw.timing!==undefined&&raw.timing!==null){if(typeof raw.timing!=="object"||Array.isArray(raw.timing))throw fault("Invalid separation response");for(const key of ["wall_ms"])if(finite(raw.timing[key])&&raw.timing[key]>=0)timing[key]=raw.timing[key];}
  return {outputs:separationLanes.map(id=>outputs.get(id)),...(Object.keys(timing).length?{timing}:{})};
}
export async function readSeparationResponse(response){
  const reader=response.body?.getReader();if(!reader)throw fault("Invalid separation response");let total=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;if((total+=value.byteLength)>separationResponseLimit){await reader.cancel();throw fault("Separation response is too large");}chunks.push(value);}}
  finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,total).toString("utf8"));}catch{throw fault("Invalid separation response");}
}
