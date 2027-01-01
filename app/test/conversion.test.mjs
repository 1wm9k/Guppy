import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import {conversionStudio} from "../conversion.mjs";
import {conversionLineage} from "../conversion-lineage.mjs";
import {profileFor} from "../model-profiles.mjs";
import catalog from "../catalog.json" with {type:"json"};
const key="1234567890abcdef1234",A=pcmWave(Buffer.alloc(32000,1),16000),B=pcmWave(Buffer.alloc(64000,2),16000),OUT=pcmWave(Buffer.alloc(32000,3),16000),raw={audio:OUT.toString("base64"),sample_rate:16000,channels:1,timing:{wall_ms:2}};
async function waitFor(fn){for(let i=0;i<200;i++){if(fn())return;await delay(5);}throw Error("Timed out waiting for conversion fixture");}
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-conversion-")),store=database(root),other=database(root),db=new DatabaseSync(path.join(root,"guppy.db")),lock={busy:false,queued:()=>false};let ready=true;const pending=[],models={active:()=>key,canConvertVoice:()=>ready,engineId:()=>"meanvc2"};
  const fetchImpl=(url,options)=>new Promise((resolve,reject)=>pending.push({url,body:JSON.parse(options.body),resolve,reject}));const studio=conversionStudio({root,store,models,base:"http://engine",lock,fetchImpl});
  t.after(()=>{db.close();fs.rmSync(root,{recursive:true,force:true});});
  const action=(name,args)=>studio[name]({...args,draftToken:studio.status().draftToken});
  const uploaded=()=>{action("upload",{slot:"a",name:"Source A.wav",audio:A.toString("base64")});action("upload",{slot:"b",name:"Target B.wav",audio:B.toString("base64")});return studio.status();};
  const start=(seed=42)=>{const s=studio.status();return action("start",{sourceAId:s.draft.sourceAId,sourceBId:s.draft.sourceBId,modelKey:key,seed});};
  const settle=async (response=raw)=>{await waitFor(()=>pending.length===1);const call=pending.shift();call.resolve(Response.json(response));await waitFor(()=>!lock.busy);return studio.status();};
  const overview=()=>store.jobsOverview({speech:[],files:[{task:"vc",...studio.jobSnapshot()}],busy:lock.busy},new URLSearchParams());
  return {root,store,other,db,lock,models,pending,studio,action,uploaded,start,settle,overview,setReady:v=>ready=v,fetchImpl};}

test("MeanVC2 exact catalog and task profile; conversion is not TTS",()=>{const c=catalog.find(c=>c.family==="meanvc2"),p=profileFor(c);assert.equal(c.size,342368032);assert.equal(c.sha,"29e0b2f519c96242a72632a471eb18f3f3a0f82d699274a40a2974fb196538aa");assert.equal(c.ggufName,"pretrained_models");assert.equal(c.nativePackage.id,"meanvc2_120ms_40ms_q4_k");assert.equal(p.task,"vc");assert.equal(p.mode,"offline");assert.equal(p.backend,"cpu");assert.equal(p.streaming,undefined);assert.throws(()=>profileFor({family:"meanvc2",variant:"F32"}));});

