import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import bundled from "./catalog.json" with { type: "json" };

const win=process.platform==="win32";
const lstat=file=>fs.lstatSync(file,{throwIfNoEntry:false});
export const samePath=(a,b)=>typeof a==="string"&&typeof b==="string"&&
  (win?path.normalize(a).toLowerCase()===path.normalize(b).toLowerCase():path.normalize(a)===path.normalize(b));
const sameFile=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino;
export const sameRevision=(a,b)=>sameFile(a,b)&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&a.nlink===b.nlink;
const reserved=/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

// Model packages use portable POSIX relative paths from a pinned manifest.
// Never let an asset name become an arbitrary local path (including Windows
// drive paths, devices, case aliases, trailing dots/spaces or temp files).
export function relativeParts(value) {
  if(typeof value!=="string"||value.length>512||value.includes("\\")||value.includes(":"))throw Error("Unsafe package path");
  const parts=value.split("/");
  if(parts.length>16||parts.some(p=>!p||p==="."||p===".."||p.length>120||p.startsWith(".")||
    !/^[a-zA-Z0-9._-]+$/.test(p)||reserved.test(p)||/[. ]$/.test(p)||/\.partial$/i.test(p)))
    throw Error("Unsafe package path: "+value);
  return parts;
}
export function relativeName(part) {
  const name=part.relativePath??part.name;
  relativeParts(name);
  return name;
}
export function packageParts(item) {
  const parts=[...(item.assets||[]),item];
  const seen=[],spellings=new Map();
  for(const part of parts) {
    const relative=relativeName(part),key=relative.toLowerCase();
    if(!Number.isSafeInteger(part.size)||part.size<=0||!/^([a-f0-9]{64})$/.test(part.sha||""))throw Error("Invalid package checksum or size");
    if(seen.some(p=>p===key||p.startsWith(key+"/")||key.startsWith(p+"/")))throw Error("Conflicting package paths: "+relative);
    const names=relativeParts(relative);
    for(let i=1;i<=names.length;i++) {
      const prefix=names.slice(0,i).join("/"),folded=prefix.toLowerCase(),prior=spellings.get(folded);
      if(prior&&prior!==prefix)throw Error("Conflicting package paths: "+relative);
      spellings.set(folded,prefix);
    }
    seen.push(key);
  }
  if(relativeName(item)!==item.name||relativeParts(item.name).length!==1)throw Error("Invalid primary package filename");
  return parts;
}

// Only the packaged, versioned catalog may opt a known native layout into
// package_id. Remote catalog additions are legacy flat GGUF entries, never
// a source of native package IDs/paths. Copy descriptors out of the JSON.
const pinnedNative=new Map(bundled.filter(c=>c.nativePackage).map(c=>[
  c.id,{name:c.name,sha:c.sha,size:c.size,family:c.family,variant:c.variant,
    parts:JSON.stringify(packageParts(c).map(p=>[relativeName(p),p.size,p.sha,p.url])),native:{...c.nativePackage}},
]));
export function nativeDescriptor(item) {
  const pinned=pinnedNative.get(item?.id);
  if(!pinned||pinned.name!==item.name||pinned.sha!==item.sha||pinned.size!==item.size||
    pinned.family!==item.family||pinned.variant!==item.variant)return null;
  const n=pinned.native;
  if(!/^[a-zA-Z0-9_-]+$/.test(n.id))throw Error("Invalid native package ID");
  relativeParts(n.directory);
  if(JSON.stringify(packageParts(item).map(p=>[relativeName(p),p.size,p.sha,p.url]))!==pinned.parts)
    throw Error("Native package manifest changed");
  return {...n};
}

