import fs from "node:fs";
import {constants as bufferLimits} from "node:buffer";
import {spawn} from "node:child_process";
import {pipeline} from "node:stream/promises";
import {setImmediate as yieldIO} from "node:timers/promises";
import {riffMaxBytes,writeAll,requireDisk,verifyCheckedWav} from "./long-wav.mjs";
import {availableNativeMemory} from "./long-audio-stage.mjs";

const fault=message=>Object.assign(Error(message),{status:409});
const rate=16000;
function wavHeader(frames){const size=frames*2;if(size<=0||size+44>riffMaxBytes)throw fault("Normalized recording exceeds the standard RIFF WAV format");const h=Buffer.alloc(44);h.write("RIFF");h.writeUInt32LE(size+36,4);h.write("WAVEfmt ",8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22);h.writeUInt32LE(rate,24);h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(size,40);return h;}
export function analysisResourceBudget(root,audio,{kind,normalize=false,multipart=false}){
  const frames=Math.round(audio.frames*rate/audio.rate),analysisBytes=44+(frames+2)*2;if(frames<1||normalize&&analysisBytes>riffMaxBytes)throw fault("Normalized recording exceeds the standard RIFF WAV format");
  if(multipart&&audio.size>=nativeMultipartBodyLimit)throw fault("Recording exceeds the native transcription HTTP request limit");
  const available=availableNativeMemory();
  // Native WAV decode/resample + feature/sequence state, and for exact ASR
  // multipart the pinned server buffers its input. Estimate conservatively
  // against actual available RAM; model graph allocations are not promised
  // by these estimates. Output is bounded actual JSON metadata, not audio.
  const encoderFrames=Math.ceil(frames/1280),featureFrames=Math.ceil(frames/160),nativeFrames=normalize?frames:audio.frames,nativeChannels=normalize?1:audio.channels,
    estimate=(multipart?audio.size*4:normalize?analysisBytes*2:audio.size*2)+nativeFrames*nativeChannels*8+frames*12+featureFrames*80*8+(kind==="diar"?encoderFrames*512*16:0);
  const metadataBytes=Math.min(0x3fffffff,bufferLimits.MAX_STRING_LENGTH,Math.floor((available*0.8-estimate)/8));
  if(!Number.isFinite(estimate)||metadataBytes<4096)throw fault("Not enough available RAM for the native long audio operation");
  requireDisk(root,normalize?analysisBytes:audio.size);return {frames,analysisBytes,metadataBytes};
}
// Preserve the short pipeline's FFmpeg resampling, mono downmix and raw
// s16le clock, but write a canonical seekable WAV to a private descriptor.
// Original and normalized owners remain distinct. No full WAV Buffer, no
// independent model chunks, and no fixed processing-duration timeout.
export async function normalizeLongWav(stage,opened,ffmpeg,check){
  await verifyCheckedWav(opened,{check});const a=opened.audio,expected=Math.round(a.frames*rate/a.rate);
  return stage.normalized(opened,expected,async(fd,guard)=>{
    guard();writeAll(fd,Buffer.alloc(44),0);let bytes=0;
    const write=chunk=>{guard();opened.check();if(bytes+chunk.length>(expected+2)*2)throw fault("Unexpected converted audio length");writeAll(fd,chunk,44+bytes);bytes+=chunk.length;};
    if(a.rate===rate&&a.channels===1){
      const buf=Buffer.allocUnsafe(Math.min(256*1024,a.dataBytes));let yielded=0;
      for(let off=0;off<a.dataBytes;){guard();opened.check();const n=fs.readSync(opened.fd,buf,0,Math.min(buf.length,a.dataBytes-off),a.dataOffset+off);if(n<=0)throw fault("Recording changed; choose the original file again");write(buf.subarray(0,n));off+=n;if((yielded+=n)>=4*1024*1024){yielded=0;await yieldIO();}}
    }else{
      const child=spawn(ffmpeg,["-v","error","-nostdin","-f","wav","-i","pipe:0","-map","0:a:0","-ac","1","-ar",String(rate),"-f","s16le","-acodec","pcm_s16le","pipe:1"],{stdio:["pipe","pipe","pipe"],windowsHide:true});
      const completion=new Promise((resolve,reject)=>{child.once("error",()=>reject(fault("FFmpeg unavailable; choose a 16 kHz mono WAV or repair runtime")));child.once("close",code=>code===0?resolve():reject(fault("Could not convert audio to 16 kHz mono")));});
      const input=fs.createReadStream(opened.file,{fd:opened.fd,autoClose:false,start:0,end:a.size-1}),feed=pipeline(input,child.stdin);
      child.stderr.resume();let failure;
      const timer=setInterval(()=>{try{guard();opened.check();}catch(e){failure??=e;child.kill();}},250);timer.unref?.();
      const output=(async()=>{for await(const chunk of child.stdout)write(chunk);})();
      try{await Promise.all([completion,feed,output]);if(failure)throw failure;}
      catch(e){child.kill();await Promise.allSettled([completion,feed,output]);throw failure??e;}finally{clearInterval(timer);}
    }
    guard();opened.check();if(bytes%2||Math.abs(bytes/2-expected)>2||!bytes)throw fault("Unexpected converted audio length");
    writeAll(fd,wavHeader(bytes/2),0);
  },check);
}

