import {maxRecordingBytes} from "./asr-source.mjs";
// Historical short inline request/response transport bounds, not upload admission limits.
export const restorationMin=0.5,restorationMax=6,restorationRate=48000,restorationResponseLimit=2*1024*1024;
export const restorationOptions=Object.freeze({steps:2,solver:"euler",seed:42,audio_chunk_duration_sec:2.72});
// Native Overtone STFT requires one 2048-frame window at 48 kHz.
export function validRestorationSource(audio){return Math.round(audio.frames*restorationRate/audio.rate)>=2048;}
const fault=message=>Object.assign(Error(message),{status:400});
const finite=v=>typeof v==="number"&&Number.isFinite(v);
function decode(value,cap){
  if(typeof value!=="string"||value.length>Math.ceil(cap/3)*4||value.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))throw fault("Invalid restoration WAV");
  const bytes=Buffer.from(value,"base64");if(bytes.length>cap||bytes.toString("base64")!==value)throw fault("Invalid restoration WAV");return bytes;
}
// Check the complete RIFF (including padding) rather than accepting a valid
// first data chunk followed by a truncated/duplicate/foreign chunk.
function pcm16(bytes){
  const bad=()=>fault("Invalid restoration WAV");
  if(!Buffer.isBuffer(bytes)||bytes.length<44||bytes.length>maxRecordingBytes||bytes.toString("ascii",0,4)!=="RIFF"||bytes.toString("ascii",8,12)!=="WAVE"||bytes.readUInt32LE(4)!==bytes.length-8)throw bad();
  let fmt,pcm;for(let offset=12;offset<bytes.length;){if(offset+8>bytes.length)throw bad();const key=bytes.toString("ascii",offset,offset+4),size=bytes.readUInt32LE(offset+4),start=offset+8,end=start+size,next=end+(size%2);if(next>bytes.length)throw bad();if(key==="fmt "){if(fmt)throw bad();fmt=bytes.subarray(start,end);}else if(key==="data"){if(pcm)throw bad();pcm=bytes.subarray(start,end);}offset=next;}
  if(!fmt||fmt.length<16||!pcm||!pcm.length||fmt.readUInt16LE(0)!==1||fmt.readUInt16LE(14)!==16)throw bad();const channels=fmt.readUInt16LE(2),rate=fmt.readUInt32LE(4);
  if(![1,2].includes(channels)||rate<8000||rate>192000||fmt.readUInt16LE(12)!==channels*2||fmt.readUInt32LE(8)!==rate*channels*2||pcm.length%(channels*2))throw bad();
  const frames=pcm.length/(channels*2);return {bytes,pcm,rate,channels,frames,duration:frames/rate};
}
export function restorationInput(payload){
  let parsed;try{parsed=pcm16(decode(payload,maxRecordingBytes));}catch{throw fault("Choose a valid PCM16 WAV file up to 25 MB");}
  if(!validRestorationSource(parsed))throw fault("Recording is shorter than one native Overtone analysis window");
  return parsed;
}
export function restorationOutputWav(bytes){
  const parsed=pcm16(bytes);
  if(parsed.rate!==restorationRate||parsed.channels!==2||parsed.bytes.length!==44+parsed.pcm.length||parsed.bytes.toString("ascii",12,16)!=="fmt "||parsed.bytes.toString("ascii",36,40)!=="data"||parsed.frames<1)throw fault("Unexpected restoration audio format or length");
  return parsed;
}
export function restoredAudio(raw,source){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).some(k=>!["audio","sample_rate","channels","timing"].includes(k))||raw.sample_rate!==restorationRate||raw.channels!==2)throw fault("Invalid restoration response");
  const expected=source.frames*restorationRate/source.rate;
  if(!finite(expected)||expected<restorationMin*restorationRate||expected>restorationMax*restorationRate)throw fault("Invalid restoration response");
  const parsed=restorationOutputWav(decode(raw.audio,(restorationMax*restorationRate+1)*4+44));
  if(Math.abs(parsed.frames-expected)>1)throw fault("Unexpected restoration audio format or length");
  const timing={};if(raw.timing!==undefined&&raw.timing!==null){if(typeof raw.timing!=="object"||Array.isArray(raw.timing))throw fault("Invalid restoration response");if(finite(raw.timing.wall_ms)&&raw.timing.wall_ms>=0)timing.wall_ms=raw.timing.wall_ms;}
  return {...parsed,...(Object.keys(timing).length?{timing}:{})};
}
export async function readRestorationResponse(response){
  const reader=response.body?.getReader();if(!reader)throw fault("Invalid restoration response");let total=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;if((total+=value.byteLength)>restorationResponseLimit){await reader.cancel();throw fault("Restoration response is too large");}chunks.push(value);}}
  finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,total).toString("utf8"));}catch{throw fault("Invalid restoration response");}
}
