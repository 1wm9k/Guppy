import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { fork, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// No shell, user filename, external server or inherited model/runtime override.
// This short-lived worker also owns the deadline and cleanup if Guppy exits.
// An independently armed POSIX guardian owns the dedicated process group if
// this intermediary itself is killed. Guppy retains the scratch receipts.
const fail=code=>Object.assign(Error(code),{code});
const win=process.platform==="win32";
const workerFile=fileURLToPath(import.meta.url);
const noFollow=win?0:(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0);
const stat=file=>fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
const same=(a,b)=>!!a&&!!b&&["dev","ino","size","mtimeNs","ctimeNs","nlink","mode"].every(k=>a[k]===b[k]);
const samePath=(a,b)=>win?path.normalize(a).toLowerCase()===path.normalize(b).toLowerCase():a===b;
const regular=(file,limit)=>{const s=stat(file);if(!s?.isFile()||s.isSymbolicLink()||s.size<0n||s.size>BigInt(limit)||!samePath(fs.realpathSync(file),file))throw fail("changed");return s;};
export function quickChildEnv(dir){
  const env={};for(const key of ["PATH","Path","SystemRoot","SYSTEMROOT","WINDIR","TEMP","TMP","TMPDIR","HOME","USERPROFILE","LANG","LC_ALL"])if(typeof process.env[key]==="string")env[key]=process.env[key];
  if(!win)env.LD_LIBRARY_PATH=dir;return env;
}
async function hashReceipt(file,expected,size,limit,signal){
  const before=regular(file,limit);if(size!==undefined&&before.size!==BigInt(size))throw fail("changed");
  const handle=await fsp.open(file,fs.constants.O_RDONLY|noFollow);
  try{const hash=createHash("sha256"),buffer=Buffer.alloc(1024*1024);let pos=0;
    if(!same(before,await handle.stat({bigint:true})))throw fail("changed");
    while(pos<Number(before.size)){signal.throwIfAborted();const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,Number(before.size)-pos),pos);if(!bytesRead)throw fail("changed");hash.update(buffer.subarray(0,bytesRead));pos+=bytesRead;}
    if(hash.digest("hex")!==expected||!same(before,await handle.stat({bigint:true}))||!same(before,regular(file,limit)))throw fail("changed");return before;
  }finally{await handle.close();}
}
function runChild(cli,args,{signal,timeout,cwd,version=false}){
  signal.throwIfAborted();return new Promise((resolve,reject)=>{
    const child=spawn(cli,args,{cwd,env:quickChildEnv(cwd),windowsHide:true,stdio:["ignore",version?"pipe":"ignore","inherit"]});
    let output="",reason;const kill=code=>{reason??=code;try{child.kill("SIGKILL");}catch{}};
    const abort=()=>kill(signal.reason?.code==="failed"?"failed":"cancelled"),timer=setTimeout(()=>kill("timeout"),timeout);
    signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();
    child.stdout?.on("data",data=>{if(reason)return;output+=data.toString("utf8");if(output.length>16384)kill("runtime");});
    child.once("error",()=>{reason??="runtime";});
    child.once("close",code=>{clearTimeout(timer);signal.removeEventListener("abort",abort);if(reason||code!==0)reject(fail(reason||"failed"));else resolve(output);});
  });
}
function readText(file){
  let before;try{before=regular(file,16000);if(before.nlink!==1n)throw Error();}catch{throw fail("invalid-result");}
  const fd=fs.openSync(file,fs.constants.O_RDONLY|noFollow);
  try{if(!same(before,fs.fstatSync(fd,{bigint:true})))throw fail("changed");const bytes=fs.readFileSync(fd);if(!same(before,fs.fstatSync(fd,{bigint:true}))||!same(before,regular(file,16000)))throw fail("changed");
    let text;try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes).trim();}catch{throw fail("invalid-result");}
    if(text.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))throw fail("invalid-result");return {text,receipt:before};
  }finally{fs.closeSync(fd);}
}
// Guppy creates only empty, exclusively-owned files before passing their
// stable identities to the worker. Private WAV bytes are written by the
// worker only after it has the same receipts and its guardian is armed.
const identity=s=>({dev:s.dev,ino:s.ino});
const owned=(receipt,s)=>!!receipt&&!!s&&s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&receipt.dev===s.dev&&receipt.ino===s.ino;
const ownsDir=scratch=>{const current=stat(scratch.dir);return !!current&&current.isDirectory()&&!current.isSymbolicLink()&&current.dev===scratch.owner.dev&&current.ino===scratch.owner.ino&&(win||(current.mode&0o077n)===0n)&&samePath(fs.realpathSync(scratch.dir),scratch.dir);};
const scratchFile=(scratch,key)=>path.join(scratch.dir,key==="input"?"input.wav":"result.txt");
function ownedFile(scratch,key,limit){
  if(!ownsDir(scratch))throw fail("changed");const file=scratchFile(scratch,key),s=regular(file,limit);
  if(!owned(scratch[key],s))throw fail("changed");return s;
}
export function createQuickScratch(){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"guppy-voice-asr-"))),scratch={dir,owner:identity(stat(dir))};
  try{
    if(!ownsDir(scratch))throw fail("scratch");
    for(const key of ["input","output"]){const fd=fs.openSync(scratchFile(scratch,key),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|noFollow,0o600);try{const s=fs.fstatSync(fd,{bigint:true});scratch[key]=identity(s);if(!owned(scratch[key],s))throw fail("scratch");}finally{fs.closeSync(fd);}}
    return scratch;
  }catch(e){try{cleanupQuickScratch(scratch);}catch{throw fail("cleanup");}throw e;}
}
// Only remove exact private file/directory identities, never a renamed or
// replaced path, a link, an unknown directory entry or a recursive tree.
export function cleanupQuickScratch(scratch){
  if(!stat(scratch.dir))return;
  if(!ownsDir(scratch))throw fail("cleanup");let problem=false;
  for(const key of ["input","output"]){
    try{const file=scratchFile(scratch,key),info=stat(file);if(!info)continue;
      if(!owned(scratch[key],info)||!samePath(fs.realpathSync(file),file)||!ownsDir(scratch)||!same(info,stat(file)))throw fail("cleanup");fs.unlinkSync(file);
    }catch{problem=true;}
  }
  if(problem||!ownsDir(scratch)||fs.readdirSync(scratch.dir).length)throw fail("cleanup");
  fs.rmdirSync(scratch.dir);
}
// Retain the original inodes in the live POSIX supervisor. An absent path
// alone is not evidence that a worker removed the private upload: a directory
// or file could have been renamed. Link counts on these exact descriptors
// distinguish actual unlinks without searching for or deleting moved paths.
export function retainQuickScratch(scratch){
  if(win)return {unlinked:()=>true,close:()=>{}};
  const fds=[];const close=()=>{for(const fd of fds.splice(0))fs.closeSync(fd);};
  try{
    if(!ownsDir(scratch))throw fail("changed");
    const dir=fs.openSync(scratch.dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|noFollow);fds.push(dir);
    const d=fs.fstatSync(dir,{bigint:true});if(!d.isDirectory()||d.dev!==scratch.owner.dev||d.ino!==scratch.owner.ino)throw fail("changed");
    for(const key of ["input","output"]){const before=ownedFile(scratch,key,0),fd=fs.openSync(scratchFile(scratch,key),fs.constants.O_RDONLY|noFollow);fds.push(fd);if(!same(before,fs.fstatSync(fd,{bigint:true})))throw fail("changed");}
    return {unlinked:()=>fds.length===3&&fds.every(fd=>fs.fstatSync(fd,{bigint:true}).nlink===0n),close};
  }catch(e){close();throw e;}
}
function writeInput(scratch,audio){
  const before=ownedFile(scratch,"input",25000000);if(before.size!==0n)throw fail("changed");
  const file=scratchFile(scratch,"input"),fd=fs.openSync(file,fs.constants.O_WRONLY|noFollow);
  try{if(!same(before,fs.fstatSync(fd,{bigint:true})))throw fail("changed");fs.writeFileSync(fd,audio);
    const after=fs.fstatSync(fd,{bigint:true});if(after.size!==BigInt(audio.length)||!same(after,ownedFile(scratch,"input",25000000)))throw fail("changed");return after;
  }finally{fs.closeSync(fd);}
}
export async function cliTranscript({cli,cliSha,model,modelSha,modelSize,audio,language,threads=4,scratch},signal){
  if(typeof cli!=="string"||typeof model!=="string"||!path.isAbsolute(cli)||!path.isAbsolute(model)||! /^[a-f0-9]{64}$/.test(cliSha||"")||! /^[a-f0-9]{64}$/.test(modelSha||"")||!Number.isSafeInteger(modelSize)||modelSize<1||modelSize>50_000_000||!Buffer.isBuffer(audio)||!audio.length||audio.length>25_000_000||!["ru","en","uk"].includes(language)||!Number.isInteger(threads)||threads<1||threads>4)throw fail("invalid-input");
  if(!ownsDir(scratch))throw fail("scratch");
  const cliReceipt=await hashReceipt(cli,cliSha,undefined,256*1024*1024,signal),modelReceipt=await hashReceipt(model,modelSha,modelSize,50_000_000,signal),cwd=path.dirname(cli);
  const ensure=()=>{signal.throwIfAborted();if(!same(cliReceipt,regular(cli,256*1024*1024))||!same(modelReceipt,regular(model,50_000_000)))throw fail("changed");};
  ensure();const version=await runChild(cli,["--version"],{signal,cwd,timeout:5000,version:true});
  if(!/audio\.cpp 0\.9\.10-preview(?:\r?\n|$)/.test(version)||!/^git: 0e4a6bba(?:947490b0637ea70296db5a4ac474db5a)?(?:\s|$)/m.test(version)||!/^backends:.*\bcpu\b/m.test(version))throw fail("runtime");
  ensure();const input=scratchFile(scratch,"input"),output=scratchFile(scratch,"output"),inputReceipt=writeInput(scratch,audio);
  if(ownedFile(scratch,"output",16000).size!==0n)throw fail("changed");
  ensure();await runChild(cli,["--task","asr","--family","tinyasr","--model",model,"--backend","cpu","--mode","offline","--threads",String(threads),"--audio",input,"--language",language,"--text-out",output],{signal,cwd,timeout:60000});
  ensure();if(!same(inputReceipt,ownedFile(scratch,"input",25000000)))throw fail("changed");
  // The immutable exact upload is the reference, not a second media owner.
  if(!same(inputReceipt,await hashReceipt(input,createHash("sha256").update(audio).digest("hex"),audio.length,25_000_000,signal)))throw fail("changed");
  const outputReceipt=ownedFile(scratch,"output",16000),item=readText(output);
  if(!same(outputReceipt,item.receipt))throw fail("changed");signal.throwIfAborted();return item.text;
}

