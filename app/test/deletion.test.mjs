import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {randomUUID,createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {deletionManager,deletionIdentity} from "../deletion.mjs";
import {pcmWave} from "../performance.mjs";

async function fixture(t){
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),"guppy-deletion-"));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  await fsp.mkdir(path.join(root,"voices"));await fsp.mkdir(path.join(root,"takes"));
  const store=database(root),journal=deletionManager(root,store),id=randomUUID(),other=randomUUID(),take=randomUUID(),voice=path.join(root,"voices",id+".wav"),independent=path.join(root,"voices",other+".wav"),recording=path.join(root,"takes",take+".wav"),wav=pcmWave(Buffer.alloc(48000),24000);
  const model=path.join(root,"model.gguf"),companion=path.join(root,"config.json"),modelBytes=Buffer.from("fixture model bytes"),modelId=createHash("sha256").update(process.platform==="win32"?model.toLowerCase():model).digest("hex").slice(0,20);
  await fsp.writeFile(voice,wav);await fsp.writeFile(independent,wav);await fsp.writeFile(recording,wav);await fsp.writeFile(model,modelBytes);await fsp.writeFile(companion,"keep companion");
  const voiceRow={id,modelKey:modelId,take,name:"Fixture voice",time:1},takeRow={id:take,modelKey:modelId,time:1,lines:[{text:"Original test"}]} ,oldModel={version:5,file:model,items:[{id:modelId,file:model,name:"model.gguf"}]};
  store.save("voices",voiceRow);store.save("voices",{id:other,name:"Independent",time:2});store.save("takes",takeRow);store.config("model",oldModel);
  const voiceTarget={kind:"voice",id,source:voice,expected:deletionIdentity(voice)},modelTarget={kind:"model",id:modelId,source:model,expected:deletionIdentity(model)};
  return {root,store,journal,id,other,take,voice,independent,recording,wav,model,modelId,modelBytes,companion,voiceRow,takeRow,oldModel,voiceTarget,modelTarget};
}
const db=f=>new DatabaseSync(path.join(f.root,"guppy.db"));
async function intact(f){
  assert.deepEqual(await fsp.readFile(f.voice),f.wav);assert.deepEqual(await fsp.readFile(f.model),f.modelBytes);assert.deepEqual(f.store.read("voices",f.id),f.voiceRow);assert.deepEqual(f.store.config("model"),f.oldModel);
  assert.deepEqual(await fsp.readFile(f.independent),f.wav);assert.deepEqual(await fsp.readFile(f.recording),f.wav);assert.deepEqual(f.store.read("takes",f.take),f.takeRow);assert.equal(await fsp.readFile(f.companion,"utf8"),"keep companion");
}
async function stageFiles(f){return (await Promise.all([f.root,path.join(f.root,"voices")].map(async dir=>(await fsp.readdir(dir)).filter(n=>n.endsWith(".stage")).map(n=>path.join(dir,n))))).flat();}
async function child(f,mode){
  const proc=spawn(process.execPath,[fileURLToPath(new URL("./fixtures/deletion-process.mjs",import.meta.url))],{env:{...process.env,GUPPY_TEST_DELETE_ROOT:f.root,GUPPY_TEST_DELETE_MODE:mode,GUPPY_TEST_DELETE_VOICE:f.id},stdio:["ignore","pipe","pipe"]});
  let out="";proc.stdout.on("data",b=>out+=b);proc.stderr.on("data",b=>out+=b);
  const done=once(proc,"exit").then(([code,signal])=>({code,signal,out}));return {proc,done};
}
async function exists(file){return fsp.stat(file).then(()=>true,()=>false);}
async function until(predicate){for(let i=0;i<200;i++){if(await predicate())return;await delay(20);}throw Error("Fixture wait timeout");}

