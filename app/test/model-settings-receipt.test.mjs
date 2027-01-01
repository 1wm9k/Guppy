import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {DatabaseSync} from "node:sqlite";

async function freeport(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function waitFor(fn){for(let i=0;i<350;i++){const value=await fn();if(value)return value;await delay(25);}assert.fail("Timed out waiting for fixture");}
function ggufString(v){const b=Buffer.from(v),n=Buffer.alloc(8);n.writeBigUInt64LE(BigInt(b.length));return Buffer.concat([n,b]);}
function ggufMeta(k,v){const type=Buffer.alloc(4);type.writeUInt32LE(8);return Buffer.concat([ggufString(k),type,ggufString(v)]);}
async function fixtureGGUF(file){const header=Buffer.alloc(24);header.write("GGUF");header.writeUInt32LE(3,4);header.writeBigUInt64LE(1n,8);header.writeBigUInt64LE(2n,16);await fs.writeFile(file,Buffer.concat([header,ggufMeta("general.architecture","audiocpp"),ggufMeta("audiocpp.model_spec.family","fish_drama3")]));}
const extract=s=>({auto:s.auto,backend:s.backend,dir:s.dir,idle:s.idle});
const cfg=db=>db.prepare("SELECT value FROM config WHERE key='model'").get().value;
const cfgJson=db=>JSON.parse(cfg(db));
const faultSql=[
  "CREATE TRIGGER model_refusal BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(IGNORE); END",
  "CREATE TRIGGER model_refusal BEFORE INSERT ON config WHEN NEW.key='model' BEGIN SELECT RAISE(ABORT,'controlled refusal'); END",
  "CREATE TRIGGER model_refusal BEFORE INSERT ON config WHEN NEW.key='model' BEGIN UPDATE config SET value='\"wrong\"' WHERE key='settings_fixture'; SELECT RAISE(IGNORE); END",
  "CREATE TRIGGER model_refusal AFTER INSERT ON config WHEN NEW.key='model' BEGIN UPDATE config SET value=json_set(value,'$.idle',60) WHERE key='model'; END",
];
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-model-settings-")),data=path.join(root,"data"),before=path.join(root,"before"),after=path.join(root,"after");let child,base,logs="";
  await fs.mkdir(before);await fs.mkdir(after);
  async function stop(){if(child&&child.exitCode===null&&child.signalCode===null){const exited=once(child,"exit");child.kill("SIGTERM");await exited;}}
  t.after(async()=>{await stop();await fs.rm(root,{recursive:true,force:true});});
  async function request(route,body){const r=await fetch(base+route,{...(body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}),signal:AbortSignal.timeout(6000)});return {status:r.status,body:await r.json()};}
  async function ok(route,body){const r=await request(route,body);assert.equal(r.status,200,JSON.stringify(r.body));return r.body;}
  async function start(env={}){
    const p=await freeport(),enginePort=await freeport();base="http://127.0.0.1:"+p;
    const guard="const real=globalThis.fetch; globalThis.fetch=(i,o)=>{const u=new URL(typeof i==='string'?i:i.url||i.href); if(u.protocol!=='http:'||u.hostname!=='127.0.0.1')throw Error('outside QA loopback');return real(i,o)}";
    child=spawn(process.execPath,["--import","data:text/javascript,"+encodeURIComponent(guard),fileURLToPath(new URL("../server.mjs",import.meta.url))],{env:{...process.env,PORT:String(p),STUDIO_DATA:data,GUPPY_ENGINE_PORT:String(enginePort),DRAMA_URL:"",DRAMA_BIN:process.execPath,...env},stdio:["ignore","ignore","pipe"]});
    child.stderr.on("data",b=>logs=(logs+b).slice(-2000));
    await waitFor(async()=>{try{return (await ok("/api/install")).ready&&!(await ok("/api/status")).changing;}catch{return false;}});
    assert.equal(child.exitCode,null,logs);
  }
  return {root,data,before,after,request,ok,start,stop};
}
async function refusal(f,b){const r=await f.request("/api/model",b);assert.equal(r.status,400,JSON.stringify(r.body));assert.equal(r.body.error,"Could not save model settings; retry");}

