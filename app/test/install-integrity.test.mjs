import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { renameSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { receive, installer } from "../install.mjs";
import { inspectRuntime, markInstalled, publishRuntime } from "../runtime-integrity.mjs";

const windows=process.platform==="win32";
const checksum=bytes=>createHash("sha256").update(bytes).digest("hex");
const signal=()=>new AbortController().signal;
const item=bytes=>({url:"https://fixture.invalid/runtime",size:bytes.length,sha256:checksum(bytes)});
async function temp(t){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-install-audit-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}
async function idle(setup) {
  for(let i=0;i<500&&setup.state.busy;i++)await delay(20);
  assert.equal(setup.state.busy,false,"installer did not settle");
}
function stub(t,fn) {
  const previous=globalThis.fetch;
  globalThis.fetch=fn;
  t.after(()=>globalThis.fetch=previous);
}

test("installer rejects symlink, dangling symlink and hardlink partials before any fetch",{
  skip:windows?"symlink privileges differ on Windows":false,
},async t=>{
  const dir=await temp(t), other=path.join(dir,"unrelated"), part=path.join(dir,"archive.part");
  const data=Buffer.from("new-download"), missing=path.join(dir,"missing");
  await fs.writeFile(other,"KEEP");
  stub(t,()=>assert.fail("unsafe partial must not make a network request"));
  await fs.symlink(other,part);
  await assert.rejects(receive(item(data),part,signal(),()=>{}),/Unsafe runtime partial/);
  assert.equal(await fs.readFile(other,"utf8"),"KEEP");
  await fs.unlink(part);
  await fs.symlink(missing,part);
  await assert.rejects(receive(item(data),part,signal(),()=>{}),/Unsafe runtime partial/);
  await assert.rejects(fs.stat(missing));
  await fs.unlink(part);
  await fs.link(other,part);
  await assert.rejects(receive(item(data),part,signal(),()=>{}),/Unsafe runtime partial/);
  assert.equal(await fs.readFile(other,"utf8"),"KEEP");
});

test("replaced partial between lstat and fetch response cannot truncate an unrelated inode",{
  skip:windows?"symlink privileges differ on Windows":false,
},async t=>{
  const dir=await temp(t), part=path.join(dir,"archive.part"),
    original=path.join(dir,"saved-partial"), other=path.join(dir,"unrelated");
  const data=Buffer.from("updated download");
  await fs.writeFile(part,"old");
  await fs.writeFile(other,"KEEP");
  stub(t,async ()=>{
    await fs.rename(part,original);
    await fs.symlink(other,part);
    return new Response(data,{status:200});
  });
  await assert.rejects(receive(item(data),part,signal(),()=>{}));
  assert.equal(await fs.readFile(other,"utf8"),"KEEP");
  assert.equal(await fs.readFile(original,"utf8"),"old");
});

test("regular-file replacement between preflight and open is not truncated",async t=>{
  const dir=await temp(t), part=path.join(dir,"archive.part"), saved=path.join(dir,"old");
  const data=Buffer.from("updated download");
  await fs.writeFile(part,"old");
  stub(t,async ()=>{
    await fs.rename(part,saved);
    await fs.writeFile(part,"KEEP");
    return new Response(data,{status:200});
  });
  await assert.rejects(receive(item(data),part,signal(),()=>{}),/changed/);
  assert.equal(await fs.readFile(part,"utf8"),"KEEP");
  assert.equal(await fs.readFile(saved,"utf8"),"old");
});

test("cancelled runtime download preserves bytes and resumes exact offset",async t=>{
  const dir=await temp(t), p=path.join(dir,"archive.part"), bytes=Buffer.from("abcdefghijk");
  const cancel=new AbortController();
  stub(t,async ()=>new Response(new ReadableStream({
    start(stream){stream.enqueue(bytes.subarray(0,4));stream.enqueue(bytes.subarray(4));stream.close();}
  }),{status:200}));
  await assert.rejects(receive(item(bytes),p,cancel.signal,n=>{
    if(n===4)cancel.abort(Error("Cancelled"));
  }),/Cancelled/);
  assert.deepEqual(await fs.readFile(p),bytes.subarray(0,4));
  globalThis.fetch=async (_,opts)=>{
    assert.deepEqual(opts.headers,{Range:"bytes=4-"});
    return new Response(bytes.subarray(4),{status:206,headers:{"Content-Range":"bytes 4-10/11"}});
  };
  await receive(item(bytes),p,signal(),()=>{});
  assert.deepEqual(await fs.readFile(p),bytes);
});

test("genuine partial resumes exact 206 or safely restarts on 200",async t=>{
  const dir=await temp(t), p=path.join(dir,"archive.part"), data=Buffer.from("abcdefghijk");
  await fs.writeFile(p,data.subarray(0,4));
  stub(t,async (_,opts)=>{
    assert.deepEqual(opts.headers,{Range:"bytes=4-"});
    return new Response(data.subarray(4),{status:206,headers:{"Content-Range":"bytes 4-10/11"}});
  });
  const progress=[];
  await receive(item(data),p,signal(),n=>progress.push(n));
  assert.deepEqual(await fs.readFile(p),data);
  assert.equal(progress[0],4);assert.equal(progress.at(-1),data.length);
  await fs.writeFile(p,"old");
  globalThis.fetch=async (_,opts)=>{
    assert.deepEqual(opts.headers,{Range:"bytes=3-"});
    return new Response(data,{status:200});
  };
  await receive(item(data),p,signal(),()=>{});
  assert.deepEqual(await fs.readFile(p),data);
});

test("bad digest or oversized partial is retained, no automatic unlink",async t=>{
  const dir=await temp(t), p=path.join(dir,"archive.part"), data=Buffer.from("abc");
  await fs.writeFile(p,"xyz");
  stub(t,()=>assert.fail("complete partial is verified without network"));
  await assert.rejects(receive(item(data),p,signal(),()=>{}),/partial retained/);
  assert.equal(await fs.readFile(p,"utf8"),"xyz");
  await fs.writeFile(p,"longer");
  await assert.rejects(receive(item(data),p,signal(),()=>{}),/Unexpected partial size/);
  assert.equal(await fs.readFile(p,"utf8"),"longer");
});

async function audioTree(root){
  await fs.mkdir(path.join(root,"model_specs"),{recursive:true});
  await fs.writeFile(path.join(root,"model_specs","fixture.json"),JSON.stringify({family:"fixture"}));
  await fs.writeFile(path.join(root,"libggml-vulkan.so"),"abc");
  await fs.writeFile(path.join(root,"audiocpp_server"),
    "#!/bin/sh\nprintf '%s\\n' 'audio.cpp --model --backend'\n",{mode:0o755});
}
const options={
  kind:"audio",required:["audiocpp_server","libggml-vulkan.so","model_specs"],
  executable:"audiocpp_server",archives:[["audio","fixture-pin"]],
  marker:".guppy-runtime-v2.json",legacy:false,
};

test("runtime manifest catches same-size corruption, outdated digest and missing files",{
  skip:windows?"synthetic executable uses Linux shebang":false,
},async t=>{
  const dir=await temp(t);
  await audioTree(dir);
  const markerSha256=await markInstalled(dir,options);
  const receipts=[{root:await fs.realpath(dir),archives:options.archives,markerSha256}];
  assert.equal((await inspectRuntime(dir,options)).valid,false,"a local marker is not a trusted receipt");
  assert.equal((await inspectRuntime(dir,options,receipts)).provenance,"verified-archive");
  assert.equal((await inspectRuntime(dir,{...options,archives:[["audio","different"]]},receipts)).valid,false);
  const marker=path.join(dir,options.marker), original=await fs.readFile(marker);
  await fs.writeFile(marker,Buffer.concat([original,Buffer.from(" ")]));
  assert.equal((await inspectRuntime(dir,options,receipts)).valid,false);
  await fs.writeFile(marker,original);
  assert.equal((await inspectRuntime(dir,options,receipts)).valid,true);
  await fs.writeFile(path.join(dir,"libggml-vulkan.so"),"xyz");
  assert.equal((await inspectRuntime(dir,options,receipts)).valid,false);
  await fs.unlink(path.join(dir,"audiocpp_server"));
  assert.equal((await inspectRuntime(dir,options,receipts)).valid,false);
});

test("startup and plan never execute unmarked/forged binaries or write ownership markers",{
  skip:windows?"synthetic executable uses Linux shebang":false,
},async t=>{
  const root=await temp(t),runtime=path.join(root,"selected"),legacy=path.join(root,"legacy");
  const unused=path.join(root,"unused"), sentinel=path.join(root,"executed");
  const config={backend:"vulkan",components:{
    audio:{...item(Buffer.from("pinned audio")),files:options.required},
    ffmpeg:{...item(Buffer.from("pinned ffmpeg")),files:["package/ffmpeg"]},
  }};
  const group=key=>path.join(runtime,key+"-"+config.components[key].sha256.slice(0,12));
  await audioTree(group("audio"));await audioTree(path.join(legacy,"audio"));
  await fs.mkdir(path.join(group("ffmpeg"),"package"),{recursive:true});
  const fake=(help)=>"#!/bin/sh\nprintf ran >> "+JSON.stringify(sentinel)+"\nprintf '%s\\n' "+JSON.stringify(help)+"\n";
  const audioFake=fake("audio.cpp --model --backend"), ffFake=fake("ffmpeg version fixture");
  for(const file of [path.join(group("audio"),"audiocpp_server"),path.join(legacy,"audio/audiocpp_server")])
    await fs.writeFile(file,audioFake,{mode:0o755});
  for(const file of [path.join(group("ffmpeg"),"package/ffmpeg"),path.join(legacy,"ffmpeg")])
    await fs.writeFile(file,ffFake,{mode:0o755});
  const oldBin=process.env.DRAMA_BIN,oldURL=process.env.DRAMA_URL;
  delete process.env.DRAMA_BIN;delete process.env.DRAMA_URL;
  t.after(()=>{
    if(oldBin===undefined)delete process.env.DRAMA_BIN;else process.env.DRAMA_BIN=oldBin;
    if(oldURL===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=oldURL;
  });
  const settings=new Map([["runtime",{dir:unused}]]);
  const store={config:(key,value)=>{
    if(value!==undefined)assert.fail("planning must not write database settings");
    return settings.get(key);
  }};
  const create=()=>installer(root,{init:()=>assert.fail("unverified runtime must not init models")},store,null,{config,legacyRoot:legacy});
  stub(t,()=>assert.fail("planning must not fetch"));
  const setup=await create();
  assert.equal(setup.state.ready,false);
  assert.equal(setup.state.repair,true,"legacy is not automatically adopted");
  setup.action({action:"plan",dir:runtime,backend:"vulkan"});
  await idle(setup);
  assert.equal(setup.state.ready,false);assert.equal(setup.state.repair,true);
  assert.equal(setup.state.items.length,2);
  for(const dir of [group("audio"),group("ffmpeg"),legacy,path.join(legacy,"audio")])
    assert.ok(!(await fs.readdir(dir)).some(n=>n.includes("guppy-")&&n.endsWith(".json")));
  await assert.rejects(fs.stat(sentinel),{code:"ENOENT"});
  // Supply a forged marker that exactly describes the fake executables. Even
  // a syntactically valid claim of verified-archive cannot supply DB receipt.
  const paths={audio:["audiocpp_server","libggml-vulkan.so","model_specs/fixture.json"],ffmpeg:["package/ffmpeg"]};
  const markers=[];
  for(const key of ["audio","ffmpeg"]) {
    const files=[];
    for(const relative of paths[key]) {
      const bytes=await fs.readFile(path.join(group(key),relative));
      files.push({path:relative,type:"file",size:bytes.length,sha256:checksum(bytes)});
    }
    const file=path.join(group(key),options.marker),bytes=JSON.stringify({
      version:2,archives:[[key,config.components[key].sha256]],provenance:"verified-archive",files,
    });
    await fs.writeFile(file,bytes);markers.push([file,bytes]);
  }
  setup.action({action:"plan",dir:runtime,backend:"vulkan"});
  await idle(setup);
  assert.equal(setup.state.ready,false);assert.equal(setup.state.items.length,2);
  settings.set("runtime",{dir:runtime});
  assert.equal((await create()).state.ready,false,"forged marker must not be trusted at startup");
  for(const [file,bytes] of markers)assert.equal(await fs.readFile(file,"utf8"),bytes);
  await assert.rejects(fs.stat(sentinel),{code:"ENOENT"});
  assert.equal(process.env.DRAMA_BIN,undefined);
});

test("unsafe runtime symlink is rejected and failed publication restores old directory",{
  skip:windows?"symlink privileges differ on Windows":false,
},async t=>{
  const root=await temp(t),target=path.join(root,"installed"),stage=path.join(root,"stage");
  await audioTree(target);await audioTree(stage);
  const markerSha256=await markInstalled(stage,options);
  const receipts=[{root:await fs.realpath(stage),archives:options.archives,markerSha256}];
  await fs.unlink(path.join(stage,"audiocpp_server"));
  await fs.symlink(path.join(target,"audiocpp_server"),path.join(stage,"audiocpp_server"));
  assert.equal((await inspectRuntime(stage,options,receipts)).valid,false);
  // Fault inject publication after the first rename (old -> backup).
  let calls=0;
  assert.throws(()=>publishRuntime(stage,target,(a,b)=>{
    if(++calls===2)throw Error("simulated publication failure");
    return renameSync(a,b);
  }),/simulated publication failure/);
  assert.equal(await fs.readFile(path.join(target,"libggml-vulkan.so"),"utf8"),"abc");
  assert.ok((await fs.lstat(stage)).isDirectory());
});

test("corrupt existing runtime is repairable, verified synthetic archives publish without destroying old directories",{
  skip:windows?"synthetic archives use Linux executable fixtures":false,timeout:60000,
},async t=>{
  const root=await temp(t),runtime=path.join(root,"runtime"),emptyLegacy=path.join(root,"legacy");
  await fs.mkdir(runtime);await fs.mkdir(emptyLegacy);
  const sources=path.join(root,"sources"),audio=path.join(sources,"audio"),ff=path.join(sources,"ff");
  await audioTree(audio);
  const probeLog=path.join(root,"probe-log");
  const trustedScript=(help,key)=>"#!/bin/sh\nprintf "+JSON.stringify(key)+" >> "+JSON.stringify(probeLog)+"\nprintf '%s\\n' "+JSON.stringify(help)+"\n";
  await fs.writeFile(path.join(audio,"audiocpp_server"),trustedScript("audio.cpp --model --backend","audio"),{mode:0o755});
  await fs.mkdir(path.join(ff,"package"),{recursive:true});
  await fs.writeFile(path.join(ff,"package/ffmpeg"),trustedScript("ffmpeg version fixture","ffmpeg"),{mode:0o755});
  const archives={};
  for(const [key,source] of [["audio",audio],["ffmpeg",ff]]){
    const file=path.join(root,key+".tgz");
    execFileSync("tar",["-czf",file,"-C",source,"."]);
    archives[key]=await fs.readFile(file);
  }
  const config={backend:"vulkan",components:{
    audio:{...item(archives.audio),url:"https://fixture.invalid/audio",sha256:checksum(archives.audio),files:options.required},
    ffmpeg:{...item(archives.ffmpeg),url:"https://fixture.invalid/ffmpeg",sha256:checksum(archives.ffmpeg),files:["package/ffmpeg"]},
  }};
  const group=key=>path.join(runtime,key+"-"+config.components[key].sha256.slice(0,12));
  for (const key of ["audio","ffmpeg"]) {
    for(const relative of config.components[key].files) {
      const file=path.join(group(key),relative);
      if(relative==="model_specs")await fs.mkdir(file,{recursive:true});
      else {
        await fs.mkdir(path.dirname(file),{recursive:true});
        await fs.writeFile(file,"x");
      }
    }
  }
  const oldBin=process.env.DRAMA_BIN,oldURL=process.env.DRAMA_URL;
  delete process.env.DRAMA_BIN;delete process.env.DRAMA_URL;
  t.after(()=>{
    if(oldBin===undefined)delete process.env.DRAMA_BIN;else process.env.DRAMA_BIN=oldBin;
    if(oldURL===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=oldURL;
  });
  let initialized=0;
  const settings=new Map([["runtime",{dir:runtime}]]);
  const store={config:(key,value)=>value!==undefined ? settings.set(key,value) : settings.get(key)};
  const create=()=>installer(root,{init:async()=>initialized++},store,null,{config,legacyRoot:emptyLegacy});
  stub(t,async url=>{
    const key=url.split("/").at(-1);assert.ok(archives[key]);
    return new Response(archives[key],{status:200});
  });
  const setup=await create();
  assert.equal(setup.state.ready,false);
  assert.equal(setup.state.repair,true);
  await assert.rejects(fs.stat(probeLog),{code:"ENOENT"});
  setup.action({action:"plan",dir:runtime,backend:"vulkan"});
  await idle(setup);
  await assert.rejects(fs.stat(probeLog),{code:"ENOENT"});
  assert.equal(settings.has("runtime-receipts-v2"),false);
  setup.action({action:"install",dir:runtime,backend:"vulkan"});
  await idle(setup);
  assert.equal(setup.state.error,"");
  assert.equal(setup.state.ready,true);
  assert.equal(initialized,1);
  assert.equal(await fs.readFile(probeLog,"utf8"),"ffmpegaudio");
  const receipts=settings.get("runtime-receipts-v2");
  assert.equal(receipts.length,2);
  for(const receipt of receipts)
    assert.equal(checksum(await fs.readFile(path.join(receipt.root,options.marker))),receipt.markerSha256);
  const backups=(await fs.readdir(runtime)).filter(n=>n.includes(".old-"));
  assert.equal(backups.length,2);
  const oldAudio=backups.find(n=>n.startsWith("audio-"));
  assert.equal(await fs.readFile(path.join(runtime,oldAudio,"audiocpp_server"),"utf8"),"x");
  delete process.env.DRAMA_BIN;
  assert.equal((await create()).state.ready,true);
  assert.equal(await fs.readFile(probeLog,"utf8"),"ffmpegaudio","verified restart does not execute inspection probes");
  // A copy in a new selected directory is untrusted despite identical bytes.
  const copied=path.join(root,"copied");
  await fs.mkdir(copied);
  for(const key of ["audio","ffmpeg"])await fs.cp(group(key),path.join(copied,path.basename(group(key))),{recursive:true});
  settings.set("runtime",{dir:copied});delete process.env.DRAMA_BIN;
  assert.equal((await create()).state.ready,false);
  assert.equal(await fs.readFile(probeLog,"utf8"),"ffmpegaudio");
  settings.set("runtime",{dir:runtime});
  // Unchanged bytes and matching marker/receipt are insufficient if permission
  // changes prevent either verified executable from starting on POSIX.
  for(const [key,executable] of [["ffmpeg","package/ffmpeg"],["audio","audiocpp_server"]]) {
    const file=path.join(group(key),executable), before=checksum(await fs.readFile(file));
    await fs.chmod(file,0o644);
    delete process.env.DRAMA_BIN;
    const invalid=await create();
    assert.equal(checksum(await fs.readFile(file)),before);
    assert.equal(invalid.state.ready,false);
    assert.equal(invalid.state.repair,true);
    assert.match(invalid.state.error,/not executable/);
    assert.deepEqual(invalid.state.items.map(x=>x.key),[key]);
    await fs.chmod(file,0o755);
    delete process.env.DRAMA_BIN;
    assert.equal((await create()).state.ready,true);
  }
  await fs.writeFile(path.join(group("audio"),"libggml-vulkan.so"),"xyz");
  delete process.env.DRAMA_BIN;
  const repaired=await create();
  assert.equal(repaired.state.ready,false);
  assert.equal(repaired.state.repair,true);
  assert.ok(repaired.state.items.some(x=>x.key==="audio"));
});


test("runtime hash is abortable without modifying verified files or receipt marker",{
  skip:windows?"synthetic executable uses Linux shebang":false,timeout:10000,
},async t=>{
  const dir=await temp(t);
  await audioTree(dir);
  // Sparse fixture exercises multiple async fs reads without a model/DLL download.
  await fs.truncate(path.join(dir,"libggml-vulkan.so"),64*1024*1024);
  const markerSha256=await markInstalled(dir,options);
  const receipts=[{root:await fs.realpath(dir),archives:options.archives,markerSha256}];
  const controller=new AbortController();
  const pending=inspectRuntime(dir,options,receipts,controller.signal);
  setImmediate(()=>controller.abort(Error("cancel hash fixture")));
  await assert.rejects(pending,/cancel hash fixture/);
  assert.equal(checksum(await fs.readFile(path.join(dir,options.marker))),markerSha256);
  assert.equal((await inspectRuntime(dir,options,receipts)).valid,true);
});

test("explicit installation cancellation stops a running compatibility probe and retains verified archives",{
  skip:windows?"synthetic archive uses Linux shebang":false,timeout:15000,
},async t=>{
  const root=await temp(t),runtime=path.join(root,"runtime"),legacy=path.join(root,"legacy");
  const audio=path.join(root,"audio"),ff=path.join(root,"ff"),sentinel=path.join(root,"running-probe");
  await audioTree(audio);
  await fs.mkdir(path.join(ff,"package"),{recursive:true});
  await fs.writeFile(path.join(ff,"package/ffmpeg"),
    "#!/bin/sh\nprintf ran > "+JSON.stringify(sentinel)+"\nexec sleep 30\n",{mode:0o755});
  const archives={};
  for(const [key,source] of [["audio",audio],["ffmpeg",ff]]) {
    const file=path.join(root,key+".tgz");
    execFileSync("tar",["-czf",file,"-C",source,"."]);
    archives[key]=await fs.readFile(file);
  }
  const config={backend:"vulkan",components:{
    audio:{...item(archives.audio),url:"https://fixture.invalid/audio",files:options.required},
    ffmpeg:{...item(archives.ffmpeg),url:"https://fixture.invalid/ffmpeg",files:["package/ffmpeg"]},
  }};
  const oldBin=process.env.DRAMA_BIN,oldURL=process.env.DRAMA_URL;
  delete process.env.DRAMA_BIN;delete process.env.DRAMA_URL;
  t.after(()=>{
    if(oldBin===undefined)delete process.env.DRAMA_BIN;else process.env.DRAMA_BIN=oldBin;
    if(oldURL===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=oldURL;
  });
  const settings=new Map([["runtime",{dir:runtime}]]);
  const store={config:(key,value)=>value!==undefined?settings.set(key,value):settings.get(key)};
  const setup=await installer(root,{init:()=>assert.fail("cancelled installation must not initialize models")},store,null,{config,legacyRoot:legacy});
  stub(t,async url=>new Response(archives[url.split("/").at(-1)],{status:200}));
  setup.action({action:"install",dir:runtime,backend:"vulkan"});
  let started=false;
  for(let i=0;i<200&&setup.state.busy;i++) {
    started=await fs.stat(sentinel).then(()=>true,()=>false);
    if(started)break;
    await delay(20);
  }
  assert.ok(started,"probe did not start");
  const now=Date.now();
  setup.action({action:"cancel"});
  await idle(setup);
  assert.ok(Date.now()-now<2000,"cancel should not wait for probe timeout");
  assert.match(setup.state.error,/Cancelled/);
  assert.equal(setup.state.ready,false);
  assert.equal(settings.has("runtime-receipts-v2"),false);
  for(const key of ["audio","ffmpeg"]) {
    const part=path.join(runtime,config.components[key].sha256+".part");
    assert.deepEqual(await fs.readFile(part),archives[key]);
  }
  const entries=await fs.readdir(runtime);
  assert.equal(entries.length,2,"only resumable archives should remain");
});
