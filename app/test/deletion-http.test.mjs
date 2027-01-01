import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {randomUUID,createHash} from "node:crypto";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {identify} from "../models.mjs";
import {defaults,pcmWave} from "../performance.mjs";
const {GUPPY_TEST_PACKAGE_TINY:tiny}=process.env;
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
const exists=file=>fs.stat(file).then(()=>true,()=>false);

test("real Guppy HTTP rollback of model and direct voice deletion on SQLite failures, exact authorized retry and backup",{skip:process.platform!=="linux"||!tiny?"provide cached authentic Tiny-voca; no inference required":false,timeout:60000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-delete-http-")),data=path.join(root,"data"),models=path.join(root,"models"),voices=path.join(data,"voices"),takes=path.join(data,"takes");
  await fs.mkdir(models);await fs.mkdir(voices,{recursive:true});await fs.mkdir(takes);
  const file=path.join(models,"tiny-voca-orig.gguf"),companion=path.join(models,"keep.safetensors");await fs.copyFile(path.resolve(tiny),file);await fs.writeFile(companion,"KEEP companion");
  const digest=async()=>createHash("sha256").update(await fs.readFile(file)).digest("hex"),sha=await digest(),meta=identify(file),item={...meta,owned:false,tuning:{...defaults}};
  const config={version:5,file,dir:models,items:[item],auto:false,idle:0,backend:"cpu",knownFamilies:["tiny_voca"]};
  const store=database(data),wav=pcmWave(Buffer.alloc(48000),24000),take=randomUUID(),voice=randomUUID(),other=randomUUID(),recording=path.join(takes,take+".wav"),ref=path.join(voices,voice+".wav"),independent=path.join(voices,other+".wav");
  await fs.writeFile(recording,wav);await fs.writeFile(ref,wav);await fs.writeFile(independent,wav);
  const takeRow={id:take,modelKey:item.id,family:item.family,lines:[{text:"Fixture"}],time:1},voiceRow={id:voice,name:"Derived fixture",modelKey:item.id,take,source:item.family,time:2};
  store.config("model",config);store.save("takes",takeRow);store.save("voices",voiceRow);store.save("voices",{id:other,name:"Independent",source:"import",time:3});
  let app,base,logs="";
  async function stop(){if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}app=null;}
  t.after(async()=>{await stop();await fs.rm(root,{recursive:true,force:true});});
  async function start(){const p=await port();base="http://127.0.0.1:"+p;app=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.join(root,"not-started")},stdio:["ignore","pipe","pipe"],
  });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  for(let i=0;i<200;i++){if(await req("/api/install").then(x=>x.ready,()=>false)){const s=await req("/api/status");if(!s.changing)return;}await delay(20);}throw Error("App not ready "+logs);}
  async function req(endpoint,b){const r=await fetch(base+endpoint,b===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  const erase=id=>req("/api/model",{action:"delete",id:item.id,confirm:item.name,confirmPath:file,voiceIds:[id]});
  const db=new DatabaseSync(path.join(data,"guppy.db"));t.after(()=>db.close());
  async function intact(){const state=await req("/api/status");assert.equal(state.active,item.id);assert.equal(state.phase,"idle");assert.equal(state.recoveryPending,false);
    assert.equal(await digest(),sha);assert.deepEqual(await fs.readFile(ref),wav);assert.deepEqual(await fs.readFile(independent),wav);assert.deepEqual(await fs.readFile(recording),wav);
    assert.equal(await fs.readFile(companion,"utf8"),"KEEP companion");assert.deepEqual(store.read("voices",voice),voiceRow);assert.deepEqual(store.read("takes",take),takeRow);
    assert.ok(store.config("model").items.some(x=>x.id===item.id));assert.deepEqual(store.deletionOperations(),[]);
    assert.equal((await fs.readdir(voices)).filter(n=>n.endsWith(".stage")).length,0);assert.equal((await fs.readdir(models)).filter(n=>n.endsWith(".stage")).length,0);}
  try{
    await start();await intact();
    // Exact baseline audit fault: SQLite DELETE fails after files were staged.
    db.exec("CREATE TRIGGER fixture_voice_fail BEFORE DELETE ON media WHEN OLD.kind='voices' BEGIN SELECT RAISE(ABORT,'audit voice delete failure'); END");
    await assert.rejects(erase(voice),/audit voice delete failure/);await intact();
    await assert.rejects(req("/api/manage",{id:other,remove:true}),/audit voice delete failure/);await intact();db.exec("DROP TRIGGER fixture_voice_fail");
    // Configuration save and journal commit failures must also restore both
    // exact files and prior metadata, not report a successful deletion.
    db.exec("CREATE TRIGGER fixture_config_fail BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(ABORT,'audit model config failure'); END");
    await assert.rejects(erase(voice),/audit model config failure/);await intact();db.exec("DROP TRIGGER fixture_config_fail");
    db.exec("CREATE TRIGGER fixture_journal_fail BEFORE UPDATE ON deletion_journal BEGIN SELECT RAISE(ABORT,'audit journal commit failure'); END");
    await assert.rejects(erase(voice),/audit journal commit failure/);await intact();db.exec("DROP TRIGGER fixture_journal_fail");
    // SQLite RAISE(IGNORE) can silently skip a statement without throwing.
    // Read back committed metadata/journal state before accepting deletion.
    db.exec("CREATE TRIGGER fixture_ignore_model BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END");
    await assert.rejects(erase(voice),/Model state changed/);await intact();db.exec("DROP TRIGGER fixture_ignore_model");
    db.exec("CREATE TRIGGER fixture_ignore_voice BEFORE DELETE ON media WHEN OLD.kind='voices' BEGIN SELECT RAISE(IGNORE); END");
    await assert.rejects(erase(voice),/Voice changed/);await intact();db.exec("DROP TRIGGER fixture_ignore_voice");
    db.exec("CREATE TRIGGER fixture_ignore_journal BEFORE UPDATE ON deletion_journal BEGIN SELECT RAISE(IGNORE); END");
    await assert.rejects(erase(voice),/Deletion journal changed/);await intact();db.exec("DROP TRIGGER fixture_ignore_journal");
    // Forget leaves the explicit model file, removes only selected derivative.
    const removed=await req("/api/model",{action:"forget",id:item.id,voiceIds:[voice]});assert.equal(removed.removedModel,item.id);assert.deepEqual(removed.removedVoices,[voice]);
    assert.equal(await digest(),sha);assert.equal(await exists(ref),false);assert.equal((await req("/api/status")).phase,"select");assert.deepEqual(store.read("takes",take),takeRow);assert.deepEqual(await fs.readFile(independent),wav);
    // Re-register the same disposable item in the DB while stopped; no engine
    // or network needed, then explicitly delete model + a new derivative.
    await stop();store.config("model",config);const derived=randomUUID(),derivedFile=path.join(voices,derived+".wav");await fs.writeFile(derivedFile,wav);store.save("voices",{...voiceRow,id:derived});await start();
    const gone=await erase(derived);assert.deepEqual(gone.removedVoices,[derived]);assert.equal(await exists(file),false);assert.equal(await exists(derivedFile),false);assert.equal(await fs.readFile(companion,"utf8"),"KEEP companion");assert.deepEqual(store.read("takes",take),takeRow);
    // A used independent voice retains its old explicit confirmation rule.
    const boot=await req("/api/bootstrap",{ru:false}),p=boot.items[0],line=p.lines[0];db.prepare("UPDATE lines SET value=? WHERE workspace=? AND id=?").run(JSON.stringify({...line,voice:other}),p.id,line.uid);
    await assert.rejects(req("/api/manage",{id:other,remove:true}),/Voice in use/);assert.deepEqual(await fs.readFile(independent),wav);
    await req("/api/manage",{id:other,remove:true,confirmUsed:true});assert.equal(await exists(independent),false);
    assert.deepEqual(store.deletionOperations(),[]);assert.deepEqual(await req("/takes/"+take+".wav"),wav);
    const backup=await req("/api/backup",{});assert.ok(await exists(path.join(backup.path,"complete.txt")));assert.deepEqual(await fs.readFile(path.join(backup.path,"takes",take+".wav")),wav);
    t.diagnostic("Actual HTTP original audit trigger on model + direct voice deletion, config and journal commit failure rollback, old IDs/file bytes/WAV/history intact, forget vs explicit delete success, only approved derivatives, used voice confirmation and complete backup.");
  }catch(e){t.diagnostic(logs.slice(-3000));throw e;}
});

