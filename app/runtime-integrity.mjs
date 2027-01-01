import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run=promisify(execFile);

const lstat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const sameFile = (a,b) => a && b && a.dev === b.dev && a.ino === b.ino;
const sameRevision=(a,b)=>sameFile(a,b)&&a.size===b.size&&a.mode===b.mode&&a.nlink===b.nlink&&
  a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
const within = (root,file) => {
  const relative = path.relative(root,file);
  return relative !== ".." && !relative.startsWith(".."+path.sep) && !path.isAbsolute(relative);
};
const normalize = (root,file) => path.relative(root,file).split(path.sep).join("/");

async function digest(file,signal,previous) {
  signal?.throwIfAborted();
  const initial=lstat(file);
  if (!initial?.isFile()) throw Error("Invalid runtime file: "+file);
  const handle=await fs.promises.open(file,fs.constants.O_RDONLY |
    (process.platform==="win32" ? 0 : fs.constants.O_NOFOLLOW || 0));
  try {
    const info=await handle.stat();
    if (!info.isFile() || !sameRevision(info,initial)) throw Error("Runtime file changed: "+file);
    let content;
    if(previous) {
      // The compatibility probe should not modify package files. Recheck
      // their identity/revision without re-reading every large DLL a second
      // time; the later installation readiness check still hashes all bytes.
      if(!sameRevision(previous.info,info))throw Error("Runtime changed during compatibility check: "+file);
      content=previous.content;
    } else {
      const sha=createHash("sha256"), b=Buffer.alloc(1024*1024);
      let pos=0;
      while (pos<info.size) {
        signal?.throwIfAborted();
        const {bytesRead:n}=await handle.read(b,0,Math.min(b.length,info.size-pos),pos);
        if(!n)throw Error("Incomplete runtime file: "+file);
        sha.update(b.subarray(0,n));pos+=n;
      }
      content={size:info.size,sha256:sha.digest("hex")};
    }
    const after=await handle.stat(), current=lstat(file);
    if (!sameRevision(info,after)||!sameRevision(after,current))
      throw Error("Runtime file changed: "+file);
    signal?.throwIfAborted();
    return {content,info};
  } finally {await handle.close();}
}

// Required files must be ordinary files; required directories must be real,
// nonempty directories. Never follow a directory link while walking a package.
function requiredLayout(root,required,executable) {
  for (const relative of required) {
    const parts=relative.split("/");
    if (path.isAbsolute(relative) || parts.some(p=>!p || p==="." || p===".." || /[\\:]/.test(p)))
      throw Error("Invalid required runtime path");
    let file=root;
    for(const [i,part] of parts.entries()) {
      file=path.join(file,part);
      const info=lstat(file);
      if (!info || info.isSymbolicLink() ||
          (i<parts.length-1 && !info.isDirectory()))
        throw Error("Missing or unsafe runtime file: "+relative);
    }
    const info=lstat(file);
    if (relative==="model_specs") {
      if (!info.isDirectory() || !fs.readdirSync(file).some(name=>{
        const info=lstat(path.join(file,name));
        if (!name.endsWith(".json") || !info?.isFile() || info.size>8*1024*1024) return false;
        try {return typeof JSON.parse(fs.readFileSync(path.join(file,name),"utf8")).family==="string";}
        catch {return false;}
      })) throw Error("Incomplete model_specs directory");
    } else if (!info.isFile() || !info.size) throw Error("Invalid runtime file: "+relative);
  }
  if(process.platform!=="win32") {
    const binary=path.join(root,executable), info=lstat(binary);
    // Hashes alone cannot detect removed POSIX execute permissions.
    if(!info?.isFile() || !(info.mode&0o111))throw Error("Runtime binary is not executable: "+executable);
    try {fs.accessSync(binary,fs.constants.X_OK);}
    catch {throw Error("Runtime binary is not executable: "+executable);}
  }
}

