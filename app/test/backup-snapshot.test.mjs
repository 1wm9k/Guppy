import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {deletionManager,deletionIdentity} from "../deletion.mjs";
import {pcmWave} from "../performance.mjs";
async function fixture(t){
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),"guppy-backup-snapshot-"));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  await fsp.mkdir(path.join(root,"voices"));await fsp.mkdir(path.join(root,"takes"));
  const store=database(root),other=database(root),journal=deletionManager(root,other),id=randomUUID(),take=randomUUID(),wav=pcmWave(Buffer.alloc(48000),24000),voice=path.join(root,"voices",id+".wav"),recording=path.join(root,"takes",take+".wav"),backups=path.join(root,"backups");
  await fsp.writeFile(voice,wav);await fsp.writeFile(recording,wav);store.save("voices",{id,name:"Fixture",source:"import",time:1});store.save("takes",{id:take,lines:[{text:"Original"}],time:2});
  return {root,store,other,journal,id,take,wav,voice,recording,backups};
}
const exists=file=>fsp.stat(file).then(()=>true,()=>false);
async function newest(f){return path.join(f.backups,(await fsp.readdir(f.backups)).filter(n=>/^Guppy-\d+$/.test(n)).sort().at(-1));}
function snapshotRows(dir,kind){const db=new DatabaseSync(path.join(dir,"guppy.db"),{readOnly:true});try{return db.prepare("SELECT id FROM media WHERE kind=?").all(kind).map(r=>r.id);}finally{db.close();}}
async function matching(f,dir){
  assert.ok(await exists(path.join(dir,"complete.txt")));
  for(const [kind,id] of [["voices",f.id],["takes",f.take]]){
    assert.ok(snapshotRows(dir,kind).includes(id));assert.deepEqual(await fsp.readFile(path.join(dir,kind,id+".wav")),f.wav);
  }
}

test("snapshot-listed voice deleted by another DB instance after SQLite backup must never produce false complete marker",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t);const good=await f.store.fullBackup();await matching(f,good);
  const mkdir=fs.mkdirSync;let triggered=false;
  fs.mkdirSync=function(dir,...args){const result=mkdir.call(this,dir,...args);if(!triggered&&typeof dir==="string"&&dir.startsWith(f.backups+path.sep)&&path.basename(dir)==="voices"){
    triggered=true;f.journal.run([{kind:"voice",id:f.id,source:f.voice,expected:deletionIdentity(f.voice)}],{commit(){f.other.removeVoice(f.id);}});
  }return result;};
  try{await assert.rejects(f.store.fullBackup(),/Backup file missing or changed/);}finally{fs.mkdirSync=mkdir;}
  assert.equal(triggered,true);const failed=await newest(f);assert.notEqual(failed,good);assert.ok(snapshotRows(failed,"voices").includes(f.id));assert.equal(await exists(path.join(failed,"voices",f.id+".wav")),false);assert.equal(await exists(path.join(failed,"complete.txt")),false);
  assert.equal(f.store.backupInfo().location,good);assert.deepEqual(await fsp.readFile(f.recording),f.wav);assert.equal(f.journal.pending(),false);
  // Simulate an old buggy completed backup. The visible latest backup must
  // not bless a marker whose snapshot-listed audio is absent.
  await fsp.writeFile(path.join(failed,"complete.txt"),new Date().toISOString());assert.equal(f.store.backupInfo().location,good);
});

test("new media committed between live receipt capture and SQLite snapshot fails honestly; retry contains exact rows",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),id=randomUUID(),newFile=path.join(f.root,"voices",id+".wav"),mkstage=fs.mkdtempSync;let triggered=false;
  fs.mkdtempSync=function(dir,...args){const result=mkstage.call(this,dir,...args);if(!triggered&&dir===path.join(f.backups,".guppy-snapshot-")){
    triggered=true;fs.writeFileSync(newFile,f.wav);f.other.save("voices",{id,name:"New voice",source:"import",time:3});
  }return result;};
  try{await assert.rejects(f.store.fullBackup(),/Backup media changed/);}finally{fs.mkdtempSync=mkstage;}
  const failed=await newest(f);assert.ok(snapshotRows(failed,"voices").includes(id));assert.equal(await exists(path.join(failed,"complete.txt")),false);
  const complete=await f.store.fullBackup();await matching(f,complete);assert.ok(snapshotRows(complete,"voices").includes(id));assert.deepEqual(await fsp.readFile(path.join(complete,"voices",id+".wav")),f.wav);
});