test("real startup conflict exposes preserved paths and safe backup guard; committed cleanup failure reconciles on restart",{skip:process.platform!=="linux",timeout:60000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-delete-recovery-http-")),voices=path.join(root,"voices"),takes=path.join(root,"takes");
  await fs.mkdir(voices);await fs.mkdir(takes);const store=database(root),id=randomUUID(),file=path.join(voices,id+".wav"),wav=pcmWave(Buffer.alloc(48000),24000);
  await fs.writeFile(file,wav);store.save("voices",{id,name:"Recovery fixture",source:"import",time:1});
  const crash=spawn(process.execPath,[fileURLToPath(new URL("./fixtures/deletion-process.mjs",import.meta.url))],{env:{...process.env,GUPPY_TEST_DELETE_ROOT:root,GUPPY_TEST_DELETE_MODE:"staged",GUPPY_TEST_DELETE_VOICE:id},stdio:"ignore"});assert.equal((await once(crash,"exit"))[0],17);
  const staged=store.deletionOperations()[0].operation.targets[0].stage;await fs.writeFile(file,"KEEP recreated original",{flag:"wx"});
  let app,base,logs="";
  async function stop(){if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}app=null;}
  t.after(async()=>{await stop();await fs.rm(root,{recursive:true,force:true});});
  async function start(fault=false){
    const p=await port();base="http://127.0.0.1:"+p;
    app=spawn(process.execPath,[...(fault?["--import",fileURLToPath(new URL("./fixtures/deletion-cleanup-fault.mjs",import.meta.url))]:[]),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
      env:{...process.env,PORT:String(p),STUDIO_DATA:root,DRAMA_URL:"",DRAMA_BIN:path.join(root,"not-started"),GUPPY_TEST_DELETE_ROOT:root},stdio:["ignore","pipe","pipe"],
    });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
    for(let i=0;i<200;i++){if(await req("/api/install").then(x=>x.ready,()=>false)){const s=await req("/api/status");if(!s.changing)return s;}await delay(20);}throw Error("App not ready "+logs);
  }
  async function req(endpoint,b){const r=await fetch(base+endpoint,b===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  try{
    let state=await start();assert.equal(state.recoveryPending,true);assert.equal(state.recovery.length,1);assert.equal(state.recovery[0].source,file);assert.equal(state.recovery[0].stage,staged);
    assert.match(state.recovery[0].message,/conflict/);assert.equal((await req("/api/backup-info",{})).recoveryPending,true);
    await assert.rejects(req("/api/backup",{}),/Deletion recovery pending/);await assert.rejects(req("/api/manage",{id,remove:true}),/Deletion recovery pending/);
    assert.equal(await fs.readFile(file,"utf8"),"KEEP recreated original");assert.deepEqual(await fs.readFile(staged),wav);assert.equal((await req("/api/data")).voices.length,1);
    // Resolve only the test-created sentinel, never a user path. Recovery at
    // startup restores the original and normal backup is available again.
    await stop();await fs.unlink(file);state=await start();assert.equal(state.recoveryPending,false);assert.deepEqual(state.recovery,[]);
    assert.deepEqual(await req("/voices/"+id+".wav"),wav);assert.equal(await exists(staged),false);const backup=await req("/api/backup",{});assert.ok(await exists(path.join(backup.path,"complete.txt")));
    // Force committed cleanup failure. Logical deletion succeeds, retained
    // stage is reported, not an ordinary "deleted from disk" outcome.
    await stop();state=await start(true);const result=await req("/api/manage",{id,remove:true});assert.equal(result.recovery.length,1);assert.equal(result.recovery[0].state,"committed");
    const leftover=result.recovery[0].stage;assert.deepEqual(await fs.readFile(leftover),wav);assert.equal(await exists(file),false);assert.equal((await req("/api/data")).voices.length,0);
    state=await req("/api/status");assert.equal(state.recoveryPending,true);assert.equal(state.recovery[0].stage,leftover);await assert.rejects(req("/api/backup",{}),/Deletion recovery pending/);
    await stop();state=await start();assert.equal(state.recoveryPending,false);assert.equal(await exists(leftover),false);assert.equal((await req("/api/data")).voices.length,0);
    t.diagnostic("Actual HTTP recovery warning on preserved conflict, backup blocked, safe restart restores voice, committed cleanup failure reports exact retained stage and successful restart cleans authorized old inode.");
  }catch(e){t.diagnostic(logs.slice(-3000));throw e;}
});