// The forked POSIX worker is a fresh session/group leader (detached=true).
// Its guardian is non-detached and therefore still a member of that exact
// group after the worker dies. Only the guardian ever signals the group,
// while anchored inside it, so no PID recovery guess or PID reuse window.
// It arms before either version or transcription child can start.
function guardianEntry(){
  let group,armed=false;const die=()=>{if(armed){try{process.kill(-group,"SIGKILL");}catch{}}process.exit(1);};
  process.on("disconnect",die);
  process.on("message",msg=>{
    if(msg?.type==="disarm"&&armed){armed=false;process.off("disconnect",die);process.disconnect();return;}
    if(armed||msg?.type!=="arm"||win||!Number.isSafeInteger(msg.group)||msg.group<=1||msg.group!==process.ppid)return die();
    if(process.platform==="linux"){
      // /proc/self/stat pgrp (5), session (6). The command name may contain
      // spaces/parentheses; split strictly after its last closing paren.
      try{const raw=fs.readFileSync("/proc/self/stat","utf8"),fields=raw.slice(raw.lastIndexOf(")")+2).split(" ");if(Number(fields[2])!==msg.group||Number(fields[3])!==msg.group)return die();}catch{return die();}
    }
    group=msg.group;armed=true;
    process.send({type:"armed"},error=>{if(error)die();});
  });
}
async function armGuardian(ctl){
  if(win)return null;
  const guard=fork(workerFile,["guardian"],{execArgv:[],serialization:"advanced",stdio:["ignore","ignore","inherit","ipc"],env:quickChildEnv(process.cwd()),windowsHide:true});
  let stopping=false,armed=false;
  const closed=new Promise(resolve=>guard.once("close",()=>{if(!stopping&&!ctl.signal.aborted)ctl.abort(fail("failed"));resolve();}));
  const stop=async()=>{stopping=true;let timer;try{
    if(guard.connected&&armed)guard.send({type:"disarm"},()=>{});
    else if(guard.exitCode===null&&guard.signalCode===null)guard.kill("SIGKILL");
    timer=setTimeout(()=>{if(guard.exitCode===null&&guard.signalCode===null)guard.kill("SIGKILL");},3000);await closed;
  }finally{clearTimeout(timer);}};
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish(fail("failed")),3000);
      const finish=err=>{clearTimeout(timer);guard.off("message",ready);guard.off("error",finish);guard.off("exit",exited);err?reject(err):resolve();};
      const ready=msg=>{if(msg?.type!=="armed")return finish(fail("failed"));armed=true;finish();};
      const exited=()=>finish(fail("failed"));guard.on("message",ready);guard.once("error",finish);guard.once("exit",exited);
      guard.send({type:"arm",group:process.pid},err=>{if(err)finish(err);});
    });
    ctl.signal.throwIfAborted();return stop;
  }catch(e){await stop();throw e;}
}

