import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {createHash} from 'node:crypto';import {setTimeout as delay} from 'node:timers/promises';
import {runQuickTranscriptWorker,quickTranscriptService} from '../quick-transcript.mjs';import {pcmWave} from '../performance.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
async function wait(fn){for(let i=0;i<200;i++){const m=await fn();if(m)return m;await delay(20);}throw Error('timeout');}
const active=async pid=>{try{const p=await fs.readFile('/proc/'+pid+'/stat','utf8');return p.split(') ')[1][0]!=='Z';}catch{return false;}};
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'guppy-quick-supervision-')),cli=path.join(dir,'audiocpp_cli'),model=path.join(dir,'model.gguf'),log=path.join(dir,'launch.json');let observed;
 t.after(async()=>{if(observed){try{if(await active(observed.pid)){const raw=await fs.readFile('/proc/'+observed.pid+'/cmdline','utf8');if(raw.split('\0').includes(cli))process.kill(observed.pid,'SIGKILL');}}catch{}await fs.rm(observed.scratch,{recursive:true,force:true});await fs.rm(observed.scratch+'-moved',{recursive:true,force:true});}await fs.rm(dir,{recursive:true,force:true});});
 const source=`#!${process.execPath}\nconst fs=require('fs'),path=require('path');const args=process.argv.slice(2);if(args[0]==='--version'){console.log('audio.cpp 0.9.10-preview\\ngit: 0e4a6bba 2026-12-28\\nbackends: cpu');process.exit(0)}const at=k=>args[args.indexOf(k)+1];fs.writeFileSync(${JSON.stringify(log)},JSON.stringify({pid:process.pid,worker:process.ppid,scratch:path.dirname(at('--audio'))}));setInterval(()=>{},1000);\n`;
 await fs.writeFile(cli,source,{mode:0o755});await fs.writeFile(model,'synthetic verified model');const audio=pcmWave(Buffer.alloc(32000,7),16000),lock={busy:false,queued:()=>false};
 const modelSha=sha(await fs.readFile(model)),modelSize=(await fs.stat(model)).size,setup={quickCliStatus:()=>({available:true}),verifyQuickCli:async()=>({cli,sha:sha(Buffer.from(source)),ensure:async()=>{}})},models={quickAsrStatus:()=>({available:true}),verifyQuickAsr:async()=>({file:model,sha:modelSha,size:modelSize,ensure:()=>{}})};
 const service=quickTranscriptService({lock,setup,models,freeMemory:()=>1024**3}),body={audio:audio.toString('base64'),language:'en'},job={cli,cliSha:sha(Buffer.from(source)),model,modelSha,modelSize,audio,language:'en',threads:1};
 return {dir,service,body,job,lock,audio,started:async()=>observed=await wait(async()=>{try{return JSON.parse(await fs.readFile(log));}catch{}})};
}
const linux=process.platform==='linux';
test('actual owned worker SIGKILL stops/reaps CLI and deletes exact private upload before releasing lock',{skip:!linux},async t=>{
 const f=await fixture(t),running=f.service.transcribe(f.body),rejection=assert.rejects(running,/Quick transcript failed/),observed=await f.started();
 assert.equal(f.lock.busy,true);assert.ok(await active(observed.pid));assert.equal(sha(await fs.readFile(path.join(observed.scratch,'input.wav'))),sha(f.audio));
 assert.ok(await active(observed.worker));process.kill(observed.worker,'SIGKILL');await rejection;
 const live=await active(observed.pid),scratch=await fs.stat(observed.scratch).then(()=>true,()=>false),sourcePresent=await fs.readFile(path.join(observed.scratch,'input.wav')).then(b=>sha(b)===sha(f.audio),()=>false);
 console.log('WORKER_KILL_OBSERVED',JSON.stringify({cliAlive:live,privateScratchExists:scratch,exactUploadStillPresent:sourcePresent,lockBusy:f.lock.busy,serviceAvailable:f.service.status().available}));
 assert.equal(live,false);assert.equal(scratch,false);assert.equal(sourcePresent,false);assert.equal(f.lock.busy,false);assert.equal(f.service.status().available,true);
});
test('actual independently killed guardian cancels worker-owned CLI and shared lock only releases after cleanup',{skip:!linux},async t=>{
 const f=await fixture(t),pending=f.service.transcribe(f.body),rejection=assert.rejects(pending,/Quick transcript failed/),observed=await f.started();
 const children=[];for(const name of await fs.readdir('/proc')){if(!/^\d+$/.test(name))continue;try{const info=(await fs.readFile('/proc/'+name+'/stat','utf8')).split(') ').at(-1).split(' ');if(Number(info[1])===observed.worker)children.push(Number(name));}catch{}}
 const candidates=[];for(const pid of children){const argv=(await fs.readFile('/proc/'+pid+'/cmdline','utf8')).split('\0');if(argv.includes('guardian')&&argv.some(a=>a.endsWith('/quick-transcript-worker.mjs')))candidates.push(pid);}
 assert.equal(candidates.length,1);const guard=candidates[0];assert.notEqual(guard,observed.pid);
 const group=(await fs.readFile('/proc/'+guard+'/stat','utf8')).split(') ').at(-1).split(' ');assert.equal(Number(group[2]),observed.worker);assert.equal(Number(group[3]),observed.worker);
 process.kill(guard,'SIGKILL');await rejection;assert.equal(await active(observed.pid),false);await assert.rejects(fs.stat(observed.scratch),{code:'ENOENT'});assert.equal(f.lock.busy,false);
});
test('renamed original scratch cannot be mistaken for successful cleanup even when original path is absent',{skip:!linux},async t=>{
 const f=await fixture(t),pending=f.service.transcribe(f.body),rejection=assert.rejects(pending,/cleanup-required/),observed=await f.started(),moved=observed.scratch+'-moved';
 await fs.rename(observed.scratch,moved);process.kill(observed.worker,'SIGKILL');await rejection;
 assert.equal(await active(observed.pid),false);await assert.rejects(fs.stat(observed.scratch),{code:'ENOENT'});
 assert.equal(sha(await fs.readFile(path.join(moved,'input.wav'))),sha(f.audio));assert.equal(f.lock.busy,true);assert.deepEqual(f.service.status(),{available:false,reason:'cleanup-required'});
 await assert.rejects(f.service.transcribe(f.body),/cleanup-required/);
});
test('replaced output identity is preserved while exact owned private input is removed; uncertain cleanup holds lock',{skip:!linux},async t=>{
 const f=await fixture(t),pending=f.service.transcribe(f.body),rejection=assert.rejects(pending,/cleanup-required/),observed=await f.started(),output=path.join(observed.scratch,'result.txt'),moved=path.join(observed.scratch,'moved-result.txt'),unrelated=path.join(f.dir,'outside.txt');
 await fs.writeFile(unrelated,'Never touch this');await fs.rename(output,moved);await fs.symlink(unrelated,output);
 process.kill(observed.worker,'SIGKILL');await rejection;
 assert.equal(await active(observed.pid),false);await assert.rejects(fs.stat(path.join(observed.scratch,'input.wav')),{code:'ENOENT'});
 assert.equal(await fs.readlink(output),unrelated);assert.equal(await fs.readFile(unrelated,'utf8'),'Never touch this');assert.equal((await fs.stat(moved)).size,0);
 assert.equal(f.lock.busy,true);assert.deepEqual(f.service.status(),{available:false,reason:'cleanup-required'});
});
test('rapid cancellation before guardian arm or native spawn leaves no owned scratch or stale lock',{skip:!linux},async t=>{
 const f=await fixture(t),old=process.env.TMPDIR;process.env.TMPDIR=f.dir;t.after(()=>{if(old===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=old;});
 for(const ms of [0,5,20,45]){const ctl=new AbortController(),pending=f.service.transcribe(f.body,ctl.signal),rejection=assert.rejects(pending,/cancelled/);
 const timer=setTimeout(()=>ctl.abort(),ms);await rejection;clearTimeout(timer);assert.equal(f.lock.busy,false);assert.equal(f.service.status().available,true);assert.ok((await fs.readdir(f.dir)).every(n=>!n.startsWith('guppy-voice-asr-')));}
});