test("actual SQLite ignored/aborted/tampered settings writes: no false HTTP success, unchanged durable/live state, exact retry survives a fresh process",{timeout:30000},async t=>{
  const f=await fixture(t);await f.start();
  const a={auto:false,backend:"auto",dir:f.before,idle:0},b={auto:true,backend:"cpu",dir:f.after,idle:15};
  await f.ok("/api/model",{action:"settings",...a});
  const db=new DatabaseSync(path.join(f.data,"guppy.db"));t.after(()=>db.close());
  db.prepare("INSERT INTO config VALUES ('settings_fixture',?)").run('"untouched"');
  const previous=cfg(db),old=await f.ok("/api/status");
  assert.deepEqual(extract(old),a);assert.deepEqual(extract(cfgJson(db)),a);
  for(const sql of faultSql){
    db.exec(sql);
    for(const input of [{action:"startup",auto:true},{action:"settings",...b},{action:"settings",dir:f.after}]){
      await refusal(f,input);const now=await f.ok("/api/status");assert.deepEqual(extract(now),a);assert.equal(now.phase,old.phase);assert.equal(now.active,old.active);assert.equal(now.changing,false);assert.equal(cfg(db),previous);
      assert.equal(db.prepare("SELECT value FROM config WHERE key='settings_fixture'").get().value,'"untouched"');
    }
    db.exec("DROP TRIGGER model_refusal");
  }
  await f.stop();await f.start();assert.deepEqual(extract(await f.ok("/api/status")),a);
  // Same request succeeds only after the refusal is gone. Startup modifies
  // only its own flag, then settings modifies the four intended fields.
  const baseline=cfgJson(db);
  await f.ok("/api/model",{action:"startup",auto:true});assert.deepEqual(cfgJson(db),{...baseline,auto:true});
  await f.ok("/api/model",{action:"settings",...b});assert.deepEqual(cfgJson(db),{...baseline,...b});
  assert.deepEqual(extract(await f.ok("/api/status")),b);await f.stop();await f.start();assert.deepEqual(extract(await f.ok("/api/status")),b);
  assert.deepEqual(cfgJson(db),{...baseline,...b});assert.equal((await f.ok("/api/diagnostics")).engine.kind,"stopped");
});