async function snapshot(root,options,signal,previous) {
  signal?.throwIfAborted();
  if (!lstat(root)?.isDirectory()) throw Error("Unsafe runtime directory");
  const real=fs.realpathSync(root);
  requiredLayout(real,options.required,options.executable);
  const records=[], visited=new Set(), fingerprints=new Map();
  let total=0;
  async function walk(file) {
    signal?.throwIfAborted();
    const relative=normalize(real,file);
    if (relative===options.marker || visited.has(relative))return;
    if (visited.size>=8192)throw Error("Runtime manifest is too large");
    visited.add(relative);
    const info=lstat(file);
    if (!info)throw Error("Incomplete runtime: "+relative);
    total+=info.size;
    if(total>16*1024*1024*1024)throw Error("Runtime directory exceeds verification limit");
    if (info.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) await walk(path.join(file,name));
    } else if (info.isFile()) {
      // Archives may legitimately contain empty documentation/resource files.
      const fp=await digest(file,signal,previous?.get(relative));
      fingerprints.set(relative,fp);
      records.push({path:relative,type:"file",...fp.content});
    } else if (info.isSymbolicLink()) {
      // Some packaged shared libraries use internal soname links. Only a
      // relative link to a regular file inside this same group is acceptable;
      // its target bytes and link text must both remain identical.
      const link=fs.readlinkSync(file);
      const target=fs.realpathSync(file);
      if (path.isAbsolute(link) || !within(real,target) || !lstat(target)?.isFile())
        throw Error("Unsafe runtime link: "+relative);
      const fp=await digest(target,signal,previous?.get(relative));
      fingerprints.set(relative,fp);
      records.push({path:relative,type:"link",target:link,...fp.content});
    } else throw Error("Unsupported runtime entry: "+relative);
  }
  for(const name of fs.readdirSync(real).sort())await walk(path.join(real,name));
  return {files:records.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0),fingerprints};
}

// This is only a compatibility diagnostic on a newly verified archive, not
// authentication of a binary found in a user-selected folder.
async function probeRuntime(root,options,signal) {
  const audio=options.kind==="audio";
  try {
    const {stdout,stderr}=await run(path.join(root,options.executable),[audio?"--help":"-version"],{
      cwd:root,windowsHide:true,timeout:30000,maxBuffer:2*1024*1024,signal,
      encoding:"utf8",env:{...process.env,LD_LIBRARY_PATH:root},
    });
    const output=stdout+"\n"+stderr;
    if(audio ? !/--model\b/.test(output) || !/--backend\b/.test(output) : !/ffmpeg version/i.test(output))
      throw Error("Unexpected help output");
  } catch(e) {
    signal?.throwIfAborted();
    throw Error("Runtime binary check failed: "+options.executable+" ("+e.message+")");
  }
}

function marker(root,options) {
  return path.join(root,options.marker);
}

function writeMarker(root,options,provenance,files) {
  const target=marker(root,options);
  const temp=target+".tmp-"+randomUUID();
  const serialized=JSON.stringify({version:2,archives:options.archives,provenance,files});
  if(Buffer.byteLength(serialized)>4*1024*1024)throw Error("Runtime marker is too large");
  const fd=fs.openSync(temp,"wx",0o600);
  try {
    try {fs.writeFileSync(fd,serialized);fs.fsyncSync(fd);}
    finally {fs.closeSync(fd);}
    if (lstat(target))throw Error("Runtime marker already exists");
    try {fs.linkSync(temp,target);}
    catch(e) {
      if (!["EPERM","ENOTSUP","EOPNOTSUPP"].includes(e.code) || lstat(target))throw e;
      fs.renameSync(temp,target);
    }
  } finally {
    if (lstat(temp))fs.unlinkSync(temp);
  }
  return createHash("sha256").update(serialized).digest("hex");
}

// Called only after the user explicitly installs, and all pinned archive
// digests are verified before extraction. Return a marker digest for a receipt
// in Guppy's own database, separate from the selected installation directory.
export async function markInstalled(root,options,signal) {
  if(lstat(marker(root,options)))throw Error("Unexpected runtime marker in archive");
  const {files,fingerprints}=await snapshot(root,options,signal);
  await probeRuntime(root,options,signal);
  const checked=await snapshot(root,options,signal,fingerprints);
  if(JSON.stringify(checked.files)!==JSON.stringify(files))
    throw Error("Runtime changed during compatibility check");
  signal?.throwIfAborted();
  return writeMarker(root,options,"verified-archive",files);
}

