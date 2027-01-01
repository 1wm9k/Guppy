import fs from "node:fs";
import path from "node:path";

// Optional external dependency. Discovery reads paths/header metadata only;
// it never executes the CLI, dlopens a library, modifies PATH or installs OS
// packages. Ready means the selected model actually synthesized through audio.cpp.
const lstat=file=>fs.lstatSync(file,{throwIfNoEntry:false});
const same=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
const receipt=stat=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs];
const failure=(reason,detail)=>Object.assign(Error("eSpeak-ng: "+detail),{code:"ESPEAK_"+reason});
const requiredData=["phontab","phondata","phonindex"];
const englishData=["en_dict","lang/gmw/en","lang/gmw/en-US"];
// Kokoro's seven dynamic eSpeak locales share one separately installed data
// directory. Chinese uses embedded G2P, Japanese requires other resources.
const languageData={ru:["ru_dict","lang/zle/ru"],en:englishData,
  kokoro:[...englishData,"es_dict","lang/roa/es","fr_dict","lang/roa/fr","hi_dict","lang/inc/hi","it_dict","lang/roa/it","pt_dict","lang/roa/pt-BR"]};
export const espeakGroups=Object.freeze(Object.keys(languageData));
// Only these verified family routes may consume the external dependency.
export function espeakPolicy(family) {
  if(family==="sanotts")return {language:"ru",route:"session"};
  if(family==="chotu_tts")return {language:"en",route:"environment"};
  if(family==="kale_tts")return {language:"en",route:"session",lazy:true};
  if(family==="kokoro_tts")return {language:"kokoro",route:"environment",lazy:true};
  if(family==="kitten_tts")return {language:"en",route:"session"};
  throw Error("Unsupported eSpeak dependency route");
}
export function espeakChildEnv(env,dependency,route) {
  const childEnv={...env};
  if(dependency){
    // Windows environment names are case-insensitive even in a plain object
    // passed to spawn; remove every inherited spelling before setting paths.
    for(const key of Object.keys(childEnv))if(["AUDIOCPP_ESPEAK_LIBRARY","AUDIOCPP_ESPEAK_DATA"].includes(key.toUpperCase()))delete childEnv[key];
    if(route==="environment") {
      childEnv.AUDIOCPP_ESPEAK_LIBRARY=dependency.library;
      childEnv.AUDIOCPP_ESPEAK_DATA=dependency.data;
    } else if(route!=="session")throw Error("Unsupported eSpeak dependency route");
  }
  return childEnv;
}

function absolute(value) {return typeof value==="string"&&value.length<=2048&&path.isAbsolute(value)&&!value.includes("\0");}
function canonical(value,reason,description) {
  if(!absolute(value))throw failure(reason,description+": use an absolute path");
  try{return fs.realpathSync(value);}catch{throw failure(reason,description+": "+value);}
}
function regular(file,reason,description) {
  const info=lstat(file);
  if(!info?.isFile()||info.isSymbolicLink()||info.size<=0)throw failure(reason,description+": "+file);
  return info;
}
function platformName(file,platform) {
  const name=path.basename(file);
  return platform==="win32"?/^(?:lib)?espeak-ng\.dll$/i.test(name):platform==="linux"?/^libespeak-ng\.so(?:\.\d+)*$/.test(name):false;
}
function architecture(file,info,platform,arch) {
  // Bounded ELF/PE architecture check, not an assertion that symbols or
  // runtime dependencies work. Those are tested by the actual engine load.
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(platform==="win32"?0:fs.constants.O_NOFOLLOW||0));
  try{
    const opened=fs.fstatSync(fd);
    if(!same(info,opened))throw failure("CHANGED","Library changed");
    const b=Buffer.alloc(Math.min(info.size,64*1024)),n=fs.readSync(fd,b,0,b.length,0);
    let valid=false;
    if(platform==="linux"&&n>=20&&b.subarray(0,4).equals(Buffer.from([0x7f,69,76,70]))&&b[4]===2&&b[5]===1) {
      const machine=arch==="x64"?62:arch==="arm64"?183:0;
      valid=machine!==0&&b.readUInt16LE(16)===3&&b.readUInt16LE(18)===machine;
    } else if(platform==="win32"&&n>=64&&b.toString("ascii",0,2)==="MZ") {
      const at=b.readUInt32LE(60),machine=arch==="x64"?0x8664:arch==="arm64"?0xaa64:0;
      valid=machine!==0&&at>=64&&at+26<=n&&b.toString("ascii",at,at+4)==="PE\0\0"&&
        b.readUInt16LE(at+4)===machine&&!!(b.readUInt16LE(at+22)&0x2000)&&b.readUInt16LE(at+24)===0x20b;
    }
    if(!valid)throw failure("ARCH","Unsupported eSpeak-ng library architecture: "+file);
    if(!same(opened,fs.fstatSync(fd))||!same(opened,lstat(file)))throw failure("CHANGED","Library changed");
  }finally{fs.closeSync(fd);}
}
function dataFile(root,relative) {
  let file=root;
  const parts=relative.split("/");
  for(const [index,part] of parts.entries()) {
    file=path.join(file,part);
    if(index<parts.length-1) {
      const info=lstat(file);
      if(!info?.isDirectory()||info.isSymbolicLink())throw failure("DATA","Missing or unsafe data file: "+relative);
    }
  }
  return [file,regular(file,"DATA","Missing or unsafe data file")];
}
export function inspectEspeak(library,data,{platform=process.platform,arch=process.arch,language="ru"}={}) {
  if(!Object.hasOwn(languageData,language))throw failure("DATA","Unsupported eSpeak-ng language");
  if(!library||!data)throw failure("MISSING","Specify both library and data paths");
  if(!["linux","win32"].includes(platform)||!["x64","arm64"].includes(arch))throw failure("ARCH","Unsupported eSpeak-ng platform");
  const lib=canonical(library,"LIBRARY","Missing library");
  if(!platformName(lib,platform))throw failure("LIBRARY","Expected an eSpeak-ng shared library: "+lib);
  const libInfo=regular(lib,"LIBRARY","Invalid library");architecture(lib,libInfo,platform,arch);
  const dir=canonical(data,"DATA","Missing data directory"),info=lstat(dir);
  if(!info?.isDirectory()||info.isSymbolicLink()||(platform==="win32"?path.basename(dir).toLowerCase():path.basename(dir))!=="espeak-ng-data")
    throw failure("DATA","Choose the espeak-ng-data directory: "+dir);
  const files=[...requiredData,...languageData[language]].map(relative=>dataFile(dir,relative));
  const signature=JSON.stringify([language,lib,receipt(libInfo),dir,receipt(info),files.map(([file,stat])=>[file,receipt(stat)])]);
  return {library:lib,data:dir,language,signature};
}

