import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";
import {diagnosticCommands,diagnosticReadiness,inspectNative,loopbackBase} from "../diagnostics.mjs";
const id="guppy-1234567890abcdef1234",modelKey=id.slice(6),base="http://127.0.0.1:18765";
const secrets=["/PRIVATE_PATH_DO_NOT_EXPOSE","SECRET_PROMPT","SECRET_TOKEN","SECRET_RAW_ERROR","private-model-filename", "private-user", "private-hf-token"];
function privateFree(value){const s=JSON.stringify(value);for(const token of secrets)assert.ok(!s.includes(token),token);}
async function freeport(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function waitFor(fn){for(let i=0;i<200;i++){const value=await fn();if(value)return value;await delay(25);}assert.fail("Timed out waiting for fixture");}
function ggufString(v){const b=Buffer.from(v),n=Buffer.alloc(8);n.writeBigUInt64LE(BigInt(b.length));return Buffer.concat([n,b]);}
function ggufMeta(k,v){const type=Buffer.alloc(4);type.writeUInt32LE(8);return Buffer.concat([ggufString(k),type,ggufString(v)]);}
async function fixtureGGUF(file){const header=Buffer.alloc(24);header.write("GGUF");header.writeUInt32LE(3,4);header.writeBigUInt64LE(1n,8);header.writeBigUInt64LE(2n,16);await fs.writeFile(file,Buffer.concat([header,ggufMeta("general.architecture","audiocpp"),ggufMeta("audiocpp.model_spec.family","fish_drama3")]));}

test("metadata projection: fixed loopback GETs, distinct registered/loaded/mismatch, safe allowlist, no external probe or redirects",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-diag-unit-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"private-model-filename.gguf");await fs.writeFile(file,"fixture");
  const expected={id,family:"fish_drama3",task:"tts",path:file,mode:"offline"};
  const input={external:false,base,owns:true,transitioning:false,expected,stable:()=>true};
  const health={status:"ok",backend:"cpu",version:"0.9.10-preview",git:"0e4a6bba",models:1,ui_management:true,private:"SECRET_TOKEN"};
  const entry={...expected,loaded:true,secret:"SECRET_PROMPT"};let seen=[];
  const transport=(h=health,data=[entry])=>async(url,options)=>{seen.push(url);assert.equal(options.method,"GET");assert.equal(options.redirect,"error");assert.ok(options.signal);return Response.json(url.endsWith("/health")?h:{data,private:"SECRET_PROMPT"});};
  const get=async(data=[entry],h=health,over={})=>{seen=[];const value=await inspectNative({...input,...over},transport(h,data));privateFree(value);return value;};
  let r=await get();assert.equal(r.engine.probe,"ok");assert.equal(r.engine.version,"0.9.10-preview");assert.equal(r.engine.git,"0e4a6bba");assert.equal(r.engine.registeredCount,1);assert.equal(r.nativeRegistration,"registered");assert.equal(r.nativeLoaded,"yes");assert.equal(r.matches,true);assert.equal(r.sessionMode,"offline");assert.deepEqual(seen,[base+"/health",base+"/v1/models"]);
  assert.deepEqual(diagnosticCommands(base,r.engine,"win32").map(x=>x.command),["curl.exe --fail-with-body --max-time 5 "+base+"/api/diagnostics","curl.exe --fail-with-body --max-time 5 "+base+"/health","curl.exe --fail-with-body --max-time 5 "+base+"/openapi.json"]);
  r=await get([{...entry,loaded:false}]);assert.equal(r.nativeRegistration,"registered");assert.equal(r.nativeLoaded,"no");assert.equal(r.matches,false);
  r=await get([{...entry,mode:"streaming"}]);assert.equal(r.engine.probe,"mismatch");assert.equal(r.nativeLoaded,"yes");assert.equal(r.matches,false);assert.equal(r.sessionMode,"streaming");assert.equal(diagnosticCommands(base,r.engine).length,1);
  r=await get([{...entry,path:"/PRIVATE_PATH_DO_NOT_EXPOSE"}]);assert.equal(r.engine.probe,"mismatch");
  r=await get([],{...health,models:0});assert.equal(r.nativeRegistration,"unregistered");assert.equal(r.nativeLoaded,"no");
  r=await get([entry,entry],{...health,models:2});assert.equal(r.engine.probe,"malformed");assert.equal(r.nativeLoaded,"unknown");
  r=await get([{...entry,loaded:"true"}]);assert.equal(r.engine.probe,"malformed");
  r=await get([entry],{...health,version:"SECRET_TOKEN",git:"SECRET_RAW_ERROR",backend:"/PRIVATE_PATH_DO_NOT_EXPOSE"});assert.equal(r.engine.probe,"ok");assert.equal(r.engine.version,undefined);assert.equal(r.engine.git,undefined);assert.equal(r.engine.backend,undefined);
  r=await get([entry],{...health,models:2});assert.equal(r.engine.probe,"transitioning");assert.equal(r.nativeLoaded,"unknown");
  for(const unsafe of ["http://private-user:private-hf-token@127.0.0.1:1234","http://127.0.0.1:1234/x","http://localhost:1234","https://127.0.0.1:1234","http://127.0.0.1:1234?x=1","http://127.0.0.1:65536"]){assert.equal(loopbackBase(unsafe),null);r=await get([entry],health,{base:unsafe});assert.equal(seen.length,0);assert.equal(r.engine.probe,"unavailable");}
  r=await get([entry],health,{external:true,base:"http://private-user:private-hf-token@127.0.0.1:1234"});assert.deepEqual(r.engine,{kind:"external",probe:"external"});assert.equal(seen.length,0);assert.equal(diagnosticCommands(base,r.engine).length,1);
  r=await get([entry],health,{owns:false});assert.equal(r.engine.probe,"not-running");assert.equal(seen.length,0);
  let stable=true;r=await inspectNative({...input,stable:()=>stable},async()=>{stable=false;return Response.json(health);});assert.equal(r.engine.probe,"transitioning");assert.equal(r.nativeRegistration,"unknown");
  r=await inspectNative(input,async()=>Response.json({status:"ok",private:"A".repeat(20000)}));assert.equal(r.engine.probe,"malformed");
  r=await inspectNative(input,async()=>new Response("not json"));assert.equal(r.engine.probe,"malformed");
  r=await inspectNative(input,async()=>{throw Object.assign(Error("SECRET_RAW_ERROR"),{diagnosticCode:"SECRET_TOKEN"});});assert.equal(r.engine.probe,"unavailable");privateFree(r);
});