test("v2 database migration snapshot contains matching data and journal starts empty, v3 refuses unsafe pending backups",async t=>{
  const f=await fixture(t),old=db(f);old.exec("DROP TABLE deletion_journal; PRAGMA user_version=2");old.close();
  const migrated=database(f.root);assert.deepEqual(migrated.read("takes",f.take),f.takeRow);assert.deepEqual(migrated.read("voices",f.id),f.voiceRow);assert.deepEqual(migrated.config("model"),f.oldModel);assert.deepEqual(migrated.deletionOperations(),[]);
  const d=db(f);assert.equal(d.prepare("PRAGMA user_version").get().user_version,3);d.close();
  const backupDir=path.join(f.root,"backups"),snapshot=(await fsp.readdir(backupDir)).find(x=>x.startsWith("before-deletion-journal"));assert.ok(snapshot);
  const oldDb=new DatabaseSync(path.join(backupDir,snapshot),{readOnly:true});try{
    assert.equal(oldDb.prepare("PRAGMA user_version").get().user_version,2);assert.deepEqual(JSON.parse(oldDb.prepare("SELECT value FROM media WHERE kind='voices' AND id=?").get(f.id).value),f.voiceRow);
    assert.deepEqual(JSON.parse(oldDb.prepare("SELECT value FROM config WHERE key='model'").get().value),f.oldModel);
  }finally{oldDb.close();}
  const backup=await migrated.fullBackup();assert.ok(await exists(path.join(backup,"complete.txt")));assert.deepEqual(await fsp.readFile(path.join(backup,"voices",f.id+".wav")),f.wav);
});

test("v1 upgrade preserves legacy workspace text, model and voice identities, then snapshots the compatible v2 state",async t=>{
  const f=await fixture(t),boot=f.store.bootstrap({ru:false}),project=boot.items[0],line=project.lines[0];
  const d=db(f);d.exec("DROP TABLE deletion_journal; PRAGMA user_version=1");
  d.prepare("UPDATE lines SET value=? WHERE workspace=? AND id=?").run(JSON.stringify({...line,text:"Legacy dialogue",voice:f.id,qSpeaker:"Ryan"}),project.id,line.uid);
  d.prepare("UPDATE workspaces SET value=? WHERE id=?").run(JSON.stringify({id:project.id,name:project.name,sampling:{temperature:.4},resultList:[f.take]}),project.id);
  d.close();
  const migrated=database(f.root),p=migrated.getProject(project.id),v=migrated.read("voices",f.id),recording=migrated.read("takes",f.take);
  assert.equal(p.lines[0].text,"Legacy dialogue");assert.equal(p.lines[0].uid,line.uid);assert.equal(p.lines[0].voice,f.id);assert.equal(p.lines[0].assignments["qwen3_tts:1.7B-CustomVoice"].speaker,"Ryan");
  assert.deepEqual(p.modelSampling.fish_drama3,{temperature:.4});assert.equal(recording.modelKey,f.modelId);assert.equal(v.id,f.id);assert.equal(v.take,f.take);assert.deepEqual(migrated.config("model"),f.oldModel);
  assert.deepEqual(await fsp.readFile(f.voice),f.wav);assert.deepEqual(await fsp.readFile(f.recording),f.wav);
  const names=await fsp.readdir(path.join(f.root,"backups"));
  for(const [prefix,version] of [["before-1.4.3",1],["before-deletion-journal",2]]) {
    const name=names.find(n=>n.startsWith(prefix));assert.ok(name);const snap=new DatabaseSync(path.join(f.root,"backups",name),{readOnly:true});
    try{assert.equal(snap.prepare("PRAGMA user_version").get().user_version,version);assert.equal(JSON.parse(snap.prepare("SELECT value FROM lines WHERE workspace=? AND id=?").get(project.id,line.uid).value).text,"Legacy dialogue");}finally{snap.close();}
  }
  assert.equal(migrated.deletionOperations().length,0);
});

test("SQLite abort rolls back staged model and voice plus model config; successful retry deletes only approved files",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),d=db(f);t.after(()=>d.close());d.exec("CREATE TRIGGER fixture_abort BEFORE DELETE ON media WHEN OLD.kind='voices' BEGIN SELECT RAISE(ABORT,'fixture DB failure'); END");
  assert.throws(()=>f.journal.run([f.modelTarget,f.voiceTarget],{commit(){f.store.config("model",{items:[]});f.store.removeVoice(f.id);}}),/fixture DB failure/);
  await intact(f);assert.deepEqual(await stageFiles(f),[]);assert.equal(f.journal.pending(),false);
  d.exec("DROP TRIGGER fixture_abort");
  // Re-capture identities after staging + rollback changed link timestamps.
  const targets=[{...f.modelTarget,expected:deletionIdentity(f.model)},{...f.voiceTarget,expected:deletionIdentity(f.voice)}];
  assert.deepEqual(f.journal.run(targets,{commit(){f.store.config("model",{items:[]});f.store.removeVoice(f.id);}}).warnings,[]);
  assert.equal(await exists(f.model),false);assert.equal(await exists(f.voice),false);assert.throws(()=>f.store.read("voices",f.id),/Missing/);assert.deepEqual(f.store.config("model"),{items:[]});
  assert.deepEqual(await fsp.readFile(f.independent),f.wav);assert.deepEqual(await fsp.readFile(f.recording),f.wav);assert.deepEqual(f.store.read("takes",f.take),f.takeRow);assert.equal(await fsp.readFile(f.companion,"utf8"),"keep companion");assert.equal(f.journal.pending(),false);
});