// Retain the exact already-supported multipart ASR details protocol. Write
// its framing and registered private WAV descriptor with backpressure,
// rather than creating a Blob/Buffer of the full recording. The pinned
// native HTTP server's default maximum request body is 2 GiB (including
// multipart framing); its own PCM/feature allocations are budgeted above.
const nativeMultipartBodyLimit=2*1024*1024*1024;
export async function nativeLongTranscription(base,{model,language,owner,stage,signal}){
  const {request}=await import("node:http"),{Readable}=await import("node:stream"),{randomUUID}=await import("node:crypto");
  const url=new URL(base+"/v1/audio/transcriptions/details");
  if(url.protocol!=="http:"||url.hostname!=="127.0.0.1"||url.pathname!=="/v1/audio/transcriptions/details"||url.username||url.password||url.search||url.hash)throw fault("Native long audio requires a locally managed engine");
  if(typeof model!=="string"||!model||model.length>256||/[\r\n\u0000]/.test(model)||!["ru","en","uk"].includes(language))throw fault("Invalid transcription request");
  const boundary="Guppy-"+randomUUID(),field=(key,value)=>`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
    head=Buffer.from(field("model",model)+field("language",language)+field("options",JSON.stringify({return_timestamps:true}))+`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="input.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
    tail=Buffer.from(`\r\n--${boundary}--\r\n`),length=head.length+owner.size+tail.length;
  if(length>nativeMultipartBodyLimit)throw Object.assign(fault("Recording exceeds the native transcription HTTP request limit"),{beforeNative:true});
  let req;
  const response=new Promise((resolve,reject)=>{
    req=request(url,{method:"POST",headers:{"Content-Type":"multipart/form-data; boundary="+boundary,"Content-Length":length},agent:false,timeout:0,signal},res=>resolve({ok:res.statusCode>=200&&res.statusCode<300,body:Readable.toWeb(res,{strategy:{highWaterMark:256*1024,size:chunk=>chunk.byteLength}}),complete:()=>res.complete&&!res.aborted}));req.on("error",reject);
  });
  async function* body(){stage.verify(owner);yield head;for(let off=0;off<owner.size;){stage.verify(owner);const buf=Buffer.allocUnsafe(Math.min(256*1024,owner.size-off)),n=fs.readSync(owner.fd,buf,0,buf.length,off);if(n<=0)throw fault("Recording changed; choose the original file again");yield buf.subarray(0,n);off+=n;}stage.verify(owner);yield tail;}
  const feed=pipeline(Readable.from(body()),req);
  try{const [r]=await Promise.all([response,feed]);return r;}
  catch(e){req.destroy();await Promise.allSettled([response,feed]);throw e;}
}
