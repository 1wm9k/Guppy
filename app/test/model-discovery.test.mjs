import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import syncFs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {manager,identify} from "../models.mjs";
import {discoverModels,readDiscoveredModel,discoveredCompanion,discoveryLimits} from "../model-discovery.mjs";
import catalog from "../catalog.json" with {type:"json"};
const hash=b=>createHash("sha256").update(b).digest("hex");
function u32(n){const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;}
function u64(n){const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;}
function string(s){const b=Buffer.from(s);return Buffer.concat([u64(b.length),b]);}
function gguf(family="fish_drama3",other={},options={}){
  const metadata={"general.architecture":"audiocpp","audiocpp.model_spec.family":family,...other},keys=Object.entries(metadata);
  const fields=keys.flatMap(([k,v])=>[string(k),typeof v==="number"?u32(4):u32(8),typeof v==="number"?u32(v):string(v)]);
  const header=Buffer.concat([Buffer.from("GGUF"),u32(3),u64(1),u64(keys.length),...fields]);
  if(options.metadataOnly)return header;
  const desc=Buffer.concat([string("fixture.weight"),u32(1),u64(options.dim??4),u32(options.type??0),u64(0)]),combined=Buffer.concat([header,desc]);
  const alignment=other["general.alignment"]||32,aligned=Math.ceil(combined.length/alignment)*alignment;
  return Buffer.concat([combined,Buffer.alloc(aligned-combined.length),Buffer.alloc(options.dataBytes??(options.partial?4:16),1)]);
}
async function fixture(t){
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-model-scan-")),root=path.join(temp,"models"),data=path.join(temp,"state");await fs.mkdir(root);
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));return {temp,root,data};
}
async function write(file,bytes,size){await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes);if(size)await fs.truncate(file,size);}
const config=root=>({version:5,dir:root,file:"",items:[],auto:false,idle:0,backend:"cpu",knownFamilies:Object.keys(JSON.parse(JSON.stringify(catalog)).reduce((acc,c)=>(acc[c.family]=true,acc),{}))});
test("actual settings + explicit scan nested valid GGUF, reject metadata-only/truncated/unsupported, physical duplicates and unsafe links, survive reopen without warm or model calls",async t=>{
  const {temp,root,data}=await fixture(t),first=path.join(root,"own-Q3.gguf"),nested=path.join(root,"Packages","Custom","own-Q4.gguf"),legacyHeader=path.join(root,"metadata-only.gguf"),outside=path.join(temp,"outside","outside.gguf"),broken=path.join(root,"broken.gguf"),under=path.join(root,"unsupported.gguf"),partial=path.join(root,"partial.gguf");
  await write(first,gguf());await write(nested,gguf());await write(legacyHeader,gguf(undefined,{}, {metadataOnly:true}));await write(outside,gguf());await write(broken,Buffer.from("Not GGUF"));await write(under,gguf("unsupported_family"));await write(partial,gguf(undefined,{}, {partial:true}));
  // Keel's two metadata-only files were accepted by existing identify(), but
  // have no tensor table/data. Discovery must distinguish them from valid
  // structural fixtures, not pretend any bytes are a working model.
  assert.equal(identify(legacyHeader).family,"fish_drama3");assert.throws(()=>readDiscoveredModel(legacyHeader,root),/invalid/);
  const conflict=path.join(root,catalog.find(c=>c.family==="fish_drama3").name);await write(conflict,gguf("fish_audio"));
  const before=await Promise.all([first,nested,legacyHeader,broken,under,outside,partial].map(async p=>hash(await fs.readFile(p))));
  const optionalLinks=[];
  try{const alias=path.join(root,"hardalias.gguf");await fs.link(first,alias);optionalLinks.push("hard");}catch{}
  try{await fs.symlink(path.dirname(outside),path.join(root,"redirect"),process.platform==="win32"?"junction":"dir");await fs.symlink(outside,path.join(root,"redirect.gguf"));optionalLinks.push("sym");}catch{}
  const denied=path.join(root,"no-access");await fs.mkdir(denied);await write(path.join(denied,"inaccessible.gguf"),gguf());
  try{await fs.chmod(denied,0);}catch{}
  t.after(async()=>{try{await fs.chmod(denied,0o700);}catch{}});
  const old=process.env.DRAMA_URL;process.env.DRAMA_URL="";t.after(()=>{if(old===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=old;});
  let warm=0;const store=database(data);store.config("model",config(root));
  let m=manager(data,"http://127.0.0.1:1","fixture",()=>warm++,store);await m.init();
  assert.equal((await m.status()).items.length,0);assert.equal(warm,0);
  await m.action({action:"settings",dir:root,auto:false,idle:0,backend:"cpu"},false);assert.equal((await m.status()).items.length,0);
  let report;try{report=(await m.action({action:"scan",expectedDir:root},false)).discovery;}finally{await fs.chmod(denied,0o700);}
  assert.equal(report.added,2,JSON.stringify(report));assert.equal(report.limited,false);
  assert.ok(report.rows.some(r=>r.path==="metadata-only.gguf"&&r.reason==="invalid"));
  assert.ok(report.rows.some(r=>r.path==="partial.gguf"&&r.reason==="invalid"));
  assert.ok(report.rows.some(r=>r.path==="unsupported.gguf"&&r.reason==="unsupported"));
  assert.ok(report.rows.some(r=>r.path==="broken.gguf"&&r.reason==="invalid"));assert.ok(report.rows.some(r=>r.path===path.basename(conflict)&&r.reason==="ambiguous"));
  if(optionalLinks.includes("hard"))assert.ok(report.rows.some(r=>r.reason==="duplicate"));
  if(optionalLinks.includes("sym"))assert.ok(report.rows.some(r=>r.reason==="unsafe"));
  if(process.platform!=="win32"&&process.getuid?.()!==0)assert.ok(report.rows.some(r=>r.path==="no-access"&&r.reason==="unreadable"),JSON.stringify(report));
  const status=await m.status(),saved=store.config("model");
  assert.equal(status.items.length,2);assert.equal(status.active,undefined);assert.equal(status.phase,"select");assert.equal(status.ready,false);assert.equal(warm,0);
  assert.ok(saved.items.every(i=>i.owned===false&&i.discovered===true));assert.ok(status.items.every(i=>i.integrity==="unknown"));
  let again;try{await fs.chmod(denied,0);again=(await m.action({action:"scan",expectedDir:root},false)).discovery;}finally{await fs.chmod(denied,0o700);}assert.equal(again.added,0);assert.deepEqual(store.config("model"),saved);
  await assert.rejects(m.action({action:"scan",expectedDir:path.dirname(root)},false),/refresh and rescan/);
  await assert.rejects(m.action({action:"scan",path:outside},false),/Invalid model scan/);
  m=manager(data,"http://127.0.0.1:1","fixture",()=>warm++,store);await m.init();assert.deepEqual((await m.status()).items.map(i=>i.id),status.items.map(i=>i.id));assert.equal(warm,0);
  assert.deepEqual(await Promise.all([first,nested,legacyHeader,broken,under,outside,partial].map(async p=>hash(await fs.readFile(p)))),before);
  await fs.chmod(denied,0o700);
  t.diagnostic("structural custom candidates only, exact duplicate paths/hardlinks, no symlink escape, scoped unreadable directory, repeated scan and restart exact, no engine/warm");
});

test("known nested catalog package is explicitly unverified; incomplete sidecar skipped; explicit Verify rejects synthetic full-sized artifact",async t=>{
  const {temp,root,data}=await fixture(t),p=catalog.find(c=>c.id==="pulsevad-81k-f32"),s=catalog.find(c=>c.id==="sanotts-ru-f32");
  const primary=path.join(root,"Native",p.nativePackage.directory,p.name),sano=path.join(root,"Another",s.nativePackage.directory,s.name);
  await write(primary,gguf(p.family,{"general.name":p.ggufName}),p.size);
  await write(sano,gguf(s.family,{"general.architecture":"sanotts","general.name":s.ggufName,...s.ggufMetadata}),s.size);
  const store=database(data);store.config("model",config(root));
  const old=process.env.DRAMA_URL;process.env.DRAMA_URL="";t.after(()=>{if(old===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=old;});
  let warm=0;const m=manager(data,"http://127.0.0.1:1","fixture",()=>warm++,store);await m.init();
  const first=(await m.action({action:"scan"},false)).discovery;assert.equal(first.added,1,JSON.stringify(first));assert.ok(first.rows.some(r=>r.path.endsWith(s.name)&&r.status==="skipped"));
  const state=await m.status();assert.equal(state.items[0].catalogId,p.id);assert.equal(state.items[0].integrity,"unchecked");assert.equal(state.items[0].owned,false);assert.equal(state.active,undefined);assert.equal(warm,0);
  const oldSHA=hash(await fs.readFile(primary));await assert.rejects(m.action({action:"verify",id:state.items[0].id},false),/SHA-256 mismatch/);
  assert.equal((await m.status()).items[0].integrity,"invalid");assert.equal(hash(await fs.readFile(primary)),oldSHA);
  const companion=path.join(path.dirname(sano),"config.json");await write(companion,Buffer.from(JSON.stringify(s.configIdentity).padEnd(s.assets[0].size," ")));
  const next=(await m.action({action:"scan"},false)).discovery;assert.equal(next.added,1,JSON.stringify(next));const found=(await m.status()).items.find(i=>i.catalogId===s.id);assert.equal(found.integrity,"unchecked");assert.equal(warm,0);assert.equal((await m.status()).items.length,2);
});
test("actual ignored SQLite scan registration does not mutate live items or claim success; retry and refused stale root",async t=>{
  const {root,data}=await fixture(t);await write(path.join(root,"valid.gguf"),gguf());const store=database(data);store.config("model",config(root));
  const old=process.env.DRAMA_URL;process.env.DRAMA_URL="";t.after(()=>{if(old===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=old;});
  const m=manager(data,"http://127.0.0.1:1","fixture",()=>assert.fail("Hidden warm"),store);await m.init();const before=store.config("model"),db=new DatabaseSync(path.join(data,"guppy.db"));
  t.after(()=>db.close());
  db.exec("CREATE TRIGGER refusal BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END");
  await assert.rejects(m.action({action:"scan"},false),/Could not save discovered models/);assert.deepEqual(store.config("model"),before);assert.equal((await m.status()).items.length,0);
  db.exec("DROP TRIGGER refusal");assert.equal((await m.action({action:"scan"},false)).discovery.added,1);const after=store.config("model");assert.equal(after.items.length,1);
  store.config("model",{...after,dir:path.dirname(root)});await assert.rejects(m.action({action:"scan"},false),/refresh and rescan/);assert.equal((await m.status()).items.length,1);
});
test("strict bounded metadata and unsafe root reject without paths beyond selected root",async t=>{
  const {temp,root}=await fixture(t),huge=path.join(root,"oversize.gguf");const header=Buffer.concat([Buffer.from("GGUF"),u32(3),u64(1),u64(1),string("big"),u32(8),u64(discoveryLimits.header)]);
  await write(huge,header,discoveryLimits.header+256);assert.throws(()=>readDiscoveredModel(huge,root),/metadata_limit/);
  assert.throws(()=>readDiscoveredModel(path.join(temp,"not-selected.gguf"),root),/unsafe/);
  if(process.platform!=="win32"){
    const link=path.join(temp,"root-link");await fs.symlink(root,link,"dir");await assert.rejects(discoverModels(link,[],()=>assert.fail("Unsafe root read")),/unsafe/);
  }
  const found=await discoverModels(root,[],()=>assert.fail("Oversize metadata was accepted"));assert.equal(found.report.added,0);assert.ok(found.report.rows.some(r=>r.reason==="metadata_limit"));
});
test("an explicitly yielded recursive scan cannot overwrite concurrently changed settings or stale inventory",async t=>{
  const {root,data}=await fixture(t);await write(path.join(root,"valid.gguf"),gguf());
  for(let i=0;i<80;i++)await write(path.join(root,"unrelated-"+i+".txt"),"ignored");
  const store=database(data);store.config("model",config(root));
  const old=process.env.DRAMA_URL;process.env.DRAMA_URL="";t.after(()=>{if(old===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=old;});
  const m=manager(data,"http://127.0.0.1:1","fixture",()=>assert.fail("Hidden model activity"),store);await m.init();
  const scan=m.action({action:"scan"},false);scan.catch(()=>{});
  await Promise.resolve();await m.action({action:"startup",auto:true},false);
  await assert.rejects(scan,/Model discovery changed; refresh and rescan/);assert.equal(store.config("model").items.length,0);assert.equal(store.config("model").auto,true);
  assert.equal((await m.action({action:"scan"},false)).discovery.added,1);
});

test("declared quantized tensor blocks are checked by size/alignment without reading tensor data",async t=>{
  const {root}=await fixture(t),valid=path.join(root,"Q4K.gguf"),truncated=path.join(root,"Q4K-truncated.gguf"),shape=path.join(root,"bad-block.gguf"),unknown=path.join(root,"unknown-tensor.gguf");
  await write(valid,gguf(undefined,{}, {type:12,dim:256,dataBytes:144}));
  await write(truncated,gguf(undefined,{}, {type:12,dim:256,dataBytes:143}));
  await write(shape,gguf(undefined,{}, {type:12,dim:255,dataBytes:144}));
  await write(unknown,gguf(undefined,{}, {type:254,dim:256,dataBytes:144}));
  assert.equal(identify(valid).family,"fish_drama3");
  const results=await discoverModels(root,[],file=>identify(file));
  assert.equal(results.report.added,1);
  assert.match(results.items[0].file,/Q4K\.gguf$/);
  for(const name of ["Q4K-truncated.gguf","bad-block.gguf"])assert.ok(results.report.rows.some(r=>r.path===name&&r.reason==="invalid"));
  assert.ok(results.report.rows.some(r=>r.path==="unknown-tensor.gguf"&&r.reason==="tensor_type"));
});


test("ordinary companion replacement between package observations, and later primary/companion drift, cannot be acknowledged as found",async t=>{
  const {root}=await fixture(t),first=path.join(root,"primary.gguf"),second=path.join(root,"stable.gguf"),side=path.join(root,"config.json"),moved=path.join(root,"config-moved.json"),aux=path.join(root,"auxiliary.dat");
  await write(first,gguf());await write(second,gguf());await write(side,Buffer.from('{"x":1}'));await write(aux,Buffer.from("sidecar"));
  const probe=readDiscoveredModel(first,root);discoveredCompanion(side,probe);await fs.rename(side,moved);await write(side,Buffer.from('{"x":1}'));
  assert.throws(()=>discoveredCompanion(side,probe,100),/changed/);await fs.rm(side);await fs.rename(moved,side);
  const scan=await discoverModels(root,[],(file,probe)=>{
    if(file===first){discoveredCompanion(side,probe);discoveredCompanion(side,probe,100);discoveredCompanion(aux,probe);syncFs.renameSync(side,moved);}
    return identify(file);
  });
  assert.equal(scan.report.added,1);assert.equal(scan.items[0].file,second);assert.ok(scan.report.rows.some(r=>r.path==="primary.gguf"&&r.status==="skipped"&&r.reason==="changed"&&!Object.hasOwn(r,"verification")));
  await fs.rename(moved,side);
  const complete=await discoverModels(root,[],(file,probe)=>{if(file===first){discoveredCompanion(side,probe);discoveredCompanion(side,probe,100);discoveredCompanion(aux,probe);}return identify(file);});
  assert.equal(complete.report.added,2);complete.verify();await fs.rename(aux,path.join(root,"aux-moved.dat"));assert.throws(()=>complete.verify(),/changed/);
  await fs.rename(path.join(root,"aux-moved.dat"),aux);const current=await discoverModels(root,[],(file,probe)=>{if(file===first){discoveredCompanion(side,probe);discoveredCompanion(side,probe,100);}return identify(file);});
  // Even a same-length ordinary edit with preserved mtime must invalidate the receipt.
  const before=await fs.stat(side);await fs.writeFile(side,Buffer.from('{"x":2}'));await fs.utimes(side,before.atime,before.mtime);assert.throws(()=>current.verify(),/changed/);
  const primary=await discoverModels(root,[],file=>identify(file));await fs.rename(second,path.join(root,"stable-moved.gguf"));assert.throws(()=>primary.verify(),/changed/);
});

test("companion change during actual SQLite write rolls back new inventory, preserves old models and retry remains explicit",async t=>{
  const {root,data}=await fixture(t),s=catalog.find(c=>c.id==="sanotts-ru-f32"),file=path.join(root,"native",s.name),conf=path.join(path.dirname(file),"config.json"),moved=path.join(path.dirname(file),"moved-config.json"),oldFile=path.join(root,"existing.gguf");
  await write(oldFile,gguf());await write(file,gguf(s.family,{"general.architecture":"sanotts","general.name":s.ggufName,...s.ggufMetadata}),s.size);
  const store=database(data);store.config("model",config(root));const old=process.env.DRAMA_URL;process.env.DRAMA_URL="";t.after(()=>{if(old===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=old;});
  const m=manager(data,"http://127.0.0.1:1","fixture",()=>assert.fail("Hidden model activity"),store);await m.init();assert.equal((await m.action({action:"scan"},false)).discovery.added,1);const before=store.config("model"),oldBytes=hash(await fs.readFile(oldFile));
  await write(conf,Buffer.from(JSON.stringify(s.configIdentity).padEnd(s.assets[0].size," ")));const sourceSHA=hash(await fs.readFile(conf));const realConfig=store.config;let movedOnce=false;
  store.config=(key,value)=>{const result=realConfig(key,value);if(!movedOnce&&key==="model"&&value?.items?.some(i=>i.catalogId===s.id)){movedOnce=true;syncFs.renameSync(conf,moved);}return result;};
  await assert.rejects(m.action({action:"scan"},false),/refresh and rescan/);assert.ok(movedOnce);assert.deepEqual(store.config("model"),before);assert.equal((await m.status()).items.length,1);
  const skipped=(await m.action({action:"scan"},false)).discovery;assert.equal(skipped.added,0);assert.ok(skipped.rows.some(r=>r.path.endsWith(s.name)&&r.status==="skipped"&&r.reason!=="duplicate"));
  await fs.rename(moved,conf);assert.equal(hash(await fs.readFile(conf)),sourceSHA);assert.equal((await m.action({action:"scan"},false)).discovery.added,1);assert.equal((await m.status()).items.find(i=>i.catalogId===s.id).integrity,"unchecked");assert.equal(hash(await fs.readFile(oldFile)),oldBytes);assert.deepEqual(store.config("model").items[0],before.items[0]);
});


test("folder-only save refuses invalid roots and patches only dir; scan keeps old registrations without touching legacy backend",async t=>{
  const {temp,root,data}=await fixture(t),next=path.join(temp,"New model folder"),bad=path.join(temp,"Missing folder");await fs.mkdir(next);const oldFile=path.join(root,"Existing.gguf"),newFile=path.join(next,"Native","Nested.gguf");await write(oldFile,gguf());await write(newFile,gguf());
  const store=database(data),legacy={...config(root),backend:"vulkan",auto:true,idle:30};store.config("model",legacy);const oldEnv=process.env.DRAMA_URL;process.env.DRAMA_URL="";t.after(()=>{if(oldEnv===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=oldEnv;});
  const m=manager(data,"http://127.0.0.1:1","fixture",()=>assert.fail("Hidden model activity"),store);await m.init();assert.equal((await m.action({action:"scan"},false)).discovery.added,1);const before=store.config("model");
  await assert.rejects(m.action({action:"settings",dir:bad},false),/Model folder unavailable/);assert.deepEqual(store.config("model"),before);
  if(process.platform!=="win32"){const link=path.join(temp,"linked");await fs.symlink(next,link,"dir");await assert.rejects(m.action({action:"settings",dir:link},false),/real model folder without links/);assert.deepEqual(store.config("model"),before);}
  const db=new DatabaseSync(path.join(data,"guppy.db"));t.after(()=>db.close());db.exec("CREATE TRIGGER refused_folder BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END");await assert.rejects(m.action({action:"settings",dir:next},false),/Could not save model settings/);assert.deepEqual(store.config("model"),before);db.exec("DROP TRIGGER refused_folder");
  assert.deepEqual(await m.action({action:"settings",dir:next},false),{dir:next});assert.deepEqual(store.config("model"),{...before,dir:next});
  const s=await m.status();assert.equal(s.backend,"vulkan");assert.equal(s.auto,true);assert.equal(s.idle,30);assert.equal(s.ready,false);
  await assert.rejects(m.action({action:"scan",expectedDir:root},false),/refresh and rescan/);const report=(await m.action({action:"scan",expectedDir:next},false)).discovery;assert.equal(report.added,1);assert.deepEqual(store.config("model").items[0],before.items[0]);assert.equal(store.config("model").items[1].file,newFile);
  assert.deepEqual(await fs.readFile(oldFile),gguf());assert.deepEqual(await fs.readFile(newFile),gguf());
});
