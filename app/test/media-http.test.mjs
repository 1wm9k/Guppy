import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {randomUUID} from "node:crypto";
import {createServer} from "node:net";
import http from "node:http";
import {spawn,execFileSync} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {byteRange} from "../media-http.mjs";
import {database} from "../database.mjs";
import {pcmWave} from "../performance.mjs";
import previewHashes from "../previews.json" with {type:"json"};

test("single byte ranges are precise; malformed/unsatisfiable ranges never produce invalid offsets",()=>{
  assert.deepEqual(byteRange(undefined,10),{start:0,end:9,partial:false});
  assert.deepEqual(byteRange(undefined,0),{start:0,end:-1,partial:false});
  for(const [header,start,end] of [["bytes=2-5",2,5],["bytes=8-",8,9],["bytes=-3",7,9],["bytes=-100",0,9],["bytes=1-100",1,9],["BYTES=0-0",0,0]])
    assert.deepEqual(byteRange(header,10),{start,end,partial:true});
  for(const header of ["bytes=-0","bytes=20-","bytes=5-2","bytes=-","bytes=abc-","bytes=9007199254740993-","bytes=0-9007199254740993"])
    assert.equal(byteRange(header,10),null,header);
  assert.equal(byteRange("bytes=0-0",0),null);
  assert.deepEqual(byteRange("other=0-1",10),{start:0,end:9,partial:false});
  assert.deepEqual(byteRange("bytes=0-1,4-5",10),{start:0,end:9,partial:false});
});

