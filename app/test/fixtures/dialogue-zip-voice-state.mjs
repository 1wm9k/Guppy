// Synthetic PCM and exact persisted take/voice IDs only; no model inference.
import fs from "node:fs";
import path from "node:path";
import {randomUUID,createHash} from "node:crypto";
import {database} from "../../database.mjs";
import {pcmWave} from "../../performance.mjs";
const root=path.resolve(process.argv[2]),store=database(root),files={};
for(const kind of ["voices","takes"])fs.mkdirSync(path.join(root,kind),{recursive:true});
function put(kind,item,seed){
  const pcm=Buffer.alloc(16000*2);for(let i=0;i<16000;i++)pcm.writeInt16LE(Math.round((500+seed*100)*Math.sin(2*Math.PI*(170+seed*23)*i/16000)),i*2);
  const bytes=pcmWave(pcm,16000);store.save(kind,item);const file=path.join(root,kind,item.id+".wav");
  fs.writeFileSync(file,bytes);files[kind+"/"+item.id]={file,sha:createHash("sha256").update(bytes).digest("hex")};return item.id;
}
const voice=(name,seed)=>put("voices",{id:randomUUID(),name,text:"Technical transcript",time:Date.now()+seed,source:"import"},seed);
const mira=voice("Мира/星",1),duplicate=voice("Мира/星",2),leo=voice("Leo",3),unsafe=voice("../<>:\"|?*\\",4),long=voice("𠮷".repeat(40),5),pathName=voice("../CON: A\\B?",6),accent=voice("Cafe\u0301",7),emoji=voice("アスカ 🐟 (v2)",8),deleted=randomUUID();
const take=(speaker,seed,fields={})=>put("takes",{id:randomUUID(),family:"fish_drama3",time:Date.now()+seed,lines:[{text:"Fixture line "+seed,voice:speaker}],metrics:{duration:1,elapsed:1,rtf:1},sampling:{},seed,...fields},seed);
const old=take(mira,10),newer=take(leo,11);
const ids=[old,take(duplicate,12),take("vivian",13,{family:"qwen3_tts",variant:"0.6B-CustomVoice"}),take("voice_1",14,{family:"gigaedge_tts"}),take(deleted,15),take("",16),take(unsafe,17),take(long,18),take(pathName,19),take(accent,20,{family:undefined}),take("vivian",21),take("vivian",22,{family:"qwen3_tts",variant:"1.7B-CustomVoice"}),take(emoji,24)];
const init=store.bootstrap({ru:false}),project=init.items[0];
project.editing=true;
project.lines=ids.map((id,i)=>({uid:randomUUID(),text:"Editable line "+(i+1),voice:i===1?duplicate:leo,chosen:id,recordings:i===0?[old,newer]:[id],gap:i*75,pinned:false}));
 // An empty row is omitted as before; numbering stays archive order.
project.lines.splice(3,0,{uid:randomUUID(),text:"",voice:""});
store.change({databaseId:init.id,changes:[{key:"p:"+project.id,value:project,rev:init.revs["p:"+project.id]}]});
const multi=take(mira,23,{lines:[{text:"One",voice:mira},{text:"Two",voice:leo}]});
console.log(JSON.stringify({ids,old,newer,voices:{mira,duplicate,leo,unsafe,long,pathName,accent,emoji,deleted},files,multi,project:project.id}));
