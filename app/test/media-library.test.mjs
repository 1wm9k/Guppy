import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {mediaFixture} from "./fixtures/media-library-state.mjs";
import {mediaLibraryQuery} from "../media-library.mjs";
import {recordingHash as sha} from "../asr-source.mjs";

const params=q=>new URLSearchParams(q);
const keys=items=>items.map(x=>x.kind+"/"+x.id);
function snapshot(root){
  const db=new DatabaseSync(path.join(root,"guppy.db"),{readOnly:true});
  try{return {version:db.prepare("PRAGMA user_version").get(),media:db.prepare("SELECT * FROM media ORDER BY kind,id").all(),config:db.prepare("SELECT * FROM config ORDER BY key").all(),journal:db.prepare("SELECT * FROM deletion_journal").all()};}finally{db.close();}
}
function find(page,entry){return page.items.find(x=>x.kind===entry.kind&&x.id===entry.id);}
function hashFiles(files){return Object.fromEntries(Object.entries(files).map(([k,v])=>[k,sha(fs.readFileSync(v.file))]));}

test("media library projects each registered physical owner once, exact linked results and bounded stable pages without writes",async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-library-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {store,files,results,orphan}=mediaFixture(root,52),initial=snapshot(root),hashes=hashFiles(files);
  const page=q=>store.mediaLibrary(params(q));
  let p=page("limit=24"),all=[...p.items];assert.equal(p.items.length,24);assert.ok(p.nextCursor);
  assert.throws(()=>page("filter=takes&cursor="+p.nextCursor),/Invalid media library query/);
  assert.throws(()=>page("q=Tie&cursor="+p.nextCursor),/Invalid media library query/);
  assert.throws(()=>page("filter=unknown"),/Invalid media library query/);
  while(p.nextCursor){p=page("limit=24&cursor="+p.nextCursor);assert.ok(p.items.length<=24);all.push(...p.items);}
  assert.deepEqual(keys(all).sort(),Object.values(files).map(x=>x.kind+"/"+x.id).sort());
  assert.equal(new Set(keys(all)).size,all.length);assert.equal(all.some(x=>x.id===orphan),false);
  assert.ok(all.every(x=>x.state==="unchecked"));
  const file=entry=>all.find(x=>x.kind===entry.kind&&x.id===entry.id);
  assert.equal(file(files.take).duration,3);assert.equal(file(files.legacy).duration,null);assert.equal(file(files.voice).duration,null);
  assert.equal(file(files.voice).role,"reference");assert.equal(file(files.take).id,file(files.voice).id);
  for(const name of ["asr","vad","diar","iso","output","simA","simB"]){
    const expected={asr:"asr",vad:"vad",diar:"diar",iso:"s2s",output:"s2s",simA:"spk",simB:"spk"}[name];
    assert.deepEqual(file(files[name]).linkedResult,{task:expected,id:results[expected]});
  }
  assert.equal(file(files.sourceOnly).linkedResult,undefined);
  assert.equal(file(files.vad).task,"vad");assert.equal(file(files.output).role,"derived");
  assert.equal(file(files.output).name,"Noise input.wav");
  assert.equal(file(files.output).rate,48000);
  assert.equal(page("filter=asr").items.length,2);
  assert.deepEqual(keys(page("filter=voices").items),["voices/"+files.voice.id]);
  assert.equal(page("filter=tools").items.length,6);
  assert.equal(page("filter=asr&q="+encodeURIComponent("РУССКАЯ")).items[0].id,files.asr.id);
  assert.equal(page("filter=tools&q=NOISE").items.length,2);
  assert.equal(page("q=PRIVATE_TRANSCRIPT_FIXTURE").items.length,0);
  assert.equal(page("q=SECRET_TEST").items.length,0);
  const serialized=JSON.stringify(all);for(const field of ["PRIVATE_TRANSCRIPT_FIXTURE","SECRET_TEST","Reference text not in inventory","sha","modelKey","embedding_dim",root])assert.equal(serialized.includes(field),false,field);
  for(const invalid of ["limit=0","limit=49","limit=1.5","limit=01","filter=__proto__","cursor=bogus","cursor=..%2F","filter=all&filter=takes","path=..","q="+"x".repeat(201)])assert.throws(()=>mediaLibraryQuery(params(invalid)),/Invalid media library query/,invalid);
  assert.deepEqual(snapshot(root),initial);assert.deepEqual(hashFiles(files),hashes);
  const backup=await store.fullBackup();
  assert.ok(fs.existsSync(path.join(backup,"complete.txt")));
  for(const [name,entry] of Object.entries(files))assert.equal(sha(fs.readFileSync(path.join(backup,entry.kind,entry.id+".wav"))),hashes[name]);
  assert.ok(!fs.existsSync(path.join(backup,"tool-inputs",orphan+".wav")));
  fs.renameSync(files.asr.file,files.asr.file+".kept");
  const missing=find(page("filter=asr"),files.asr);assert.equal(missing.state,"unavailable");assert.deepEqual(missing.linkedResult,{task:"asr",id:results.asr});
  await assert.rejects(store.fullBackup(),/Backup file missing or changed/);
  fs.renameSync(files.asr.file+".kept",files.asr.file);
  const changed=Buffer.from(fs.readFileSync(files.output.file));changed[changed.length-1]^=1;fs.writeFileSync(files.output.file,changed);
  assert.equal(find(page("filter=tools"),files.output).state,"unchecked","presence is not an optimistic SHA verdict");
  await assert.rejects(store.fullBackup(),/Backup audio-tool recording changed/);
  if(process.platform==="linux"){
    const retained=files.voice.file+".kept";fs.renameSync(files.voice.file,retained);fs.symlinkSync(files.take.file,files.voice.file);
    assert.equal(find(page("filter=voices"),files.voice).state,"unavailable");
    assert.equal(fs.readlinkSync(files.voice.file),files.take.file);
    fs.unlinkSync(files.voice.file);fs.renameSync(retained,files.voice.file);
  }
  // An invalid association cannot open the result or pass output receipt.
  const row=store.read("tool-results",results.s2s);store.save("tool-results",{...row,output:{...row.output,size:row.output.size-1}});
  assert.equal(find(page("filter=tools"),files.output).state,"unavailable");assert.equal(find(page("filter=tools"),files.output).linkedResult,undefined);
});