test("readiness separates native residency, catalog receipt, dependency and transition; custom TTS is not falsely verified",()=>{
  const native={engine:{probe:"ok"},nativeLoaded:"yes",matches:true},good={phase:"ready",changing:false,working:false,dependencyValid:true,needsReceipt:true,verified:true};
  assert.deepEqual(diagnosticReadiness(native,good),{ready:true});
  assert.deepEqual(diagnosticReadiness(native,{...good,verified:false}),{ready:false,reason:"integrity"});
  assert.deepEqual(diagnosticReadiness(native,{...good,needsReceipt:false,verified:false}),{ready:true});
  assert.deepEqual(diagnosticReadiness(native,{...good,dependencyValid:false}),{ready:false,reason:"dependency"});
  assert.deepEqual(diagnosticReadiness(native,{...good,changing:true}),{ready:false,reason:"not-ready"});
  assert.deepEqual(diagnosticReadiness({...native,nativeLoaded:"no",matches:false},good),{ready:false,reason:"not-loaded"});
  assert.deepEqual(diagnosticReadiness({...native,engine:{probe:"mismatch"},matches:false},good),{ready:false,reason:"mismatch"});
});

async function runApp(t,root,env={}){
  const p=await freeport(),data=path.join(root,"data"),url=`http://127.0.0.1:${p}`;
  const preload=path.join(root,"no-network.mjs");await fs.writeFile(preload,'const original=globalThis.fetch; globalThis.fetch=(input,opts)=>{const u=typeof input==="string"?input:input.url;if(!/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(u))throw Error("Non-loopback fixture request refused");return original(input,opts);};\n');
  const app=spawn(process.execPath,["--import",preload,fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:"",...env},stdio:["ignore","pipe","pipe"]});let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  const req=(route,body)=>fetch(url+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const json=async(route,body)=>{const r=await req(route,body);if(!r.ok)assert.fail(`${r.status} ${await r.text()} ${logs}`);return r.json();};
  await waitFor(async()=>{try{return (await req("/api/install")).ok;}catch{return false;}});
  return {p,data,url,req,json,app};
}
function snapshot(dir){const db=new DatabaseSync(path.join(dir,"guppy.db"),{readOnly:true});try{return ["config","media","jobs","settings","workspaces","lines","events"].map(table=>db.prepare("SELECT * FROM "+table+" ORDER BY rowid").all());}finally{db.close();}}

