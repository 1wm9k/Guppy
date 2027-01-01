import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {toolStudio} from "../tools.mjs";
import {pcmWave} from "../performance.mjs";
const wav=pcmWave(Buffer.alloc(32000),16000),audio=wav.toString("base64");
test("VAD input shares I05 snapshot receipts: replacement or new input between capture and copy cannot publish",{skip:process.platform!=="linux"},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-vad-snapshot-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=database(root),service=toolStudio({root,store,models:{},base:"",lock:{busy:false,queued:()=>false}}),first=service.upload({name:"first.wav",audio}).source;
  const file=path.join(root,"tool-inputs",first.id+".wav"),kept=file+".kept",replacement=Buffer.concat([wav.subarray(0,-1),Buffer.from([1])]);
  const good=await store.fullBackup(),backups=path.join(root,"backups"),newest=()=>path.join(backups,fs.readdirSync(backups).filter(n=>/^Guppy-\d+$/.test(n)).sort().at(-1));
  const snapshotIds=dir=>{const db=new DatabaseSync(path.join(dir,"guppy.db"),{readOnly:true});try{return db.prepare("SELECT id FROM media WHERE kind='tool-inputs'").all().map(row=>row.id);}finally{db.close();}};
  await delay(5);fs.writeFileSync(file,replacement);await assert.rejects(store.fullBackup(),/Backup audio-tool recording changed/);assert.equal(fs.existsSync(path.join(newest(),"complete.txt")),false);assert.equal(store.backupInfo().location,good);fs.writeFileSync(file,wav);
  await delay(5);const mkdir=fs.mkdirSync;let raced=false;
  fs.mkdirSync=function(dir,...args){const result=mkdir.call(this,dir,...args);if(!raced&&typeof dir==="string"&&dir.startsWith(backups+path.sep)&&path.basename(dir)==="tool-inputs"){raced=true;fs.renameSync(file,kept);fs.writeFileSync(file,replacement,{flag:"wx"});}return result;};
  try{await assert.rejects(store.fullBackup(),/Backup file missing or changed/);}finally{fs.mkdirSync=mkdir;}
  assert.equal(raced,true);let failed=newest();assert.notEqual(failed,good);assert.deepEqual(snapshotIds(failed),[first.id]);assert.equal(fs.existsSync(path.join(failed,"complete.txt")),false);assert.deepEqual(fs.readFileSync(file),replacement);assert.deepEqual(fs.readFileSync(kept),wav);assert.equal(store.backupInfo().location,good);fs.unlinkSync(file);fs.renameSync(kept,file);
  await delay(5);let added;const mkstage=fs.mkdtempSync;
  fs.mkdtempSync=function(dir,...args){const result=mkstage.call(this,dir,...args);if(!added&&dir===path.join(backups,".guppy-snapshot-"))added=service.upload({name:"new.wav",audio}).source;return result;};
  try{await assert.rejects(store.fullBackup(),/Backup media changed/);}finally{fs.mkdtempSync=mkstage;}
  failed=newest();assert.ok(added&&snapshotIds(failed).includes(added.id));assert.equal(fs.existsSync(path.join(failed,"complete.txt")),false);assert.equal(store.backupInfo().location,good);
  const retry=await store.fullBackup();assert.deepEqual(snapshotIds(retry).sort(),[first.id,added.id].sort());for(const id of [first.id,added.id])assert.deepEqual(fs.readFileSync(path.join(retry,"tool-inputs",id+".wav")),wav);assert.equal(store.backupInfo().location,retry);assert.ok(fs.existsSync(path.join(retry,"complete.txt")));
  fs.writeFileSync(path.join(retry,"tool-inputs",first.id+".wav"),replacement);assert.equal(store.backupInfo().location,good,"a corrupt completed recording is not advertised as a valid backup");
});