test("ignored journal cleanup is reported as pending even when authorized file cleanup succeeded",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),d=db(f);t.after(()=>d.close());d.exec("CREATE TRIGGER fixture_ignore_cleanup BEFORE DELETE ON deletion_journal BEGIN SELECT RAISE(IGNORE); END");
  const result=f.journal.run([f.voiceTarget],{commit(){f.store.removeVoice(f.id);}});
  assert.equal(result.warnings.length,1);assert.match(result.warnings[0].message,/Deletion journal changed/);assert.equal(f.journal.pending(),true);
  assert.equal(await exists(f.voice),false);assert.deepEqual(await stageFiles(f),[]);assert.throws(()=>f.store.read("voices",f.id),/Missing/);
  await assert.rejects(f.store.fullBackup(),/Deletion recovery pending/);d.exec("DROP TRIGGER fixture_ignore_cleanup");
  assert.deepEqual(f.journal.recover(),[]);assert.equal(f.journal.pending(),false);
});

test("link failure rolls back earlier stage; stage collision preserves unrelated path and blocks unsafe backup",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),link=fs.linkSync;let collision;
  fs.linkSync=function(src,dest){if(src===f.voice&&dest.endsWith(".stage")){const e=Error("fixture no hardlink");e.code="EPERM";throw e;}return link.call(this,src,dest);};
  try{assert.throws(()=>f.journal.run([f.modelTarget,f.voiceTarget],{commit(){throw Error("must not commit");}}),/fixture no hardlink/);}finally{fs.linkSync=link;}
  await intact(f);assert.deepEqual(await stageFiles(f),[]);assert.equal(f.journal.pending(),false);
  fs.linkSync=function(src,dest){if(src===f.voice&&dest.endsWith(".stage")){collision=dest;fs.writeFileSync(dest,"KEEP unrelated stage",{flag:"wx"});}return link.call(this,src,dest);};
  try{assert.throws(()=>f.journal.run([{...f.voiceTarget,expected:deletionIdentity(f.voice)}],{commit(){throw Error("must not commit");}}),/Deletion recovery pending/);}finally{fs.linkSync=link;}
  await intact(f);assert.equal(await fsp.readFile(collision,"utf8"),"KEEP unrelated stage");assert.equal(f.journal.pending(),true);assert.ok(f.journal.warnings().length);
  await assert.rejects(f.store.fullBackup(),/Deletion recovery pending/);
  await fsp.unlink(collision);assert.deepEqual(f.journal.recover(),[]);assert.equal(f.journal.pending(),false);
  assert.ok(await exists(path.join(await f.store.fullBackup(),"complete.txt")));
});