test("conversion exact dual source request, preserved originals, one derived owner, backup, Jobs and Library lineage",async t=>{const f=fixture(t),s=f.uploaded(),a=s.sourceA,b=s.sourceB;assert.equal(s.sourceAUnavailable,false);assert.equal(s.sourceBUnavailable,false);
  assert.throws(()=>f.studio.upload({slot:"a",name:"Stale.wav",audio:A.toString("base64"),draftToken:"0".repeat(64)}),/draft changed/);assert.equal(f.store.list("tool-inputs").length,2);
  assert.throws(()=>f.action("start",{sourceAId:a.id,sourceBId:b.id,modelKey:key,seed:null}),/seed/);
  f.setReady(false);assert.throws(()=>f.start(),/load a voice conversion/);f.setReady(true);
  const entered=f.start(0);assert.equal(entered.draft.job.state,"running");assert.equal(entered.draft.job.ownerPid,undefined);assert.equal(entered.draft.job.ownerToken,undefined);assert.notEqual(entered.draftToken,s.draftToken);assert.equal(f.lock.busy,true);await waitFor(()=>f.pending.length===1);const call=f.pending[0],ref=call.body.request.voice_ref;
  assert.equal(call.url,"http://engine/v1/tasks/run");assert.deepEqual(call.body,{model:"meanvc2",request:{audio_base64:A.toString("base64"),voice_ref:ref,options:{seed:0}}});assert.deepEqual(fs.readFileSync(ref),B);assert.notEqual(ref,path.join(f.root,"tool-inputs",b.id+".wav"));assert.equal(f.overview().active.items[0].persistence,"saved");
  const done=await f.settle(),r=done.result;assert.equal(done.draft.job.state,"ready");assert.equal(r.seed,0);assert.equal(r.sourceAId,a.id);assert.equal(r.sourceBId,b.id);assert.ok(conversionLineage(r.output,r,a,b));assert.deepEqual(f.studio.outputBytes(r.id),OUT);assert.deepEqual(f.studio.sourceBytes(a.id),A);assert.deepEqual(f.studio.sourceBytes(b.id),B);assert.equal(fs.existsSync(ref),false);assert.equal(f.store.list("tool-results").length,1);assert.equal(f.store.list("tool-outputs").length,1);
  const view=f.overview();assert.equal(view.fileRecent[0].state,"done");assert.equal(view.fileRecent[0].persistence,"saved");assert.match(view.fileRecent[0].name,/Source A.wav.*Target B.wav/);
  const page=f.store.mediaLibrary(new URLSearchParams("filter=tools"));assert.equal(page.items.length,3);for(const item of page.items)assert.deepEqual(item.linkedResult,{task:"vc",id:r.id});assert.equal(page.items.find(x=>x.kind==="tool-outputs").state,"unchecked");
  const backup=await f.store.fullBackup();assert.deepEqual(fs.readFileSync(path.join(backup,"tool-inputs",a.id+".wav")),A);assert.deepEqual(fs.readFileSync(path.join(backup,"tool-inputs",b.id+".wav")),B);assert.deepEqual(fs.readFileSync(path.join(backup,"tool-outputs",r.id+".wav")),OUT);assert.ok(fs.existsSync(path.join(backup,"complete.txt")));
  const bad={...r,sourceBReceipt:{...r.sourceBReceipt,sha:"0".repeat(64)}};f.store.save("tool-results",bad);assert.throws(()=>f.studio.outputBytes(r.id),/unavailable/);assert.equal(f.overview().fileRecent[0].state,"unknown");assert.equal(f.store.mediaLibrary(new URLSearchParams("filter=tools")).items.find(x=>x.kind==="tool-outputs").state,"unavailable");await delay(5);await assert.rejects(f.store.fullBackup(),/Invalid backup voice conversion result/);f.store.save("tool-results",r);
  f.db.prepare("DELETE FROM media WHERE kind='tool-results' AND id=?").run(r.id);await delay(5);await assert.rejects(f.store.fullBackup(),/Invalid backup voice conversion output/);f.store.save("tool-results",r);
  const invalidId="not-a-uuid' onclick='invalid";f.store.save("tool-results",{...r,id:invalidId});assert.ok(f.studio.status().recent.every(x=>x.id!==invalidId));f.db.prepare("DELETE FROM media WHERE kind='tool-results' AND id=?").run(invalidId);
  const selected=f.action("select",{id:r.id});assert.equal(selected.draft.seed,0);assert.equal(selected.result.id,r.id);
  const file=path.join(f.root,"tool-inputs",a.id+".wav");fs.renameSync(file,file+".keep");assert.equal(f.studio.status().sourceAUnavailable,true);assert.throws(()=>f.start(),/Recording A changed/);assert.deepEqual(f.studio.outputBytes(r.id),OUT);fs.renameSync(file+".keep",file);
});

