// Disposable technical sine-wave WAVs and explicitly synthetic metadata.
// No protected music, person identity, engine result or model download.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {database} from "../../database.mjs";
import {pcmWave} from "../../performance.mjs";
import {recordingHash as sha} from "../../asr-source.mjs";

export function mediaFixture(root,many=50){
  const store=database(root),time=1715000000000;
  const kinds=["voices","takes","asr-inputs","tool-inputs","tool-outputs"],files={};
  for(const kind of kinds)fs.mkdirSync(path.join(root,kind),{recursive:true});
  function wave(rate){
    const pcm=Buffer.alloc(rate*2*3);
    for(let i=0;i<rate*3;i++)pcm.writeInt16LE(Math.round(600*Math.sin(2*Math.PI*180*i/rate)),i*2);
    return pcmWave(pcm,rate);
  }
  const wav=wave(16000),derived=wave(48000);
  function put(kind,name,fields,bytes=wav,id=randomUUID()){
    const item={id,time,...fields};
    const file=path.join(root,kind,id+".wav");
    fs.writeFileSync(file,bytes,{flag:"wx"});store.save(kind,item);files[name]={kind,id,file};
    return item;
  }
  const typed=(name,rate=16000,bytes=wav)=>({name,size:bytes.length,sha:sha(bytes),rate,channels:1,duration:3});
  const take=put("takes","take",{time:time+5,context:{name:"Workspace Alpha"},family:"fish_drama3",variant:"test",lines:[{voice:"",text:"Sample take"}],metrics:{duration:3,elapsed:1,rtf:1/3},sampling:{SECRET_TEST:"not in the inventory"},seed:123});
  put("takes","legacy",{time:time+4,family:"fish_drama3",lines:[{voice:"",text:"Legacy take"}],sampling:{}});
  // Distinct kinds may legitimately have the same id; same bytes do not
  // collapse the two physical owners or grant deletion authority.
  put("voices","voice",{name:"Saved voice",time:time+6,source:"fish_drama3",take:take.id,text:"Reference text not in inventory"},wav,take.id);
  const a=put("asr-inputs","asr",{...typed("Русская запись <img>.wav"),time:time+10});
  const noResult=put("asr-inputs","sourceOnly",{...typed("Unprocessed.wav"),time:time+9});
  const transcript={task:"asr",family:"tinyasr",variant:"test",modelKey:"0123456789abcdef0123",sourceId:a.id,sourceName:a.name,requestLanguage:"ru",text:"PRIVATE_TRANSCRIPT_FIXTURE",sample_rate:16000,segments:[],words:[]};
  const oldTranscript={...transcript,id:randomUUID(),time:time+1},latestTranscript={...transcript,id:randomUUID(),time:time+12,editedText:"Edited synthetic transcript"};
  store.save("transcripts",oldTranscript);store.save("transcripts",latestTranscript);
  const vad=put("tool-inputs","vad",{...typed("Legacy VAD.wav"),time:time+8});
  const diar=put("tool-inputs","diar",{...typed("Diarization.wav"),operation:"speaker-diarization",time:time+7});
  const iso=put("tool-inputs","iso",{...typed("Noise input.wav"),operation:"voice-isolation",time:time+11});
  const simA=put("tool-inputs","simA",{...typed("Voice clip A.wav"),operation:"voice-similarity",time:time+3});
  const simB=put("tool-inputs","simB",{...typed("Voice clip B.wav"),operation:"voice-similarity",time:time+2});
  const vmeta={family:"fixture",variant:"test",modelKey:"0123456789abcdef0123",analysisFrames:48000,analysis_sample_rate:16000,timestamp_rate_source:"normalized-input",time:time+12};
  const vresult=store.save("tool-results",{...vmeta,id:randomUUID(),task:"vad",operation:"speech-detection",sourceId:vad.id,sourceName:vad.name,segments:[{start_sample:1000,end_sample:4000}]});
  const dresult=store.save("tool-results",{...vmeta,id:randomUUID(),task:"diar",operation:"speaker-diarization",sourceId:diar.id,sourceName:diar.name,speaker_turns:[{speaker_id:"speaker_0",start_sample:1000,end_sample:4000}]});
  const output=put("tool-outputs","output",{...typed(undefined,48000,derived),operation:"voice-isolation",time:time+13},derived);
  // Serialization must be exactly the same payload in the result and file
  // row; omit undefined name as the real isolation writer does.
  delete output.name;
  store.save("tool-results",{...vmeta,id:output.id,task:"s2s",operation:"voice-isolation",sourceId:iso.id,sourceName:iso.name,output,time:time+13});
  const sresult=store.save("tool-results",{...vmeta,id:randomUUID(),task:"spk",operation:"voice-similarity",sourceAId:simA.id,sourceBId:simB.id,sourceAName:simA.name,sourceBName:simB.name,metric:"cosine_similarity",similarity:0.75,embedding_dim:256,normalization:"l2",analysis_sample_rate:16000,analysisFramesA:48000,analysisFramesB:48000});
  for(let i=0;i<many;i++)put("takes","tie"+i,{family:"fish_drama3",lines:[{voice:"",text:"Tie "+String(i).padStart(2,"0")}],sampling:{}});
  const orphan=randomUUID();
  fs.writeFileSync(path.join(root,"tool-inputs",orphan+".wav"),wav);
  return {store,files,orphan,results:{asr:latestTranscript.id,vad:vresult.id,diar:dresult.id,s2s:output.id,spk:sresult.id},wav,derived,noResult:noResult.id};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const {files,orphan,results}=mediaFixture(path.resolve(process.argv[2]),Number(process.argv[3]||50));
  console.log(JSON.stringify({files,orphan,results}));
}
