import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {DatabaseSync} from "node:sqlite";
import {createHash,randomUUID} from "node:crypto";
import {pathToFileURL} from "node:url";
import {database} from "../database.mjs";

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-portable-backup-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),other=database(root),backups=path.join(root,"backups"),names=()=>fs.readdirSync(backups).sort();
  return {root,store,other,backups,names};
}
const sha=(file)=>createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const conflict=e=>e.status===409;

test("existing waiting/running generation, unresolved lease or output staging, and every live file draft are not portable",async t=>{
  const {root,store,other,names}=fixture(t),good=await store.fullBackup(),before=names(),db=path.join(good,"guppy.db"),original=sha(db),mark=sha(path.join(good,"complete.txt"));
  const refused=async()=>{await assert.rejects(store.fullBackup(),conflict);assert.deepEqual(names(),before);assert.equal(store.backupInfo().location,good);};
  const job={id:randomUUID(),workspace:"fixture",results:[],total:1};
  for(const state of ["waiting","running"]){other.saveJob({...job,state});await refused();assert.equal(other.readJob(job.id).state,state);}
  other.saveJob({...job,state:"done"});
  for(const lease of [{state:"active"},{state:"unconfirmed"},"malformed","X".repeat(8192)]){
    other.config("generationStopRecovery",lease);await refused();assert.deepEqual(other.config("generationStopRecovery"),lease);
  }
  other.config("generationStopRecovery",null);
  for(const key of ["conversionTargetReceipts","separationOutputReceipts","restorationOutputReceipts"]){
    for(const entries of [[{id:randomUUID()}],{},null,"X".repeat(70000)]){other.config(key,entries);await refused();assert.deepEqual(other.config(key),entries);}
    other.config(key,[]);
  }
  for(const key of ["asrDraft",...["vad","diar","isolation","similarity","conversion","separation","restoration","alignment"].map(s=>"toolDraft:"+s)]){
    for(const state of ["running","cancelling"]){const draft={job:{id:randomUUID(),state}};other.config(key,draft);await refused();assert.deepEqual(other.config(key),draft);}
    // Restore the exact previous absence, not a manufactured ready session.
    const live=new DatabaseSync(path.join(root,"guppy.db"));try{live.prepare("DELETE FROM config WHERE key=?").run(key);}finally{live.close();}
  }
  assert.equal(sha(db),original);assert.equal(sha(path.join(good,"complete.txt")),mark);assert.notEqual(await store.fullBackup(),good);
});

test("writer starts between live receipt capture and SQLite snapshot: no final directory, marker or private staging remains",async t=>{
  const {store,other,backups,names}=fixture(t),good=await store.fullBackup(),before=names(),mkstage=fs.mkdtempSync;
  const job={id:randomUUID(),workspace:"fixture",state:"waiting",total:1,results:[]};let stages=0;
  fs.mkdtempSync=function(prefix,...options){const dir=mkstage.call(this,prefix,...options);
    if(prefix===path.join(backups,".guppy-snapshot-")){stages++;other.saveJob(job);}return dir;};
  try{await assert.rejects(store.fullBackup(),conflict);}finally{fs.mkdtempSync=mkstage;}
  assert.equal(stages,1);assert.deepEqual(names(),before);assert.equal(store.backupInfo().location,good);assert.deepEqual(other.readJob(job.id),job);
  other.saveJob({...job,state:"stopped"});
  const retry=await store.fullBackup();assert.equal(store.backupInfo().location,retry);assert.ok(fs.existsSync(path.join(retry,"complete.txt")));
});

test("writer starts after verified immutable snapshot: clean backup remains restorable and active source job is untouched",async t=>{
  const {store,other,backups}=fixture(t),job={id:randomUUID(),workspace:"fixture",state:"waiting",total:1,results:[]};let hits=0;
  const mkdir=fs.mkdirSync;
  fs.mkdirSync=function(dir,...options){const value=mkdir.call(this,dir,...options);
    if(path.dirname(dir)===backups&&/^Guppy-\d+$/.test(path.basename(dir))){other.saveJob(job);hits++;}return value;};
  let saved;try{saved=await store.fullBackup();}finally{fs.mkdirSync=mkdir;}
  const db=new DatabaseSync(path.join(saved,"guppy.db"),{readOnly:true});try{assert.equal(db.prepare("SELECT 1 FROM jobs WHERE id=?").get(job.id),undefined);}finally{db.close();}
  assert.equal(hits,1);assert.deepEqual(other.readJob(job.id),job);assert.equal(store.backupInfo().location,saved);
});

test("an older complete-marked backup with unresolved work is kept but not advertised",async t=>{
  const {store,backups}=fixture(t),good=await store.fullBackup(),bad=path.join(backups,"Guppy-9999999999999");
  fs.cpSync(good,bad,{recursive:true});const db=new DatabaseSync(path.join(bad,"guppy.db"));
  try{db.prepare("INSERT INTO config(key,value) VALUES(?,?)").run("generationStopRecovery",JSON.stringify({state:"unconfirmed"}));}finally{db.close();}
  assert.equal(store.backupInfo().location,good);assert.ok(fs.existsSync(path.join(bad,"complete.txt")));assert.ok(fs.existsSync(path.join(bad,"guppy.db")));
});