test("conversion CAS blocks stale selection and second live instance, cancellation, changed input/model, and foreign writer",async t=>{const f=fixture(t),s=f.uploaded();f.start();await waitFor(()=>f.pending.length===1);const second=conversionStudio({root:f.root,store:f.other,models:f.models,base:"http://engine",lock:{busy:false,queued:()=>false},fetchImpl:f.fetchImpl});assert.equal(second.status().draft.job.state,"running");assert.throws(()=>second.upload({slot:"a",name:"Other.wav",audio:A.toString("base64"),draftToken:second.status().draftToken}),/in progress/);
  const oldToken=s.draftToken;assert.throws(()=>f.studio.cancel({id:f.studio.status().draft.job.id,draftToken:oldToken}),/draft changed/);const cancelling=f.action("cancel",{id:f.studio.status().draft.job.id});assert.equal(cancelling.draft.job.state,"cancelling");assert.equal(f.lock.busy,true);const cancelled=await f.settle();assert.equal(cancelled.draft.job.state,"cancelled");assert.equal(f.store.list("tool-outputs").length,0);
  f.start(123);await waitFor(()=>f.pending.length===1);const exact=f.other.config("toolDraft:conversion"),foreign={...exact,revision:randomUUID(),seed:84,job:null};f.other.config("toolDraft:conversion",foreign);const detached=await f.settle();assert.equal(detached.draft.seed,84);assert.equal(detached.draft.job,null);assert.deepEqual(f.store.config("toolDraft:conversion"),foreign);assert.equal(f.store.list("tool-results").length,0);assert.equal(f.store.list("tool-outputs").length,0);
  // If a writer changes the full draft but copies the old active job ID
  // and PID verbatim, a detached attempt cannot claim the new row. Once
  // the actual run settles, status can conservatively recover its stale
  // nonce without overwriting the new writer's selection or seed.
  f.start(7);await waitFor(()=>f.pending.length===1);const copied=f.other.config("toolDraft:conversion"),foreignRunning={...copied,revision:randomUUID(),seed:85};f.other.config("toolDraft:conversion",foreignRunning);const recovered=await f.settle();assert.equal(recovered.draft.seed,85);assert.equal(recovered.draft.job.id,copied.job.id);assert.equal(recovered.draft.job.state,"error");assert.match(recovered.draft.job.error,/interrupted/);assert.equal(f.store.list("tool-results").length,0);
  // The competing SQLite writer may win after output bytes were created,
  // not just while native inference is pending. The final CAS must still
  // fail and clean its exact unpublished output, never the foreign draft.
  f.start(8);await waitFor(()=>f.pending.length===1);const originalWrite=fs.writeFileSync;let latest;fs.writeFileSync=(fd,bytes,...rest)=>{const written=originalWrite(fd,bytes,...rest);if(typeof fd==="number"&&Buffer.isBuffer(bytes)&&bytes.equals(OUT)&&!latest){latest={...f.other.config("toolDraft:conversion"),revision:randomUUID(),seed:86,job:null};f.other.config("toolDraft:conversion",latest);}return written;};
  try{const stale=await f.settle();assert.equal(stale.draft.seed,86);assert.equal(stale.draft.job,null);assert.deepEqual(f.store.config("toolDraft:conversion"),latest);assert.equal(f.store.list("tool-outputs").length,0);assert.equal(fs.readdirSync(path.join(f.root,"tool-outputs")).length,0);}finally{fs.writeFileSync=originalWrite;}
  f.start();await waitFor(()=>f.pending.length===1);f.setReady(false);const changed=await f.settle();assert.equal(changed.draft.job.state,"error");assert.match(changed.draft.job.error,/model changed/);f.setReady(true);
  f.start();await waitFor(()=>f.pending.length===1);const source=path.join(f.root,"tool-inputs",s.sourceB.id+".wav");fs.writeFileSync(source,Buffer.concat([B.subarray(0,-1),Buffer.from([9])]));const failure=await f.settle();assert.equal(failure.draft.job.state,"error");assert.match(failure.draft.job.error,/Recording B changed/);assert.equal(f.store.list("tool-outputs").length,0);fs.writeFileSync(source,B);
  // Only an absent owner can be recovered by a second app; no inference retry.
  const persisted=f.store.config("toolDraft:conversion");f.other.config("toolDraft:conversion",{...persisted,revision:randomUUID(),job:{...persisted.job,state:"running",ownerPid:2147483647}});const restarted=conversionStudio({root:f.root,store:f.other,models:f.models,base:"http://engine",lock:{busy:false,queued:()=>false},fetchImpl:f.fetchImpl});assert.equal(restarted.status().draft.job.state,"error");assert.match(restarted.status().draft.job.error,/interrupted/);assert.equal(f.pending.length,0);
});