// IPC only, one invocation. A Guppy crash disconnects this owner; the CLI
// is cancelled/reaped and scratch is removed even without the parent.
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url&&process.send){
  if(process.argv[2]==="guardian")guardianEntry();
  else{
    const ctl=new AbortController();let started=false;const cancel=()=>ctl.abort(fail("cancelled"));
    const idle=setTimeout(()=>{if(!started)process.exit(1);},10000);
    process.on("disconnect",()=>{cancel();if(!started)process.exit(1);});
    for(const name of ["SIGINT","SIGTERM","SIGHUP"])process.on(name,()=>{cancel();if(!started)process.exit(1);});
    process.on("message",async msg=>{
      if(msg?.type==="cancel"){cancel();return;}
      if(started||msg?.type!=="run")return;started=true;clearTimeout(idle);
      let reply,stop;
      try{stop=await armGuardian(ctl);reply={text:await cliTranscript(msg.job,ctl.signal)};}
      catch(e){reply={error:["cancelled","timeout","runtime","changed","invalid-result","invalid-input","scratch","cleanup","failed"].includes(e?.code)?e.code:ctl.signal.aborted?"cancelled":"failed"};}
      finally{try{cleanupQuickScratch(msg.job.scratch);}catch{reply={error:"cleanup"};}if(stop)await stop();}
      if(process.connected)process.send(reply,()=>{if(process.connected)process.disconnect();});
    });
  }
}