function archiveFiles(dir) {
  const out={};function walk(rel){for(const entry of fs.readdirSync(path.join(dir,rel),{withFileTypes:true})){
    const name=path.join(rel,entry.name),p=path.join(dir,name);if(entry.isDirectory())walk(name);else{const st=fs.lstatSync(p,{bigint:true});out[name]={hash:sha(p),mtime:st.mtimeNs,ctime:st.ctimeNs,size:st.size};}
  }}walk("");return out;
}

test("backup-info verifies a finished archive without creating sidecars; verified empty legacy WAL/SHM are retained unchanged",async t=>{
  const {store,backups}=fixture(t),good=await store.fullBackup(),original=archiveFiles(good);
  assert.ok(!Object.keys(original).some(f=>/guppy\.db-(wal|shm|journal)$/.test(f)));
  for(let i=0;i<3;i++){assert.equal(store.backupInfo().location,good);assert.deepEqual(archiveFiles(good),original);}
  const legacy=path.join(backups,"Guppy-9999999999999");fs.cpSync(good,legacy,{recursive:true});
  // Simulate ordinary old read-only SQLite checks that left an empty WAL and
  // derived SHM. These are harmless only when the WAL is truly empty.
  fs.writeFileSync(path.join(legacy,"guppy.db-wal"),Buffer.alloc(0));fs.writeFileSync(path.join(legacy,"guppy.db-shm"),Buffer.alloc(32768,7));
  const files=archiveFiles(legacy);for(let i=0;i<3;i++){
    const info=store.backupInfo();assert.equal(info.location,legacy);assert.equal(info.unavailable,undefined);assert.deepEqual(archiveFiles(legacy),files);assert.deepEqual(archiveFiles(good),original);
  }
});

test("backup-info cannot silently ignore committed content held solely in an actual nonempty legacy WAL",async t=>{
  const {store,backups}=fixture(t),good=await store.fullBackup(),original=archiveFiles(good),legacy=path.join(backups,"Guppy-9999999999999");fs.cpSync(good,legacy,{recursive:true});
  const dbFile=path.join(legacy,"guppy.db"),writer=new DatabaseSync(dbFile);try{
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
    const key="toolDraft:alignment",value=JSON.stringify({job:{id:randomUUID(),state:"running"}});
    writer.prepare("INSERT INTO config(key,value) VALUES(?,?)").run(key,value);
    assert.equal(writer.prepare("SELECT value FROM config WHERE key=?").get(key).value,value);assert.ok(fs.statSync(dbFile+"-wal").size>0);
    const url=pathToFileURL(dbFile);url.searchParams.set("immutable","1");const main=new DatabaseSync(url.href,{readOnly:true});try{assert.equal(main.prepare("SELECT value FROM config WHERE key=?").get(key),undefined);}finally{main.close();}
    const files=archiveFiles(legacy),reason={location:legacy,reason:"sqlite-sidecars"};for(let i=0;i<3;i++){
      const info=store.backupInfo();assert.equal(info.location,good);assert.deepEqual(info.unavailable,reason);assert.deepEqual(archiveFiles(legacy),files);assert.deepEqual(archiveFiles(good),original);
    }
    fs.renameSync(good,path.join(backups,"fixture-retained-verified"));const none=store.backupInfo();assert.equal(none.location,undefined);assert.deepEqual(none.unavailable,reason);assert.deepEqual(archiveFiles(legacy),files);
  }finally{writer.close();}
});

test("backup-info checks a newly appeared sidecar before advertising an immutable read; nonempty rollback journal is not portable",async t=>{
  const {store,backups}=fixture(t),good=await store.fullBackup(),original=archiveFiles(good),legacy=path.join(backups,"Guppy-9999999999999");fs.cpSync(good,legacy,{recursive:true});
  const dbFile=path.join(legacy,"guppy.db"),stat=fs.lstatSync;let hits=0;
  fs.lstatSync=function(file,...args){if(file===dbFile&&++hits===3)fs.writeFileSync(dbFile+"-wal",Buffer.from("controlled new sidecar"));return stat.call(this,file,...args);};
  try{const info=store.backupInfo();assert.equal(info.location,good);assert.deepEqual(info.unavailable,{location:legacy,reason:"sqlite-sidecars"});}finally{fs.lstatSync=stat;}
  assert.ok(hits>=3);assert.equal(fs.readFileSync(dbFile+"-wal","utf8"),"controlled new sidecar");
  // Fixture owner changes only its own synthetic copy between checks.
  fs.unlinkSync(dbFile+"-wal");fs.writeFileSync(dbFile+"-journal",Buffer.from("controlled hot journal"));
  const files=archiveFiles(legacy),info=store.backupInfo();assert.equal(info.location,good);assert.deepEqual(info.unavailable,{location:legacy,reason:"sqlite-sidecars"});assert.deepEqual(archiveFiles(legacy),files);assert.deepEqual(archiveFiles(good),original);
});
