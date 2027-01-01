import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {DatabaseSync} from "node:sqlite";
import manifest from "../dependencies.json" with {type:"json"};

// Exercise the real app setup HTTP entry point, not just installer helpers.
test("GET setup and POST plan do not execute or adopt user-selected runtime files",{
  skip:process.platform!=="linux"?"Linux synthetic binary fixture":false,timeout:15000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-install-http-"));
  const data=path.join(root,"data"), sentinel=path.join(root,"unexpected-execution");
  let child;
  t.after(async()=>{
    if(child && child.exitCode===null && child.signalCode===null){
      child.kill();await once(child,"exit");
    }
    await fs.rm(root,{recursive:true,force:true});
  });
  const cfg=manifest.linux;
  const script=help=>"#!/bin/sh\nprintf ran > "+JSON.stringify(sentinel)+"\nprintf '%s\\n' "+JSON.stringify(help)+"\n";
  const dirs=[path.join(root,"startup"),path.join(root,"selected")];
  for(const dir of dirs)for(const [key,item] of Object.entries(cfg.components)) {
    const group=path.join(dir,key+"-"+item.sha256.slice(0,12));
    for(const relative of item.files) {
      const file=path.join(group,relative);
      if(relative==="model_specs"){
        await fs.mkdir(file,{recursive:true});
        await fs.writeFile(path.join(file,"fixture.json"),'{"family":"fixture"}');
      } else {
        await fs.mkdir(path.dirname(file),{recursive:true});
        const executable=relative==="audiocpp_server"||relative==="package/ffmpeg";
        await fs.writeFile(file,executable?script(key==="audio"?"audio.cpp --model --backend":"ffmpeg version fixture"):"fixture",{mode:executable?0o755:0o644});
      }
    }
  }
  await fs.mkdir(data);
  await fs.writeFile(path.join(data,"runtime.json"),JSON.stringify({dir:dirs[0]}));
  const listener=net.createServer();listener.listen(0,"127.0.0.1");await once(listener,"listening");
  const port=listener.address().port;await new Promise(r=>listener.close(r));
  const env={...process.env,PORT:String(port),STUDIO_DATA:data};
  delete env.DRAMA_BIN;delete env.DRAMA_URL;
  child=spawn(process.execPath,[fileURLToPath(new URL("../server.mjs",import.meta.url))],{env,stdio:["ignore","pipe","pipe"]});
  let logs="";child.stdout.on("data",b=>logs+=b);child.stderr.on("data",b=>logs+=b);
  const base="http://127.0.0.1:"+port, status=()=>fetch(base+"/api/install").then(r=>r.json());
  let state;
  for(let i=0;i<200;i++){
    if(child.exitCode!==null)assert.fail("server exited: "+logs);
    try{state=await status();break;}catch{await delay(30);}
  }
  assert.ok(state,"server did not start: "+logs);
  assert.equal(state.ready,false);assert.equal(state.repair,true);
  assert.match(await fetch(base+"/").then(r=>r.text()),/Checking components/);
  const res=await fetch(base+"/api/install",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"plan",dir:dirs[1],backend:cfg.backend})});
  assert.equal(res.status,200);state=await res.json();
  for(let i=0;i<200&&state.busy;i++){await delay(20);state=await status();}
  assert.equal(state.busy,false);assert.equal(state.ready,false);assert.equal(state.repair,true);
  assert.equal(state.dir,dirs[1]);assert.equal(state.items.length,2);
  await assert.rejects(fs.stat(sentinel),{code:"ENOENT"});
  for(const dir of dirs)for(const [key,item] of Object.entries(cfg.components)) {
    const group=path.join(dir,key+"-"+item.sha256.slice(0,12));
    assert.ok(!(await fs.readdir(group)).some(n=>n.startsWith(".guppy-")));
  }
  const db=new DatabaseSync(path.join(data,"guppy.db"),{readOnly:true});
  try{
    assert.equal(db.prepare("SELECT value FROM config WHERE key=?").get("runtime-receipts-v2"),undefined);
    assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM config WHERE key=?").get("runtime").value),{dir:dirs[0]});
  }finally{db.close();}
});