test("actual local API when setup incomplete: read-only, Host/Origin checks and no actions",{timeout:30000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-diag-setup-"));const {url,data,req,json}=await runApp(t,root),before=snapshot(data);
  const r=await req("/api/diagnostics");assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");const result=await r.json();assert.equal(result.guppy.base,url);assert.equal(result.guppy.setup,"required");assert.equal(result.guppy.setupOverride,false);assert.equal(result.engine.kind,"stopped");assert.equal(result.engine.probe,"not-running");assert.equal(result.selected,null);assert.equal(result.commands.length,1);privateFree(result);
  // Undici normalizes Host; a real raw HTTP client tests rebinding guard.
  const wrongHost=await new Promise((resolve,reject)=>{http.get(url+"/api/diagnostics",{headers:{Host:"wrong.example"}},r=>{r.resume();resolve(r.statusCode);}).on("error",reject);});assert.equal(wrongHost,403);
  assert.equal((await fetch(url+"/api/diagnostics",{headers:{Origin:"https://wrong.example"}})).status,403);
  assert.equal((await req("/api/diagnostics?target=http://example.com")).status,400);assert.equal((await req("/api/diagnostics",{})).status,405);
  assert.equal((await json("/api/diagnostics")).guppy.setup,"required");assert.deepEqual(snapshot(data),before);
});

test("external configuration is never probed or revealed by the diagnostics route",{timeout:30000},async t=>{
  let calls=0;const listener=http.createServer((_,r)=>{calls++;r.end('{}');}).listen(0,"127.0.0.1");await once(listener,"listening");t.after(()=>new Promise(r=>listener.close(r)));
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-diag-external-"));const {data,json}=await runApp(t,root,{DRAMA_URL:`http://private-user:private-hf-token@127.0.0.1:${listener.address().port}`,DRAMA_MODEL:"SECRET_TOKEN"});
  const before=snapshot(data),r=await json("/api/diagnostics");assert.deepEqual(r.engine,{kind:"external",probe:"external"});assert.equal(r.selected,null);assert.equal(r.commands.length,1);assert.equal(r.guppy.setupOverride,true);privateFree(r);assert.equal(calls,0);assert.deepEqual(snapshot(data),before);
});

