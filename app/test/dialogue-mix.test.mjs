import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {randomUUID,createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {createServer} from "node:net";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {database} from "../database.mjs";
import {pcmWave,turnAudio} from "../performance.mjs";
import {buildDialogueMix} from "../dialogue-mix.mjs";
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
function technical(frames,rate,channels,value){const pcm=Buffer.alloc(frames*channels*2);for(let i=0;i<frames;i++)for(let c=0;c<channels;c++)pcm.writeInt16LE((i%11<5?value:-value)*(c?-1:1),(i*channels+c)*2);return pcmWave(pcm,rate,channels);}
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-dialogue-mix-")),store=database(root),dir=path.join(root,"takes");await fs.mkdir(dir);t.after(()=>fs.rm(root,{recursive:true,force:true}));return {root,store,dir};}
async function take(f,bytes,{registered=true,id=randomUUID(),lines=1}={}){if(registered)f.store.save("takes",{id,time:Date.now(),lines:Array.from({length:lines},()=>({text:"Original technical fixture"})),metrics:{duration:999}});if(bytes)await fs.writeFile(path.join(f.dir,id+".wav"),bytes);return id;}
const part=(id,gap=0)=>({id,gap});
function checkTimeline(result){const a=turnAudio(result.wav),tl=result.timeline;assert.equal(a.rate,tl.rate);assert.equal(a.channels,tl.channels);assert.equal(a.pcm.length,tl.frames*tl.channels*2);let position=0;
 for(const [index,start,end,gapEnd] of tl.segments){assert.ok(Number.isInteger(index)&&start===position&&end>start&&gapEnd>=end);assert.ok(a.pcm.subarray(end*a.channels*2,gapEnd*a.channels*2).every(b=>b===0));position=gapEnd;}assert.equal(position,tl.frames);return a;
}
test("same-rate exact frames, selected snapshot order, missing owner and zero/trailing gaps, original bytes unchanged",async t=>{
 const f=await fixture(t),aBytes=technical(24001,24000,1,900),bBytes=technical(12137,24000,1,1700),a=await take(f,aBytes),b=await take(f,bBytes),missing=await take(f,null),orphan=await take(f,technical(4000,24000,1,1000),{registered:false}),wrongKind=await take(f,bBytes,{lines:2}),invalid=await take(f,Buffer.from("not a wav"));
 const result=await buildDialogueMix({...f,parts:[part(a,137),part(missing,4000),part(orphan,8000),part(wrongKind,7000),part(invalid,6000),part(b,9999)]}),audio=checkTimeline(result),gap=Math.round(24000*137/1000);
 assert.deepEqual(result.timeline.segments,[[0,0,24001,24001+gap],[5,24001+gap,24001+gap+12137,24001+gap+12137]]);
 assert.deepEqual(audio.pcm.subarray(0,24001*2),turnAudio(aBytes).pcm);assert.deepEqual(audio.pcm.subarray((24001+gap)*2),turnAudio(bBytes).pcm);
 assert.equal(sha(await fs.readFile(path.join(f.dir,a+".wav"))),sha(aBytes));assert.equal(sha(await fs.readFile(path.join(f.dir,b+".wav"))),sha(bBytes));
 // The same take can be deliberately selected on two rows. Snapshot it once
 // but include two independently indexed segments, including a zero gap.
 const repeat=await buildDialogueMix({...f,parts:[part(a),part(a,4321)]});checkTimeline(repeat);assert.deepEqual(repeat.timeline.segments,[[0,0,24001,24001],[1,24001,48002,48002]]);
 await assert.rejects(buildDialogueMix({...f,parts:[part(orphan),part(missing)]}),e=>e.status===404);
 await assert.rejects(buildDialogueMix({...f,parts:[part(a)],limit:aBytes.length-1}),e=>e.status===413);
 await assert.rejects(buildDialogueMix({...f,parts:[part("../../some-file")]}),/Invalid dialogue mix/);await assert.rejects(buildDialogueMix({...f,parts:[part(a,10001)]}),/Invalid dialogue mix/);
 const abort=new AbortController();abort.abort();await assert.rejects(buildDialogueMix({...f,parts:[part(a)],signal:abort.signal}),{name:"AbortError"});
});
test("actual ffmpeg mixed rate/channel output timeline uses measured resampled frames, not source metadata",async t=>{
 const f=await fixture(t),firstBytes=technical(16001,16000,1,1300),secondBytes=technical(17401,22050,1,2500),thirdBytes=technical(12007,24000,2,3300),a=await take(f,firstBytes),b=await take(f,secondBytes),c=await take(f,thirdBytes);
 const result=await buildDialogueMix({...f,parts:[part(a,305),part(b,0),part(c,7000)]}),audio=checkTimeline(result),[s1,s2,s3]=result.timeline.segments;
 assert.equal(result.timeline.rate,24000);assert.equal(result.timeline.channels,2);assert.ok(Math.abs((s1[2]-s1[1])-Math.round(16001*24000/16000))<=2);assert.ok(Math.abs((s2[2]-s2[1])-Math.round(17401*24000/22050))<=2);assert.equal(s1[3]-s1[2],7320);assert.equal(s2[3],s2[2]);assert.equal(s3[2]-s3[1],12007);
 assert.deepEqual(audio.pcm.subarray(s3[1]*4,s3[2]*4),turnAudio(thirdBytes).pcm);
 for(const [id,bytes] of [[a,firstBytes],[b,secondBytes],[c,thirdBytes]])assert.equal(sha(await fs.readFile(path.join(f.dir,id+".wav"))),sha(bytes));
});
test("symlink and redirected take directory do not produce playable segments",{skip:process.platform==="win32"?"symlink fixture requires POSIX":false},async t=>{
 const f=await fixture(t),a=await take(f,technical(12000,24000,1,1700)),symlink=await take(f,null),source=path.join(f.dir,a+".wav");await fs.symlink(source,path.join(f.dir,symlink+".wav"));
 const result=await buildDialogueMix({...f,parts:[part(symlink,9999),part(a,200)]});assert.deepEqual(result.timeline.segments,[[1,0,12000,12000]]);
 await fs.rename(f.dir,f.dir+"-moved");await fs.symlink(f.dir+"-moved",f.dir);await assert.rejects(buildDialogueMix({...f,parts:[part(a)]}),e=>e.status===404);
});
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("real local HTTP playback sends exact WAV+timeline, leaves ordinary export response unchanged and writes no Studio state",{timeout:15000},async t=>{
 const f=await fixture(t),a=await take(f,technical(16001,16000,1,1300)),b=await take(f,technical(12007,24000,2,1900)),missing=await take(f,null),p=await port(),base="http://127.0.0.1:"+p;
 const app=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),STUDIO_DATA:f.root,DRAMA_URL:"http://127.0.0.1:9",DRAMA_BIN:""},stdio:["ignore","pipe","pipe"]});let logs="";app.stdout.on("data",x=>logs+=x);app.stderr.on("data",x=>logs+=x);t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}});
 for(let i=0;i<300;i++){try{if((await fetch(base+"/api/install").then(r=>r.json())).ready)break;}catch{}if(i===299)throw Error(logs);await delay(15);}
 const post=(route,body)=>fetch(base+route,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),parts=[part(a,175),part(missing,9999),part(b,8000)],before=f.store.list("takes");
 const r=await post("/api/dialogue-mix",{parts});assert.equal(r.status,200,logs);assert.match(r.headers.get("content-type"),/^audio\/wav/);const timeline=JSON.parse(r.headers.get("x-guppy-dialogue-timeline")),wav=Buffer.from(await r.arrayBuffer());checkTimeline({wav,timeline});assert.deepEqual(timeline.segments.map(x=>x[0]),[0,2]);
 const exportResponse=await post("/api/export",{parts:[part(a,175),part(b,8000)],format:"wav",speed:1});assert.equal(exportResponse.status,200);assert.equal(exportResponse.headers.get("x-guppy-dialogue-timeline"),null);assert.deepEqual(Buffer.from(await exportResponse.arrayBuffer()),wav);
 assert.deepEqual(f.store.list("takes"),before);assert.equal((await post("/api/dialogue-mix",{parts:[part(missing)]})).status,404);assert.equal((await post("/api/dialogue-mix",{parts,format:"wav"})).status,400);
});
