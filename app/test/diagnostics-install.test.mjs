import {copyFixtureFrontendAssets} from "./fixtures/frontend-assets.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import {createHash} from "node:crypto";
import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:net";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";

// Real production installer and HTTP route in a disposable source copy.
// Only that copy's dependency manifest points at locally built synthetic
// archives with exact SHA-256 values; no official receipt is fabricated,
// no protected model weights/inference, no downloads or global install.
test("diagnostic setup provenance distinguishes actual verified install and fresh restart from caller DRAMA_BIN override",{
  skip:process.platform!=="linux"?"Linux synthetic archive fixture":false,timeout:30000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-diag-provenance-")),fixture=path.join(root,"fixture"),source=fileURLToPath(new URL("../",import.meta.url)),data=path.join(root,"data"),runtime=path.join(root,"runtime");
  let app,server,logs="";const requests=[];
  async function stop(){if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}app=null;}
  t.after(async()=>{await stop();if(server)await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
  await fs.mkdir(fixture);await fs.cp(source,path.join(fixture,"app"),{recursive:true,filter:f=>!(["test","node_modules"].includes(path.basename(f)))});await copyFixtureFrontendAssets(fixture);
  const archives={};
  for(const kind of ["audio","ffmpeg"]){
    const dir=path.join(root,kind);await fs.mkdir(dir);
    if(kind==="audio"){
      await fs.mkdir(path.join(dir,"model_specs"));await fs.writeFile(path.join(dir,"model_specs","synthetic.json"),'{"family":"fixture"}');await fs.writeFile(path.join(dir,"libggml-vulkan.so"),"fixture lib");
      await fs.writeFile(path.join(dir,"audiocpp_server"),"#!/bin/sh\necho 'audio.cpp --model --backend'\n",{mode:0o755});
    }else{
      await fs.mkdir(path.join(dir,"package"));await fs.writeFile(path.join(dir,"package","ffmpeg"),"#!/bin/sh\necho 'ffmpeg version fixture'\n",{mode:0o755});
    }
    const file=path.join(root,kind+".tgz");execFileSync("tar",["-czf",file,"-C",dir,"."]);archives[kind]=await fs.readFile(file);
  }
  server=http.createServer((req,res)=>{requests.push(req.url);const bytes=archives[req.url.slice(1)];if(!bytes){res.writeHead(404);return res.end();}res.writeHead(200,{"Content-Length":bytes.length});res.end(bytes);}).listen(0,"127.0.0.1");await once(server,"listening");
  const archiveBase="http://127.0.0.1:"+server.address().port,manifestFile=path.join(fixture,"app","dependencies.json"),manifest=JSON.parse(await fs.readFile(manifestFile,"utf8"));
  for(const kind of ["audio","ffmpeg"])Object.assign(manifest.linux.components[kind],{url:archiveBase+"/"+kind,size:archives[kind].length,sha256:createHash("sha256").update(archives[kind]).digest("hex")});
  await fs.writeFile(manifestFile,JSON.stringify(manifest));
  const listener=createServer().listen(0,"127.0.0.1");await once(listener,"listening");const port=listener.address().port;await new Promise(r=>listener.close(r));
  const base="http://127.0.0.1:"+port,preload=path.join(root,"offline.mjs");
  await fs.writeFile(preload,'const original=globalThis.fetch; globalThis.fetch=(input,opts)=>{const u=typeof input==="string"?input:input.url;if(!/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\//.test(u))throw Error("Non-loopback fixture request refused");return original(input,opts);};\n');
  const env={...process.env,PORT:String(port),STUDIO_DATA:data};delete env.DRAMA_BIN;delete env.DRAMA_URL;
  async function start(overrides={}){
    logs="";app=spawn(process.execPath,["--import",preload,path.join(fixture,"app","server.mjs")],{env:{...env,...overrides},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
    for(let i=0;i<200;i++){if(app.exitCode!==null)assert.fail(logs);if(await fetch(base+"/api/install").then(r=>r.ok,()=>false))return;await delay(20);}assert.fail(logs||"Application did not start");
  }
  async function json(route,body){const r=await fetch(base+route,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)assert.fail(await r.text());return r.json();}
  function receipts(){const db=new DatabaseSync(path.join(data,"guppy.db"),{readOnly:true});try{return JSON.parse(db.prepare("SELECT value FROM config WHERE key='runtime-receipts-v2'").get().value);}finally{db.close();}}
  await start();let d=await json("/api/diagnostics");assert.equal(d.guppy.setup,"required");assert.equal(d.guppy.setupOverride,false);
  await json("/api/install",{action:"install",dir:runtime,backend:manifest.linux.backend});let s;
  for(let i=0;i<400;i++){s=await json("/api/install");if(!s.busy)break;await delay(20);}assert.equal(s.ready,true,JSON.stringify(s));
  const saved=receipts();assert.equal(saved.length,2);assert.deepEqual(requests,["/ffmpeg","/audio"]);
  d=await json("/api/diagnostics");assert.equal(d.guppy.setup,"ready");assert.equal(d.guppy.setupOverride,false,"installer's own activation must not be reported manual");assert.equal(d.engine.kind,"stopped");
  await stop();await start();s=await json("/api/install");assert.equal(s.ready,true);d=await json("/api/diagnostics");assert.equal(d.guppy.setup,"ready");assert.equal(d.guppy.setupOverride,false,"verified startup activation must not be reported manual");assert.deepEqual(receipts(),saved);assert.deepEqual(requests,["/ffmpeg","/audio"]);
  const executable=path.join(runtime,"audio-"+manifest.linux.components.audio.sha256.slice(0,12),"audiocpp_server");await fs.access(executable);
  await stop();await start({DRAMA_BIN:executable});d=await json("/api/diagnostics");assert.equal(d.guppy.setup,"ready");assert.equal(d.guppy.setupOverride,true,"explicit caller override remains manual even with the same installed binary");assert.deepEqual(receipts(),saved);assert.deepEqual(requests,["/ffmpeg","/audio"]);
});