test("replacement before source open and after destination write prevents completion, preserves both copies",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),open=fsp.open,kept=f.voice+".kept",replacement=Buffer.alloc(f.wav.length,77);let sourceRace=false;
  fsp.open=async function(file,...args){if(file===f.voice&&!sourceRace){sourceRace=true;await fsp.rename(file,kept);await fsp.writeFile(file,replacement,{flag:"wx"});}return open.call(this,file,...args);};
  try{await assert.rejects(f.store.fullBackup(),/Backup file missing or changed/);}finally{fsp.open=open;}
  assert.equal(await exists(path.join(await newest(f),"complete.txt")),false);assert.deepEqual(await fsp.readFile(kept),f.wav);assert.deepEqual(await fsp.readFile(f.voice),replacement);
  await fsp.unlink(f.voice);await fsp.rename(kept,f.voice);
  let destRace=false,raced;
  fsp.open=async function(file,...args){const h=await open.call(this,file,...args);if(typeof file==="string"&&file.startsWith(f.backups+path.sep)&&file.endsWith(".wav")&&!destRace){const write=h.write.bind(h);h.write=async(...writeArgs)=>{
    const result=await write(...writeArgs);if(!destRace){destRace=true;raced=file;await fsp.rename(file,file+".kept");await fsp.writeFile(file,"KEEP destination replacement",{flag:"wx"});}return result;
  };}return h;};
  try{await assert.rejects(f.store.fullBackup(),/Backup file missing or changed/);}finally{fsp.open=open;}
  assert.equal(await exists(path.join(await newest(f),"complete.txt")),false);assert.equal(await fsp.readFile(raced,"utf8"),"KEEP destination replacement");assert.deepEqual(await fsp.readFile(raced+".kept"),f.wav);assert.deepEqual(await fsp.readFile(f.voice),f.wav);
  await matching(f,await f.store.fullBackup());
});

test("source symlinks are refused before backup and same-size destination write corruption cannot be marked complete",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),kept=f.voice+".kept";await fsp.rename(f.voice,kept);await fsp.symlink(kept,f.voice);
  await assert.rejects(f.store.fullBackup(),/Backup file missing or changed/);assert.deepEqual(await fsp.readFile(kept),f.wav);
  await fsp.unlink(f.voice);await fsp.rename(kept,f.voice);
  const open=fsp.open;let corrupted=false;
  fsp.open=async function(file,...args){const h=await open.call(this,file,...args);if(typeof file==="string"&&file.startsWith(f.backups+path.sep)&&file.endsWith(".wav")&&!corrupted){const write=h.write.bind(h);h.write=async(buf,offset,length,position)=>{
    if(!corrupted){corrupted=true;const changed=Buffer.from(buf);changed[offset]^=255;return write(changed,offset,length,position);}return write(buf,offset,length,position);
  };}return h;};
  try{await assert.rejects(f.store.fullBackup(),/Backup file missing or changed/);}finally{fsp.open=open;}
  assert.equal(await exists(path.join(await newest(f),"complete.txt")),false);assert.deepEqual(await fsp.readFile(f.voice),f.wav);await matching(f,await f.store.fullBackup());
});


test("SQLite snapshot never overwrites an unrelated final backup DB, private stage is removed only when owned",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),open=fsp.open;let target,observedStage;
  fsp.open=async function(file,...args){if(!target&&typeof file==="string"&&path.basename(file)==="guppy.db"&&path.dirname(path.dirname(file))===f.backups&&/^Guppy-\d+$/.test(path.basename(path.dirname(file)))&&typeof args[0]==="string"&&args[0].includes("x")){
    const dirs=(await fsp.readdir(f.backups)).filter(n=>n.startsWith(".guppy-snapshot-"));assert.equal(dirs.length,1);
    observedStage=path.join(f.backups,dirs[0]);assert.equal((await fsp.stat(observedStage)).mode&0o077,0);
    target=file;const sentinel=new DatabaseSync(file);sentinel.exec("CREATE TABLE unrelated(message TEXT); INSERT INTO unrelated VALUES ('KEEP replacement DB')");sentinel.close();
  }return open.call(this,file,...args);};
  try{await assert.rejects(f.store.fullBackup(),/EEXIST/);}finally{fsp.open=open;}
  assert.ok(target);const sentinel=new DatabaseSync(target,{readOnly:true});try{
    assert.equal(sentinel.prepare("SELECT message FROM unrelated").get().message,"KEEP replacement DB");assert.equal(sentinel.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='media'").get(),undefined);
  }finally{sentinel.close();}
  assert.equal(await exists(path.join(path.dirname(target),"complete.txt")),false);assert.equal(await exists(observedStage),false);assert.deepEqual(await fsp.readFile(f.voice),f.wav);
  const good=await f.store.fullBackup();await matching(f,good);assert.equal((await fsp.readdir(f.backups)).filter(n=>n.startsWith(".guppy-snapshot-")).length,0);
});

test("private snapshot cleanup preserves a substituted stage file and does not publish an invalid DB",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),open=fsp.open;let staged,retained;
  fsp.open=async function(file,...args){if(!staged&&typeof file==="string"&&path.basename(file)==="snapshot.db"&&path.basename(path.dirname(file)).startsWith(".guppy-snapshot-")){
    staged=file;retained=file+".retained";await fsp.rename(file,retained);await fsp.writeFile(file,"KEEP stage replacement",{flag:"wx"});
  }return open.call(this,file,...args);};
  try{await assert.rejects(f.store.fullBackup(),/Backup file missing or changed/);}finally{fsp.open=open;}
  assert.ok(staged);assert.equal(await fsp.readFile(staged,"utf8"),"KEEP stage replacement");assert.ok(await exists(retained));
  const failed=await newest(f);assert.equal(await exists(path.join(failed,"guppy.db")),false);assert.equal(await exists(path.join(failed,"complete.txt")),false);
  assert.deepEqual(await fsp.readFile(f.voice),f.wav);await matching(f,await f.store.fullBackup());assert.equal(await fsp.readFile(staged,"utf8"),"KEEP stage replacement");
});
