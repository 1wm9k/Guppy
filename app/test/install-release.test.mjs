import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Readable} from "node:stream";
import {execFileSync} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../database.mjs";
import {installer} from "../install.mjs";
import manifest from "../dependencies.json" with {type:"json"};

// Optional actual release verification. No network or model download in tests.
// Pass the exact archives already obtained from dependencies.json.
const audio=process.env.GUPPY_TEST_INSTALL_AUDIO_ARCHIVE;
const ffmpeg=process.env.GUPPY_TEST_INSTALL_FFMPEG_ARCHIVE;
test("real pinned Linux runtime archives install, resume, repair and verify on restart",{
  skip:process.platform!=="linux"||!audio||!ffmpeg?"provide cached Linux release archives via GUPPY_TEST_INSTALL_*_ARCHIVE":false,
  timeout:120000,
},async t=>{
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),"guppy-real-installer-"));
  const runtime=path.join(root,"runtime"),legacy=path.join(root,"legacy"),data=path.join(root,"data");
  const cfg=manifest.linux, archive={audio:path.resolve(audio),ffmpeg:path.resolve(ffmpeg)};
  const fakeLog=path.join(root,"unverified-exec"), calls=[];
  const prevFetch=globalThis.fetch, oldBin=process.env.DRAMA_BIN, oldURL=process.env.DRAMA_URL;
  t.after(async()=>{
    globalThis.fetch=prevFetch;
    if(oldBin===undefined)delete process.env.DRAMA_BIN;else process.env.DRAMA_BIN=oldBin;
    if(oldURL===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=oldURL;
    await fsp.rm(root,{recursive:true,force:true});
  });
  delete process.env.DRAMA_BIN;delete process.env.DRAMA_URL;
  await fsp.mkdir(runtime);
  const group=key=>path.join(runtime,key+"-"+cfg.components[key].sha256.slice(0,12));
  await fsp.mkdir(group("audio"));
  await fsp.writeFile(path.join(group("audio"),"audiocpp_server"),
    "#!/bin/sh\necho BAD > "+JSON.stringify(fakeLog)+"\necho 'audio.cpp --model --backend'\n",{mode:0o755});
  const initial=await fsp.open(archive.ffmpeg,"r"), bytes=Buffer.alloc(1024*1024);
  try{assert.equal((await initial.read(bytes,0,bytes.length,0)).bytesRead,bytes.length);}finally{await initial.close();}
  await fsp.writeFile(path.join(runtime,cfg.components.ffmpeg.sha256+".part"),bytes);
  const store=database(data);store.config("runtime",{dir:runtime});
  globalThis.fetch=async (url,options)=>{
    const key=Object.keys(archive).find(k=>cfg.components[k].url===url);
    assert.ok(key,"unexpected URL");
    const start=Number(options?.headers?.Range?.match(/^bytes=(\d+)-$/)?.[1]||0),size=cfg.components[key].size;
    calls.push([key,start]);
    return new Response(Readable.toWeb(fs.createReadStream(archive[key],{start})),{
      status:start?206:200,headers:start?{"Content-Range":`bytes ${start}-${size-1}/${size}`}:{},
    });
  };
  let init=0;const create=()=>installer(root,{init:async()=>init++},store,null,{legacyRoot:legacy});
  const setup=await create();assert.equal(setup.state.ready,false);assert.equal(setup.state.repair,true);
  const started=Date.now();setup.action({action:"install",dir:runtime,backend:cfg.backend});
  for(let i=0;i<1000&&setup.state.busy;i++)await delay(100);
  assert.equal(setup.state.busy,false);assert.equal(setup.state.ready,true,setup.state.error);
  assert.equal(init,1);assert.equal(fs.existsSync(fakeLog),false);
  assert.deepEqual(calls,[["ffmpeg",1024*1024],["audio",0]]);
  const receipts=store.config("runtime-receipts-v2");assert.equal(receipts.length,2);
  assert.equal((await fsp.readdir(runtime)).filter(n=>n.includes(".old-")).length,1);
  const audioBinary=process.env.DRAMA_BIN, ffBinary=setup.state.ffmpeg;
  const version=execFileSync(audioBinary,["--version"],{cwd:path.dirname(audioBinary),env:{...process.env,LD_LIBRARY_PATH:path.dirname(audioBinary)},encoding:"utf8"}).trim();
  assert.match(version,/audio\.cpp 0\.9\.10-preview/);assert.match(version,/git: 0e4a6bba/);
  const ffVersion=execFileSync(ffBinary,["-version"],{encoding:"utf8"}).split("\n")[0];
  assert.match(ffVersion,/^ffmpeg version /);
  t.diagnostic(`Pinned downloads and extraction verified in ${Date.now()-started} ms; ${version}; ${ffVersion}`);
  globalThis.fetch=()=>assert.fail("verified startup must not fetch");
  delete process.env.DRAMA_BIN;assert.equal((await create()).state.ready,true);
  for(const [key,file] of [["audio",audioBinary],["ffmpeg",ffBinary]]){
    await fsp.chmod(file,0o644);delete process.env.DRAMA_BIN;
    const broken=await create();assert.equal(broken.state.ready,false);assert.equal(broken.state.repair,true);
    assert.deepEqual(broken.state.items.map(x=>x.key),[key]);assert.match(broken.state.error,/not executable/);
    await fsp.chmod(file,0o755);delete process.env.DRAMA_BIN;
    assert.equal((await create()).state.ready,true);
  }
});
