// Distinct technical PCM noise envelopes; no music or personal voice source.
import fs from "node:fs";
import path from "node:path";
import {randomUUID,createHash} from "node:crypto";
import {database} from "../../database.mjs";
import {pcmWave} from "../../performance.mjs";
const root=path.resolve(process.argv[2]),store=database(root),files={};
for(const kind of ["voices","takes"])fs.mkdirSync(path.join(root,kind),{recursive:true});
function put(kind,item,seed,missing=false){
  const pcm=Buffer.alloc(32000);let state=seed;
  for(let i=0;i<16000;i++){state=(Math.imul(state,1664525)+1013904223)>>>0;pcm.writeInt16LE((state%2001)-1000,i*2);}
  const wav=pcmWave(pcm,16000);store.save(kind,item);const file=path.join(root,kind,item.id+".wav");if(!missing)fs.writeFileSync(file,wav);files[item.id]={file,sha:createHash("sha256").update(wav).digest("hex"),missing};return item.id;
}
const voice=(name,seed)=>put("voices",{id:randomUUID(),name,text:"Technical transcript",time:Date.now(),source:"import"},seed);
const alice=voice("Alice",1),bob=voice("Bob",2);
const take=(text,voice,seed,missing=false)=>put("takes",{id:randomUUID(),time:Date.now()+seed,family:"fish_drama3",lines:[{text,voice}],metrics:{duration:1,elapsed:1,rtf:1},sampling:{},seed},seed,missing);
const old=take("Previous wording",alice,11),latest=take("Current line",alice,12),pinned=take("Pinned line",bob,13),unpinned=take("Pinned line",bob,14),missing=take("Missing line",alice,15,true),fallback=take("Missing line",alice,16);
const init=store.bootstrap({ru:false}),p=init.items[0],ids=Array.from({length:4},()=>randomUUID());
p.lines=[{uid:ids[0],text:"Current line",voice:alice,chosen:latest,recordings:[old,latest],pinned:false,gap:111},{uid:ids[1],text:"Pinned line",voice:bob,chosen:pinned,recordings:[pinned,unpinned],pinned:true,gap:234},{uid:ids[2],text:"Missing line",voice:alice,chosen:missing,recordings:[missing,fallback],pinned:false,gap:345},{uid:ids[3],text:"",voice:""}];p.editing=true;
store.change({databaseId:init.id,changes:[{key:"p:"+p.id,value:p,rev:init.revs["p:"+p.id]}]});
console.log(JSON.stringify({alice,bob,old,latest,pinned,unpinned,missing,fallback,ids,workspace:p.id,files}));