test("conversion refuses malformed native output and DB publication failure; exact owned temporary paths only",async t=>{const f=fixture(t);f.uploaded();f.start();await waitFor(()=>f.pending.length===1);const target=f.pending[0].body.request.voice_ref,kept=target+".original",sentinel=Buffer.from("unrelated replacement");fs.renameSync(target,kept);fs.writeFileSync(target,sentinel);const invalid=await f.settle();assert.equal(invalid.draft.job.state,"error");assert.deepEqual(fs.readFileSync(target),sentinel);assert.deepEqual(fs.readFileSync(kept),B);assert.equal(f.store.list("tool-outputs").length,0);
  f.start();const malformed=await f.settle({...raw,channels:2});assert.equal(malformed.draft.job.state,"error");assert.equal(f.store.list("tool-results").length,0);
  f.db.exec("CREATE TRIGGER ignore_vc BEFORE INSERT ON media WHEN NEW.kind='tool-results' AND json_extract(NEW.value,'$.operation')='voice-conversion' BEGIN SELECT RAISE(IGNORE); END");f.start();const refused=await f.settle();assert.equal(refused.draft.job.state,"error");assert.equal(f.store.list("tool-outputs").length,0);assert.equal(fs.readdirSync(path.join(f.root,"tool-outputs")).length,0);f.db.exec("DROP TRIGGER ignore_vc");
  f.start();await waitFor(()=>f.pending.length===1);const write=fs.writeFileSync;fs.writeFileSync=(fd,bytes,...rest)=>{if(typeof fd==="number"&&Buffer.isBuffer(bytes)&&bytes.equals(OUT)){write(fd,bytes.subarray(0,100),...rest);throw Error("Controlled short disk write");}return write(fd,bytes,...rest);};
  try{const failure=await f.settle();assert.equal(failure.draft.job.state,"error");assert.equal(f.store.list("tool-outputs").length,0);assert.equal(fs.readdirSync(path.join(f.root,"tool-outputs")).length,0);}finally{fs.writeFileSync=write;}
  f.start();await waitFor(()=>f.pending.length===1);const original=fs.writeFileSync;let moved,destination;fs.writeFileSync=(fd,bytes,...rest)=>{const r=original(fd,bytes,...rest);if(process.platform==="linux"&&typeof fd==="number"&&Buffer.isBuffer(bytes)&&bytes.equals(OUT)&&!moved){destination=fs.realpathSync(`/proc/self/fd/${fd}`);if(destination.includes("tool-outputs")){moved=destination+".moved";fs.renameSync(destination,moved);original(destination,sentinel);}}return r;};
  try{const failure=await f.settle();assert.equal(failure.draft.job.state,"error");assert.equal(f.store.list("tool-results").length,0);if(process.platform==="linux"){assert.deepEqual(fs.readFileSync(destination),sentinel);assert.deepEqual(fs.readFileSync(moved),OUT);}}finally{fs.writeFileSync=original;}
});


test("detached ABA is never saved and native or unexpected errors cannot leak private staging path/token",async t=>{const f=fixture(t);f.uploaded();f.start();const prior=(await f.settle()).result;
  f.start();await waitFor(()=>f.pending.length===1);const call=f.pending.shift(),secret="PRIVATE_PATH_TOKEN_SENTINEL "+call.body.request.voice_ref;call.resolve(Response.json({error:{message:secret}},{status:500}));await waitFor(()=>!f.lock.busy);const failed=f.studio.status();assert.equal(failed.draft.job.error,"Voice conversion failed");assert.equal(failed.result.id,prior.id);assert.equal(f.store.config("toolDraft:conversion").job.error,"Voice conversion failed");assert.ok(!JSON.stringify(failed).includes("PRIVATE_PATH_TOKEN_SENTINEL"));assert.ok(!JSON.stringify(failed).includes(call.body.request.voice_ref));
  f.start();await waitFor(()=>f.pending.length===1);f.pending.shift().reject(Error("SECRET_FROM_UNEXPECTED_TRANSPORT"));await waitFor(()=>!f.lock.busy);assert.equal(f.studio.status().draft.job.error,"Voice conversion failed");
  const stale=f.store.config("toolDraft:conversion");f.other.config("toolDraft:conversion",{...stale,job:{...stale.job,error:"IMPORTED_OLD_PRIVATE_PATH_TOKEN"}});assert.equal(f.studio.status().draft.job.error,"Voice conversion failed");assert.ok(!JSON.stringify(f.studio.status()).includes("IMPORTED_OLD_PRIVATE_PATH_TOKEN"));
  const started=f.start();await waitFor(()=>f.pending.length===1);const old=f.other.config("toolDraft:conversion"),foreign={...old,revision:randomUUID(),seed:83,job:null};f.other.config("toolDraft:conversion",foreign);
  assert.throws(()=>f.studio.cancel({id:started.draft.job.id,draftToken:f.studio.status().draftToken}),/draft changed/);assert.equal(f.overview().active.items.find(x=>x.task==="vc").persistence,"unsaved");f.other.config("toolDraft:conversion",old);
  assert.equal(f.studio.jobSnapshot().activeDraftToken,null);assert.equal(f.overview().active.items.find(x=>x.task==="vc").persistence,"unsaved");const stopped=await f.settle();assert.equal(stopped.draft.job.state,"error");assert.equal(stopped.result.id,prior.id);assert.equal(f.store.list("tool-outputs").length,1);
});
