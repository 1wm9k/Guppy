import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";
import {mediaVoiceCardFixture} from "./fixtures/media-voice-cards-state.mjs";
const params=x=>new URLSearchParams(x);
const query=(owner,id)=>params({kind:owner.kind,id:owner.id,voice:id});
function rows(root){const db=new DatabaseSync(path.join(root,"guppy.db"),{readOnly:true});try{return db.prepare("SELECT * FROM media ORDER BY kind,id").all();}finally{db.close();}}

test("History derives voice links only from live typed owners and exact saved line IDs",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-media-voice-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {store,files,deleted}=mediaVoiceCardFixture(root),before=rows(root);
  const card=(owner,id)=>store.mediaLibrary.voiceCard(query(owner,id));
  const entry=name=>store.mediaLibrary(params({limit:"48"})).items.find(x=>x.kind===files[name].kind&&x.id===files[name].id);
  assert.deepEqual(entry("voice").linkedVoices,[{id:files.voice.id,name:"Saved voice"}]);
  assert.deepEqual(entry("oneTake").linkedVoices,[{id:files.voiceOne.id,name:"Same voice"}]);
  assert.deepEqual(entry("mixedTake").linkedVoices,[{id:files.voiceOne.id,name:"Same voice"},{id:files.voiceTwo.id,name:"Same voice"}]);
  for(const name of ["take","legacy","stockTake","deletedTake","sourceOnly","asr","output"])assert.equal(entry(name).linkedVoices,undefined,name);
  assert.equal(files.voice.id,files.take.id,"the existing fixture deliberately collides IDs by kind");
  assert.equal(card(files.take,files.voice.id),null,"not a voice merely because the same UUID or later voice.take exists");
  assert.equal(entry("missingVoice").state,"unavailable");assert.equal(entry("missingVoice").linkedVoices[0].id,files.missingVoice.id);
  assert.equal(entry("missingWavTake").linkedVoices[0].id,files.missingVoice.id);
  assert.equal(card(files.voice,files.voice.id).name,"Saved voice");assert.equal(card(files.mixedTake,files.voiceTwo.id).text,"Second reference words");
  assert.equal(card(files.mixedTake,deleted),null);assert.equal(card(files.oneTake,files.voiceTwo.id),null);assert.equal(card(files.voiceOne,files.voiceTwo.id),null);
  assert.throws(()=>card(files.sourceOnly,files.voiceOne.id),/Invalid media library query/);
  for(const bad of [`kind=voices&id=${files.voice.id}&voice=${files.voice.id}&voice=${files.voiceTwo.id}`,`kind=voices&id=../a&voice=${files.voice.id}`,`kind=takes&id=${files.take.id}`,`kind=voices&id=${files.voice.id}&voice=${files.voice.id}&path=..`])assert.throws(()=>store.mediaLibrary.voiceCard(params(bad)),/Invalid media library query/);
  assert.deepEqual(rows(root),before,"card metadata reads do not mutate SQLite");
  store.removeVoice(files.voiceOne.id);
  assert.equal(card(files.oneTake,files.voiceOne.id),null);assert.equal(card(files.voiceOne,files.voiceOne.id),null);
  assert.equal(entry("oneTake").linkedVoices,undefined);assert.deepEqual(entry("mixedTake").linkedVoices,[{id:files.voiceTwo.id,name:"Same voice"}]);
  assert.equal(fs.existsSync(files.voiceOne.file),true,"unregistered orphan WAV isn't a live voice owner");
});

test("localhost reads exact voice card and deletion/refusal never invents source",{timeout:30000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-media-voice-http-")),{files}=mediaVoiceCardFixture(root);
  const listener=createServer().listen(0,"127.0.0.1");await once(listener,"listening");const port=listener.address().port;await new Promise(r=>listener.close(r));
  const app=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(port),STUDIO_DATA:root,DRAMA_URL:"",DRAMA_BIN:path.join(root,"no-engine")},stdio:["ignore","pipe","pipe"]});
  let logs="";app.stderr.on("data",x=>logs+=x);app.stdout.on("data",x=>logs+=x);
  t.after(async()=>{if(app.exitCode===null){app.kill();await once(app,"exit");}fs.rmSync(root,{recursive:true,force:true});});
  const base="http://127.0.0.1:"+port,card=(owner,id)=>fetch(base+"/api/media-library/voice?"+query(owner,id));
  for(let i=0;i<200;i++){try{if((await fetch(base+"/api/media-library")).ok)break;}catch{}if(i===199)throw Error(logs);await delay(30);}
  const before=rows(root),r=await card(files.mixedTake,files.voiceOne.id);assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");assert.equal((await r.json()).voice.id,files.voiceOne.id);
  assert.equal((await card(files.take,files.voice.id)).status,404);assert.equal((await card(files.asr,files.voice.id)).status,400);
  assert.equal((await card(files.voiceOne,files.voiceTwo.id)).status,404);assert.equal((await card(files.missingVoice,files.missingVoice.id)).status,200);
  assert.deepEqual(rows(root),before);
  const remove=await fetch(base+"/api/manage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:files.voiceOne.id,remove:true,confirmUsed:true})});assert.equal(remove.status,200,await remove.text());
  assert.equal((await card(files.oneTake,files.voiceOne.id)).status,404);assert.equal((await card(files.voiceOne,files.voiceOne.id)).status,404);
  const list=await (await fetch(base+"/api/media-library?limit=48")).json();assert.equal(list.items.find(x=>x.kind==="takes"&&x.id===files.oneTake.id).linkedVoices,undefined);
  assert.equal(list.items.some(x=>x.kind==="voices"&&x.id===files.voiceOne.id),false);assert.equal((await card(files.mixedTake,files.voiceTwo.id)).status,200);
});