test("observed source replacement during stage and replaced committed stage preserve every unrelated file",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),link=fs.linkSync;let moved;
  fs.linkSync=function(src,dest){const r=link.call(this,src,dest);if(src===f.voice&&dest.endsWith(".stage")){
    moved=src+".fixture-original";fs.renameSync(src,moved);fs.writeFileSync(src,"KEEP replacement",{flag:"wx"});
  }return r;};
  try{assert.throws(()=>f.journal.run([f.voiceTarget],{commit(){throw Error("must not commit");}}),/Deletion recovery pending/);}finally{fs.linkSync=link;}
  const staged=f.store.deletionOperations()[0].operation.targets[0].stage;
  assert.equal(await fsp.readFile(f.voice,"utf8"),"KEEP replacement");assert.deepEqual(await fsp.readFile(moved),f.wav);assert.deepEqual(await fsp.readFile(staged),f.wav);assert.deepEqual(f.store.read("voices",f.id),f.voiceRow);
  await fsp.unlink(f.voice);await fsp.rename(moved,f.voice);assert.deepEqual(f.journal.recover(),[]);assert.deepEqual(await fsp.readFile(f.voice),f.wav);
  const c=await child(f,"committed");assert.equal((await c.done).code,19);
  const oldStage=f.store.deletionOperations()[0].operation.targets[0].stage,kept=oldStage+".fixture-original";
  await fsp.rename(oldStage,kept);await fsp.writeFile(oldStage,"KEEP unrelated stage",{flag:"wx"});
  assert.ok(f.journal.recover().length);assert.equal(await fsp.readFile(oldStage,"utf8"),"KEEP unrelated stage");assert.deepEqual(await fsp.readFile(kept),f.wav);assert.equal(f.journal.pending(),true);
  await fsp.unlink(oldStage);await fsp.rename(kept,oldStage);assert.deepEqual(f.journal.recover(),[]);assert.equal(await exists(oldStage),false);assert.equal(f.journal.pending(),false);
});

for(const [mode,code,committed,stagePresent] of [["linked",18,false,true],["staged",17,false,true],["committed",19,true,true],["cleaned",20,true,false]])test(`actual process crash ${mode} reconciles exact file and durable DB state`,{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),c=await child(f,mode);assert.equal((await c.done).code,code);
  const row=f.store.deletionOperations()[0];assert.equal(row.state,committed?"committed":"pending");const target=row.operation.targets[0];assert.equal(await exists(target.stage),stagePresent);
  if(mode==="linked")assert.equal((await fsp.stat(f.voice)).ino,(await fsp.stat(target.stage)).ino);else assert.equal(await exists(f.voice),false);
  const restarted=deletionManager(f.root,database(f.root));assert.deepEqual(restarted.recover(),[]);assert.equal(restarted.pending(),false);assert.equal(await exists(target.stage),false);
  if(committed){assert.equal(await exists(f.voice),false);assert.throws(()=>f.store.read("voices",f.id),/Missing/);}else{assert.deepEqual(await fsp.readFile(f.voice),f.wav);assert.deepEqual(f.store.read("voices",f.id),f.voiceRow);}
  assert.deepEqual(await fsp.readFile(f.independent),f.wav);assert.deepEqual(await fsp.readFile(f.recording),f.wav);assert.equal(await fsp.readFile(f.companion,"utf8"),"keep companion");assert.deepEqual(f.store.read("takes",f.take),f.takeRow);
});

test("restart conflict preserves recreated original and staged WAV, refuses replay under a different studio root",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),c=await child(f,"staged");assert.equal((await c.done).code,17);
  const target=f.store.deletionOperations()[0].operation.targets[0];await fsp.writeFile(f.voice,"KEEP new original",{flag:"wx"});
  let warnings=f.journal.recover();assert.equal(warnings.length,1);assert.match(warnings[0].message,/conflict/);assert.equal(warnings[0].stage,target.stage);
  assert.equal(await fsp.readFile(f.voice,"utf8"),"KEEP new original");assert.deepEqual(await fsp.readFile(target.stage),f.wav);assert.equal(f.journal.pending(),true);
  // Copy the DB's pending journal to a different root. It must not replay old
  // absolute paths from there or erase either copy.
  const copy=await fsp.mkdtemp(path.join(os.tmpdir(),"guppy-deletion-other-"));t.after(()=>fsp.rm(copy,{recursive:true,force:true}));
  const d=db(f);d.exec("PRAGMA wal_checkpoint(FULL)");d.close();await fsp.copyFile(path.join(f.root,"guppy.db"),path.join(copy,"guppy.db"));
  const misplaced=deletionManager(copy,database(copy));warnings=misplaced.recover();assert.equal(warnings.length,1);assert.match(warnings[0].message,/studio path/);
  assert.equal(await fsp.readFile(f.voice,"utf8"),"KEEP new original");assert.deepEqual(await fsp.readFile(target.stage),f.wav);
  await fsp.unlink(f.voice);assert.deepEqual(f.journal.recover(),[]);assert.deepEqual(await fsp.readFile(f.voice),f.wav);assert.equal(f.journal.pending(),false);
});

