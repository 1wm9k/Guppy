import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {inspectEspeak,createEspeak,espeakCandidates,espeakPolicy,espeakChildEnv} from "../espeak.mjs";
const windows=process.platform==="win32";
async function temp(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-espeak-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return dir;}
async function layout(root,platform="linux") {
  const lib=path.join(root,platform==="win32"?"libespeak-ng.dll":"libespeak-ng.so.1"),data=path.join(root,"espeak-ng-data");
  await fs.mkdir(path.join(data,"lang/zle"),{recursive:true});
  const b=Buffer.alloc(128);
  if(platform==="linux"){Buffer.from([0x7f,69,76,70,2,1]).copy(b);b.writeUInt16LE(3,16);b.writeUInt16LE(62,18);}
  else{b.write("MZ");b.writeUInt32LE(64,60);b.write("PE\0\0",64);b.writeUInt16LE(0x8664,68);b.writeUInt16LE(0x2000,86);b.writeUInt16LE(0x20b,88);}
  await fs.writeFile(lib,b);
  for(const f of ["phontab","phondata","phonindex","ru_dict","lang/zle/ru"])await fs.writeFile(path.join(data,f),"fixture");
  return {library:lib,data};
}
function store(){const values=new Map(),writes=[];return {values,writes,config:(key,value)=>value!==undefined?(writes.push([key,value]),values.set(key,value)):values.get(key)};}

test("absent optional eSpeak never executes/installs and leaves model startup configuration alone",()=>{
  const s=store(),dep=createEspeak(s,{platform:"linux",arch:"x64",candidates:[]});
  assert.equal(dep.status().status,"missing");assert.equal(dep.detect().status,"missing");
  assert.throws(()=>dep.require(),/eSpeak-ng/);assert.deepEqual(s.writes,[]);
  const known=espeakCandidates("linux","x64",{PATH:"/malicious"});
  assert.ok(known.length>0&&known.every(c=>!c.library.includes("malicious")));
});

test("explicit paths with spaces/Cyrillic, detected vs synthesis proof, changed files invalidate readiness",async t=>{
  const dir=await temp(t),location=path.join(dir,"Тест eSpeak");await fs.mkdir(location);
  const pair=await layout(location),s=store(),dep=createEspeak(s,{platform:"linux",arch:"x64",candidates:[pair]});
  const checked=dep.require();assert.equal(dep.status().status,"detected");assert.deepEqual(s.writes,[]);
  // Header/data validation alone never runs arbitrary code or marks Ready.
  assert.equal(dep.detect().status,"detected");dep.ready(checked);assert.equal(dep.status().status,"ready");
  await fs.writeFile(path.join(pair.data,"ru_dict"),"changed");assert.equal(dep.matches(checked),false);assert.equal(dep.status().status,"detected");
  const next=dep.require();dep.error(next,"Missing symbols fixture");assert.equal(dep.status().status,"error");
  assert.equal(dep.status().reason,"ESPEAK_RUNTIME");
  dep.configure(pair.library,pair.data);assert.equal(dep.status().status,"detected");
  assert.deepEqual(s.values.get("espeak"),{library:await fs.realpath(pair.library),data:await fs.realpath(pair.data)});
  await assert.rejects(async()=>dep.configure(pair.library,""),/both library and data/);
  assert.ok(s.values.get("espeak").library);
  await fs.unlink(path.join(pair.data,"phontab"));assert.equal(dep.status().status,"error");assert.throws(()=>dep.require(),/data file/);
});

test("ELF/PE architecture and required Russian data are structural only, wrong paths rejected",async t=>{
  const root=await temp(t),linux=path.join(root,"linux"),win=path.join(root,"win");await fs.mkdir(linux);await fs.mkdir(win);
  const a=await layout(linux),b=await layout(win,"win32");
  assert.ok(inspectEspeak(a.library,a.data,{platform:"linux",arch:"x64"}).signature);
  assert.ok(inspectEspeak(b.library,b.data,{platform:"win32",arch:"x64"}).signature);
  assert.throws(()=>inspectEspeak(a.library,a.data,{platform:"linux",arch:"arm64"}),/architecture/);
  assert.throws(()=>inspectEspeak(b.library,b.data,{platform:"win32",arch:"arm64"}),/architecture/);
  assert.throws(()=>inspectEspeak(a.library,linux,{platform:"linux",arch:"x64"}),/espeak-ng-data/);
  await fs.unlink(path.join(a.data,"lang/zle/ru"));assert.throws(()=>inspectEspeak(a.library,a.data,{platform:"linux",arch:"x64"}),/Missing or unsafe data file/);
});

