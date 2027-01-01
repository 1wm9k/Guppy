import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {pcmWave} from "../performance.mjs";
import {quickTranscriptService,runQuickTranscriptWorker} from "../quick-transcript.mjs";
import {installer} from "../install.mjs";
import {markInstalled} from "../runtime-integrity.mjs";
const hash=b=>createHash("sha256").update(b).digest("hex"),audio=pcmWave(Buffer.alloc(32000),16000),valid={audio:audio.toString("base64"),language:"en"};
const temp=async t=>{const dir=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-quick-unit-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;};
async function waitFor(fn){for(let i=0;i<200;i++){const value=await fn();if(value)return value;await delay(20);}assert.fail("Timed out waiting for fixture");}
function serviceFixture({runWorker=async()=>"Fixture text",runtimeStatus={available:true},modelStatus={available:true},memory=1024**3}={}){
  const calls=[],lock={busy:false,queued:()=>false};let changed=false;
  const service=quickTranscriptService({lock,recovery:()=>false,freeMemory:()=>memory,setup:{quickCliStatus:()=>runtimeStatus,verifyQuickCli:async()=>{calls.push("runtime");return {cli:"/fixture-cli",sha:"a".repeat(64),ensure:async()=>{calls.push("runtime check");if(changed)throw Error("/PRIVATE_PATH");}};}},models:{quickAsrStatus:()=>modelStatus,verifyQuickAsr:async()=>{calls.push("model");return {file:"/fixture-model",sha:"b".repeat(64),size:42735040,ensure:()=>{calls.push("model check");if(changed)throw Error("/PRIVATE_PATH");}};}},runWorker:async(job,signal)=>{calls.push("worker");return runWorker(job,signal);}});
  return {service,calls,lock,change:()=>changed=true};
}
test("quick transcript validates explicit pack language, exact base64 PCM16 and 30s/25MB; unavailable never invokes runtime",async()=>{
  for(const body of [{...valid,language:"auto"},{...valid,audio:"abcd"},{...valid,name:"private.wav"},{...valid,audio:pcmWave(Buffer.alloc(31*32000),16000).toString("base64")}]){const f=serviceFixture();await assert.rejects(f.service.transcribe(body));assert.deepEqual(f.calls,[]);assert.equal(f.lock.busy,false);}
  for(const options of [{runtimeStatus:{available:false,reason:"external-runtime"}},{modelStatus:{available:false,reason:"tinyasr-missing"}},{memory:1}]){const f=serviceFixture(options);assert.equal(f.service.status().available,false);await assert.rejects(f.service.transcribe(valid),/Quick transcript unavailable/);assert.deepEqual(f.calls,[]);}
});
test("exact same upload, job lock across child lifetime and no auto model action; cancellation/changed receipt fail closed",async()=>{
  let release,observed;const f=serviceFixture({runWorker:(job,signal)=>{observed=job;return new Promise((ok,no)=>{release=ok;signal.addEventListener("abort",()=>no(Error("cancelled")),{once:true});});}});
  const ctl=new AbortController(),pending=f.service.transcribe(valid,ctl.signal);await waitFor(()=>release);assert.equal(f.lock.busy,true);assert.equal(f.service.status().reason,"busy");await assert.rejects(f.service.transcribe(valid),/busy/);assert.deepEqual(observed.audio,audio);assert.equal(observed.language,"en");assert.ok(observed.threads<=4);release("Fixture words");assert.deepEqual(await pending,{text:"Fixture words",language:"en",sourceSha:hash(audio)});assert.equal(f.lock.busy,false);assert.deepEqual(f.calls,["runtime","model","runtime check","model check","worker","runtime check","model check"]);
  const g=serviceFixture({runWorker:async()=>{g.change();return "Never publish";}});await assert.rejects(g.service.transcribe(valid),e=>!e.message.includes("PRIVATE")&&/Quick transcript/.test(e.message));assert.equal(g.lock.busy,false);
  let cancelled;const h=serviceFixture({runWorker:(_job,signal)=>new Promise((_,no)=>{cancelled=true;signal.addEventListener("abort",()=>no(Error("private error")),{once:true});})});const ac=new AbortController(),run=h.service.transcribe(valid,ac.signal);await waitFor(()=>cancelled);ac.abort();await assert.rejects(run,/Quick transcript cancelled/);assert.equal(h.lock.busy,false);
});
async function cliFixture(t,mode="success"){
  const root=await temp(t),cli=path.join(root,"audiocpp_cli"),model=path.join(root,"model.gguf"),log=path.join(root,"cli-log.json");
  const source=`#!${process.execPath}\nconst fs=require('fs'),path=require('path');const args=process.argv.slice(2);if(args[0]==='--version'){console.log('audio.cpp 0.9.10-preview\\ngit: 0e4a6bba 2026-12-28\\nbackends: cpu,vulkan');process.exit(0)}const at=k=>args[args.indexOf(k)+1];if(at('--task')!=='asr'||at('--family')!=='tinyasr'||at('--backend')!=='cpu'||at('--mode')!=='offline'||!fs.existsSync(at('--audio')))process.exit(3);fs.writeFileSync(${JSON.stringify(log)},JSON.stringify({pid:process.pid,worker:process.ppid,dir:path.dirname(at('--audio')),lang:at('--language')}));const mode=${JSON.stringify(mode)};if(mode==='hold')setInterval(()=>{},1000);else fs.writeFileSync(at('--text-out'),mode==='oversize'?'x'.repeat(4001):mode==='silent'?'':'Fixture words');\n`;
  await fs.writeFile(cli,source,{mode:0o755});await fs.writeFile(model,"synthetic weight fixture");return {root,log,job:{cli,cliSha:hash(await fs.readFile(cli)),model,modelSha:hash(await fs.readFile(model)),modelSize:(await fs.stat(model)).size,audio,language:"uk",threads:2}};
}
const linux=process.platform!=="win32";
test("owned one-shot worker verifies executable/model, exact argv, bounded result and removes only private scratch",{skip:!linux},async t=>{
  for(const mode of ["success","silent","oversize"]){const {job,log}=await cliFixture(t,mode);if(mode==="oversize")await assert.rejects(runQuickTranscriptWorker(job,new AbortController().signal),/invalid result/);else assert.equal(await runQuickTranscriptWorker(job,new AbortController().signal),mode==="silent"?"":"Fixture words");const observed=JSON.parse(await fs.readFile(log));assert.equal(observed.lang,"uk");await assert.rejects(fs.stat(observed.dir),{code:"ENOENT"});}
  const f=await cliFixture(t);await fs.appendFile(f.job.model,"tamper");await assert.rejects(runQuickTranscriptWorker(f.job,new AbortController().signal),/files changed/);await assert.rejects(fs.stat(f.log),{code:"ENOENT"});
});
test("cancel and actual parent SIGKILL disconnect stop owned CLI and reap exact private input",{skip:!linux,timeout:30000},async t=>{
  const f=await cliFixture(t,"hold"),ctl=new AbortController(),run=runQuickTranscriptWorker(f.job,ctl.signal);const observed=await waitFor(async()=>{try{return JSON.parse(await fs.readFile(f.log));}catch{}});ctl.abort();await assert.rejects(run,/cancelled/);await assert.rejects(fs.stat(observed.dir),{code:"ENOENT"});assert.throws(()=>process.kill(observed.pid,0),e=>e.code==="ESRCH");
  const g=await cliFixture(t,"hold"),launcher=path.join(g.root,"launcher.mjs"),jobFile=path.join(g.root,"job.json");await fs.writeFile(jobFile,JSON.stringify({...g.job,audio:g.job.audio.toString("base64")}));
  const service=fileURLToPath(new URL("../quick-transcript.mjs",import.meta.url));await fs.writeFile(launcher,`import fs from 'node:fs';import {runQuickTranscriptWorker} from ${JSON.stringify(service)};const job=JSON.parse(fs.readFileSync(${JSON.stringify(jobFile)}));job.audio=Buffer.from(job.audio,'base64');runQuickTranscriptWorker(job,new AbortController().signal).catch(()=>{});setInterval(()=>{},1000);`);
  const parent=spawn(process.execPath,[launcher],{stdio:"ignore"});t.after(()=>{if(parent.exitCode===null&&parent.signalCode===null)parent.kill("SIGKILL");});
  const started=await waitFor(async()=>{try{return JSON.parse(await fs.readFile(g.log));}catch{}});parent.kill("SIGKILL");await once(parent,"exit");await waitFor(async()=>{try{await fs.stat(started.dir);return false;}catch(e){return e.code==="ENOENT";}});await waitFor(()=>{try{process.kill(started.pid,0);return false;}catch(e){return e.code==="ESRCH";}});
});
test("normal installer-owned runtime receipt includes CLI digest, rejects tamper and caller override even if same executable",{skip:!linux},async t=>{
  const root=await temp(t),runtime=path.join(root,"runtime"),audioSha="a".repeat(64),ffSha="b".repeat(64),audioDir=path.join(runtime,"audio-"+audioSha.slice(0,12)),ffDir=path.join(runtime,"ffmpeg-"+ffSha.slice(0,12));
  await fs.mkdir(path.join(audioDir,"model_specs"),{recursive:true});await fs.mkdir(path.join(ffDir,"package"),{recursive:true});
  const server=path.join(audioDir,"audiocpp_server"),cli=path.join(audioDir,"audiocpp_cli");await fs.writeFile(server,"#!/bin/sh\necho 'audio.cpp --model --backend'\n",{mode:0o755});await fs.writeFile(cli,"#!/bin/sh\nexit 9\n",{mode:0o755});await fs.writeFile(path.join(audioDir,"model_specs","tinyasr.json"),'{"family":"tinyasr"}');await fs.writeFile(path.join(ffDir,"package","ffmpeg"),"#!/bin/sh\necho 'ffmpeg version fixture'\n",{mode:0o755});
  const components={audio:{sha256:audioSha,files:["audiocpp_server","model_specs"]},ffmpeg:{sha256:ffSha,files:["package/ffmpeg"]}},receipts=[];
  for(const [key,dir,exe] of [["audio",audioDir,"audiocpp_server"],["ffmpeg",ffDir,"package/ffmpeg"]]){const opts={required:components[key].files,archives:[[key,components[key].sha256]],executable:exe,kind:key,marker:".guppy-runtime-v2.json",legacy:false};receipts.push({root:await fs.realpath(dir),archives:opts.archives,markerSha256:await markInstalled(dir,opts)});}
  const values=new Map([["runtime",{dir:runtime}],["runtime-receipts-v2",receipts]]),store={config(k,v){if(v!==undefined)values.set(k,v);else return values.get(k);}},oldBin=process.env.DRAMA_BIN,oldUrl=process.env.DRAMA_URL;
  delete process.env.DRAMA_BIN;delete process.env.DRAMA_URL;t.after(()=>{if(oldBin===undefined)delete process.env.DRAMA_BIN;else process.env.DRAMA_BIN=oldBin;if(oldUrl===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=oldUrl;});
  const config={backend:"cpu",components},setup=await installer(root,{init:()=>{}},store,()=>{},{config,legacyRoot:path.join(root,"legacy")});assert.equal(setup.state.ready,true);assert.equal(process.env.DRAMA_BIN,server);assert.equal(setup.quickCliStatus().available,true);
  const verified=await setup.verifyQuickCli(new AbortController().signal);assert.equal(verified.cli,cli);assert.equal(verified.sha,hash(await fs.readFile(cli)));await verified.ensure();
  await fs.writeFile(cli,"#!/bin/sh\nexit 8\n",{mode:0o755});await assert.rejects(verified.ensure());await assert.rejects(setup.verifyQuickCli());
  const overridden=await installer(root,{init:()=>{}},store,()=>{},{config,legacyRoot:path.join(root,"legacy")});assert.equal(overridden.quickCliStatus().reason,"external-runtime");await assert.rejects(overridden.verifyQuickCli());
});
