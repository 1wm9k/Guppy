import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createServer} from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {createHash} from "node:crypto";
import {database} from "../database.mjs";
import {DatabaseSync} from "node:sqlite";
import {pcmWave,turnAudio} from "../performance.mjs";
import {transcriptDetails} from "../asr.mjs";
import catalog from "../catalog.json" with {type:"json"};
const model=catalog.find(c=>c.family==="tinyasr"),engine=process.env.GUPPY_TEST_PACKAGE_ENGINE,source=process.env.GUPPY_TEST_ASR_MODEL,fixtures=process.env.GUPPY_TEST_ASR_SPEECH,tiny=process.env.GUPPY_TEST_PACKAGE_TINY;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function port(){const s=createServer().listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test("real TinyASR native file transcription, precise source and timestamps, explicit TTS switch",{
  skip:!engine||!source||!fixtures||!tiny?"set GUPPY_TEST_PACKAGE_ENGINE, GUPPY_TEST_ASR_MODEL, GUPPY_TEST_ASR_SPEECH and GUPPY_TEST_PACKAGE_TINY":false,timeout:180000,
},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-asr-actual-")),data=path.join(root,"data"),models=path.join(root,"models"),target=path.join(models,model.nativePackage.directory),primary=path.join(target,model.name),log=path.join(root,"requests.log");
  const src=path.resolve(source),tinyPath=path.join(root,"tiny-voca-orig.gguf");let app,logs="",base;
  t.after(async()=>{if(app&&app.exitCode===null&&app.signalCode===null){app.kill();await once(app,"exit");}await fs.rm(root,{recursive:true,force:true});});
  assert.equal(sha(await fs.readFile(src)),model.sha);await fs.mkdir(target,{recursive:true});await fs.copyFile(tiny,tinyPath);
  const fd=await fs.open(src,"r"),prefix=Buffer.alloc(1024*1024);try{assert.equal((await fd.read(prefix,0,prefix.length,0)).bytesRead,prefix.length);}finally{await fd.close();}await fs.writeFile(primary+".partial",prefix);
  database(data).config("model",{version:5,dir:models,pending:model.id,pendingDirectory:target,items:[],auto:false,idle:0,backend:"cpu",knownFamilies:[model.family]});
  const p=await port();let backend=await port();while(backend===p)backend=await port();base="http://127.0.0.1:"+p;
  app=spawn(process.execPath,["--import",fileURLToPath(new URL("./fixtures/asr-fetch.mjs",import.meta.url)),fileURLToPath(new URL("../server.mjs",import.meta.url))],{
    env:{...process.env,PORT:String(p),GUPPY_ENGINE_PORT:String(backend),STUDIO_DATA:data,DRAMA_URL:"",DRAMA_BIN:path.resolve(engine),GUPPY_TEST_ASR_MODEL:src,GUPPY_TEST_ASR_LOG:log,GUPPY_TEST_ASR_MUTATE_ONCE:path.join(root,"mutate-once"),GUPPY_TEST_ASR_INSTALLED:primary,GUPPY_TEST_ASR_DELAY:"300"},stdio:["ignore","pipe","pipe"],
  });app.stdout.on("data",b=>logs+=b);app.stderr.on("data",b=>logs+=b);
  async function req(endpoint,body){const r=await fetch(base+endpoint,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.headers.get("content-type")?.startsWith("audio/")?Buffer.from(await r.arrayBuffer()):r.json();}
  async function ready(phase="ready"){let s;for(let i=0;i<1200;i++){s=await req("/api/status");if(s.phase===phase&&!s.changing&&!s.pending)return s;if(phase!=="error"&&s.phase==="error")throw Error(s.error+"\n"+logs.slice(-1000));await delay(50);}throw Error("Timed out waiting for "+phase+": "+JSON.stringify(s));}
  const rows=async()=>(await fs.readFile(log,"utf8")).trim().split("\n").map(JSON.parse);
  async function transcribe(bytes,language,name,key){
    const draft=await req("/api/asr/upload",{name,audio:bytes.toString("base64")});assert.equal(draft.source.sha,sha(bytes));assert.deepEqual(await req("/asr-inputs/"+draft.source.id+".wav"),bytes);
    const range=await fetch(base+"/asr-inputs/"+draft.source.id+".wav",{headers:{Range:"bytes=2-10"}});assert.equal(range.status,206);assert.deepEqual(Buffer.from(await range.arrayBuffer()),bytes.subarray(2,11));
    assert.equal((await req("/api/asr/start",{modelKey:key,sourceId:draft.source.id,language})).draft.job.state,"running");
    // I05 cannot stage a model deletion or take a backup during a running
    // ASR operation. The fixture briefly holds the actual response.
    if(language==="en"&&name==="en.wav"){
      await assert.rejects(req("/api/model",{action:"delete",id:key,confirm:model.name,voiceIds:[]}),/Busy/);
      await assert.rejects(req("/api/backup",{}),/Busy/);
      assert.equal(sha(await fs.readFile(primary)),model.sha);
    }
    let state;for(let i=0;i<600;i++){state=await req("/api/asr");if(!["running","cancelling"].includes(state.draft.job.state))break;await delay(50);}
    assert.equal(state.draft.job.state,"ready",JSON.stringify(state.draft.job));const result=state.result;assert.equal(result.sourceId,draft.source.id);assert.equal(result.task,"asr");assert.equal(result.requestLanguage,language);assert.equal(result.modelKey,key);
    const last=(await rows()).filter(r=>r.asr).at(-1);assert.equal(last.status,200);assert.equal(last.asr.language,language);assert.equal(last.asr.bytes,bytes.length);assert.deepEqual(last.asr.options,{return_timestamps:true});
    assert.deepEqual(transcriptDetails(result),transcriptDetails(last.native));
    t.diagnostic(`${language}: ${JSON.stringify(result.text)}; timestamps words=${result.words?.length??"absent"}, segments=${result.segments?.length??"absent"}, native SR=${result.sample_rate??"absent"}; input SR=${turnAudio(bytes).rate}`);
    return result;
  }
  try{
    for(let i=0;i<200;i++){if(app.exitCode!==null)throw Error("App exited "+logs);if(await req("/api/install").then(x=>x.ready,()=>false))break;await delay(30);}
    assert.equal((await req("/api/status")).phase,"paused");await req("/api/model",{action:"download",id:model.id,path:models});let state=await ready();
    assert.equal(state.task,"asr");assert.equal(state.loadMethod,"package");assert.equal(state.packageId,model.nativePackage.id);assert.equal(state.gpu.backend,"cpu");const key=state.active;assert.equal(sha(await fs.readFile(primary)),model.sha);assert.equal(state.items.find(i=>i.id===key).file,primary);
    const requests=await rows();let offset=prefix.length;for(const {range} of requests.filter(r=>r.range)){assert.equal(range[0],offset);assert.ok(range[1]>=range[0]&&range[1]<model.size);offset=range[1]+1;}assert.equal(offset,model.size);const load=requests.find(r=>r.load).load;assert.equal(load.task,"asr");assert.equal(load.mode,"offline");assert.equal(load.package_id,model.nativePackage.id);assert.equal(load.path,undefined);
    const native=await fetch("http://127.0.0.1:"+backend+"/v1/models").then(x=>x.json());const actual=native.data.find(x=>x.loaded);assert.equal(actual.task,"asr");assert.equal(actual.mode,"offline");assert.equal(actual.path,primary);
    const output=[];for(const lang of ["en","ru","uk"]){const result=await transcribe(await fs.readFile(path.join(fixtures,lang+".wav")),lang,lang+".wav",key);assert.ok(result.text.trim());output.push(result);}
    assert.match(output[0].text.toLowerCase(),/test|record|hello|boat|river/);assert.match(output[1].text.toLowerCase(),/привет|тест|запис|лодк|рек/);assert.match(output[2].text.toLowerCase(),/привіт|тест|запис|човен|річ/);
    const silence=await transcribe(pcmWave(Buffer.alloc(32000*2),16000),"en","silence.wav",key);assert.equal(silence.text.trim(),"");
    const selected=await req("/api/asr/select",{id:output[0].id});assert.equal(selected.result.id,output[0].id);
    const sourceFile=path.join(data,"asr-inputs",selected.source.id+".wav"),original=await fs.readFile(sourceFile);await fs.writeFile(sourceFile,Buffer.concat([original.subarray(0,-1),Buffer.from([original.at(-1)^255])]));assert.equal((await fetch(base+"/asr-inputs/"+selected.source.id+".wav")).status,404);await fs.writeFile(sourceFile,original);await req("/api/asr/edit",{id:output[0].id,text:"Edited text"});assert.equal((await req("/api/asr")).result.text,output[0].text);assert.equal((await req("/api/asr")).result.editedText,"Edited text");assert.deepEqual((await req("/api/data")).takes,[]);
    await assert.rejects(req("/api/enqueue",{modelKey:key}),/Select a speech synthesis model/);await assert.rejects(req("/api/render",{modelKey:key,lines:[{text:"Hello"}]}),/Model not ready|Select a speech synthesis model/);
    // Actual response arrives, then the fixture changes the installed model
    // before Guppy sees it: no typed result may be committed by that run.
    const beforeCount=(await req("/api/asr")).recent.length;const tail=(await fs.readFile(src)).at(-1);
    await fs.writeFile(path.join(root,"mutate-once"),"one");await req("/api/asr/start",{modelKey:key,sourceId:selected.source.id,language:"en"});
    let failed;for(let i=0;i<200;i++){failed=await req("/api/asr");if(failed.draft.job.state==="error")break;await delay(20);}
    assert.equal(failed.draft.job.state,"error");assert.equal(failed.result.id,output[0].id);assert.equal(failed.recent.length,beforeCount);assert.equal((await req("/api/status")).phase,"error");
    const restored=await fs.open(primary,"r+");try{await restored.write(Buffer.from([tail]),0,1,model.size-1);}finally{await restored.close();}
    await req("/api/model",{action:"load",id:key});state=await ready();assert.equal(state.task,"asr");
    const old=await fs.open(primary,"r+");try{const bytes=Buffer.alloc(1);await old.read(bytes,0,1,model.size-1);await old.write(Buffer.from([bytes[0]^255]),0,1,model.size-1);await assert.rejects(req("/api/asr/start",{modelKey:key,sourceId:selected.source.id,language:"en"}),/Select and load/);assert.equal((await req("/api/status")).phase,"error");await old.write(bytes,0,1,model.size-1);}finally{await old.close();}
    await req("/api/model",{action:"use",path:tinyPath});state=await ready();assert.equal(state.task,"tts");assert.equal(state.family,"tiny_voca");
    await assert.rejects(req("/api/asr/start",{modelKey:key,sourceId:selected.source.id,language:"en"}),/Select and load/);
    const take=await req("/api/render",{lines:[{text:"The green boat is on the river.",voice:"M2"}],seed:347,modelKey:state.active});const speech=turnAudio(await req("/takes/"+take.id+".wav"));assert.ok(speech.pcm.some(x=>x!==0));assert.equal(take.family,"tiny_voca");assert.equal((await req("/api/asr")).result.editedText,"Edited text");
    // Explicit deletion of the now-inactive ASR weight is staged/committed by
    // I05. Its original recordings and typed transcripts are not derivatives
    // authorized for deletion, and survive with the TTS history.
    const removed=await req("/api/model",{action:"delete",id:key,confirm:model.name,voiceIds:[]});assert.equal(removed.removedModel,key);assert.deepEqual(removed.removedVoices,[]);await assert.rejects(fs.stat(primary),{code:"ENOENT"});
    const afterDeletion=await req("/api/asr");assert.equal(afterDeletion.result.id,output[0].id);assert.equal(afterDeletion.result.editedText,"Edited text");assert.deepEqual(await req("/asr-inputs/"+selected.source.id+".wav"),original);assert.equal((await req("/api/data")).takes[0].id,take.id);assert.equal((await req("/api/status")).recoveryPending,false);
    const backupPath=(await req("/api/backup",{})).path;assert.deepEqual(await fs.readFile(path.join(backupPath,"asr-inputs",selected.source.id+".wav")),original);assert.ok(await fs.stat(path.join(backupPath,"complete.txt")));
    const db=new DatabaseSync(path.join(backupPath,"guppy.db"),{readOnly:true});try{
      const saved=JSON.parse(db.prepare("SELECT value FROM media WHERE kind='transcripts' AND id=?").get(output[0].id).value);assert.equal(saved.text,output[0].text);assert.equal(saved.editedText,"Edited text");assert.equal(db.prepare("SELECT COUNT(*) AS n FROM deletion_journal").get().n,0);assert.equal(db.prepare("SELECT COUNT(*) AS n FROM media WHERE kind='asr-inputs'").get().n,4);
    }finally{db.close();}
    t.diagnostic("Pinned model resumed, native ASR package and actual CPU inference EN/RU/UK, silence, exact original retained and Range, true native sample offsets, pre/post-response altered weight rejected; explicit TTS switch produced speech; I05 busy deletion/backup refused, authorized model deletion retains ASR+TTS history, DB+WAV backup exact and no journal.");
  }catch(e){try{t.diagnostic((await fs.readFile(path.join(data,"audio.log"),"utf8")).slice(-3500));}catch{}t.diagnostic(logs.slice(-3000));throw e;}
});
