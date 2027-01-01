import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import {catalog,download} from "../download.mjs";
import {relativeParts,packageParts,nativeDescriptor,downloadDirectory,packageFile,
  verifyPackage,assertVerifiedFiles,loadManaged,pathOnlyError,checkLoaded,nativeBuild} from "../packages.mjs";
const tiny=catalog.find(c=>c.id==="tiny_voca-orig"),win=process.platform==="win32";
const hash=x=>createHash("sha256").update(x).digest("hex");
const signal=()=>new AbortController().signal;
async function temp(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-pkg-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
function part(name,data,relativePath){return {name,relativePath,size:data.length,sha:hash(data),url:"https://fixture.invalid/"+name};}
function stub(t,fn){const old=globalThis.fetch;globalThis.fetch=fn;t.after(()=>globalThis.fetch=old);}
function range(data,opts) {
  const match=opts.headers.Range.match(/^bytes=(\d+)-(\d+)$/);assert.ok(match);
  const start=+match[1],end=+match[2];
  return {start,end,response:new Response(data.subarray(start,end+1),{status:206,headers:{"Content-Range":`bytes ${start}-${end}/${data.length}`}})};
}

test("package paths are portable, nonescaping and case-unambiguous",()=>{
  for(const name of ["/a","C:/a","a\\b","a//b","../a","a/../b","a/./b","a/CON.txt","nul","COM1","a.","a ",".git/a","a.partial","a:test","a/"])assert.throws(()=>relativeParts(name),/Unsafe package path/);
  assert.deepEqual(relativeParts("PocketTTS-GGUF/english"),["PocketTTS-GGUF","english"]);
  assert.equal(catalog.every(c=>packageParts(c).at(-1)===c),true);
  const data=Buffer.from("fixture"),primary=part("primary.gguf",data);
  for(const [a,b] of [["A/a.bin","a/b.bin"],["a/file.bin","a/FILE.bin"],["a.bin","a.bin/child"]]) {
    assert.throws(()=>packageParts({...primary,assets:[part("a.bin",data,a),part("b.bin",data,b)]}),/Conflicting package paths/);
  }
  assert.deepEqual(nativeDescriptor(tiny),{id:"tiny_voca_orig",directory:"tiny-voca-GGUF"});
  assert.equal(nativeDescriptor({...tiny,id:"untrusted",nativePackage:{id:"bad",directory:"../bad"}}),null);
  assert.throws(()=>nativeDescriptor({...tiny,assets:[part("x.bin",data)]}),/manifest changed/);
});

test("new native folder, existing flat files and paused v4 destination are not relocated",async t=>{
  const dir=await temp(t),fresh=path.join(dir,"new"),old=path.join(dir,"old"),resume=path.join(dir,"resume");
  const chosen=downloadDirectory(tiny,fresh);
  assert.equal(chosen.dir,path.join(await fs.realpath(fresh),"tiny-voca-GGUF"));
  await fs.mkdir(old);await fs.writeFile(path.join(old,tiny.name+".partial"),"old bytes");
  assert.equal(downloadDirectory(tiny,old).dir,await fs.realpath(old));
  await fs.rename(path.join(old,tiny.name+".partial"),path.join(old,tiny.name));
  assert.equal(downloadDirectory(tiny,old).dir,await fs.realpath(old));
  assert.equal(downloadDirectory(tiny,resume,{resuming:true}).dir,await fs.realpath(resume));
  assert.equal(downloadDirectory(tiny,fresh,{resuming:true,pendingDirectory:chosen.dir}).dir,chosen.dir);
  assert.throws(()=>downloadDirectory(tiny,resume,{resuming:true,pendingDirectory:chosen.dir}),/Invalid pending package directory/);
});

test("symlinked package target and nested asset parents are rejected",{skip:win},async t=>{
  const dir=await temp(t),root=path.join(dir,"root"),outside=path.join(dir,"outside");
  await fs.mkdir(root);await fs.mkdir(outside);
  await fs.symlink(outside,path.join(root,"tiny-voca-GGUF"));
  assert.throws(()=>downloadDirectory(tiny,root),/Unsafe or missing native package directory/);
  await fs.symlink(outside,path.join(root,"embeddings"));
  assert.throws(()=>packageFile(root,"embeddings/a.bin",true),/Unsafe or missing native package directory/);
  assert.deepEqual(await fs.readdir(outside),[]);
});

test("multi-file nested download resumes sidecar then primary, reuses verified finals without replacement",async t=>{
  const dir=await temp(t),primary=Buffer.from("primary-GGUF-contents"),asset=Buffer.from("embedding-contents");
  const c={...part("primary.gguf",primary),assets:[part("alba.safetensors",asset,"embeddings/alba.safetensors")]};
  await fs.mkdir(path.join(dir,"embeddings"));
  const sidecar=path.join(dir,"embeddings/alba.safetensors"),file=path.join(dir,c.name);
  await fs.writeFile(sidecar+".partial",asset.subarray(0,4));
  await fs.writeFile(file+".partial",primary.subarray(0,7));
  const calls=[];
  stub(t,async (url,opts)=>{
    const isAsset=url.endsWith("alba.safetensors"),r=range(isAsset?asset:primary,opts);
    if(!isAsset)assert.deepEqual(await fs.readFile(sidecar),asset,"sidecar must be published before primary transfer");
    calls.push([isAsset?"asset":"primary",r.start]);return r.response;
  });
  const state={};assert.equal(await download(c,dir,state,signal()),file);
  assert.deepEqual(calls,[["asset",4],["primary",7]]);assert.deepEqual(await fs.readFile(file),primary);
  assert.equal(state.bytes,asset.length+primary.length);
  await assert.rejects(fs.stat(file+".partial"),{code:"ENOENT"});
  await assert.rejects(fs.stat(sidecar+".partial"),{code:"ENOENT"});
  globalThis.fetch=()=>assert.fail("verified existing finals must not fetch");
  assert.equal(await download(c,dir,{},signal()),file);
  await fs.writeFile(sidecar,Buffer.alloc(asset.length,7));
  await assert.rejects(download(c,dir,{},signal()),/SHA-256 mismatch/);
  assert.deepEqual(await fs.readFile(sidecar),Buffer.alloc(asset.length,7));
  assert.deepEqual(await fs.readFile(file),primary);
  await assert.rejects(verifyPackage(c,dir),/SHA-256 mismatch/);
  await fs.writeFile(sidecar,asset);
  const receipts=await verifyPackage(c,dir);
  assertVerifiedFiles({receipts});
  await fs.writeFile(sidecar,Buffer.alloc(asset.length,8));
  assert.throws(()=>assertVerifiedFiles({receipts}),/Package file changed/);
});

test("resume cleans only redundant verified hardlink after crash; distinct partial stays untouched",async t=>{
  const dir=await temp(t),data=Buffer.from("verified model"),c=part("model.gguf",data),file=path.join(dir,c.name);
  await fs.writeFile(file+".partial",data);await fs.link(file+".partial",file);
  assert.equal((await fs.stat(file)).nlink,2);
  stub(t,()=>assert.fail("crash-restart must verify locally"));
  assert.equal(await download(c,dir,{},signal()),file);
  assert.equal((await fs.stat(file)).nlink,1);
  await assert.rejects(fs.stat(file+".partial"),{code:"ENOENT"});
  await fs.unlink(file);await assert.rejects(fs.stat(file),{code:"ENOENT"});
  // An unrelated partial under the same staging filename is not owned by
  // the existing verified final, and must survive the same resume path.
  await fs.writeFile(file,data);await fs.writeFile(file+".partial","KEEP DISTINCT");
  assert.equal(await download(c,dir,{},signal()),file);
  assert.equal(await fs.readFile(file+".partial","utf8"),"KEEP DISTINCT");
});

test("invalid digest partial and arbitrary existing final remain untouched",async t=>{
  const dir=await temp(t),data=Buffer.from("pinned"),c=part("model.gguf",data),file=path.join(dir,c.name);
  stub(t,()=>assert.fail("complete partial/final is verified locally"));
  await fs.writeFile(file+".partial","WRONG!");
  await assert.rejects(download(c,dir,{},signal()),/SHA-256 mismatch/);
  assert.equal(await fs.readFile(file+".partial","utf8"),"WRONG!");
  await assert.rejects(fs.stat(file),{code:"ENOENT"});
  await fs.writeFile(file,"USER");
  await assert.rejects(download(c,dir,{},signal()),/Missing or incomplete package file/);
  assert.equal(await fs.readFile(file,"utf8"),"USER");
});

test("unsafe symlink and hardlink partials cannot modify unrelated bytes",{skip:win},async t=>{
  const dir=await temp(t),data=Buffer.from("content"),c=part("model.gguf",data),file=path.join(dir,c.name),other=path.join(dir,"user");
  await fs.writeFile(other,"KEEP");stub(t,()=>assert.fail("unsafe partial must not fetch"));
  await fs.symlink(other,file+".partial");
  await assert.rejects(download(c,dir,{},signal()),/Unsafe model partial/);
  await fs.unlink(file+".partial");await fs.link(other,file+".partial");
  await assert.rejects(download(c,dir,{},signal()),/Unsafe model partial/);
  await fs.unlink(file+".partial");await fs.symlink(other,file);
  await assert.rejects(download(c,dir,{},signal()),/Expected regular file/);
  assert.equal(await fs.readFile(other,"utf8"),"KEEP");
});

test("cancelled download retains exact bytes and resumes range",async t=>{
  const dir=await temp(t),data=Buffer.from("abcdefghijk"),c=part("model.gguf",data),file=path.join(dir,c.name),cancel=new AbortController();
  stub(t,async(_,opts)=>{
    assert.equal(opts.headers.Range,"bytes=0-10");
    return new Response(new ReadableStream({start(stream){stream.enqueue(data.subarray(0,4));setTimeout(()=>{cancel.abort(Error("cancel fixture"));stream.error(Error("cancel fixture"));},30);}}),{status:206,headers:{"Content-Range":"bytes 0-10/11"}});
  });
  await assert.rejects(download(c,dir,{},cancel.signal),/cancel fixture/);
  assert.deepEqual(await fs.readFile(file+".partial"),data.subarray(0,4));
  globalThis.fetch=async(_,opts)=>{assert.equal(opts.headers.Range,"bytes=4-10");return range(data,opts).response;};
  await download(c,dir,{},signal());assert.deepEqual(await fs.readFile(file),data);
});

test("native manager uses exact pinned health, root and capability; path fallback is narrow",async t=>{
  const dir=await temp(t),other=path.join(dir,"other");await fs.mkdir(other);
  const file=path.join(dir,"tiny.gguf");await fs.writeFile(file,"fixture");
  const native={id:"tiny_voca_orig",root:await fs.realpath(dir),file};
  const request={id:"guppy-a",family:"tiny_voca",task:"tts",path:file,mode:"offline",session_options:{}};
  const health={status:"ok",ui_management:true,version:"0.9.10-preview",git:"0e4a6bba"};
  const http=(status,message)=>Object.assign(Error(message),{status});
  const make=({h=health,root={models_root:native.root},status={data:[]},error,response}={})=>{
    const calls=[];
    return {calls,call:async (route,body)=>{
      calls.push({route,body});
      if(route==="/health")return h;
      if(route==="/v1/ui/models-root"){if(root instanceof Error)throw root;return root;}
      if(route==="/v1/ui/models/install-status"){if(status instanceof Error)throw status;return status;}
      if(route==="/v1/models/load"){if(body.package_id&&error)throw error;return response??{id:body.id,loaded:true};}
      assert.fail(route);
    }};
  };
  assert.ok(nativeBuild(health));assert.ok(!nativeBuild({...health,git:"wrong"}));
  let m=make();assert.deepEqual(await loadManaged(m.call,request,native),{method:"package",packageId:native.id});
  const sent=m.calls.at(-1).body;assert.equal(sent.package_id,native.id);assert.ok(!Object.hasOwn(sent,"path"));
  for(const options of [{h:{...health,git:"old"}},{root:http(404,"route not found")},{root:http(403,"UI model management is disabled")},{status:http(403,"UI model installation is disabled")},{error:http(500,"missing required json key: path")},{error:http(400,"path is required")}]) {
    m=make(options);assert.deepEqual(await loadManaged(m.call,request,native),{method:"path"});
    assert.deepEqual(m.calls.at(-1).body,request);
    assert.equal(m.calls.filter(c=>c.route==="/v1/models/load").length,options.error?2:1);
  }
  for(const options of [{root:{models_root:other}},{root:null},{status:null},{root:http(403,"access denied")},{error:http(404,"package is not installed: tiny_voca_orig")},{error:http(500,"Vocoder path is required")},{error:http(500,"OOM")},{error:http(400,"package tiny_voca_orig is for family tiny_voca")},{response:{id:"wrong",loaded:true}}]) {
    m=make(options);await assert.rejects(loadManaged(m.call,request,native));
    assert.ok(!m.calls.some(c=>c.route==="/v1/models/load"&&c.body.path));
  }
  m=make();await assert.rejects(loadManaged(m.call,request,native,()=>{throw Error("changed between verify and load");}),/changed between verify and load/);
  assert.ok(!m.calls.some(c=>c.route==="/v1/models/load"));
  assert.equal(pathOnlyError(http(500,"missing required json key: path")),true);
  assert.equal(pathOnlyError(http(404,"path is required")),false);
  const entry={...request,loaded:true};checkLoaded(entry,request);
  assert.throws(()=>checkLoaded({...entry,path:other},request),/Native loaded model mismatch/);
  assert.throws(()=>checkLoaded({...entry,family:"other"},request),/Native loaded model mismatch/);
  assert.throws(()=>checkLoaded({...entry,mode:"streaming"},request),/Native loaded model mismatch/);
});
