import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';import http from 'node:http';import {createServer} from 'node:net';
import {spawn} from 'node:child_process';import {once} from 'node:events';import {fileURLToPath} from 'node:url';import {setTimeout as delay} from 'node:timers/promises';
import {database} from '../database.mjs';import {pcmWave} from '../performance.mjs';import {generationRecovery} from '../tts/generation-recovery.mjs';import {quickTranscriptService} from '../quick-transcript.mjs';
const wav=pcmWave(Buffer.alloc(32000),16000),body={audio:wav.toString('base64'),language:'en'},blocked={available:false,reason:'generation-recovery'};
const wait=async fn=>{for(let i=0;i<400;i++){const value=await fn();if(value)return value;await delay(15);}throw Error('fixture timeout');};
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'guppy-quick-stop-')),store=database(root);t.after(()=>fs.rm(root,{recursive:true,force:true}));return {root,store};}
// Match the real terminal-unknown transaction rather than fabricate an
// unfinished job. This retained barrier has no active/waiting queue row.
function retained(store,recovery){const id=randomUUID(),workspace=store.bootstrap({ru:false}).items[0].id;store.transaction(()=>{const lease=recovery.acquire(id);recovery.unconfirmed(lease);store.saveJob({id,workspace,state:'error',generationProtocol:1,nativeInFlight:null,stop:true,stopMode:'now',total:1,results:[],copies:1,body:{lines:[{text:'Original controlled fixture'}]},dest:'result',error:'Generation stop could not be confirmed; check server'},true);});}

test('retained SQLite generation barrier refuses idle Quick before verification/worker; explicit exact acknowledgement changes only availability',async t=>{
 const {root,store}=await fixture(t),owner=generationRecovery(store);retained(store,owner);const gate=owner.status();assert.ok(gate);
 // New database/service instance, no running queue or in-memory busy flag.
 const recoveryStore=database(root),recovery=generationRecovery(recoveryStore),calls=[],lock={busy:false,queued:()=>false};let lateGate=false;
 const service=quickTranscriptService({lock,generationBlocked:()=>recovery.blocked(),freeMemory:()=>1024**3,setup:{quickCliStatus:()=>{calls.push('runtime status');return {available:true};},verifyQuickCli:async()=>({cli:'/fixture-cli',sha:'a'.repeat(64),ensure:async()=>{if(lateGate){retained(recoveryStore,recovery);lateGate=false;}}})},models:{quickAsrStatus:()=>{calls.push('model status');return {available:true};},verifyQuickAsr:async()=>({file:'/fixture-model',sha:'b'.repeat(64),size:42735040,ensure:()=>{}})},runWorker:async job=>{calls.push('worker');assert.deepEqual(job.audio,wav);return 'Original controlled words';}});
 assert.deepEqual(recovery.status(),gate);assert.deepEqual(service.status(),blocked);await assert.rejects(service.transcribe(body),/generation-recovery/);assert.deepEqual(calls,[]);assert.equal(lock.busy,false);assert.throws(()=>recovery.acknowledge({id:randomUUID(),confirm:true}));assert.deepEqual(service.status(),blocked);assert.deepEqual(calls,[]);
 assert.deepEqual(recovery.acknowledge({id:gate.id,confirm:true}),{recovered:true});assert.deepEqual(service.status(),{available:true});assert.equal(calls.filter(s=>s==='worker').length,0,'acknowledgement never launches Quick automatically');
 lateGate=true;await assert.rejects(service.transcribe(body),/generation-recovery/);assert.equal(calls.filter(s=>s==='worker').length,0,'barrier arising during receipt verification must prevent dispatch');assert.equal(lock.busy,false);assert.deepEqual(service.status(),blocked);
 recovery.acknowledge({id:recovery.status().id,confirm:true});const result=await service.transcribe(body);assert.deepEqual(result,{text:'Original controlled words',language:'en',sourceSha:createHash('sha256').update(wav).digest('hex')});assert.equal(calls.filter(s=>s==='worker').length,1);assert.equal(lock.busy,false);
});

test('real HTTP retained Stop barrier refuses Quick with no queued or physical busy task; acknowledgement does not enable external runtime',{timeout:15000},async t=>{
 const {root,store}=await fixture(t),owner=generationRecovery(store,{external:true});retained(store,owner);const gate=owner.status(),posts=[];assert.ok(gate);
 const native=http.createServer((req,res)=>{if(req.method==='POST')posts.push(req.url);res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:'drama3',loaded:true}]}));}).listen(0,'127.0.0.1');await once(native,'listening');
 const sock=createServer().listen(0,'127.0.0.1');await once(sock,'listening');const port=sock.address().port;await new Promise(r=>sock.close(r));const base='http://127.0.0.1:'+port,env={...process.env,PORT:String(port),STUDIO_DATA:root,DRAMA_URL:'http://127.0.0.1:'+native.address().port,DRAMA_BIN:''};let app,logs='';
 const launch=()=>{app=spawn(process.execPath,[fileURLToPath(new URL('../server.mjs',import.meta.url))],{env,stdio:['ignore','pipe','pipe']});app.stdout.on('data',b=>logs+=b);app.stderr.on('data',b=>logs+=b);};
 const stop=async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill('SIGKILL');await once(app,'exit');}};t.after(async()=>{await stop();native.closeAllConnections();await new Promise(r=>native.close(r));});
 const req=async(route,value)=>{const r=await fetch(base+route,value===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});return {status:r.status,data:await r.json()};};
 async function ready(){await wait(async()=>{if(app.exitCode!==null)throw Error(logs);try{return (await req('/api/install')).data.ready;}catch{return false;}});}
 async function refused(){const status=(await req('/api/status')).data;assert.equal(status.busy,false);assert.equal(status.ready,false);assert.deepEqual(status.generationRecovery,gate);assert.deepEqual(await req('/api/voice-transcript'),{status:200,data:blocked});const result=await req('/api/voice-transcript',body);assert.equal(result.status,409);assert.match(result.data.error,/generation-recovery/);assert.deepEqual(posts,[]);assert.equal(store.unfinished().length,0);}
 launch();await ready();await refused();await stop();launch();await ready();await refused();assert.equal((await req('/api/stop-recovery',{id:randomUUID(),confirm:true})).status,409);await refused();assert.deepEqual(await req('/api/stop-recovery',{id:gate.id,confirm:true}),{status:200,data:{recovered:true}});assert.deepEqual(await req('/api/voice-transcript'),{status:200,data:{available:false,reason:'external-runtime'}});const unavailable=await req('/api/voice-transcript',body);assert.equal(unavailable.status,409);assert.match(unavailable.data.error,/external-runtime/);assert.deepEqual(posts,[]);assert.equal(store.unfinished().length,0);
});
