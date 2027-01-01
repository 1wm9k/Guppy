import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {fileURLToPath} from "node:url";
import {fork,spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:net";
import {createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";
import {pcmWave} from "../performance.mjs";

const server=fileURLToPath(new URL("../server.mjs",import.meta.url)),fixture=fileURLToPath(new URL("./fixtures/portable-backup-owner.mjs",import.meta.url));
const sha=file=>createHash("sha256").update(fs.readFileSync(file)).digest("hex");
function archiveFiles(dir){const out={};function walk(rel){for(const entry of fs.readdirSync(path.join(dir,rel),{withFileTypes:true})){
  const name=path.join(rel,entry.name),p=path.join(dir,name);if(entry.isDirectory())walk(name);else{const st=fs.lstatSync(p,{bigint:true});out[name]={hash:sha(p),mtime:st.mtimeNs,ctime:st.ctimeNs,size:st.size};}
}}walk("");return out;}
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function stop(app){if(app&&app.exitCode===null&&app.signalCode===null){const exited=once(app,"exit");app.kill();await exited;}}
async function read(r){const body=await r.json();return {code:r.status,body};}

for(const task of ["alignment","tts"])test("HTTP: another process owns "+task+"; refuse portable backup, then restore clean retry while original owner remains alive",{timeout:45000},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),"guppy-portable-http-")),root=path.join(temp,"original"),restored=path.join(temp,"restored"),children=[];
  t.after(async()=>{for(const proc of children.reverse())await stop(proc);fs.rmSync(temp,{recursive:true,force:true});});
  async function app(data){
    const p=await port(),backend=await port(),url="http://127.0.0.1:"+p;
    const proc=spawn(process.execPath,[server],{env:{...process.env,PORT:String(p),STUDIO_DATA:data,GUPPY_ENGINE_PORT:String(backend),DRAMA_URL:"",DRAMA_BIN:path.join(temp,"no-engine")},stdio:["ignore","ignore","pipe"]});children.push(proc);
    let diagnostics="";proc.stderr.on("data",s=>diagnostics=(diagnostics+s).slice(-2000));
    const get=async endpoint=>read(await fetch(url+endpoint)),post=async(endpoint,b={})=>read(await fetch(url+endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)}));
    for(let i=0;i<200;i++){if((await get("/api/install").catch(()=>null))?.body.ready)return {get,post,proc};if(proc.exitCode!==null)break;await delay(30);}
    throw Error("Local studio did not start: "+diagnostics);
  }
  const initial=await app(root),previous=await initial.post("/api/backup");assert.equal(previous.code,200,JSON.stringify(previous.body));
  const saved=previous.body.path,backups=path.join(root,"backups"),before=fs.readdirSync(backups).sort(),previousFiles=archiveFiles(saved);
  await stop(initial.proc);
  const owner=fork(fixture,[task,root],{stdio:["ignore","ignore","inherit","ipc"]});children.push(owner);
  const [active]=await once(owner,"message");assert.equal(active.stage,"running");assert.equal(active.job.state,"running");
  // Reopen the same real database in a new server while the first owner is live.
  const original=await app(root);
  if(task==="alignment"){assert.equal(active.job.ownerPid,owner.pid);const status=await original.get("/api/tools/alignment");assert.equal(status.body.draft.job.id,active.job.id);assert.equal(status.body.canCancel,false);}
  else{assert.equal(active.lease.ownerPid,owner.pid);const status=await original.get("/api/status");assert.equal(status.body.generationRecovery?.id,active.lease.id);}
  const blocked=await original.post("/api/backup");assert.equal(blocked.code,409,JSON.stringify(blocked.body));assert.match(blocked.body.error,/Busy|recovery/i);assert.equal(blocked.body.path,undefined);
  assert.deepEqual(fs.readdirSync(backups).sort(),before);assert.deepEqual(archiveFiles(saved),previousFiles);
  assert.equal((await original.post("/api/backup-info")).body.location,saved);assert.deepEqual(archiveFiles(saved),previousFiles);
  const completion=once(owner,"message");owner.send("settle");const [settled]=await completion;assert.equal(settled.stage,"settled");assert.equal(settled.state,task==="tts"?"done":"ready");assert.ok(settled.result);
  const retry=await original.post("/api/backup");assert.equal(retry.code,200,JSON.stringify(retry.body));assert.ok(fs.existsSync(path.join(retry.body.path,"complete.txt")));assert.notEqual(retry.body.path,saved);
  const retryFiles=archiveFiles(retry.body.path);assert.equal((await original.post("/api/backup-info")).body.location,retry.body.path);assert.deepEqual(archiveFiles(retry.body.path),retryFiles);assert.deepEqual(archiveFiles(saved),previousFiles);
  fs.cpSync(retry.body.path,restored,{recursive:true});const copy=await app(restored);
  if(task==="tts"){
    assert.equal((await copy.get("/api/status")).body.generationRecovery,null);
    const db=new DatabaseSync(path.join(restored,"guppy.db"),{readOnly:true});try{const job=JSON.parse(db.prepare("SELECT value FROM jobs WHERE id=?").get(active.job.id).value);assert.equal(job.state,"done");assert.equal(job.results[0].id,settled.result);}finally{db.close();}
    assert.equal(sha(path.join(restored,"takes",settled.result+".wav")),sha(path.join(root,"takes",settled.result+".wav")));
  }else{
    const status=(await copy.get("/api/tools/alignment")).body;assert.equal(status.draft.job.state,"ready");assert.equal(status.result?.id,settled.result);assert.equal(status.activeJob,null);
    assert.equal(sha(path.join(restored,"tool-inputs",active.source+".wav")),sha(path.join(root,"tool-inputs",active.source+".wav")));
    assert.equal((await copy.post("/api/tools/alignment/upload",{name:"Next.wav",audio:pcmWave(Buffer.alloc(32000),16000).toString("base64"),draftToken:status.draftToken})).code,200);
  }
  assert.equal(owner.exitCode,null);assert.equal(owner.signalCode,null);assert.equal((await copy.post("/api/backup")).code,200);
});