test("legitimate library symlink resolves canonical file, symlinked Russian data is rejected",{skip:windows},async t=>{
  const dir=await temp(t),pair=await layout(dir),real=pair.library+".1.52";
  await fs.rename(pair.library,real);await fs.symlink(real,pair.library);
  const value=inspectEspeak(pair.library,pair.data,{platform:"linux",arch:"x64"});assert.equal(value.library,real);
  await fs.unlink(path.join(pair.data,"ru_dict"));await fs.symlink(real,path.join(pair.data,"ru_dict"));
  assert.throws(()=>inspectEspeak(pair.library,pair.data,{platform:"linux",arch:"x64"}),/Missing or unsafe data file/);
});


test("Chotu requires English data, not Russian data; verification is scoped and env is child-only",async t=>{
  const dir=await temp(t),pair=await layout(dir),s=store(),dep=createEspeak(s,{platform:"linux",arch:"x64",candidates:[pair]});
  assert.ok(dep.require("ru"));assert.throws(()=>dep.require("en"),/eSpeak-ng/);
  await fs.mkdir(path.join(pair.data,"lang/gmw"),{recursive:true});
  for(const name of ["en_dict","lang/gmw/en","lang/gmw/en-US"])await fs.writeFile(path.join(pair.data,name),"fixture");
  await fs.unlink(path.join(pair.data,"ru_dict"));
  const value=dep.require("en");assert.equal(value.language,"en");assert.throws(()=>dep.require("ru"),/eSpeak-ng/);
  assert.equal(dep.configure(pair.library,pair.data,"en").espeak.status,"detected");
  assert.equal(dep.statuses().ru.status,"error");dep.ready(value);assert.equal(dep.statuses().en.status,"ready");
  const inherited={PATH:"existing",AUDIOCPP_ESPEAK_LIBRARY:"bad",AUDIOCPP_ESPEAK_DATA:"bad",audiocpp_espeak_library:"lowercase inherited"};
  assert.deepEqual(espeakPolicy("chotu_tts"),{language:"en",route:"environment"});
  assert.deepEqual(espeakPolicy("sanotts"),{language:"ru",route:"session"});
  assert.deepEqual(espeakPolicy("kale_tts"),{language:"en",route:"session",lazy:true});
  assert.deepEqual(espeakPolicy("kitten_tts"),{language:"en",route:"session"});
  assert.throws(()=>espeakPolicy("tiny_voca"));
  assert.deepEqual(espeakChildEnv(inherited,value,"environment"),{PATH:"existing",AUDIOCPP_ESPEAK_LIBRARY:value.library,AUDIOCPP_ESPEAK_DATA:value.data});
  assert.deepEqual(espeakChildEnv(inherited,value,"session"),{PATH:"existing"});
  assert.deepEqual(espeakChildEnv(inherited,null),inherited);
  assert.deepEqual(inherited,{PATH:"existing",AUDIOCPP_ESPEAK_LIBRARY:"bad",AUDIOCPP_ESPEAK_DATA:"bad",audiocpp_espeak_library:"lowercase inherited"});
  await fs.writeFile(path.join(pair.data,"en_dict"),"changed");assert.equal(dep.matches(value),false);assert.equal(dep.statuses().en.status,"detected");
  await fs.unlink(path.join(pair.data,"lang/gmw/en-US"));assert.throws(()=>dep.require("en"),/en-US/);
});