test("actual Guppy and controlled owned child: selected vs registered vs resident, snapshot receipt/commands, busy and stale probes",{skip:process.platform!=="linux"?"executable fixture uses shebang":false,timeout:30000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-diag-managed-")),engine=path.join(root,"engine.mjs"),trace=path.join(root,"trace.ndjson"),control=path.join(root,"control.json"),modelFile=path.join(root,"private-model-filename.gguf");
  await fs.copyFile(fileURLToPath(new URL("./fixtures/diagnostics-engine.mjs",import.meta.url)),engine);await fs.chmod(engine,0o700);await fixtureGGUF(modelFile);await fs.writeFile(control,"{}");
  const port=await freeport(),native=`http://127.0.0.1:${port}`,{url,data,req,json}=await runApp(t,root,{DRAMA_BIN:engine,GUPPY_ENGINE_PORT:String(port),GUPPY_TEST_DIAG_TRACE:trace,GUPPY_TEST_DIAG_CONTROL:control});
  const controls=x=>fs.writeFile(control,JSON.stringify(x)),logs=async()=>{try{return (await fs.readFile(trace,"utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);}catch{return [];}};
  const probe=async()=>{const before=snapshot(data),start=(await logs()).length,r=await json("/api/diagnostics"),added=(await logs()).slice(start);privateFree(r);assert.deepEqual(snapshot(data),before);assert.ok(added.every(x=>x.method==="GET"&&["/health","/v1/models"].includes(x.url)));return {r,added};};
  let {r,added}=await probe();assert.equal(r.guppy.setupOverride,true);assert.equal(r.engine.kind,"stopped");assert.equal(r.engine.base,native);assert.equal(r.engine.probe,"not-running");assert.equal(added.length,0);assert.equal(r.commands.length,1);
  // Explicit fixture actions by the test only; diagnostics never starts a child.
  await json("/api/model",{action:"settings",dir:root,backend:"cpu",auto:false,idle:0});await json("/api/model",{action:"use",path:modelFile});
  const status=await waitFor(async()=>{const s=await json("/api/status");if(s.phase==="error")assert.fail(s.error);return s.phase==="ready"&&!s.changing&&!s.target?s:false;});
  ({r,added}=await probe());assert.deepEqual(added,[{method:"GET",url:"/health"},{method:"GET",url:"/v1/models"}]);assert.equal(r.engine.kind,"owned");assert.equal(r.engine.base,native);assert.equal(r.engine.probe,"ok");assert.equal(r.engine.backend,"cpu");assert.equal(r.engine.registeredCount,1);assert.equal(r.selected.key,status.active);assert.equal(r.selected.nativeId,"guppy-"+status.active);assert.equal(r.selected.nativeRegistration,"registered");assert.equal(r.selected.nativeLoaded,"yes");assert.equal(r.selected.integrity,"unknown");assert.equal(r.selected.ready,true);assert.equal(r.commands.length,3);assert.ok(r.commands.every(x=>x.command.includes(url)||x.command.includes(native)));
  for(const [mode,connection,registered,loaded] of [["unloaded","ok","registered","no"],["absent","ok","unregistered","no"],["wrong-mode","mismatch","registered","yes"],["wrong-path","mismatch","registered","yes"],["duplicate","malformed","unknown","unknown"],["invalid-entry","malformed","unknown","unknown"],["down","unavailable","unknown","unknown"],["huge","malformed","unknown","unknown"]]){
    await controls({mode});({r}=await probe());assert.equal(r.engine.probe,connection,mode);assert.equal(r.selected.nativeRegistration,registered,mode);assert.equal(r.selected.nativeLoaded,loaded,mode);assert.equal(r.selected.ready,false,mode);if(registered!=="registered")assert.equal(r.selected.nativeId,undefined,mode);
  }
  await controls({mode:"private-meta"});({r}=await probe());assert.equal(r.engine.version,undefined);assert.equal(r.engine.git,undefined);assert.equal(r.selected.ready,true);
  let redirects=0;const redirect=http.createServer((_,res)=>{redirects++;res.end('{}');}).listen(0,"127.0.0.1");await once(redirect,"listening");t.after(()=>new Promise(resolve=>redirect.close(resolve)));
  await controls({mode:"redirect",redirect:`http://127.0.0.1:${redirect.address().port}/private`});({r,added}=await probe());assert.equal(r.engine.probe,"unavailable");assert.equal(r.selected.ready,false);assert.equal(redirects,0);assert.deepEqual(added,[{method:"GET",url:"/health"}]);
  await controls({holdSpeech:true});const speech=req("/api/render",{modelKey:status.active,lines:[{text:"Synthetic fixture",voice:""}],sampling:{}});await waitFor(async()=> (await logs()).some(x=>x.url==="/v1/audio/speech"));({r}=await probe());assert.equal(r.guppy.busy,true);assert.equal(r.selected.ready,true);await controls({});assert.equal((await speech).status,200);
  // Delayed native health and explicit model unload interleave; a stale green
  // response must be discarded. Only the test initiates the unload.
  await controls({healthDelay:450});const before=(await logs()).length,delayed=json("/api/diagnostics");await waitFor(async()=> (await logs()).slice(before).some(x=>x.url==="/health"));await json("/api/model",{action:"unload"});r=await delayed;assert.equal(r.engine.probe,"transitioning");assert.equal(r.selected,null);await controls({});({r}=await probe());assert.equal(r.selected.phase,"idle");assert.equal(r.selected.nativeLoaded,"no");assert.equal(r.selected.ready,false);
});
