import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import {createServer} from "node:net";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import {pcmWave} from "../performance.mjs";
import {database} from "../database.mjs";
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
const wav=pcmWave(Buffer.alloc(48000,1),24000);
test("actual Guppy HTTP: external stop-now drains, preserves completed receipts, immediate waiting stop, and blocks uncertain new requests",{timeout:30000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-stop-http-")),store=database(root),workspace=store.bootstrap({ru:false}).items[0].id,requests=[];
  const native=http.createServer(async(req,res)=>{if(req.url.startsWith("/v1/models")){res.setHeader("Content-Type","application/json");return res.end(JSON.stringify({data:[{id:"drama3",loaded:true}]}));}if(req.url!=="/v1/audio/speech"){res.writeHead(404);return res.end("{}");}
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());let release;const done=new Promise(r=>release=r),call={body,release,peerClosed:false};requests.push(call);res.on("close",()=>{if(!res.writableFinished)call.peerClosed=true;});const result=await done;if(result==="disconnect"){res.destroy();return;}if(!res.destroyed){res.writeHead(200,{"Content-Type":"audio/wav"});res.end(wav);}}).listen(0,"127.0.0.1");await once(native,"listening");
  const p=await port(),base="http://127.0.0.1:"+p,env={...process.env,PORT:String(p),STUDIO_DATA:root,DRAMA_URL:"http://127.0.0.1:"+native.address().port,DRAMA_BIN:""};let app,logs="";function launch(){app=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env,stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);}launch();
  t.after(async()=>{for(const r of requests)r.release();if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}native.closeAllConnections();await new Promise(r=>native.close(r));await fs.rm(root,{recursive:true,force:true});});
  async function req(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});return {status:r.status,data:r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):await r.json()};}
  async function ok(route,body){const r=await req(route,body);if(r.status!==200)throw Error(JSON.stringify(r));return r.data;}
  const status=()=>ok("/api/status"),jobs=()=>ok("/api/jobs-overview"),enqueue=async(copies=1)=>{const id=randomUUID();await ok("/api/enqueue",{id,workspace,body:{lines:[{text:"Original controlled speech fixture",voice:""}]},copies,first:null,dest:"result",interruptible:true});return id;};
  const stop=id=>ok("/api/stop",{id,mode:"now"});async function waitFor(fn){for(let i=0;i<400;i++){const value=await fn();if(value)return value;await delay(15);}throw Error("Stop fixture timed out\n"+logs);}
  const row=async id=>{const page=await jobs();return [...page.active.items,...page.recent.items].find(x=>x.id===id);};
  try{await waitFor(async()=>{try{return (await ok("/api/install")).ready;}catch{return false;}});await waitFor(async()=>{try{return (await status()).ready;}catch{return false;}});
    const j=await enqueue(3);await waitFor(()=>requests.length===1);const firstPending=ok("/api/job-take",{id:j,index:0});requests[0].release();const first=await firstPending;await waitFor(()=>requests.length===2);const q=await enqueue(),discard=await enqueue();assert.equal((await stop(discard)).state,"stopped");assert.equal(requests.length,2);
    const late=req("/api/job-take",{id:j,index:1});const ack=await stop(j);assert.deepEqual(ack,{id:j,state:"stopping",mode:"now",completed:1,total:3});assert.equal((await status()).busy,true);assert.equal((await row(j)).state,"stopping");await delay(100);assert.equal(requests[1].peerClosed,false,"external current native connection must remain open until response");assert.equal(requests.length,2);assert.equal((await row(q)).state,"waiting");assert.equal((await req("/api/render",{lines:[{text:"Cannot run concurrently"}]})).status,409);
    requests[1].release();const terminal=await late;assert.ok([400,409].includes(terminal.status));assert.deepEqual(terminal.data,{error:"Stopped",code:"JOB_STOPPED",jobId:j});await waitFor(()=>requests.length===3);assert.equal((await row(j)).state,"stopped");assert.equal((await row(j)).completed,1);assert.equal((await ok("/api/job-take",{id:j,index:0})).id,first.id);assert.deepEqual((await req("/takes/"+first.id+".wav")).data,wav);assert.equal((await ok("/api/data")).takes.length,1);assert.deepEqual(await fs.readdir(path.join(root,"takes")),[first.id+".wav"]);assert.equal((await stop(j)).completed,1);
    requests[2].release();await waitFor(async()=>!((await status()).busy));assert.equal((await row(q)).state,"done");assert.equal((await row(discard)).state,"stopped");assert.equal((await ok("/api/data")).takes.length,2);assert.equal(requests.length,3);
    // Missing terminal transport acknowledgement is an error, NOT a saved
    // stopped state. Gate all later inference without touching the external
    // server. It still reports loaded, but that is not proof of run settlement.
    const unknown=await enqueue(2);await waitFor(()=>requests.length===4);const follow=await enqueue();const pending=req("/api/job-take",{id:unknown,index:0});assert.equal((await stop(unknown)).state,"stopping");requests[3].release("disconnect");const failed=await pending;assert.equal(failed.data.error,"Generation stop could not be confirmed; check server");assert.equal(failed.data.code,undefined);await waitFor(async()=>!((await status()).busy));assert.equal((await status()).ready,false);assert.equal((await row(unknown)).state,"error");assert.equal((await row(follow)).state,"waiting");assert.equal(requests.length,4);assert.equal((await req("/api/render",{lines:[{text:"No new inference after unconfirmed stop"}]})).status,409);assert.equal((await ok("/api/data")).takes.length,2);
    const gate=(await status()).generationRecovery;assert.equal(gate.jobId,unknown);assert.equal(gate.kind,"external");app.kill("SIGKILL");await once(app,"exit");launch();await waitFor(async()=>{try{return (await ok("/api/install")).ready;}catch{return false;}});await delay(250);assert.deepEqual((await status()).generationRecovery,gate);assert.equal((await status()).ready,false);assert.equal((await row(follow)).state,"waiting");assert.equal(requests.length,4);
    // Same-tab reconnect can read exact completed/stopped/error receipts
    // already absent from the in-memory restart queue. No new native call.
    assert.equal((await ok("/api/job-take",{id:j,index:0,live:false})).id,first.id);assert.deepEqual((await req("/api/job-take",{id:j,index:1,live:false})).data,{error:"Stopped",code:"JOB_STOPPED",jobId:j});assert.equal((await ok("/api/job-take",{id:q,index:0,live:false})).lines[0].text,"Original controlled speech fixture");assert.equal((await req("/api/job-take",{id:unknown,index:0,live:false})).data.error,"Generation stop could not be confirmed; check server");assert.equal(requests.length,4);assert.deepEqual(await ok("/api/stop-recovery",{id:gate.id,confirm:true}),{recovered:true});await waitFor(()=>requests.length===5);requests[4].release();await waitFor(async()=> (await row(follow))?.state==="done");assert.equal((await status()).generationRecovery,null);assert.equal((await ok("/api/data")).takes.length,3);
    const db=new DatabaseSync(path.join(root,"guppy.db"),{readOnly:true});try{const read=id=>JSON.parse(db.prepare("SELECT value FROM jobs WHERE id=?").get(id).value);assert.equal(read(j).state,"stopped");assert.equal(read(j).results.length,1);assert.equal(read(unknown).state,"error");assert.equal(read(unknown).results.length,0);}finally{db.close();}
  }catch(e){throw Error(e.message+"\nApp diagnostics:\n"+logs,{cause:e});}
});