// Linux fault injection exercises actual fd/open/rename/truncate semantics.
// The production route also avoids assuming POSIX-only O_NOFOLLOW on Windows.
test("HTTP media directory/open races/aborted and truncated streams do not crash Guppy or leak descriptors",{skip:process.platform!=="linux"?"Linux fd/race fixture":false,timeout:60000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-media-")),takes=path.join(root,"takes"),voices=path.join(root,"voices");
  await fs.mkdir(takes);await fs.mkdir(voices);
  const store=database(root),bytes=pcmWave(Buffer.alloc(48000),24000),records={};
  async function record(name,body,kind="takes"){
    const id=randomUUID(),file=path.join(root,kind,id+".wav");
    records[name]={id,file,url:`/${kind}/${id}.wav`};store.save(kind,{id,time:Date.now(),name});
    if(body!==null)await fs.writeFile(file,body);
    return records[name];
  }
  await record("wav",bytes);await record("voice",bytes,"voices");await record("empty",Buffer.alloc(0));
  await record("missing",null);await record("directory",null);await fs.mkdir(records.directory.file);
  await record("fifo",null);execFileSync("mkfifo",[records.fifo.file]);
  const needle=Buffer.from("private fixture sentinel"),sentinel=path.join(root,"sentinel");await fs.writeFile(sentinel,needle);
  await record("symlink",null);await fs.symlink(sentinel,records.symlink.file);
  const orphan=randomUUID(),orphanFile=path.join(takes,orphan+".wav");await fs.writeFile(orphanFile,needle);
  for(const name of ["unlink","replaceBefore","replaceAfter","truncateAfter","readError"])await record(name,bytes);
  await record("big",Buffer.alloc(4096));await fs.truncate(records.big.file,32*1024*1024);
  const faults=Object.fromEntries(["unlink","replaceBefore","replaceAfter","truncateAfter","readError"].map(name=>[path.basename(records[name].file),name]));
  const server=createServer().listen(0,"127.0.0.1");await once(server,"listening");const port=server.address().port;await new Promise(r=>server.close(r));
  const base="http://127.0.0.1:"+port,app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/media-races.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(port),STUDIO_DATA:root,DRAMA_URL:"",DRAMA_BIN:path.join(root,"not-started"),GUPPY_TEST_MEDIA_ROOT:root,GUPPY_TEST_MEDIA_FAULTS:JSON.stringify(faults)},
    stdio:["ignore","pipe","pipe"],
  });let logs="";app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  const get=(url,range)=>fetch(base+url,range?{headers:{Range:range}}:{});
  async function status(){const r=await get("/api/status");assert.equal(r.status,200);assert.ok(Array.isArray((await r.json()).catalog));assert.equal(app.exitCode,null);}
  for(let i=0;i<150;i++){try{await status();break;}catch(e){if(i===149)throw Error(logs+e);await delay(30);}}
  async function rejected(url){const r=await get(url);assert.equal(r.status,404,url);assert.equal(await r.text(),"{}");await status();}
  async function verify(url,statusCode,expected,range,contentRange){
    const r=await get(url,range);assert.equal(r.status,statusCode,range);assert.equal(r.headers.get("content-length"),String(expected.length));
    assert.equal(r.headers.get("accept-ranges"),"bytes");assert.equal(r.headers.get("content-range"),contentRange??null);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),expected);return r.headers;
  }
  try{
    // Exact baseline reproduction, now even with a corresponding metadata row.
    for(const name of ["directory","missing","symlink","fifo"])await rejected(records[name].url);
    await rejected("/takes/"+orphan+".wav");assert.deepEqual(await fs.readFile(orphanFile),needle);
    assert.deepEqual(await fs.readFile(sentinel),needle);
    assert.equal((await verify(records.wav.url,200,bytes)).get("content-type"),"audio/wav");
    await verify(records.voice.url,200,bytes);
    await verify(records.wav.url,206,bytes.subarray(2,6),"bytes=2-5",`bytes 2-5/${bytes.length}`);
    await verify(records.wav.url,206,bytes.subarray(bytes.length-9),"bytes="+(bytes.length-9)+"-",`bytes ${bytes.length-9}-${bytes.length-1}/${bytes.length}`);
    await verify(records.wav.url,206,bytes.subarray(-3),"bytes=-3",`bytes ${bytes.length-3}-${bytes.length-1}/${bytes.length}`);
    await verify(records.wav.url,206,bytes,"bytes=-999999",`bytes 0-${bytes.length-1}/${bytes.length}`);
    for(const range of ["bytes=999999-","bytes=8-2","bytes=-0","bytes=9007199254740993-"])
      await verify(records.wav.url,416,Buffer.alloc(0),range,`bytes */${bytes.length}`);
    await verify(records.wav.url,200,bytes,"bytes=0-1,2-3");
    await verify(records.empty.url,200,Buffer.alloc(0));await verify(records.empty.url,416,Buffer.alloc(0),"bytes=0-", "bytes */0");
    const script=await get("/ui.js");assert.equal(script.status,200);assert.equal(script.headers.get("content-type"),"text/javascript");await script.arrayBuffer();
    // Local bundled stock preview still works; never request remote music.
    const preview=Object.keys(previewHashes)[0],previewFile=fileURLToPath(new URL("../../previews/"+preview,import.meta.url));
    const previewBytes=await fs.readFile(previewFile);assert.equal((await verify("/previews/"+preview,200,previewBytes)).get("content-type"),"audio/mpeg");
    // Reject a symlinked user media directory even if the ID is registered.
    const kept=voices+".kept",elsewhere=path.join(root,"elsewhere");await fs.mkdir(elsewhere);await fs.writeFile(path.join(elsewhere,path.basename(records.voice.file)),needle);
    await fs.rename(voices,kept);await fs.symlink(elsewhere,voices);await rejected(records.voice.url);await fs.unlink(voices);await fs.rename(kept,voices);
    // Fault injected between lstat and open, and just before stream creation.
    await rejected(records.unlink.url);await rejected(records.replaceBefore.url);
    assert.deepEqual(await fs.readFile(records.replaceBefore.file+".kept"),bytes);
    await verify(records.replaceAfter.url,200,bytes);assert.deepEqual(await fs.readFile(records.replaceAfter.file+".kept"),bytes);
    assert.equal((await fs.readFile(records.replaceAfter.file,"utf8")),"replacement must never be exposed");
    for(const name of ["truncateAfter","readError"]){
      await assert.rejects(async()=>{const r=await get(records[name].url);await r.arrayBuffer();},/fetch failed|terminated|socket|aborted|premature/i);
      await status();
    }
    // A real client disconnects once bytes arrive. Pipeline must close the fd.
    for(let i=0;i<3;i++)await new Promise((resolve,reject)=>{
      const client=http.get(base+records.big.url,res=>{res.once("data",()=>{res.destroy();client.destroy();resolve();});res.on("error",()=>{});});client.on("error",reject);
    });
    for(let i=0;i<50;i++)await verify(records.wav.url,206,bytes.subarray(0,20),"bytes=0-19",`bytes 0-19/${bytes.length}`);
    const dir=`/proc/${app.pid}/fd`;
    async function openMedia(){const paths=await Promise.all((await fs.readdir(dir)).map(n=>fs.readlink(path.join(dir,n)).catch(()=>"")));return paths.filter(p=>p.startsWith(takes+"/")||p.startsWith(voices+"/")||p.startsWith(path.join(root,"previews")+"/"));}
    let leaks;for(let i=0;i<100;i++){leaks=await openMedia();if(!leaks.length)break;await delay(20);}
    assert.deepEqual(leaks,[]);await status();assert.doesNotMatch(logs,/Unhandled 'error'|ERR_HTTP_HEADERS_SENT|EISDIR/);
    t.diagnostic("Real registered media, legacy crash path, missing/orphan/symlink/redirect/FIFO, Range/suffix/416/empty, UI/stock preview, unlink and replacement at open, replacement/truncation/asynchronous read error after headers, 3 aborted + 50 successful requests, no media fd leaks and status responsive.");
  }catch(e){t.diagnostic(logs.slice(-3000));throw e;}
});
