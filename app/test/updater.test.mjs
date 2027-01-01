import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {crc32,deflateRawSync} from "node:zlib";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath,pathToFileURL} from "node:url";
import {DatabaseSync} from "node:sqlite";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import {officialRelease,fetchOfficialRelease,downloadOfficial,updaterService,releaseAPI,releasesPage} from "../updater.mjs";
import {sha256,releaseArchive,installedRelease,planUpdate,acquireUpdateLock,registerUpdateServer,dataBackupReceipt,dataBackupReceiptAsync,stageUpdate,applyPendingUpdate,pendingUpdate,cancelPreparedUpdate,updateManifest} from "../update-core.mjs";
const current="1.4.3",next="1.4.4",tag="v"+next,asset=releasesPage+"/download/"+tag+"/Guppy-x64.zip";
// The only installed code below is disposable synthetic fixture content. The
// real package UI/launcher test uses the real packer and actual server code.
const names=["START.bat","start.sh","README.md","app/update-core.mjs","app/updater.mjs","app/package.json","app/server.mjs","public/index.html","app/bootstrap.ps1","app/node_modules/lucide/dist/umd/lucide.min.js","app/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2","app/node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-wght-normal.woff2"];
function files(version){const m=new Map(names.map(n=>[n,Buffer.from(n)]));m.set("app/package.json",Buffer.from(JSON.stringify({name:"guppy",version})));m.set("public/index.html",Buffer.from("fixture "+version));if(version===current)m.set("public/previous.js",Buffer.from("old fixture"));else m.set("public/new.js",Buffer.from("new fixture"));return m;}
function manifest(map,version){return Buffer.from(JSON.stringify({format:1,version,files:Object.fromEntries([...map].map(([n,b])=>[n,{size:b.length,sha256:sha256(b)}]))}));}
function archive(map,version,extra=[]){const records=[...map,[updateManifest,manifest(map,version)],...extra],locals=[],centrals=[];let offset=0;
  for(const [rel,content,options={}] of records){const name=Buffer.from("Guppy/"+rel),data=deflateRawSync(content),crc=crc32(content),l=Buffer.alloc(30),c=Buffer.alloc(46);l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(8,8);l.writeUInt32LE(crc,14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(content.length,22);l.writeUInt16LE(name.length,26);
    c.writeUInt32LE(0x02014b50);c.writeUInt16LE(0x314,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(crc,16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(content.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE((options.mode??0o100644)*65536,38);c.writeUInt32LE(offset,42);locals.push(l,name,data);centrals.push(c,name);offset+=l.length+name.length+data.length;}
  const central=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(records.length,8);end.writeUInt16LE(records.length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...locals,central,end]);}
const oldFiles=files(current),newFiles=files(next),zip=archive(newFiles,next),release={version:next,tag,verified:true,url:asset,size:zip.length,sha256:sha256(zip)};
function meta(patch={}){return {tag_name:tag,html_url:releasesPage+"/tag/"+tag,draft:false,prerelease:false,body:"",assets:[{name:"Guppy-x64.zip",state:"uploaded",browser_download_url:asset,size:zip.length,digest:"sha256:"+sha256(zip)}],...patch};}
function install(root,map=oldFiles,version=current){for(const [n,b] of [...map,[updateManifest,manifest(map,version)]]){const p=path.join(root,n);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,b);}}
function rootFixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-update-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));install(root);fs.mkdirSync(path.join(root,"runtime"));fs.writeFileSync(path.join(root,"runtime","sentinel"),"keep runtime");fs.mkdirSync(path.join(root,"models"));fs.writeFileSync(path.join(root,"models","keep.gguf"),"technical model marker only");fs.writeFileSync(path.join(root,"public","custom.js"),"keep owner custom");const data=path.join(root,"data"),store=database(data),id=randomUUID();fs.mkdirSync(path.join(data,"takes"),{recursive:true});const wav=pcmWave(Buffer.alloc(3200,1),16000);fs.writeFileSync(path.join(data,"takes",id+".wav"),wav);store.save("takes",{id,time:Date.now(),family:"fixture",lines:[{text:"fixture",voice:""}],sampling:{}});store.bootstrap({ru:false});return {root,data,store,id,wav};}
async function stage(f){const b=await f.store.fullBackup(),receipt=dataBackupReceipt(f.data,b),lock=acquireUpdateLock(f.root);try{return stageUpdate(f.root,lock,zip,release,receipt);}finally{lock.release();}}
const owned=(f,v=current)=>assert.equal(installedRelease(f.root).manifest.version,v);
function preserved(f){assert.equal(fs.readFileSync(path.join(f.root,"runtime","sentinel"),"utf8"),"keep runtime");assert.equal(fs.readFileSync(path.join(f.root,"models","keep.gguf"),"utf8"),"technical model marker only");assert.equal(fs.readFileSync(path.join(f.root,"public","custom.js"),"utf8"),"keep owner custom");assert.deepEqual(fs.readFileSync(path.join(f.data,"takes",f.id+".wav")),f.wav);}