export function canonicalDirectory(dir,create=false) {
  if(typeof dir!=="string"||!path.isAbsolute(dir))throw Error("Choose folder");
  if(create)fs.mkdirSync(dir,{recursive:true});
  const canonical=fs.realpathSync(dir);
  if(!lstat(canonical)?.isDirectory())throw Error("Expected package directory");
  return canonical;
}
export function packageDirectory(root,relative,create=false) {
  // The explicitly chosen root may resolve to a mounted volume/symlink. The
  // root passed here is its canonical identity; all descendants must be real
  // directories, not redirects. This is path validation, not a guarantee
  // against concurrent replacement of every ancestor by another process.
  if(!samePath(canonicalDirectory(root),root))throw Error("Unsafe native package directory: "+root);
  let current=root;
  for(const segment of relativeParts(relative)) {
    const next=path.join(current,segment);
    let info=lstat(next);
    if(!info&&create) {
      try{fs.mkdirSync(next);}catch(e){if(e.code!=="EEXIST")throw e;}
      info=lstat(next);
    }
    if(!info?.isDirectory()||info.isSymbolicLink()||!samePath(fs.realpathSync(next),next))
      throw Error("Unsafe or missing native package directory: "+next);
    current=next;
  }
  return current;
}
export function packageFile(dir,relative,createParents=false) {
  const parts=relativeParts(relative),name=parts.pop();
  if(!samePath(canonicalDirectory(dir),dir))throw Error("Unsafe package directory: "+dir);
  const parent=parts.length?packageDirectory(dir,parts.join("/"),createParents):dir;
  const file=path.join(parent,name),info=lstat(file);
  if(info&&(!info.isFile()||info.isSymbolicLink()))throw Error("Expected regular file: "+file);
  return file;
}

// Existing flat files and paused v4 downloads are never relocated. Only a
// newly requested native-tagged package uses its exact upstream directory.
export function downloadDirectory(item,root,{resuming=false,pendingDirectory}={}) {
  packageParts(item);
  const canonical=canonicalDirectory(root,true),n=nativeDescriptor(item);
  const expected=n?path.join(canonical,...relativeParts(n.directory)):canonical;
  let dir;
  if(resuming) {
    dir=pendingDirectory??canonical;
    if(!samePath(dir,canonical)&&!samePath(dir,expected))throw Error("Invalid pending package directory");
  } else {
    const flat=path.join(canonical,item.name);
    dir=!n||lstat(flat)||lstat(flat+".partial")?canonical:expected;
  }
  if(!samePath(dir,canonical))dir=packageDirectory(canonical,n.directory,true);
  else dir=canonical;
  return {root:canonical,dir};
}

export async function verifyHandle(handle,file,size,sha,signal,initial,onBytes) {
  signal?.throwIfAborted();
  const info=await handle.stat(),current=lstat(file);
  if(!info.isFile()||!sameRevision(info,current)||(initial&&!sameRevision(info,initial))||info.size!==size)
    throw Error("Unexpected or changed package file: "+file);
  const hash=createHash("sha256"),buffer=Buffer.alloc(1024*1024);
  let pos=0;
  while(pos<size) {
    signal?.throwIfAborted();
    const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,size-pos),pos);
    if(!bytesRead)throw Error("Incomplete package file: "+file);
    hash.update(buffer.subarray(0,bytesRead));pos+=bytesRead;onBytes?.(pos);
  }
  const after=await handle.stat();
  if(!sameRevision(info,after)||!sameRevision(after,lstat(file)))throw Error("Package file changed: "+file);
  if(hash.digest("hex")!==sha)throw Error("SHA-256 mismatch: "+file);
  signal?.throwIfAborted();
  return after;
}
export async function verifyFile(file,part,signal,onBytes) {
  const initial=lstat(file);
  if(!initial?.isFile()||initial.isSymbolicLink()||initial.size!==part.size)throw Error("Missing or incomplete package file: "+file);
  const handle=await fs.promises.open(file,fs.constants.O_RDONLY|(win?0:(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0)));
  try {return await verifyHandle(handle,file,part.size,part.sha,signal,initial,onBytes);}
  finally {await handle.close();}
}
export async function verifyPackage(entry,dir,signal,primary) {
  const receipts=[];
  for(const part of packageParts(entry)) {
    const file=part===entry&&primary?primary:packageFile(dir,relativeName(part));
    receipts.push({file,info:await verifyFile(file,part,signal)});
  }
  return receipts;
}
const bigStat=file=>fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
const samePrecise=(a,b)=>a&&b&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&
  a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.nlink===b.nlink;
