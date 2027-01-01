import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID} from "node:crypto";
import {manager,identify} from "../models.mjs";
import {database} from "../database.mjs";
import {defaults} from "../performance.mjs";
import catalog from "../catalog.json" with {type:"json"};
function ggufString(value){const bytes=Buffer.from(value),len=Buffer.alloc(8);len.writeBigUInt64LE(BigInt(bytes.length));return Buffer.concat([len,bytes]);}
function ggufMeta(key,value){const type=Buffer.alloc(4);type.writeUInt32LE(8);return Buffer.concat([ggufString(key),type,ggufString(value)]);}
async function sparseCatalog(file,entry){
  const header=Buffer.alloc(24);header.write("GGUF");header.writeUInt32LE(3,4);header.writeBigUInt64LE(1n,8);header.writeBigUInt64LE(2n,16);
  await fs.writeFile(file,Buffer.concat([header,ggufMeta("general.architecture","audiocpp"),ggufMeta("audiocpp.model_spec.family",entry.family)]));
  await fs.truncate(file,entry.size);
}

test("same-size fake known flat GGUF never registers on automatic scan/import, legacy ID/history survives refused load",{timeout:30000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-integrity-scan-")),data=path.join(root,"data"),models=path.join(root,"models");t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(models);const entry=catalog.find(c=>c.family==="gigaedge_tts"&&!c.nativePackage),file=path.join(models,entry.name);
  await sparseCatalog(file,entry);const meta=identify(file);assert.equal(meta.catalogId,entry.id,"bounded metadata still identifies expected artifact, never proof of bytes");
  const store=database(data),config={version:5,dir:models,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[]};store.config("model",config);
  const oldExternal=process.env.DRAMA_URL;process.env.DRAMA_URL="";t.after(()=>{if(oldExternal===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=oldExternal;});
  let m=manager(data,"http://127.0.0.1:1","fixture",()=>{},store);await m.init();
  let state=await m.status();assert.equal(state.phase,"select");assert.equal(state.items.length,0);assert.equal((await fs.stat(file)).size,entry.size);
  await assert.rejects(m.action({action:"use",path:file},false),/SHA-256 mismatch/);assert.equal((await m.status()).items.length,0);
  // Reproduce a legacy DB that accepted the header+size before the fix. Keep
  // its modelKey and take, but never start an engine with unverified bytes.
  const legacy={...meta,owned:false,tuning:{...defaults}},take={id:randomUUID(),modelKey:meta.id,family:meta.family,time:1};
  store.config("model",{...config,file,items:[legacy],knownFamilies:[entry.family]});store.save("takes",take);
  m=manager(data,"http://127.0.0.1:1","fixture",()=>{},store);await m.init();state=await m.status();
  assert.equal(state.active,meta.id);assert.equal(state.phase,"idle");assert.equal(state.items[0].integrity,"unchecked");
  await m.action({action:"load",id:meta.id},false);
  for(let i=0;i<500;i++){state=await m.status();if(state.phase==="error"&&!state.changing)break;await delay(20);}
  assert.match(state.error,/SHA-256 mismatch/);assert.equal(state.ready,false);assert.equal(state.failedModel,meta.id);
  assert.equal(state.items[0].id,meta.id);assert.equal(state.items[0].integrity,"invalid");assert.equal(state.active,meta.id);
  assert.deepEqual(store.read("takes",take.id),take);assert.equal((await fs.stat(file)).size,entry.size);
  await assert.rejects(m.action({action:"verify",id:meta.id},false),/SHA-256 mismatch/);
  assert.equal((await m.status()).items[0].integrity,"invalid");
  t.diagnostic("Catalog scan, manual import and load all refuse sparse known artifact before engine startup; existing modelKey/take and file remain.");
});

test("same Qwen Base variant without exact immutable catalog identity cannot enable task SSE",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-unverified-qwen-")),data=path.join(root,"data"),models=path.join(root,"models");t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(models);const file=path.join(models,"unknown-qwen-base.gguf"),header=Buffer.alloc(24);header.write("GGUF");header.writeUInt32LE(3,4);header.writeBigUInt64LE(1n,8);header.writeBigUInt64LE(3n,16);
  await fs.writeFile(file,Buffer.concat([header,ggufMeta("general.architecture","audiocpp"),ggufMeta("audiocpp.model_spec.family","qwen3_tts"),ggufMeta("config",JSON.stringify({tts_model_size:"0b6",tts_model_type:"base"}))]));
  const meta=identify(file);assert.equal(meta.variant,"0.6B-Base");assert.equal(meta.catalogId,undefined);
  const store=database(data),legacy={...meta,owned:false,tuning:{...defaults,stream:true}};store.config("model",{version:5,file,dir:models,items:[legacy],tuning:legacy.tuning,auto:false,idle:0,backend:"cpu",knownFamilies:["qwen3_tts"]});
  const oldExternal=process.env.DRAMA_URL;process.env.DRAMA_URL="";t.after(()=>{if(oldExternal===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=oldExternal;});
  const m=manager(data,"http://127.0.0.1:1","fixture",()=>{},store);await m.init();const state=await m.status();assert.equal(state.active,meta.id);assert.equal(state.phase,"idle");assert.equal(state.streamingAvailable,false);assert.equal(m.streaming(),false);assert.equal(m.streamingTransport(),undefined);
  await assert.rejects(m.action({action:"tune",id:meta.id,tuning:{...defaults,stream:true}},false),/Streaming is not verified/);assert.equal((await m.status()).phase,"idle");assert.equal((await m.status()).active,meta.id);
});