test("official exact stable new GitHub release only, anchored named checksum, no equal/down/draft/pre/private/arbitrary assets",()=>{
  assert.equal(officialRelease(meta(),current).sha256,sha256(zip));assert.equal(officialRelease(meta(),next),null);
  for(const patch of [{draft:true},{prerelease:true},{tag_name:"v1.4.4-rc1"},{tag_name:"v1.4.2"},{html_url:"https://github.com/example/wrong-repository/releases/tag/v1.4.4"}])assert.equal(officialRelease(meta(patch),current),null);
  const a=meta().assets[0];for(const patch of [{assets:[{...a,browser_download_url:"https://evil.invalid/release.zip"}]},{assets:[a,a]},{assets:[{...a,state:"new"}]},{assets:[{...a,size:1024**3}]},{assets:[{...a,digest:"md5:abc"}]},{body:"SHA-256 for Guppy-x64.zip\n\n`"+"a".repeat(64)+"`"}])assert.equal(officialRelease(meta(patch),current).verified,false);
  assert.equal(officialRelease(meta({assets:[{...a,digest:null}],body:"SHA-256 for Guppy-x64.zip\n\n`"+sha256(zip)+"`\nOther notes"}),current).verified,true);
  assert.equal(officialRelease(meta({assets:[{...a,digest:null}],body:"Other asset\n"+sha256(zip)}),current).verified,false);
});
test("bounded official metadata, no credentials or arbitrary redirect, exact download bytes and checksum",async()=>{
  const calls=[];const fetched=await fetchOfficialRelease(current,{fetchImpl:async(url,options)=>{calls.push(url);assert.equal(url,releaseAPI);assert.equal(options.redirect,"manual");assert.equal(options.credentials,"omit");return Response.json(meta());}});assert.equal(fetched.sha256,sha256(zip));
  await assert.rejects(fetchOfficialRelease(current,{fetchImpl:async()=>new Response(null,{status:403})}),/unavailable/);
  const allowed="https://release-assets.githubusercontent.com/github-production-release-asset-fixture?token=fixture";
  const bytes=await downloadOfficial(fetched,{fetchImpl:async(url,options)=>{calls.push(url);assert.equal(options.credentials,"omit");return url===asset?new Response(null,{status:302,headers:{location:allowed}}):new Response(zip,{headers:{"content-type":"application/octet-stream","content-length":String(zip.length)}});}});assert.deepEqual(bytes,zip);assert.deepEqual(calls,[releaseAPI,asset,allowed]);
  let requests=0;await assert.rejects(downloadOfficial(fetched,{fetchImpl:async()=>{requests++;return new Response(null,{status:302,headers:{location:"https://evil.invalid/anything"}});}}),/redirect/);assert.equal(requests,1);
  await assert.rejects(downloadOfficial(fetched,{fetchImpl:async()=>new Response(Buffer.alloc(zip.length),{headers:{"content-type":"application/octet-stream"}})}),/checksum/);
  await assert.rejects(downloadOfficial(fetched,{fetchImpl:async()=>new Response(zip.subarray(0,-1))}),/size/);
});
test("strict ZIP format rejects traversal, alias, symlink, devices, custom directories, bad CRC/header and missing manifest",()=>{
  assert.equal(releaseArchive(zip,next).manifest.version,next);
  for(const name of ["../escape","public/../escape","public\\escape.js","public/CON.js","public/drive:stream.js","public/NEW.js","data/guppy.db","runtime/node.exe","models/weights.gguf"]){assert.throws(()=>releaseArchive(archive(newFiles,next,[[name,Buffer.from("fixture")]]),next));}
  assert.throws(()=>releaseArchive(archive(newFiles,next,[["public/link.js",Buffer.from("elsewhere"),{mode:0o120777}]]),next));
  const bad=Buffer.from(zip);bad[14]^=1;assert.throws(()=>releaseArchive(bad,next),/header|CRC/);assert.throws(()=>releaseArchive(zip,current),/manifest/);assert.throws(()=>releaseArchive(zip.subarray(0,-1),next));
  const missing=new Map(newFiles);missing.delete("app/server.mjs");assert.throws(()=>releaseArchive(archive(missing,next),next));
  const extra=new Map(newFiles);extra.set("public/new.js",Buffer.alloc(32*1024*1024+1));assert.throws(()=>releaseArchive(archive(extra,next),next));
});
test("source/modified/unowned/linked paths and changed launcher force manual update",t=>{
  const f=rootFixture(t),n=releaseArchive(zip,next);assert.ok(planUpdate(f.root,n).planned.length>=3);
  const custom=path.join(f.root,"public/new.js");fs.writeFileSync(custom,"custom");assert.throws(()=>planUpdate(f.root,n),/Unowned/);fs.unlinkSync(custom);
  const outside=path.join(f.root,"outside.txt");fs.writeFileSync(outside,"keep");fs.symlinkSync(outside,custom);assert.throws(()=>planUpdate(f.root,n),/Unsafe/);assert.equal(fs.readFileSync(outside,"utf8"),"keep");fs.unlinkSync(custom);
  fs.writeFileSync(path.join(f.root,"public/index.html"),"owner edits");assert.throws(()=>planUpdate(f.root,n),/integrity/);fs.writeFileSync(path.join(f.root,"public/index.html"),oldFiles.get("public/index.html"));
  const change=new Map(newFiles);change.set("START.bat",Buffer.from("different launcher"));assert.throws(()=>planUpdate(f.root,releaseArchive(archive(change,next),next)),/launcher/);
  fs.unlinkSync(path.join(f.root,updateManifest));assert.throws(()=>planUpdate(f.root,n),/manual/);
});
test("staging/cancel and successful stopped apply preserve custom, runtime, models, entire registered media and independent original backup",async t=>{
  const f=rootFixture(t),p=await stage(f);owned(f);assert.equal(pendingUpdate(f.root).version,next);assert.ok(fs.existsSync(p.data.backup));
  const lock=acquireUpdateLock(f.root);try{assert.equal(cancelPreparedUpdate(f.root,lock),true);}finally{lock.release();}assert.equal(pendingUpdate(f.root),null);owned(f);preserved(f);
  await new Promise(r=>setTimeout(r,5));const staged=await stage(f),applied=applyPendingUpdate(f.root,f.data);assert.equal(applied.state,"applied");owned(f,next);assert.equal(installedRelease(applied.backup).manifest.version,current);assert.equal(pendingUpdate(f.root),null);assert.ok(fs.existsSync(staged.data.backup));assert.ok(!fs.existsSync(path.join(f.root,"public/previous.js")));assert.equal(fs.readFileSync(path.join(f.root,"public/new.js"),"utf8"),"new fixture");preserved(f);
});
test("optional root LICENSE is managed only by the exact manifest; unowned file refused, rollback and old release preserved",async t=>{
  const f=rootFixture(t),file=path.join(f.root,"LICENSE"),licensed=new Map(newFiles),license=Buffer.from("Synthetic license fixture, not Guppy license."),withLicense=archive(licensed.set("LICENSE",license),next);
  const a=releaseArchive(withLicense,next),r={...release,size:withLicense.length,sha256:sha256(withLicense)};
  assert.equal(installedRelease(f.root).manifest.files.LICENSE,undefined);assert.equal(releaseArchive(zip,next).manifest.files.LICENSE,undefined);
  assert.deepEqual(a.entries.get("LICENSE"),license);
  fs.writeFileSync(file,"owner custom");assert.throws(()=>planUpdate(f.root,a),/Unowned/);assert.equal(fs.readFileSync(file,"utf8"),"owner custom");fs.unlinkSync(file);
  assert.throws(()=>releaseArchive(archive(licensed,next,[["license",license]]),next));assert.throws(()=>releaseArchive(archive(licensed,next,[["LICENSE.txt",license]]),next));
  const prepare=async()=>{const backup=await f.store.fullBackup(),lock=acquireUpdateLock(f.root);try{return stageUpdate(f.root,lock,withLicense,r,dataBackupReceipt(f.data,backup));}finally{lock.release();}};
  await prepare();assert.throws(()=>applyPendingUpdate(f.root,f.data,{hook:(phase,name)=>{if(phase==="file"&&name==="LICENSE"){assert.deepEqual(fs.readFileSync(file),license);throw Error("controlled license rollback");}}}),/controlled license rollback/);owned(f);assert.ok(!fs.existsSync(file));preserved(f);
  await new Promise(r=>setTimeout(r,5));await prepare();const result=applyPendingUpdate(f.root,f.data);assert.equal(result.state,"applied");owned(f,next);assert.deepEqual(fs.readFileSync(file),license);assert.equal(installedRelease(result.backup).manifest.files.LICENSE,undefined);assert.ok(!fs.existsSync(path.join(result.backup,"LICENSE")));preserved(f);
});
test("actual code write refusal and terminated child mid-apply roll back exact original installation; no data loss",async t=>{
  const f=rootFixture(t);await stage(f);assert.throws(()=>applyPendingUpdate(f.root,f.data,{hook:(phase)=>{if(phase==="file")throw Error("controlled failure");}}),/controlled failure/);owned(f);assert.equal(pendingUpdate(f.root),null);preserved(f);
  await new Promise(r=>setTimeout(r,5));await stage(f);const core=pathToFileURL(fileURLToPath(new URL("../update-core.mjs",import.meta.url))).href;
  const child=spawn(process.execPath,["--input-type=module","-e",`import {applyPendingUpdate} from ${JSON.stringify(core)};applyPendingUpdate(${JSON.stringify(f.root)},${JSON.stringify(f.data)},{hook:(phase)=>{if(phase==='file')process.exit(77)}})`],{stdio:"ignore"});const [code]=await once(child,"exit");assert.equal(code,77);assert.ok(fs.existsSync(path.join(f.root,".guppy-update/applying.json")));assert.equal(applyPendingUpdate(f.root,f.data).state,"rolled-back");owned(f);assert.equal(pendingUpdate(f.root),null);preserved(f);
});
test("actual foreign process lease, later SQLite edit and removed backup audio prevent stopped install",async t=>{
  const f=rootFixture(t),core=pathToFileURL(fileURLToPath(new URL("../update-core.mjs",import.meta.url))).href;
  const child=spawn(process.execPath,["--input-type=module","-e",`import {registerUpdateServer} from ${JSON.stringify(core)};registerUpdateServer(${JSON.stringify(f.root)});console.log('READY');setInterval(()=>{},1000)`],{stdio:["ignore","pipe","pipe"]});t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();});await once(child.stdout,"data");await stage(f);assert.throws(()=>applyPendingUpdate(f.root,f.data),/other Guppy instances/);owned(f);assert.ok(pendingUpdate(f.root));child.kill();await once(child,"exit");
  f.store.config("fixture change",{text:"later edit"});assert.throws(()=>applyPendingUpdate(f.root,f.data),/Data changed/);assert.equal(pendingUpdate(f.root),null);owned(f);preserved(f);
  await new Promise(r=>setTimeout(r,5));const p=await stage(f);fs.unlinkSync(path.join(p.data.backup,"takes",f.id+".wav"));assert.throws(()=>applyPendingUpdate(f.root,f.data));assert.equal(pendingUpdate(f.root),null);owned(f);preserved(f);
});
test("manual/auto cadence, persisted dismissal, clear cancellation, dirty/foreign/busy refusal and explicit-only prepare",async t=>{
  const f=rootFixture(t),lease={token:randomUUID()},calls=[],tab=randomUUID(),other=randomUUID();let idle=true,time=Date.now();const service=updaterService({projectRoot:f.root,dataRoot:f.data,store:f.store,lease,idle:()=>idle,backup:()=>f.store.fullBackup(),auto:true,now:()=>time,fetchImpl:async url=>{calls.push(url);return url===releaseAPI?Response.json(meta()):new Response(zip,{headers:{"content-type":"application/octet-stream"}});}});
  service.register(tab);assert.equal((await service.check(false)).notify,true);assert.deepEqual(calls,[releaseAPI]);await service.check(false);assert.equal(calls.length,1);
  service.preference({dismissed:next});assert.equal(service.status().notify,false);service.preference({never:true});time+=25*60*60*1000;await service.check(false);assert.equal(calls.length,1);await service.check(true);assert.deepEqual(calls,[releaseAPI,releaseAPI]);await service.check(true);assert.equal(calls.length,2);
  const requestId=randomUUID(),body={version:next,tab,requestId,clean:true};await assert.rejects(service.prepare({...body,clean:false}),/Save/);service.register(other);await assert.rejects(service.prepare(body),/other Guppy tabs/);service.leave(other);idle=false;await assert.rejects(service.prepare(body),/pending operations/);idle=true;
  const cancelled=randomUUID();service.cancel({requestId:cancelled});await assert.rejects(service.prepare({...body,requestId:cancelled}),/cancelled/);await assert.rejects(service.prepare({...body,requestId:cancelled}),/cancelled/);assert.equal(calls.length,2);
  const ready=await service.prepare(body);assert.equal(ready.phase,"prepared");assert.equal(service.frozen(),true);assert.deepEqual(calls,[releaseAPI,releaseAPI,releaseAPI,asset]);owned(f);assert.ok(pendingUpdate(f.root));assert.equal(service.cancel({requestId}).phase,"idle");assert.equal(service.frozen(),false);assert.equal(pendingUpdate(f.root),null);owned(f);preserved(f);
  const reopen=updaterService({projectRoot:f.root,dataRoot:f.data,store:f.store,lease,idle:()=>true,backup:()=>f.store.fullBackup(),auto:true,now:()=>time,fetchImpl:async()=>{throw Error("No network expected");}});assert.equal(reopen.status().never,true);assert.equal(reopen.status().dismissed,next);
});