test("external engine configuration never inspects or forwards local eSpeak paths",async t=>{
  const {manager}=await import("../models.mjs"),dir=await temp(t),s=store(),old=process.env.DRAMA_URL;
  process.env.DRAMA_URL="http://127.0.0.1:1";
  try {
    const app=manager(dir,process.env.DRAMA_URL,"external-test",()=>{},s);
    await app.init();
    const status=await app.status();assert.equal(status.espeak.status,"external");assert.equal(status.espeakByLanguage,undefined);
    await assert.rejects(app.action({action:"espeak-settings",language:"en",library:"/untrusted/libespeak-ng.so.1",data:"/untrusted/espeak-ng-data"},false),/DRAMA_URL/);
    await assert.rejects(app.action({action:"espeak-detect",language:"en"},false),/DRAMA_URL/);
    assert.deepEqual(s.writes,[]);
  }finally{if(old===undefined)delete process.env.DRAMA_URL;else process.env.DRAMA_URL=old;}
});


test("same shared paths in English settings do not clear a Russian runtime failure; changing paths invalidates both",async t=>{
  const dir=await temp(t),first=path.join(dir,"first"),second=path.join(dir,"second");await fs.mkdir(first);await fs.mkdir(second);
  const a=await layout(first),b=await layout(second),s=store(),dep=createEspeak(s,{platform:"linux",arch:"x64",candidates:[]});
  for(const pair of [a,b]){
    await fs.mkdir(path.join(pair.data,"lang/gmw"),{recursive:true});
    for(const name of ["en_dict","lang/gmw/en","lang/gmw/en-US"])await fs.writeFile(path.join(pair.data,name),"fixture");
  }
  dep.configure(a.library,a.data,"ru");const ru=dep.require("ru");dep.error(ru,"Runtime fixture");
  assert.equal(dep.configure(a.library,a.data,"en").changed,false);
  assert.equal(dep.statuses().ru.status,"error");assert.equal(dep.statuses().en.status,"detected");
  assert.equal(dep.configure(b.library,b.data,"en").changed,true);assert.equal(dep.matches(ru),false);
  assert.equal(dep.statuses().ru.status,"detected");assert.equal(dep.statuses().en.status,"detected");
  // Even when English is missing before and after clearing manual paths,
  // changing a valid, previously configured Russian installation is visible.
  await fs.unlink(path.join(b.data,"en_dict"));const previous=dep.require("ru");
  assert.equal(dep.configure("","","en").changed,true);assert.equal(dep.matches(previous),false);
});


test("Kokoro dependency group requires every supported dynamic locale without invalidating unrelated English/Russian files",async t=>{
  const dir=await temp(t),pair=await layout(dir),s=store(),dep=createEspeak(s,{platform:"linux",arch:"x64",candidates:[pair]});
  for(const name of ["lang/gmw","lang/inc","lang/roa"])await fs.mkdir(path.join(pair.data,name),{recursive:true});
  for(const name of ["en_dict","lang/gmw/en","lang/gmw/en-US","es_dict","lang/roa/es","fr_dict","lang/roa/fr","hi_dict","lang/inc/hi","it_dict","lang/roa/it","pt_dict","lang/roa/pt-BR"])await fs.writeFile(path.join(pair.data,name),"fixture");
  assert.deepEqual(espeakPolicy("kokoro_tts"),{language:"kokoro",route:"environment",lazy:true});
  const en=dep.require("en"),ru=dep.require("ru"),kokoro=dep.require("kokoro");
  dep.ready(en);assert.equal(dep.statuses().en.status,"ready");assert.equal(dep.statuses().kokoro.status,"detected");
  await fs.unlink(path.join(pair.data,"lang/roa/fr"));assert.equal(dep.matches(kokoro),false);assert.equal(dep.matches(en),true);assert.equal(dep.matches(ru),true);
  assert.throws(()=>dep.require("kokoro"),/eSpeak-ng/);assert.equal(dep.statuses().en.status,"ready");
  await fs.writeFile(path.join(pair.data,"lang/roa/fr"),"fixture");assert.equal(dep.configure(pair.library,pair.data,"kokoro").espeak.status,"detected");
  const value=dep.require("kokoro");assert.deepEqual(espeakChildEnv({PATH:"existing",AUDIOCPP_ESPEAK_LIBRARY:"bad",AUDIOCPP_ESPEAK_DATA:"bad"},value,"environment"),{PATH:"existing",AUDIOCPP_ESPEAK_LIBRARY:value.library,AUDIOCPP_ESPEAK_DATA:value.data});
});