test("ready local controlled engine is neither reloaded nor changed on refused settings; unrelated durable model fields retained",{
  skip:process.platform!=="linux"?"executable fixture uses shebang":false,timeout:30000,
},async t=>{
  const f=await fixture(t),engine=path.join(f.root,"engine.mjs"),trace=path.join(f.root,"trace.ndjson"),control=path.join(f.root,"control.json"),file=path.join(f.before,"technical-gguf-metadata.gguf");
  await fs.copyFile(fileURLToPath(new URL("./fixtures/diagnostics-engine.mjs",import.meta.url)),engine);
  await fs.chmod(engine,0o700);await fixtureGGUF(file);await fs.writeFile(control,"{}");
  const env={DRAMA_BIN:engine,GUPPY_TEST_DIAG_TRACE:trace,GUPPY_TEST_DIAG_CONTROL:control};await f.start(env);
  const a={auto:false,backend:"cpu",dir:f.before,idle:0},b={auto:false,backend:"auto",dir:f.after,idle:15};
  await f.ok("/api/model",{action:"settings",...a});await f.ok("/api/model",{action:"use",path:file});
  const ready=async()=>waitFor(async()=>{const s=await f.ok("/api/status");if(s.phase==="error")assert.fail(s.error);return s.phase==="ready"&&!s.changing&&!s.target?s:false;});
  const old=await ready(),db=new DatabaseSync(path.join(f.data,"guppy.db"));t.after(()=>db.close());
  const before=cfg(db),requests=await fs.readFile(trace,"utf8");
  for(const sql of faultSql.slice(0,2)){
    db.exec(sql);await refusal(f,{action:"startup",auto:true});await refusal(f,{action:"settings",...b});await refusal(f,{action:"settings",dir:f.after});await delay(100);
    const s=await ready();assert.deepEqual(extract(s),a);assert.equal(s.active,old.active);assert.deepEqual(s.items,old.items);assert.deepEqual(s.tuning,old.tuning);
    assert.equal(cfg(db),before);assert.equal(await fs.readFile(trace,"utf8"),requests);db.exec("DROP TRIGGER model_refusal");
  }
  // Folder-only selection and its explicit scan must not reload the
  // already selected controlled engine or rotate unrelated settings.
  const moved=await f.ok("/api/model",{action:"settings",dir:f.after});assert.equal(moved.dir,f.after);
  assert.deepEqual(cfgJson(db),{...JSON.parse(before),dir:f.after});assert.deepEqual(extract(await ready()),{...a,dir:f.after});
  const found=await f.ok("/api/model",{action:"scan",expectedDir:f.after});assert.equal(found.discovery.added,0);
  assert.equal((await ready()).active,old.active);assert.equal(await fs.readFile(trace,"utf8"),requests);
  await f.ok("/api/model",{action:"settings",dir:f.before});assert.equal(cfg(db),before);assert.equal(await fs.readFile(trace,"utf8"),requests);
  // An unrelated exact metadata change from another DB writer must not be
  // overwritten by the one-field startup preference patch.
  const updated=cfgJson(db);updated.items[0].fixtureReceipt="unrelated retained metadata";db.prepare("UPDATE config SET value=? WHERE key='model'").run(JSON.stringify(updated));
  await f.ok("/api/model",{action:"startup",auto:true});assert.deepEqual(cfgJson(db),{...updated,auto:true});assert.equal(await fs.readFile(trace,"utf8"),requests);
  // Fresh process reloads persisted selection. Use an ordinary idle-only
  // change (no pending model reload) then restart and verify every field.
  await f.ok("/api/model",{action:"settings",...a,idle:15});assert.deepEqual(cfgJson(db),{...updated,idle:15,auto:false});
  assert.equal(await fs.readFile(trace,"utf8"),requests);await f.stop();await f.start(env);
  const s=await f.ok("/api/status");assert.deepEqual(extract(s),{...a,idle:15});assert.equal(s.active,old.active);assert.equal(s.phase,"idle");
  assert.equal(cfgJson(db).items[0].fixtureReceipt,"unrelated retained metadata");assert.equal(await fs.readFile(trace,"utf8"),requests);
});

test("an ignored legacy v3 startup normalization remains safely retryable after the write fault clears",{timeout:30000},async t=>{
  const f=await fixture(t),dbModule=new URL("../database.mjs",import.meta.url).href;
  execFileSync(process.execPath,["--input-type=module","-e",`import {database} from ${JSON.stringify(dbModule)};database(process.argv[1]).config("model",{version:3,knownFamilies:[],file:"",items:[],dir:process.argv[2],auto:false,idle:0,backend:"auto"});`,f.data,f.before]);
  const db=new DatabaseSync(path.join(f.data,"guppy.db"));t.after(()=>db.close());
  const old=cfg(db);db.exec(faultSql[0]);await f.start();
  assert.equal(cfgJson(db).version,3);assert.equal(cfg(db),old);assert.equal((await f.ok("/api/status")).auto,false);
  await refusal(f,{action:"startup",auto:true});assert.equal(cfg(db),old);assert.equal((await f.ok("/api/status")).auto,false);
  db.exec("DROP TRIGGER model_refusal");
  await f.ok("/api/model",{action:"startup",auto:true});
  const normalized=cfgJson(db);assert.equal(normalized.version,5);assert.equal(normalized.auto,true);assert.equal(normalized.dir,f.before);assert.deepEqual(normalized.items,[]);
  assert.equal((await f.ok("/api/status")).auto,true);await f.stop();await f.start();
  assert.equal(cfgJson(db).version,5);assert.equal(cfgJson(db).auto,true);assert.equal((await f.ok("/api/status")).auto,true);
  assert.equal((await f.ok("/api/diagnostics")).engine.kind,"stopped");
});