test("streamed update backup receipt is byte-equivalent to stopped-launch check and abortable",async t=>{
  const f=rootFixture(t),backup=await f.store.fullBackup(),expected=dataBackupReceipt(f.data,backup);assert.deepEqual(await dataBackupReceiptAsync(f.data,backup),expected);
  let checks=0;await assert.rejects(dataBackupReceiptAsync(f.data,backup,{check:()=>{if(++checks===4)throw Error("Controlled cancel");}}),/Controlled cancel/);
  assert.deepEqual(await dataBackupReceiptAsync(f.data,backup),expected);assert.equal(pendingUpdate(f.root),null);owned(f);preserved(f);
});

test("durable editor registry survives process epoch, exact closed-tab confirmation and resumed editor invalidate staging without modifying backup data",async t=>{
  const f=rootFixture(t),calls=[],a=randomUUID(),b=randomUUID(),stale=randomUUID(),resumed=randomUUID();
  const opts={projectRoot:f.root,dataRoot:f.data,store:f.store,idle:()=>true,backup:()=>f.store.fullBackup(),auto:true,fetchImpl:async url=>{calls.push(url);return url===releaseAPI?Response.json(meta()):new Response(zip,{headers:{"content-type":"application/octet-stream"}});}};
  const original=updaterService({...opts,lease:{token:randomUUID()}});original.register(a);original.register(stale);await original.check(false);
  const next=updaterService({...opts,lease:{token:randomUUID()}});next.register(b);
  const body={version:"1.4.4",tab:b,requestId:randomUUID(),clean:true},count=calls.length;
  assert.equal(next.status().staleTabs,true);await assert.rejects(next.prepare(body),e=>e.code==="tabs");assert.equal(calls.length,count);assert.equal(pendingUpdate(f.root),null);
  const old=next.recoverTabs({tab:b});assert.deepEqual(old.stale,[a,stale].sort());assert.equal(old.live,0);
  assert.deepEqual(next.touch({tab:a}),{missing:false,phase:"idle"});assert.equal(next.recoverTabs({tab:b}).live,1);
  assert.throws(()=>next.recoverTabs({tab:b,stale:old.stale,confirmed:true}),e=>e.code==="tabs");await assert.rejects(next.prepare(body),e=>e.code==="tabs");assert.equal(calls.length,count);
  next.leave(a);assert.deepEqual(next.touch({tab:a}),{missing:true,phase:"idle"});assert.deepEqual(next.recoverTabs({tab:b}),{stale:[stale],live:0});
  assert.throws(()=>next.recoverTabs({tab:b,stale:[stale],confirmed:false}),e=>e.code==="invalid");
  assert.throws(()=>next.recoverTabs({tab:b,stale:[resumed],confirmed:true}),e=>e.code==="tabs");
  const configBefore=f.store.config("appUpdateCheck");assert.equal(next.recoverTabs({tab:b,stale:[stale],confirmed:true}).staleTabs,false);assert.deepEqual(f.store.config("appUpdateCheck"),configBefore);assert.equal(calls.length,count);
  assert.equal((await next.prepare(body)).phase,"prepared");assert.equal(next.touch({tab:stale}).missing,true);assert.ok(pendingUpdate(f.root));
  assert.deepEqual(next.touch({tab:stale,rejoin:true}),{missing:false,phase:"idle"});assert.equal(pendingUpdate(f.root),null);assert.equal(next.frozen(),false);assert.equal(next.recoverTabs({tab:b}).live,1);owned(f);preserved(f);
  assert.equal((await next.cancel({})).phase,"idle");next.leave(stale);
});