test("real localhost library lists/read receipts, protected Range, orphan and corruption, refresh without native inference", {timeout:30000}, async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-library-http-")),f=mediaFixture(root,2);
  const listener=createServer().listen(0,"127.0.0.1");await once(listener,"listening");const port=listener.address().port;await new Promise(r=>listener.close(r));
  const app=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(port),STUDIO_DATA:root,DRAMA_URL:"",DRAMA_BIN:path.join(root,"no-engine")},stdio:["ignore","pipe","pipe"],
  });let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}fs.rmSync(root,{recursive:true,force:true});});
  const base="http://127.0.0.1:"+port,get=(url,options)=>fetch(base+url,options);
  for(let i=0;i<150;i++){try{if((await get("/api/media-library")).ok)break;}catch{}if(i===149)throw Error(logs);await delay(30);}
  const library=async query=>{const r=await get("/api/media-library"+(query?"?"+query:""));assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");return r.json();};
  const before=snapshot(root),hashes=hashFiles(f.files),all=await library("limit=48");
  assert.deepEqual(keys(all.items).sort(),Object.values(f.files).map(x=>x.kind+"/"+x.id).sort());
  const audioURL=x=>"/"+x.kind+"/"+x.id+".wav";
  for(const [name,x] of Object.entries(f.files)){
    const bytes=fs.readFileSync(x.file),first=await get(audioURL(x),{headers:{Range:"bytes=0-0"}});
    assert.equal(first.status,206,name);assert.equal(first.headers.get("content-type"),"audio/wav");assert.equal(first.headers.get("content-range"),"bytes 0-0/"+bytes.length);assert.deepEqual(Buffer.from(await first.arrayBuffer()),bytes.subarray(0,1));
    const actual=await get(audioURL(x)+"?download=1");assert.equal(actual.status,200);assert.deepEqual(Buffer.from(await actual.arrayBuffer()),bytes);
  }
  assert.equal((await get("/api/media-library?limit=999")).status,400);
  assert.equal((await get("/api/media-library?kind=../")).status,400);
  assert.equal((await get("/api/media-library?cursor=abc")).status,400);
  assert.equal((await get("/tool-inputs/"+f.orphan+".wav")).status,404);
  assert.deepEqual(snapshot(root),before);assert.deepEqual(hashFiles(f.files),hashes);
  const original=fs.readFileSync(f.files.asr.file),changed=Buffer.from(original);changed[changed.length-1]^=1;fs.writeFileSync(f.files.asr.file,changed);
  assert.equal(find(await library("filter=asr"),f.files.asr).state,"unchecked");
  assert.equal((await get(audioURL(f.files.asr),{headers:{Range:"bytes=0-0"}})).status,404);
  fs.writeFileSync(f.files.asr.file,original);assert.equal((await get(audioURL(f.files.asr))).status,200);
  fs.renameSync(f.files.output.file,f.files.output.file+".kept");
  assert.equal(find(await library("filter=tools"),f.files.output).state,"unavailable");
  assert.equal((await get(audioURL(f.files.output))).status,404);
  fs.renameSync(f.files.output.file+".kept",f.files.output.file);
  const newId=randomUUID(),newFile=path.join(root,"takes",newId+".wav");fs.writeFileSync(newFile,f.wav);f.store.save("takes",{id:newId,time:Date.now(),lines:[{text:"Newly registered"}],family:"fish_drama3"});
  assert.equal((await library("limit=1")).items[0].id,newId);
  t.diagnostic("All five registered physical kinds served exact WAV and Range; equal-size typed corruption rejected at read, missing retained metadata, fresh row shown, no model start.");
});