// Only known distro/official install directories, never a broad filesystem or
// PATH scan. Explicit manual paths can support other separately installed copies.
export function espeakCandidates(platform=process.platform,arch=process.arch,env=process.env) {
  const candidates=[];
  if(platform==="linux") {
    const triplet=arch==="x64"?"x86_64-linux-gnu":arch==="arm64"?"aarch64-linux-gnu":null;
    if(!triplet)return [];
    for(const dir of ["/usr/lib/"+triplet,"/usr/lib64","/usr/lib","/usr/local/lib"]) {
      for(const data of [path.join(dir,"espeak-ng-data"),"/usr/share/espeak-ng-data","/usr/local/share/espeak-ng-data"]) {
        candidates.push({library:path.join(dir,"libespeak-ng.so.1"),data});
      }
    }
  } else if(platform==="win32"&&arch==="x64") {
    for(const prefix of new Set([env.ProgramW6432,env.ProgramFiles].filter(v=>typeof v==="string"&&path.isAbsolute(v)))) {
      const dir=path.join(prefix,"eSpeak NG");
      for(const name of ["libespeak-ng.dll","espeak-ng.dll"])candidates.push({library:path.join(dir,name),data:path.join(dir,"espeak-ng-data")});
    }
  }
  return candidates;
}
export function createEspeak(store,{platform=process.platform,arch=process.arch,candidates=espeakCandidates(platform,arch)}={}) {
  const inspect=(library,data,language)=>inspectEspeak(library,data,{platform,arch,language});
  let verified;
  const runtimeErrors=new Map();
  const saved=()=>store.config("espeak")||null;
  function discover(language) {
    for(const c of candidates)try{return inspect(c.library,c.data,language);}catch{}
    return null;
  }
  function resolve(language="ru") {
    const config=saved();
    if(config) {
      try{return {value:inspect(config.library,config.data,language),configured:true};}
      catch(e){return {configured:true,error:e,library:config.library,data:config.data};}
    }
    const value=discover(language);
    return value?{value,configured:false}:{configured:false,error:failure("MISSING","Install eSpeak-ng or configure library and data paths")};
  }
  function publicStatus(resolved) {
    const {value,configured,error}=resolved;
    if(!value)return {status:configured?"error":"missing",configured,
      library:resolved.library||"",data:resolved.data||"",reason:error?.code,error:error?.message};
    const result={status:"detected",configured,library:value.library,data:value.data};
    const runtimeError=runtimeErrors.get(value.language);
    if(runtimeError?.signature===value.signature)return {...result,status:"error",reason:"ESPEAK_RUNTIME",error:runtimeError.message};
    if(verified===value.signature)return {...result,status:"ready"};
    return result;
  }
  function matches(value) {return !!value&&resolve(value.language).value?.signature===value.signature;}
  return {
    status:(language="ru")=>publicStatus(resolve(language)),
    statuses:()=>Object.fromEntries(Object.keys(languageData).map(language=>[language,publicStatus(resolve(language))])),
    detect:(language="ru")=>{
      const value=discover(language);return publicStatus(value?{value,configured:false}:{configured:false,error:failure("MISSING","Install eSpeak-ng or configure library and data paths")});
    },
    configure(library,data,language="ru") {
      if(!Object.hasOwn(languageData,language))throw failure("DATA","Unsupported eSpeak-ng language");
      if(typeof library!=="string"||typeof data!=="string")throw failure("MISSING","Specify both library and data paths");
      const before=Object.fromEntries(Object.keys(languageData).map(key=>[key,resolve(key).value?.signature]));
      const value=library||data?inspect(library,data,language):null;
      store.config("espeak",value?{library:value.library,data:value.data}:null);
      const after=Object.fromEntries(Object.keys(languageData).map(key=>[key,resolve(key)]));
      // A shared path change can invalidate a different active language even
      // if the selected language was missing before and after the edit.
      const changed=Object.keys(languageData).some(key=>before[key]!==after[key].value?.signature);
      if(changed){verified=undefined;runtimeErrors.clear();}
      else runtimeErrors.delete(language);
      return {changed,espeak:publicStatus(after[language])};
    },
    require(language="ru") {
      const r=resolve(language);if(!r.value)throw r.error;return r.value;
    },
    matches,
    ready(value) {if(matches(value)){verified=value.signature;runtimeErrors.delete(value.language);}},
    error(value,message) {if(matches(value)){verified=undefined;runtimeErrors.set(value.language,{signature:value.signature,message});}},
    clearVerified() {verified=undefined;},
  };
}