function readMarker(file) {
  const initial=lstat(file);
  if(!initial?.isFile() || initial.nlink!==1 || initial.size>4*1024*1024)
    throw Error("Missing or unsafe runtime marker");
  const fd=fs.openSync(file,fs.constants.O_RDONLY |
    (process.platform==="win32" ? 0 : fs.constants.O_NOFOLLOW || 0));
  try {
    const info=fs.fstatSync(fd);
    if(!sameFile(initial,info)||!info.isFile()||info.nlink!==1||info.size!==initial.size)
      throw Error("Runtime marker changed");
    const bytes=Buffer.alloc(info.size);
    let pos=0;
    while(pos<bytes.length) {
      const n=fs.readSync(fd,bytes,pos,bytes.length-pos,pos);
      if(!n)throw Error("Incomplete runtime marker");
      pos+=n;
    }
    const after=fs.fstatSync(fd), current=lstat(file);
    if(!sameFile(after,current)||after.nlink!==1||
       after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ctimeMs!==info.ctimeMs)
      throw Error("Runtime marker changed");
    return bytes;
  } finally {fs.closeSync(fd);}
}

// Pure inspection: no marker writes, no child processes, no adoption based
// on stdout or metadata supplied by the selected directory. A receipt must
// already exist in Guppy's DB for this exact canonical destination and pins.
export async function inspectRuntime(root,options,receipts=[],signal) {
  try {
    signal?.throwIfAborted();
    const info=lstat(root);
    if (!info)return {present:false,valid:false};
    if (options.legacy && info.isDirectory() &&
        !lstat(marker(root,options)) &&
        !options.required.some(p=>lstat(path.join(root,p))))
      return {present:false,valid:false};
    if (!info.isDirectory() || info.isSymbolicLink())throw Error("Unsafe runtime directory");
    if(options.legacy)throw Error("Legacy runtime is not verified; installation required");
    const canonical=fs.realpathSync(root);
    const receipt=Array.isArray(receipts) && receipts.find(r=>r?.root===canonical &&
      JSON.stringify(r.archives)===JSON.stringify(options.archives));
    if(!receipt || !/^[0-9a-f]{64}$/.test(receipt.markerSha256||""))
      throw Error("Runtime is not verified; installation required");
    const bytes=readMarker(marker(root,options));
    if(createHash("sha256").update(bytes).digest("hex")!==receipt.markerSha256)
      throw Error("Runtime marker integrity check failed");
    const saved=JSON.parse(bytes.toString("utf8"));
    if(saved?.version!==2 || saved.provenance!=="verified-archive" ||
       JSON.stringify(saved.archives)!==JSON.stringify(options.archives))
      throw Error("Outdated runtime marker");
    // Optional internal fingerprint receipt is used only by the owned
    // one-shot CLI. Existing installer checks still hash every byte.
    const {files,fingerprints}=await snapshot(root,options,signal,options.verifiedFingerprints);
    if(JSON.stringify(saved.files)!==JSON.stringify(files))
      throw Error("Runtime file integrity check failed");
    return {present:true,valid:true,root:canonical,provenance:saved.provenance,...(options.captureFingerprints?{fingerprints,markerSha256:receipt.markerSha256}:{})};
  } catch(e) {
    signal?.throwIfAborted();
    return {present:true,valid:false,error:e.message};
  }
}

// Staging is a fully verified, owned directory. Preserve the previous group
// as a recoverable backup; if publication fails, restore it instead of
// silently leaving the installation path empty.
export function publishRuntime(staging,target,rename=fs.renameSync) {
  const previous=lstat(target);
  let backup;
  if (previous) {
    if (!previous.isDirectory() || previous.isSymbolicLink())
      throw Error("Unsafe runtime target: "+target);
    backup=target+".old-"+randomUUID();
    rename(target,backup);
  }
  try {rename(staging,target);}
  catch(error) {
    if (backup) {
      if (lstat(target))throw Error(error.message+"; previous runtime retained at "+backup);
      try {rename(backup,target);}
      catch {throw Error(error.message+"; previous runtime retained at "+backup);}
    }
    throw error;
  }
  return backup;
}