export function assertVerifiedFiles(verification) {
  for(const {file,info,revision} of verification?.receipts||[]) {
    if(!sameRevision(info,lstat(file))||(revision&&!samePrecise(revision,bigStat(file)))||!samePath(fs.realpathSync(file),file))
      throw Error("Package file changed: "+file);
  }
}

// One in-process digest cache for *all* known catalog artifacts. No trust
// persists in SQLite or across a process restart. A receipt binds every file
// to the canonical path, exact immutable manifest and nanosecond revision;
// a same-size write, inode replacement, hardlink or companion change invalidates
// it. This is not a guarantee against arbitrary concurrent OS-level mutation.
export function createPackageVerifier({hashFile=verifyFile,maxEntries=128}={}) {
  if(!Number.isSafeInteger(maxEntries)||maxEntries<1)throw Error("Invalid verification cache size");
  const records=new Map();
  function inspect(entry,primary) {
    const dir=path.dirname(primary),parts=packageParts(entry);
    const key=JSON.stringify([entry.id,entry.family,entry.variant,...parts.map(p=>[relativeName(p),p.size,p.sha])]);
    const files=parts.map(part=>{
      const file=part===entry?primary:packageFile(dir,relativeName(part));
      const revision=bigStat(file);
      if(!revision?.isFile()||revision.size!==BigInt(part.size)||!samePath(fs.realpathSync(file),file))
        throw Error("Missing or incomplete package file: "+file);
      return {file,part,revision};
    });
    return {key,files,total:parts.reduce((sum,p)=>sum+p.size,0)};
  }
  function matches(record,inspection) {
    return record?.key===inspection.key&&record.files.length===inspection.files.length&&record.files.every((a,i)=>{
      const b=inspection.files[i];return samePath(a.file,b.file)&&samePrecise(a.revision,b.revision);
    });
  }
  function save(primary,record) {
    records.delete(primary);records.set(primary,record);
    while(records.size>maxEntries)records.delete(records.keys().next().value);
  }
  function valid(primary,inspection) {
    const record=records.get(primary);
    if(record&&!matches(record,inspection)){records.delete(primary);return null;}
    return record;
  }
  return {
    status(entry,primary) {
      if(!entry)return "unknown";
      try {
        const inspection=inspect(entry,primary),record=valid(primary,inspection);
        return record?(record.receipts?"verified":"invalid"):"unchecked";
      }catch{records.delete(primary);return "invalid";}
    },
    forget(primary){records.delete(primary);},
    async verify(entry,primary,{signal,onProgress,force=false}={}) {
      signal?.throwIfAborted();
      const inspection=inspect(entry,primary),record=valid(primary,inspection);
      if(!force&&record?.receipts){assertVerifiedFiles(record);onProgress?.(inspection.total,inspection.total);return record;}
      let bytes=0;const receipts=[];
      onProgress?.(0,inspection.total);
      try {
        for(const {file,part,revision} of inspection.files) {
          signal?.throwIfAborted();
          if(!samePrecise(revision,bigStat(file)))throw Error("Package file changed: "+file);
          const info=await hashFile(file,part,signal,n=>onProgress?.(bytes+n,inspection.total));
          if(!samePrecise(revision,bigStat(file)))throw Error("Package file changed: "+file);
          receipts.push({file,info,revision});bytes+=part.size;
          onProgress?.(bytes,inspection.total);
        }
        signal?.throwIfAborted();
        const result={...inspection,receipts};assertVerifiedFiles(result);
        save(primary,result);return result;
      }catch(e){
        // Cancellation is not corruption. A prior still-current successful
        // receipt survives a cancelled optional recheck. Failed checks are
        // attached only to the same observed revision, not a later replacement.
        if(!signal?.aborted) {
          try {if(matches(inspection,inspect(entry,primary)))save(primary,inspection);else records.delete(primary);}
          catch{records.delete(primary);}
        }
        throw e;
      }
    },
  };
}

