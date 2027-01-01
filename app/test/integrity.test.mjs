import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import {createPackageVerifier,verifyFile,assertVerifiedFiles} from "../packages.mjs";
const checksum=bytes=>createHash("sha256").update(bytes).digest("hex");
function part(name,bytes,relativePath){return {name,relativePath,size:bytes.length,sha:checksum(bytes),url:"https://fixture.invalid/"+name};}
async function fixture(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-integrity-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const primaryBytes=Buffer.alloc(2*1024*1024+15,11),assetBytes=Buffer.from("verified companion"),primary=path.join(dir,"fixture.gguf"),companion=path.join(dir,"assets","side.bin");
  const entry={id:"fixture",family:"test",...part("fixture.gguf",primaryBytes),assets:[part("side.bin",assetBytes,"assets/side.bin")]};
  await fs.mkdir(path.dirname(companion));await fs.writeFile(primary,primaryBytes);await fs.writeFile(companion,assetBytes);
  return {dir,primary,companion,entry,primaryBytes,assetBytes};
}

test("known primary and companions hash once per precise revision; no persisted receipt or unknown verification",async t=>{
  const f=await fixture(t);let calls=0;
  const verifier=createPackageVerifier({hashFile:async(...a)=>{calls++;return verifyFile(...a);}});
  assert.equal(verifier.status(null,f.primary),"unknown");assert.equal(verifier.status(f.entry,f.primary),"unchecked");
  const progress=[],receipt=await verifier.verify(f.entry,f.primary,{onProgress:(bytes,total)=>progress.push([bytes,total])});
  assert.equal(calls,2);assert.equal(verifier.status(f.entry,f.primary),"verified");
  assert.deepEqual(progress[0],[0,f.primaryBytes.length+f.assetBytes.length]);assert.equal(progress.at(-1)[0],progress.at(-1)[1]);
  assert.ok(progress.every((p,i)=>i===0||p[0]>=progress[i-1][0]));
  assert.equal(await verifier.verify(f.entry,f.primary),receipt);assert.equal(calls,2);
  await verifier.verify(f.entry,f.primary,{force:true});assert.equal(calls,4);
  assert.equal(createPackageVerifier().status(f.entry,f.primary),"unchecked","a new process/cache has no trust");
  const old=await fs.stat(f.primary),handle=await fs.open(f.primary,"r+");
  try{await handle.write(Buffer.from([12]),0,1,f.primaryBytes.length-1);}finally{await handle.close();}
  await fs.utimes(f.primary,old.atime,old.mtime); // ctimeNs and digest still differ
  assert.equal(verifier.status(f.entry,f.primary),"unchecked");assert.throws(()=>assertVerifiedFiles(receipt),/changed/);
  await assert.rejects(verifier.verify(f.entry,f.primary),/SHA-256 mismatch/);assert.equal(verifier.status(f.entry,f.primary),"invalid");
  await fs.writeFile(f.primary,f.primaryBytes);assert.equal(verifier.status(f.entry,f.primary),"unchecked");await verifier.verify(f.entry,f.primary);
  const before=await verifier.verify(f.entry,f.primary),bad=Buffer.from(f.assetBytes);bad[0]^=255;await fs.writeFile(f.companion,bad);
  assert.throws(()=>assertVerifiedFiles(before),/changed/);await assert.rejects(verifier.verify(f.entry,f.primary),/SHA-256 mismatch/);
  assert.equal(verifier.status(f.entry,f.primary),"invalid");await fs.writeFile(f.companion,f.assetBytes);await verifier.verify(f.entry,f.primary);
  const changedManifest={...f.entry,sha:"0".repeat(64)};assert.equal(verifier.status(changedManifest,f.primary),"unchecked");
  await assert.rejects(verifier.verify(changedManifest,f.primary),/SHA-256 mismatch/);
  assert.equal(verifier.status(f.entry,f.primary),"unchecked");await verifier.verify(f.entry,f.primary);verifier.forget(f.primary);
  assert.equal(verifier.status(f.entry,f.primary),"unchecked");
});

test("abort is not corruption, no receipt is published for incomplete verification, verified bytes stay unchanged",async t=>{
  const f=await fixture(t),v=createPackageVerifier(),controller=new AbortController();let progress=0;
  await assert.rejects(v.verify(f.entry,f.primary,{signal:controller.signal,onProgress:(bytes)=>{progress=bytes;if(bytes>f.assetBytes.length)controller.abort();}}),{name:"AbortError"});
  assert.ok(progress>0);assert.equal(v.status(f.entry,f.primary),"unchecked");assert.deepEqual(await fs.readFile(f.primary),f.primaryBytes);
  await v.verify(f.entry,f.primary);const again=new AbortController();
  await assert.rejects(v.verify(f.entry,f.primary,{force:true,signal:again.signal,onProgress:()=>again.abort()}),{name:"AbortError"});
  assert.equal(v.status(f.entry,f.primary),"verified");assert.deepEqual(await fs.readFile(f.companion),f.assetBytes);
});

test("replacement after hash and same-size inode swap never reuse stale receipt",async t=>{
  const f=await fixture(t),v=createPackageVerifier({hashFile:async(file,...args)=>{
    const result=await verifyFile(file,...args);
    if(file===f.primary){await fs.rename(file,file+".old");await fs.writeFile(file,Buffer.alloc(f.primaryBytes.length,44));}
    return result;
  }});
  await assert.rejects(v.verify(f.entry,f.primary),/changed/);assert.equal(v.status(f.entry,f.primary),"unchecked");
  assert.deepEqual(await fs.readFile(f.primary+".old"),f.primaryBytes);
  const normal=createPackageVerifier();await assert.rejects(normal.verify(f.entry,f.primary),/SHA-256 mismatch/);assert.equal(normal.status(f.entry,f.primary),"invalid");
});

test("missing companion and unsafe symlink are invalid, not verified",{skip:process.platform==="win32"},async t=>{
  const f=await fixture(t),v=createPackageVerifier();await v.verify(f.entry,f.primary);
  await fs.rename(f.companion,f.companion+".old");assert.equal(v.status(f.entry,f.primary),"invalid");await assert.rejects(v.verify(f.entry,f.primary),/Missing or incomplete/);
  await fs.symlink(f.companion+".old",f.companion);assert.equal(v.status(f.entry,f.primary),"invalid");await assert.rejects(v.verify(f.entry,f.primary),/Expected regular file/);
  assert.deepEqual(await fs.readFile(f.companion+".old"),f.assetBytes);
});
