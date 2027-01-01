// Extend the controlled small marked-wave fixture with actual registered
// long PCM recordings and saved timestamp metadata. No native model calls.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {database} from "../../database.mjs";
import {hashDescriptor} from "../../long-wav.mjs";
const root=process.argv[2],store=database(root),rate=192000,channels=2,duration=36,bytes=rate*duration*channels*2;
const owners=JSON.parse(process.argv[3]),out={};
for(const kind of ["vad","diar"]){
  const small=store.read("tool-results",owners[kind].completed),id=randomUUID(),file=path.join(root,"tool-inputs",id+".wav");
  const fd=fs.openSync(file,"wx+");let sha;
  try{
    const h=Buffer.alloc(44);h.write("RIFF",0);h.writeUInt32LE(bytes+36,4);h.write("WAVEfmt ",8);h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(channels,22);h.writeUInt32LE(rate,24);h.writeUInt32LE(rate*channels*2,28);h.writeUInt16LE(channels*2,32);h.writeUInt16LE(16,34);h.write("data",36);h.writeUInt32LE(bytes,40);
    fs.writeSync(fd,h);fs.writeSync(fd,Buffer.from([1,2]),0,2,44);fs.writeSync(fd,Buffer.from([2,1]),0,2,42+bytes);fs.fsyncSync(fd);sha=hashDescriptor(fd,44+bytes);
  }finally{fs.closeSync(fd);}
  const source={id,operation:small.operation,name:kind+" long technical.wav",time:small.time+10,size:44+bytes,sha,rate,channels,duration};
  store.save("tool-inputs",source);
  const result={...small,id:randomUUID(),sourceId:source.id,sourceName:source.name,time:source.time,analysisFrames:16000*duration,...(kind==="vad"?{segments:[{start_sample:160000,end_sample:176000}]}:{speaker_turns:[{speaker_id:"speaker_1",start_sample:160000,end_sample:176000}]})};
  store.save("tool-results",result);
  store.config("toolDraft:"+kind,{...store.config("toolDraft:"+kind),sourceId:source.id,resultId:result.id,job:null});
  out[kind]={owner:source.id,result:result.id,sha};
}
console.log(JSON.stringify(out));
