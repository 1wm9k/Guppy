// Technical PCM envelopes only: no user voice, music, or protected recording.
import fs from "node:fs";import path from "node:path";
import {randomUUID,createHash} from "node:crypto";
import {database} from "../../database.mjs";
import {pcmWave} from "../../performance.mjs";
const root=path.resolve(process.argv[2]),store=database(root),files={};
for(const kind of ["voices","takes"])fs.mkdirSync(path.join(root,kind),{recursive:true});
function put(kind,item,rate,frames,channels,seed,missing=false){const pcm=Buffer.alloc(frames*channels*2);let state=seed;for(let i=0;i<frames;i++)for(let c=0;c<channels;c++){state=(Math.imul(state,1664525)+1013904223)>>>0;pcm.writeInt16LE((state%1801)-900,(i*channels+c)*2);}const wav=pcmWave(pcm,rate,channels),file=path.join(root,kind,item.id+".wav");store.save(kind,item);if(!missing)fs.writeFileSync(file,wav);files[item.id]={file,sha:createHash("sha256").update(wav).digest("hex"),missing};return item.id;}
const voice=(name,seed)=>put("voices",{id:randomUUID(),name,text:"Original technical transcript",time:Date.now(),source:"import"},16000,16000,1,seed);
const alice=voice("Alice",1),bob=voice("Bob",2);
const take=(text,voice,rate,frames,channels,seed,missing=false)=>put("takes",{id:randomUUID(),family:"fish_drama3",lines:[{text,voice}],time:Date.now()+seed,metrics:{duration:999,elapsed:1,rtf:1},sampling:{},seed},rate,frames,channels,seed,missing);
const a=take("First line",alice,16000,19201,1,11),alt=take("First line",alice,24000,16807,1,12),missing=take("Unavailable line",bob,24000,12000,1,13,true),unused=take("Unavailable line",bob,24000,12000,1,14),b=take("Third line",bob,22050,17641,1,15),c=take("Fourth line",alice,24000,33607,2,16);
const boot=store.bootstrap({ru:false}),p=boot.items[0],uids=Array.from({length:5},()=>randomUUID());
p.lines=[{uid:uids[0],text:"First line",voice:alice,chosen:a,recordings:[alt,a],gap:450},{uid:uids[1],text:"Unavailable line",voice:bob,chosen:missing,recordings:[missing,unused],gap:9999},{uid:uids[2],text:"Third line",voice:bob,chosen:b,recordings:[b],gap:0},{uid:uids[3],text:"Fourth line",voice:alice,chosen:c,recordings:[c],gap:9999},{uid:uids[4],text:"",voice:""}];p.editing=true;
store.change({databaseId:boot.id,changes:[{key:"p:"+p.id,value:p,rev:boot.revs["p:"+p.id]}]});console.log(JSON.stringify({workspace:p.id,uids,a,alt,missing,unused,b,c,files}));
