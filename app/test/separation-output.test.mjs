import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {randomUUID} from "node:crypto";
import {database} from "../database.mjs";
import {separationStudio} from "../separation.mjs";
import {separationOutputJournal,createSeparationOutput,ensureSeparationCapacity,recoverSeparationOutputs} from "../separation-output.mjs";
import {pcmWave} from "../performance.mjs";
const fixture=fileURLToPath(new URL("./fixtures/separation-staging-crash.mjs",import.meta.url));
function root(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-separation-recovery-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
async function childStage(dir,t){const child=spawn(process.execPath,[fixture,dir],{stdio:["ignore","pipe","pipe"]});let err="";child.stderr.on("data",b=>err+=b);t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");});const lines=createInterface({input:child.stdout});const [line]=await Promise.race([once(lines,"line"),once(child,"exit").then(()=>{throw Error(err);})]);lines.close();return {child,...JSON.parse(line)};}
const newStudio=(dir,store)=>separationStudio({root:dir,store,models:{active:()=>null,canSeparateSpeech:()=>false},base:"",lock:{busy:false,queued:()=>false}});
const file=(dir,id)=>path.join(dir,"tool-outputs",id+".wav");
test("durable pair receipts survive actual SIGKILL and recover exact unpublished WAVs only; live owners preserved",{skip:process.platform!=="linux"?"Linux crash ownership proof":false,timeout:15000},async t=>{
  const dir=root(t),store=database(dir),one=await childStage(dir,t);const list=store.readSeparationOutputReceipts();assert.equal(list.length,2);assert.ok(list.every(r=>r.ownerToken===one.job.ownerToken));assert.ok(!JSON.stringify(list).includes(dir),"journal stores no absolute path");assert.ok(one.ids.every(id=>fs.existsSync(file(dir,id))));
  newStudio(dir,store);assert.ok(one.ids.every(id=>fs.existsSync(file(dir,id))),"live child owner not recovered");assert.equal(store.config("toolDraft:separation").job.state,"running");await assert.rejects(store.fullBackup(),/Backup speech separation staging unresolved/);const unrelated=file(dir,randomUUID());fs.writeFileSync(unrelated,"unregistered do not delete");
  one.child.kill("SIGKILL");await once(one.child,"exit");assert.ok(one.ids.every(id=>fs.existsSync(file(dir,id))),"abrupt process really leaves staged bytes");const recovered=newStudio(dir,store);assert.equal(recovered.status().draft.job.state,"error");assert.match(recovered.status().draft.job.error,/interrupted/);assert.ok(one.ids.every(id=>!fs.existsSync(file(dir,id))));assert.deepEqual(store.readSeparationOutputReceipts(),[]);assert.equal(fs.readFileSync(unrelated,"utf8"),"unregistered do not delete");assert.equal(store.list("tool-outputs").length,0);
  newStudio(dir,store);const two=await childStage(dir,t);two.child.kill("SIGTERM");await once(two.child,"exit");newStudio(dir,store);assert.ok(two.ids.every(id=>!fs.existsSync(file(dir,id))));assert.deepEqual(store.readSeparationOutputReceipts(),[]);
});
test("crash recovery never deletes a replaced file, symlink, hardlink, other metadata owner, or changed directory",{skip:process.platform!=="linux"?"Linux descriptor proof":false,timeout:15000},async t=>{
  const dir=root(t),store=database(dir),sentinel=Buffer.from("unrelated replacement");
  for(const mode of ["file","symlink","hardlink","foreign owner","directory"]){const x=await childStage(dir,t);x.child.kill("SIGKILL");await once(x.child,"exit");const [a,b]=x.ids.map(id=>file(dir,id));let kept;
    if(mode==="file"){kept=a+".kept";fs.renameSync(a,kept);fs.writeFileSync(a,sentinel);}
    if(mode==="symlink"){kept=a+".kept";fs.renameSync(a,kept);const other=path.join(dir,"unrelated.wav");fs.writeFileSync(other,sentinel);fs.symlinkSync(other,a);}
    if(mode==="hardlink"){kept=path.join(dir,"unrelated-hardlink.wav");fs.linkSync(a,kept);}
    if(mode==="foreign owner"){kept=a;store.save("tool-outputs",{id:x.ids[0],operation:"unrelated"});}
    if(mode==="directory"){const parent=path.dirname(a);kept=parent+".original";fs.renameSync(parent,kept);fs.mkdirSync(parent);fs.writeFileSync(a,sentinel);}
    newStudio(dir,store);assert.equal(fs.existsSync(a),true);assert.ok(fs.existsSync(kept));assert.ok(store.readSeparationOutputReceipts().some(r=>r.id===x.ids[0]));if(mode!=="directory")assert.equal(fs.existsSync(b),false);else assert.ok(fs.existsSync(path.join(kept,path.basename(b))));if(["file","symlink","directory"].includes(mode))assert.deepEqual(fs.readFileSync(a),sentinel);
  }
});
test("corrupt/oversize separation receipt is conservative and other workflows still start",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-sep-journal-"));try{const store=database(dir);fs.mkdirSync(path.join(dir,"tool-outputs"),{recursive:true});const job={id:randomUUID(),ownerPid:process.pid,ownerToken:randomUUID()},id=randomUUID(),bytes=pcmWave(Buffer.alloc(32000,7),16000);createSeparationOutput(dir,store,job,id,bytes);const saved=store.readSeparationOutputReceipts();store.config(separationOutputJournal,[{...saved[0],sha:"invalid"}]);assert.doesNotThrow(()=>newStudio(dir,store));assert.throws(()=>ensureSeparationCapacity(store),/Could not save/);assert.deepEqual(fs.readFileSync(file(dir,id)),bytes);store.config(separationOutputJournal,"x".repeat(70000));assert.throws(()=>store.readSeparationOutputReceipts(),/Could not save/);assert.doesNotThrow(()=>newStudio(dir,store));assert.deepEqual(fs.readFileSync(file(dir,id)),bytes);store.config(separationOutputJournal,saved);recoverSeparationOutputs(dir,store,()=>false);assert.equal(fs.existsSync(file(dir,id)),false);assert.deepEqual(store.readSeparationOutputReceipts(),[]);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
