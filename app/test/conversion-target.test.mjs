import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {database} from "../database.mjs";
import {privateTarget,conversionTargetJournal,recoverConversionTargets} from "../conversion-target.mjs";
import {conversionStudio} from "../conversion.mjs";
import {pcmWave} from "../performance.mjs";
import {randomUUID} from "node:crypto";
const bytes=pcmWave(Buffer.alloc(32000,7),16000),fixture=fileURLToPath(new URL("./fixtures/conversion-target-crash.mjs",import.meta.url));
function root(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-target-recovery-"));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
async function childTarget(dir,t){const child=spawn(process.execPath,[fixture,dir],{stdio:["ignore","pipe","pipe"]});let err="";child.stderr.on("data",b=>err+=b);t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");});const lines=createInterface({input:child.stdout});const [line]=await Promise.race([once(lines,"line"),once(child,"exit").then(()=>{throw Error(err);})]);lines.close();return {child,...JSON.parse(line)};}
const newStudio=(dir,store)=>conversionStudio({root:dir,store,models:{active:()=>null,canConvertVoice:()=>false},base:"",lock:{busy:false,queued:()=>false}});

test("durable target receipt survives actual SIGKILL and exact startup recovery; live owner and unrelated paths untouched",{skip:process.platform!=="linux"?"Linux crash ownership proof":false,timeout:15000},async t=>{
  const dir=root(t),store=database(dir),one=await childTarget(dir,t);assert.deepEqual(fs.readFileSync(one.file),bytes);const list=store.readConversionTargetReceipts();assert.equal(list.length,1);assert.equal(list[0].ownerToken,one.job.ownerToken);assert.ok(!JSON.stringify(list).includes(dir),"journal stores no absolute path");
  newStudio(dir,store);assert.deepEqual(fs.readFileSync(one.file),bytes,"live child owner not recovered");
  const unrelated=path.join(dir,".conversion-target-unregistered");fs.mkdirSync(unrelated);fs.writeFileSync(path.join(unrelated,"target.wav"),Buffer.from("unregistered do not delete"));
  one.child.kill("SIGKILL");await once(one.child,"exit");assert.deepEqual(fs.readFileSync(one.file),bytes,"abrupt process really leaves the duplicate until recovery");newStudio(dir,store);
  assert.equal(fs.existsSync(one.file),false);assert.equal(fs.existsSync(path.dirname(one.file)),false);assert.deepEqual(store.readConversionTargetReceipts(),[]);assert.equal(fs.readFileSync(path.join(unrelated,"target.wav"),"utf8"),"unregistered do not delete");
  // Repeated recovery idempotent and ordinary exit clears its own receipt.
  newStudio(dir,store);const two=await childTarget(dir,t);two.child.kill("SIGTERM");await once(two.child,"exit");assert.equal(fs.existsSync(two.file),false,"normal process.exit clears exact owned staging immediately");newStudio(dir,store);assert.deepEqual(store.readConversionTargetReceipts(),[]);
});

test("restart refuses replaced target, replaced directory, symlink, and hardlinked target; exact cleanup only",{skip:process.platform!=="linux"?"Linux crash ownership proof":false,timeout:15000},async t=>{
  const dir=root(t),store=database(dir),sentinel=Buffer.from("unrelated replacement");
  for(const mode of ["file","directory","symlink","hardlink"]){const x=await childTarget(dir,t);x.child.kill("SIGKILL");await once(x.child,"exit");const parent=path.dirname(x.file);let preserved;
    if(mode==="file"){preserved=x.file+".owned-original";fs.renameSync(x.file,preserved);fs.writeFileSync(x.file,sentinel);}
    if(mode==="directory"){preserved=parent+".original";fs.renameSync(parent,preserved);fs.mkdirSync(parent);fs.writeFileSync(x.file,sentinel);}
    if(mode==="symlink"){preserved=x.file+".owned-original";fs.renameSync(x.file,preserved);const unrelated=path.join(dir,"unrelated.wav");fs.writeFileSync(unrelated,sentinel);fs.symlinkSync(unrelated,x.file);}
    if(mode==="hardlink"){preserved=path.join(dir,"unrelated-link.wav");fs.linkSync(x.file,preserved);}
    newStudio(dir,store);assert.equal(fs.existsSync(x.file),true);assert.ok(fs.existsSync(preserved));assert.ok(store.readConversionTargetReceipts().some(r=>r.ownerToken===x.job.ownerToken));if(mode!=="hardlink")assert.deepEqual(fs.readFileSync(x.file),sentinel);else assert.deepEqual(fs.readFileSync(preserved),bytes);
  }
  assert.equal(store.readConversionTargetReceipts().length,4);
});

test("receipt corruption or size bounds preserve files, unrelated Studio still starts",()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-target-journal-"));try{const store=database(dir),job={id:randomUUID(),ownerPid:process.pid,ownerToken:randomUUID()},target=privateTarget(dir,store,job,bytes),saved=store.readConversionTargetReceipts();
    store.config(conversionTargetJournal,[{...saved[0],file:{...saved[0].file,sha:"invalid"}}]);assert.doesNotThrow(()=>newStudio(dir,store));assert.deepEqual(fs.readFileSync(target.file),bytes);
    store.config(conversionTargetJournal,"x".repeat(70000));assert.throws(()=>store.readConversionTargetReceipts(),/Could not save/);assert.doesNotThrow(()=>newStudio(dir,store));assert.deepEqual(fs.readFileSync(target.file),bytes);
    // The local still-owned descriptor witness can clean on normal completion;
    // malformed foreign journal data is neither overwritten nor followed.
    target.clear();assert.equal(fs.existsSync(target.file),false);assert.throws(()=>store.readConversionTargetReceipts(),/Could not save/);store.config(conversionTargetJournal,saved);recoverConversionTargets(dir,store,()=>false);assert.deepEqual(store.readConversionTargetReceipts(),[]);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