test("same-path studio replacement cannot replay an old root's committed/pending journal",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),c=await child(f,"staged");assert.equal((await c.done).code,17);
  const row=f.store.deletionOperations()[0],target=row.operation.targets[0];
  const d=db(f);d.exec("PRAGMA wal_checkpoint(FULL)");d.close();
  const prior=f.root+".previous";t.after(()=>fsp.rm(prior,{recursive:true,force:true}));
  await fsp.rename(f.root,prior);await fsp.mkdir(f.root);await fsp.mkdir(path.join(f.root,"voices"));await fsp.mkdir(path.join(f.root,"takes"));
  await fsp.copyFile(path.join(prior,"guppy.db"),path.join(f.root,"guppy.db"));
  const newPath=path.join(f.root,"voices",f.id+".wav");await fsp.writeFile(newPath,"KEEP replacement studio");
  const relocated=deletionManager(f.root,database(f.root)),warnings=relocated.recover();assert.equal(warnings.length,1);assert.match(warnings[0].message,/studio path/);
  assert.equal(await fsp.readFile(newPath,"utf8"),"KEEP replacement studio");assert.deepEqual(await fsp.readFile(path.join(prior,"voices",path.basename(target.stage))),f.wav);assert.equal(relocated.pending(),true);
});

test("secondary recovery waits for active SQLite stage transaction instead of rolling it back",{skip:process.platform!=="linux",timeout:20000},async t=>{
  const f=await fixture(t),first=await child(f,"hold");t.after(()=>{if(first.proc.exitCode===null)first.proc.kill();});
  await until(()=>exists(path.join(f.root,"stage-held")));assert.equal(await exists(f.voice),false);const stages=await stageFiles(f);assert.equal(stages.length,1);
  const second=await child(f,"recover");t.after(()=>{if(second.proc.exitCode===null)second.proc.kill();});
  await until(()=>exists(path.join(f.root,"recover-started")));await delay(200);
  assert.equal(second.proc.exitCode,null);assert.equal(await exists(f.voice),false);assert.equal(await exists(stages[0]),true,"recovery must not replay active stage");
  await fsp.writeFile(path.join(f.root,"release"),"release");const [a,b]=await Promise.all([first.done,second.done]);assert.equal(a.code,0,a.out);assert.equal(b.code,0,b.out);
  assert.equal(await exists(f.voice),false);assert.equal(await exists(stages[0]),false);assert.throws(()=>f.store.read("voices",f.id),/Missing/);assert.equal(f.journal.pending(),false);
});

test("intent recovered in the brief pre-stage gap cannot be replayed by initiating instance",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),other=deletionManager(f.root,database(f.root)),transaction=f.store.transaction;
  let first=true;
  f.store.transaction=fn=>{const result=transaction(fn);if(first){first=false;assert.deepEqual(other.recover(),[]);}return result;};
  assert.throws(()=>f.journal.run([f.voiceTarget],{commit(){throw Error("must not commit");}}),/Deletion journal changed/);
  await intact(f);assert.deepEqual(await stageFiles(f),[]);assert.equal(f.journal.pending(),false);
});

test("duplicate intent and no-target logical deletion cannot pass the atomic pending guard",{skip:process.platform!=="linux"},async t=>{
  const f=await fixture(t),otherStore=database(f.root),other=deletionManager(f.root,otherStore),transaction=f.store.transaction;
  let first=true,otherCommitted=false;
  // Deliberately enter from a second DB connection in the gap after the
  // first durable intent transaction and before its staging transaction.
  f.store.transaction=fn=>{const result=transaction(fn);if(first){first=false;
    assert.throws(()=>other.run([f.voiceTarget],{commit(){otherCommitted=true;otherStore.removeVoice(f.id);}}),/Deletion recovery pending/);
    assert.throws(()=>other.run([],{commit(){otherCommitted=true;otherStore.config("model",{items:[]});}}),/Deletion recovery pending/);
  }return result;};
  assert.deepEqual(f.journal.run([f.voiceTarget],{commit(){f.store.removeVoice(f.id);}}).warnings,[]);
  assert.equal(otherCommitted,false);assert.equal(f.journal.pending(),false);assert.equal(await exists(f.voice),false);
  assert.deepEqual(f.store.config("model"),f.oldModel);assert.deepEqual(await stageFiles(f),[]);assert.ok(await exists(path.join(await f.store.fullBackup(),"complete.txt")));
});