// Derive the immutable native origin from the already installed canonical file
// rather than the mutable default download folder. A flat import remains the
// exact legacy path. Recognized native-tagged artifacts are SHA verified even
// on path-only older engines and after default-root changes.
export async function verifiedNativePackage(item,entry,signal,supplied) {
  const n=nativeDescriptor(entry);
  if(!n)return null;
  const file=path.resolve(item.file),dir=path.dirname(file);
  if(!samePath(fs.realpathSync(file),file))throw Error("Model changed");
  const receipts=supplied?.receipts??await verifyPackage(entry,dir,signal,file);
  assertVerifiedFiles({receipts});
  let root=dir;
  for(const _ of relativeParts(n.directory))root=path.dirname(root);
  const expected=path.join(root,...relativeParts(n.directory),entry.name);
  if(!samePath(expected,file))return {file,receipts};
  const target=packageDirectory(root,n.directory);
  if(!samePath(packageFile(target,entry.name),file))throw Error("Native package path mismatch");
  return {id:n.id,root,directory:target,file,receipts};
}

const pinnedVersion="0.9.10-preview",pinnedGit="0e4a6bba947490b0637ea70296db5a4ac474db5a";
export function nativeBuild(h) {
  return h?.status==="ok"&&h.ui_management===true&&h.version===pinnedVersion&&
    [pinnedGit,pinnedGit.slice(0,8)].includes(h.git);
}
export const pathOnlyError=e=>[400,500].includes(e?.status)&&
  /^(?:missing required json key: path|path (?:is )?required)$/.test(String(e?.message||"").trim());

// Never send both identity and path. Absence of the native capability can use
// the existing verified path route; an actual native root mismatch, package
// error, malformed response or load failure is not a compatibility signal.
export async function loadManaged(call,request,native,ensure=()=>{}) {
  const byPath=async()=>{
    ensure();
    await call("/v1/models/load",request,600000);
    return {method:"path"};
  };
  if(!native)return byPath();
  const health=await call("/health");
  if(!health||typeof health!=="object"||Array.isArray(health))throw Error("Invalid native manager response");
  if(!nativeBuild(health))return byPath();
  async function capability(route) {
    try{return await call(route);}
    catch(e){
      if(e?.status===404||(e?.status===403&&/^UI model (?:management|installation) is disabled$/.test(e.message)))return undefined;
      throw e;
    }
  }
  const root=await capability("/v1/ui/models-root");
  if(root===undefined)return byPath();
  let resolved;
  if(typeof root?.models_root==="string"&&path.isAbsolute(root.models_root))
    try{resolved=fs.realpathSync(root.models_root);}catch{}
  if(!samePath(resolved,native.root))throw Error("Native models root mismatch");
  const status=await capability("/v1/ui/models/install-status");
  if(status===undefined)return byPath();
  if(!Array.isArray(status?.data))throw Error("Invalid native manager response");
  const {path:unused,...body}=request;
  ensure();
  let loaded;
  try {loaded=await call("/v1/models/load",{...body,package_id:native.id},600000);}
  catch(e){if(pathOnlyError(e))return byPath();throw e;}
  if(loaded?.id!==request.id||loaded.loaded!==true)throw Error("Invalid native manager response");
  return {method:"package",packageId:native.id};
}
export function checkLoaded(entry,request) {
  let resolved;
  if(typeof entry?.path==="string"&&path.isAbsolute(entry.path))
    try{resolved=fs.realpathSync(entry.path);}catch{}
  if(!entry||entry.loaded!==true||entry.id!==request.id||entry.family!==request.family||
     entry.task!==request.task||entry.mode!==request.mode||!samePath(resolved,request.path))
    throw Error("Native loaded model mismatch");
}
