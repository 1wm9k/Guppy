// Own technical PCM and synthetic voice/take metadata; no user recordings.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {database} from "../../database.mjs";
import {pcmWave} from "../../performance.mjs";
const root=path.resolve(process.argv[2]),store=database(root),wav=pcmWave(Buffer.alloc(32000),16000);
for(const kind of ["voices","takes"])fs.mkdirSync(path.join(root,kind),{recursive:true});
function put(kind,item){store.save(kind,item);fs.writeFileSync(path.join(root,kind,item.id+".wav"),wav);return item.id;}
const voice=(name,text)=>put("voices",{id:randomUUID(),name,text,description:"Synthetic fixture",time:Date.now(),source:"import"});
const alice=voice("Alice","Technical transcript"),bob=voice("Bob","Technical transcript"),duplicateA=voice("Twins","First fixture"),duplicateB=voice("Twins","Second fixture"),incompatible=voice("NoTranscript","");
const targetText="Before REPLACE After",take=put("takes",{id:randomUUID(),time:Date.now(),family:"fish_drama3",variant:"",lines:[{text:targetText,voice:alice}],metrics:{duration:1,elapsed:1,rtf:1},sampling:{},seed:7});
const init=store.bootstrap({ru:false}),p=init.items[0],blank=p.lines[0].uid,target=randomUUID(),retained=randomUUID();
p.lines=[{uid:blank,text:"",voice:""},{uid:target,text:targetText,voice:alice,recordings:[take],chosen:take,pinned:true,gap:1234,assignments:{fish_drama3:{instruction:"Original fixture metadata"}}},{uid:retained,text:"Unchanged last line",voice:bob,gap:777}];p.editing=true;
store.change({databaseId:init.id,changes:[{key:"p:"+p.id,value:p,rev:init.revs["p:"+p.id]}]});
console.log(JSON.stringify({alice,bob,duplicateA,duplicateB,incompatible,take,blank,target,retained,workspace:p.id}));
