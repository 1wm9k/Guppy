// Local disposable synthetic PCM and exact saved metadata, no models or user recordings.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {mediaFixture} from "./media-library-state.mjs";
export function mediaVoiceCardFixture(root){
  const base=mediaFixture(root,0),{store,files,wav}=base,time=1715000000100;
  function put(kind,key,fields,physical=true){
    const id=randomUUID(),file=path.join(root,kind,id+".wav"),item={id,time,...fields};
    if(physical)fs.writeFileSync(file,wav,{flag:"wx"});
    store.save(kind,item);files[key]={kind,id,file};return item;
  }
  const one=put("voices","voiceOne",{name:"Same voice",source:"import",text:"First reference words"});
  const two=put("voices","voiceTwo",{name:"Same voice",source:"import",text:"Second reference words",time:time+1});
  const missing=put("voices","missingVoice",{name:"Missing WAV but live metadata",source:"import",text:""},false);
  const deleted=randomUUID();
  const line=voice=>({voice,text:"Synthetic line"});
  const take=(key,lines)=>put("takes",key,{context:{name:key},lines,sampling:{},family:"fish_drama3",metrics:{duration:3}});
  take("oneTake",[line(one.id),line(one.id)]);
  take("mixedTake",[line(one.id),line(two.id),line(deleted),line("stock:demo"),line(one.id)]);
  take("deletedTake",[line(deleted)]);take("stockTake",[line("stock:demo")]);
  take("missingWavTake",[line(missing.id)]);
  return {...base,deleted};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const {files,results,deleted}=mediaVoiceCardFixture(path.resolve(process.argv[2]));
  console.log(JSON.stringify({files,results,deleted}));
}
