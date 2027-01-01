// Own technical PCM and synthetic voice/take records; no personal audio.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {database} from "../../database.mjs";
import {pcmWave} from "../../performance.mjs";
const root=path.resolve(process.argv[2]),store=database(root),wav=pcmWave(Buffer.alloc(32000),16000);
for(const kind of ["voices","takes"])fs.mkdirSync(path.join(root,kind),{recursive:true});
function put(kind,item){store.save(kind,item);fs.writeFileSync(path.join(root,kind,item.id+".wav"),wav);return item.id;}
const voice=(name)=>put("voices",{id:randomUUID(),name,text:"Technical transcript",time:Date.now(),source:"import"});
const alice=voice("Alice"),bob=voice("Bob");
const take=(text,voice)=>put("takes",{id:randomUUID(),time:Date.now(),family:"fish_drama3",lines:[{text,voice}],metrics:{duration:1,elapsed:1,rtf:1},sampling:{},seed:7});
const t1=take("Ordinary row",alice),t2=take("Retained row",bob);
const init=store.bootstrap({ru:false}),p=init.items[0];
const ids=Array.from({length:5},()=>randomUUID());
p.lines=[{uid:ids[0],text:"Ordinary row",voice:alice,chosen:t1,recordings:[t1],pinned:true,gap:111},{uid:ids[1],text:"Retained row",voice:bob,chosen:t2,recordings:[t2],pinned:true,gap:1234,assignments:{fish_drama3:{instruction:"Fixture"}}},{uid:ids[2],text:"",voice:""},{uid:ids[3],text:"Shortcut row",voice:alice,gap:456},{uid:ids[4],text:"Last survivor",voice:bob,gap:789}];p.editing=true;
store.change({databaseId:init.id,changes:[{key:"p:"+p.id,value:p,rev:init.revs["p:"+p.id]}]});
console.log(JSON.stringify({alice,bob,t1,t2,ids,workspace:p.id}));
