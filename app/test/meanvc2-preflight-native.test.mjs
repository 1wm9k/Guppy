import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {createReadStream} from "node:fs";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {createHash} from "node:crypto";
import {conversionInput,convertedAudio,readConversionResponse} from "../voice-conversion-audio.mjs";
const {GUPPY_TEST_PACKAGE_ENGINE:engine,GUPPY_TEST_MEANVC2:weight,GUPPY_TEST_MEANVC2_A:source,GUPPY_TEST_MEANVC2_B:voice}=process.env;
async function shaFile(file){const hash=createHash("sha256");for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest("hex");}
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function freePort(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("pinned MeanVC2 Q4_K native offline voice-conversion contract with two original synthetic spoken WAVs",{skip:process.platform!=="linux"||!engine||!weight||!source||!voice?"provide cached authentic Q4_K, pinned server, two original synthetic speech fixtures":false,timeout:180000},async t=>{
  assert.equal(await shaFile(engine),"d225ef64bf6e7315a7c65aa843c8ab65f9fb3e306c5898d54fd4487dd6fd8266");assert.equal((await fs.stat(weight)).size,342368032);assert.equal(await shaFile(weight),"29e0b2f519c96242a72632a471eb18f3f3a0f82d699274a40a2974fb196538aa");
  const A=conversionInput((await fs.readFile(source)).toString("base64")),B=conversionInput((await fs.readFile(voice)).toString("base64"));assert.notEqual(sha(A.bytes),sha(B.bytes));
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-meanvc2-preflight-"));let app,logs="";
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(dir,{recursive:true,force:true});});
  const config=path.join(dir,"server.json"),p=await freePort(),base="http://127.0.0.1:"+p;
  await fs.writeFile(config,JSON.stringify({backend:"cpu",threads:4,models:[{id:"meanvc2",family:"meanvc2",path:path.resolve(weight),task:"vc",mode:"offline"}]}));
  app=spawn(path.resolve(engine),["--host","127.0.0.1","--port",String(p),"--config",config,"--log"],{cwd:dir,env:{...process.env,LD_LIBRARY_PATH:[path.dirname(path.resolve(engine)),process.env.LD_LIBRARY_PATH].filter(Boolean).join(":")},stdio:["ignore","pipe","pipe"]});app.stdout.on("data",b=>logs=(logs+b).slice(-6000));app.stderr.on("data",b=>logs=(logs+b).slice(-6000));
  try{
    let health;for(let i=0;i<1200;i++){if(app.exitCode!==null)throw Error("Engine exited: "+logs);health=await fetch(base+"/health").then(r=>r.json(),()=>null);if(health)break;await delay(100);}assert.equal(health.version,"0.9.10-preview");assert.equal(health.git,"0e4a6bba");
    const run=async request=>{const r=await fetch(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"meanvc2",request})});return {status:r.status,raw:await readConversionResponse(r)};};
    for(const request of [{voice_ref:path.resolve(voice),options:{seed:42}},{audio_base64:A.bytes.toString("base64"),options:{seed:42}}]){const bad=await run(request);assert.ok(bad.status>=400,JSON.stringify(bad.raw));console.log("ACTUAL_MEANVC2_MISSING",bad.status,String(bad.raw?.error?.message).slice(0,200));}
    const good=await run({audio_base64:A.bytes.toString("base64"),voice_ref:path.resolve(voice),options:{seed:42}});assert.equal(good.status,200,JSON.stringify(good.raw).slice(0,700));
    // Print observed native metadata before asserting the planned geometry so
    // a mismatch is documented rather than silently broadened.
    console.log("ACTUAL_MEANVC2_NATIVE_FIELDS",JSON.stringify({keys:Object.keys(good.raw),sample_rate:good.raw.sample_rate,channels:good.raw.channels,timing:good.raw.timing,sourceSeconds:A.duration,targetSeconds:B.duration}));
    const output=convertedAudio(good.raw,A.duration);assert.ok(output.bytes.subarray(44).some(b=>b!==0));assert.notEqual(sha(output.bytes),sha(A.bytes));
    console.log("ACTUAL_MEANVC2_OFFLINE",JSON.stringify({sourceSeconds:A.duration,targetSeconds:B.duration,outputSeconds:output.duration,rate:output.rate,channels:output.channels,sha:sha(output.bytes),seed:42}));
    const reverse=await run({audio_base64:B.bytes.toString("base64"),voice_ref:path.resolve(source),options:{seed:42}});assert.equal(reverse.status,200);const out2=convertedAudio(reverse.raw,B.duration);assert.notEqual(sha(output.bytes),sha(out2.bytes));console.log("ACTUAL_MEANVC2_REVERSED",JSON.stringify({sourceSeconds:B.duration,outputSeconds:out2.duration,rate:out2.rate,channels:out2.channels,sha:sha(out2.bytes)}));
  }catch(e){throw Error(e.message+"\nEngine diagnostics:\n"+logs,{cause:e});}
});
