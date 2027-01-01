// Portable Guppy update protocol v1. The launcher and this recovery helper
// are intentionally stable across automatic updates; changing either needs a
// manual official release install. No network, child process or arbitrary
// archive/executable path is accepted by this helper.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {createHash,randomUUID} from "node:crypto";
import {crc32,inflateRawSync} from "node:zlib";
import {DatabaseSync} from "node:sqlite";
export const updateManifest=".guppy-release.json",updateDirectory=".guppy-update";
export const maxArchive=64*1024*1024,maxUnpacked=128*1024*1024,maxEntry=32*1024*1024,maxEntries=1024;
const fixed=["START.bat","start.sh","app/update-core.mjs"],required=[...fixed,"app/package.json","app/server.mjs","app/updater.mjs","public/index.html","app/bootstrap.ps1","app/node_modules/lucide/dist/umd/lucide.min.js","app/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2","app/node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-wght-normal.woff2"];
const safeHash=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v),uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const fail=message=>{throw Error(message);};
// O_NOFOLLOW/O_NONBLOCK close the POSIX open-after-check symlink/FIFO gap.
// Win32 has no portable O_NOFOLLOW; reject reparse paths and verify the
// opened FD identity and final path before/after each bounded read/write.
const maxWavBytes=0xffffffffn+8n;
const readFlags=fs.constants.O_RDONLY|(process.platform==="win32"?0:(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
function syncDirectory(dir){if(process.platform==="win32")return;const fd=fs.openSync(dir,fs.constants.O_RDONLY|(fs.constants.O_DIRECTORY||0));try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
export const sha256=bytes=>createHash("sha256").update(bytes).digest("hex");
export function stableVersion(value){if(typeof value!=="string")return null;const m=/^v?((?:0|[1-9]\d{0,7}))\.((?:0|[1-9]\d{0,7}))\.((?:0|[1-9]\d{0,7}))$/.exec(value);return m?m.slice(1).map(Number):null;}
export function isNewer(next,current){const a=stableVersion(next),b=stableVersion(current);if(!a||!b)return false;for(let i=0;i<3;i++){if(a[i]!==b[i])return a[i]>b[i];}return false;}
const samePath=(a,b)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
function preflightName(name){return typeof name==="string"&&name.length<=200&&name.split("/").every(s=>(s==="@fontsource-variable"||/^[A-Za-z0-9_.-]+$/.test(s))&&s!=="."&&s!==".."&&!s.endsWith(".")&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s));}
export function installPath(name){
  if(!preflightName(name))return false;
  return ["START.bat","start.sh","README.md","LICENSE"].includes(name)||/^app\/[A-Za-z0-9_.-]+\.(?:mjs|json|ps1)$/.test(name)||/^app\/tts\/(?:[A-Za-z0-9_.-]+\/){0,4}[A-Za-z0-9_.-]+\.(?:mjs|json)$/.test(name)||/^public\/[A-Za-z0-9_.-]+\.(?:js|css|html|svg|png)$/.test(name)||/^previews\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.(?:mp3|wav)$/.test(name)||["app/node_modules/lucide/dist/umd/lucide.min.js","app/node_modules/lucide/LICENSE","app/node_modules/@fontsource-variable/manrope/LICENSE","app/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2","app/node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-wght-normal.woff2"].includes(name);
}
function canonicalDir(dir){const d=path.resolve(dir),st=fs.lstatSync(d),real=fs.realpathSync(d);if(!st.isDirectory()||st.isSymbolicLink()||!samePath(d,real))fail("Unsafe update directory");return real;}
// All names are protocol-controlled (no user paths) and every existing
// ancestor is checked without following links or Windows reparse points.
function localPath(base,name,{directory=false,create=false}={}){
  if(!preflightName(name))fail("Unsafe update path");const root=canonicalDir(base),parts=name.split("/");let p=root;
  for(let i=0;i<parts.length;i++){
    p=path.join(p,parts[i]);const wantDir=i<parts.length-1||directory;
    let st=fs.lstatSync(p,{throwIfNoEntry:false});
    if(!st&&wantDir&&create){fs.mkdirSync(p,{mode:0o700});syncDirectory(path.dirname(p));st=fs.lstatSync(p);}
    if(!st){if(i<parts.length-1&&!create){for(const rest of parts.slice(i+1))p=path.join(p,rest);return p;}continue;}
    if(st.isSymbolicLink()||!samePath(fs.realpathSync(p),p)||wantDir&&!st.isDirectory()||!wantDir&&(!st.isFile()||st.nlink!==1))fail("Unsafe update path");
  }return p;
}
function readFile(base,name,max=maxEntry,optional=false){
  const p=localPath(base,name),st=fs.lstatSync(p,{throwIfNoEntry:false});if(!st){if(optional)return null;fail("Missing update file");}if(st.size>max)fail("Update file too large");
  const fd=fs.openSync(p,readFlags);try{const a=fs.fstatSync(fd,{bigint:true});if(!a.isFile()||a.nlink!==1n||a.size>BigInt(max))fail("Unsafe update file");const bytes=fs.readFileSync(fd),b=fs.fstatSync(fd,{bigint:true}),c=fs.lstatSync(p,{bigint:true});if(a.dev!==b.dev||a.ino!==b.ino||a.size!==b.size||a.mtimeNs!==b.mtimeNs||a.dev!==c.dev||a.ino!==c.ino||a.size!==c.size||a.mtimeNs!==c.mtimeNs||c.nlink!==1n)fail("Update file changed");return bytes;}finally{fs.closeSync(fd);}
}
function jsonBytes(v){return Buffer.from(JSON.stringify(v)+"\n");}
function readJson(base,name,max=1024*1024,optional=false){const bytes=readFile(base,name,max,optional);if(bytes===null)return null;try{return JSON.parse(bytes.toString("utf8"));}catch{fail("Invalid update metadata");}}
function writeExclusive(base,name,bytes){const p=localPath(base,name,{create:true}),fd=fs.openSync(p,"wx",0o600);try{const a=fs.fstatSync(fd,{bigint:true}),b=fs.lstatSync(p,{bigint:true});if(!a.isFile()||a.nlink!==1n||a.dev!==b.dev||a.ino!==b.ino||!samePath(fs.realpathSync(p),p))fail("Unsafe update write path");fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);const c=fs.lstatSync(p,{bigint:true});if(a.dev!==c.dev||a.ino!==c.ino||c.size!==BigInt(bytes.length)||!samePath(fs.realpathSync(p),p))fail("Update write path changed");}finally{fs.closeSync(fd);}syncDirectory(path.dirname(p));return p;}
function removeOwned(base,name,expected){const actual=readFile(base,name,maxArchive,true);if(actual===null)return;if(expected&&sha256(actual)!==expected)fail("Update file changed");const p=localPath(base,name);fs.unlinkSync(p);syncDirectory(path.dirname(p));}
function replaceOwned(base,name,bytes,expected){
  const existing=readFile(base,name,maxEntry,true);if((existing?sha256(existing):null)!==expected)fail("Installed file changed; update not applied");
  const parts=name.split("/"),temp=parts.slice(0,-1).concat(".guppy-update-"+randomUUID()+".tmp").join("/");
  const target=localPath(base,name,{create:true}),tmp=writeExclusive(base,temp,bytes);
  try{const again=readFile(base,name,maxEntry,true);if((again?sha256(again):null)!==expected)fail("Installed file changed; update not applied");
    if(process.platform!=="win32"&&name.endsWith(".sh"))fs.chmodSync(tmp,0o755);
    // Absent files must use an exclusive creation (hard link), never rename
    // over a file another writer created between the absence check and commit.
    if(expected===null){fs.linkSync(tmp,target);fs.unlinkSync(tmp);}else fs.renameSync(tmp,target);
    syncDirectory(path.dirname(target));
    if(sha256(readFile(base,name,maxEntry))!==sha256(bytes))fail("Update write verification failed");
  }finally{if(fs.lstatSync(tmp,{throwIfNoEntry:false}))removeOwned(base,temp,sha256(bytes));}
}
function descriptor(bytes){return {size:bytes.length,sha256:sha256(bytes)};}
function validManifest(m){
  if(!m||m.format!==1||!stableVersion(m.version)||m.version.startsWith("v")||!m.files||typeof m.files!=="object"||Array.isArray(m.files)||Object.keys(m).sort().join()!=="files,format,version")fail("Invalid release manifest");
  const names=Object.keys(m.files);if(names.length>maxEntries||required.some(k=>!Object.hasOwn(m.files,k))||new Set(names.map(n=>n.toLowerCase())).size!==names.length)fail("Incomplete release manifest");
  for(const name of names){const f=m.files[name];if(!installPath(name)||!f||Object.keys(f).sort().join()!=="sha256,size"||!Number.isSafeInteger(f.size)||f.size<0||f.size>maxEntry||!safeHash(f.sha256))fail("Invalid release manifest file");}
  if(names.reduce((n,k)=>n+m.files[k].size,0)>maxUnpacked)fail("Release too large");return m;
}
function checkManifest(m,read){for(const [name,info] of Object.entries(m.files)){const bytes=read(name);if(!bytes||bytes.length!==info.size||sha256(bytes)!==info.sha256)fail("Release file integrity mismatch");}let p;try{p=JSON.parse(read("app/package.json").toString("utf8"));}catch{fail("Invalid release package");}if(p.name!=="guppy"||p.version!==m.version)fail("Release version mismatch");}
export function installedRelease(root,{verify=true}={}){root=canonicalDir(root);const bytes=readFile(root,updateManifest,1024*1024,true);if(!bytes)return null;let m;try{m=validManifest(JSON.parse(bytes));if(!Buffer.from(JSON.stringify(m)).equals(bytes))fail("Noncanonical release manifest");}catch{fail("Invalid installed release manifest; use manual update");}if(verify)checkManifest(m,name=>readFile(root,name));return {manifest:m,bytes};}
// Accept only the deterministic portable ZIP subset emitted by app/pack.py.
// Entries are never extracted to untrusted paths; all central/local lengths,
// names and CRCs are reconciled before any installation file is written.
export function releaseArchive(bytes,version){
  if(!Buffer.isBuffer(bytes)||bytes.length<22||bytes.length>maxArchive)fail("Invalid release archive size");
  const end=bytes.length-22;if(bytes.readUInt32LE(end)!==0x06054b50||bytes.readUInt16LE(end+4)||bytes.readUInt16LE(end+6)||bytes.readUInt16LE(end+20))fail("Unsupported release archive");
  const count=bytes.readUInt16LE(end+10),centralSize=bytes.readUInt32LE(end+12),start=bytes.readUInt32LE(end+16);if(!count||count>maxEntries||bytes.readUInt16LE(end+8)!==count||start+centralSize!==end)fail("Invalid release archive directory");
  const entries=new Map(),names=new Set(),ranges=[];let total=0,pos=start;
  for(let i=0;i<count;i++){
    if(pos+46>end||bytes.readUInt32LE(pos)!==0x02014b50)fail("Invalid release archive entry");
    const made=bytes.readUInt16LE(pos+4),flags=bytes.readUInt16LE(pos+8),method=bytes.readUInt16LE(pos+10),crc=bytes.readUInt32LE(pos+16),packed=bytes.readUInt32LE(pos+20),size=bytes.readUInt32LE(pos+24),len=bytes.readUInt16LE(pos+28),extra=bytes.readUInt16LE(pos+30),comment=bytes.readUInt16LE(pos+32),disk=bytes.readUInt16LE(pos+34),attr=bytes.readUInt32LE(pos+38),offset=bytes.readUInt32LE(pos+42);
    if((made>>>8)!==3||((attr>>>16)&0o170000)!==0o100000||(attr&0xffff)||flags&~0x800||![0,8].includes(method)||extra||comment||disk||!len||len>206||pos+46+len>end||size>maxEntry||(total+=size)>maxUnpacked||offset+30+len>start)fail("Unsupported release archive entry");
    const raw=bytes.subarray(pos+46,pos+46+len),name=raw.toString("utf8");if(!Buffer.from(name).equals(raw)||!name.startsWith("Guppy/"))fail("Unsafe release archive path");const rel=name.slice(6);
    if(rel!==updateManifest&&!installPath(rel)||names.has(rel.toLowerCase()))fail("Unsafe or duplicate release archive path");names.add(rel.toLowerCase());
    if(bytes.readUInt32LE(offset)!==0x04034b50||bytes.readUInt16LE(offset+6)!==flags||bytes.readUInt16LE(offset+8)!==method||bytes.readUInt32LE(offset+14)!==crc||bytes.readUInt32LE(offset+18)!==packed||bytes.readUInt32LE(offset+22)!==size||bytes.readUInt16LE(offset+26)!==len||bytes.readUInt16LE(offset+28)||!bytes.subarray(offset+30,offset+30+len).equals(raw))fail("Release archive header mismatch");
    const dataStart=offset+30+len,dataEnd=dataStart+packed;if(dataEnd>start)fail("Truncated release archive entry");ranges.push([offset,dataEnd]);
    const chunk=bytes.subarray(dataStart,dataEnd);let unpacked;try{if(method===0)unpacked=Buffer.from(chunk);else{const decoded=inflateRawSync(chunk,{maxOutputLength:Math.max(size,1),info:true});if(decoded.engine.bytesWritten!==chunk.length)fail("Hidden compressed release bytes");unpacked=decoded.buffer;}}catch{fail("Invalid compressed release entry");}
    if(unpacked.length!==size||crc32(unpacked)!==crc)fail("Release archive CRC mismatch");entries.set(rel,unpacked);pos+=46+len;
  }
  ranges.sort((a,b)=>a[0]-b[0]);let cursor=0;for(const [a,b] of ranges){if(a!==cursor)fail("Overlapping or hidden release archive entry");cursor=b;}if(pos!==end||cursor!==start)fail("Invalid release archive boundaries");
  const manifestBytes=entries.get(updateManifest);if(!manifestBytes||manifestBytes.length>1024*1024)fail("Release manifest unavailable; use manual update");let manifest;try{manifest=validManifest(JSON.parse(manifestBytes));if(!Buffer.from(JSON.stringify(manifest)).equals(manifestBytes))fail("Noncanonical release manifest");}catch{fail("Invalid release manifest");}
  if(manifest.version!==version||entries.size!==Object.keys(manifest.files).length+1)fail("Release manifest does not match archive");checkManifest(manifest,name=>entries.get(name));return {manifest,entries,manifestBytes};
}
export function planUpdate(root,next){
  const old=installedRelease(root);if(!old||!isNewer(next.manifest.version,old.manifest.version))fail("This install/version requires a manual update");
  for(const name of fixed)if(old.manifest.files[name].sha256!==next.manifest.files[name].sha256)fail("Update launcher changed; use the official manual update");
  const paths=[...new Set([...Object.keys(old.manifest.files),...Object.keys(next.manifest.files),updateManifest])].sort();
  // Cross-version case-only aliases are unsafe on Windows even when each ZIP
  // alone has no case-folded duplicate. Nothing unowned may be overwritten.
  if(new Set(paths.map(n=>n.toLowerCase())).size!==paths.length)fail("Release path changed case; use manual update");
  const planned=[];
  for(const name of paths){const before=name===updateManifest?descriptor(old.bytes):old.manifest.files[name],after=name===updateManifest?descriptor(next.manifestBytes):next.manifest.files[name];if(!before&&readFile(root,name,maxEntry,true)!==null)fail("Unowned installed file; use manual update");if(before?.sha256===after?.sha256)continue;planned.push({name,before:before?.sha256??null,after:after?.sha256??null});}
  return {old,planned};
}
function updateRoot(root,create=false){root=canonicalDir(root);const p=localPath(root,updateDirectory,{directory:true,create});return fs.existsSync(p)?canonicalDir(p):null;}
function alive(pid){if(!Number.isSafeInteger(pid)||pid<=0)return true;try{process.kill(pid,0);return true;}catch(e){return e.code!=="ESRCH";}}
function readLock(dir,name){const bytes=readFile(dir,name,4096,true);if(!bytes)return null;let value;try{value=JSON.parse(bytes);}catch{fail("Invalid update lock; stop Guppy and inspect manually");}if(!Number.isSafeInteger(value.pid)||value.pid<=0||!uuid(value.token))fail("Invalid update lock");return {bytes,value};}
export function acquireUpdateLock(root){const dir=updateRoot(root,true),value={pid:process.pid,token:randomUUID()},bytes=jsonBytes(value),name="lock.json";
  try{writeExclusive(dir,name,bytes);}catch(e){if(e.code!=="EEXIST")throw e;const stale=readLock(dir,name);if(!stale||alive(stale.value.pid))fail("Another Guppy update/start is in progress");removeOwned(dir,name,sha256(stale.bytes));writeExclusive(dir,name,bytes);}
  return {dir,release:()=>{const current=readLock(dir,name);if(current?.value.token===value.token)removeOwned(dir,name,sha256(bytes));}};
}
function runningServers(dir,except){const leases=localPath(dir,"leases",{directory:true,create:true});let active=0;for(const name of fs.readdirSync(leases)){if(!/^\d+-[a-f0-9-]{36}\.json$/.test(name))fail("Unknown update lease; stop Guppy and inspect manually");const lease=readLock(leases,name);if(!lease)continue;if(lease.value.token===except)continue;if(alive(lease.value.pid))active++;else removeOwned(leases,name,sha256(lease.bytes));}return active;}
export function registerUpdateServer(root){let installed;try{installed=installedRelease(root,{verify:false});}catch{/* Modified manifest is manual-update only, not a startup failure. */}let dir;try{dir=updateRoot(root);}catch{return null;}if(dir&&(readJson(dir,"pending.json",1024*1024,true)||readJson(dir,"applying.json",1024*1024,true)))fail("Prepared Guppy update: close other instances and start via START.bat or start.sh");if(!installed)return null;const lock=acquireUpdateLock(root);try{if(readJson(lock.dir,"pending.json",1024*1024,true)||readJson(lock.dir,"applying.json",1024*1024,true))fail("Prepared Guppy update: close other instances and start via START.bat or start.sh");const token=randomUUID(),name="leases/"+process.pid+"-"+token+".json",bytes=jsonBytes({pid:process.pid,token});writeExclusive(lock.dir,name,bytes);process.once("exit",()=>{try{removeOwned(lock.dir,name,sha256(bytes));}catch{}});return {token};}finally{lock.release();}}
export function requireNoOtherServers(dir,own){if(runningServers(dir,own))fail("Close all other Guppy instances before updating");}
// An editable browser document can outlive the Guppy process. Track its
// exact token durably, outside the user's database/backup fingerprint. No
// timestamp expires an editor. The epoch only distinguishes known live
// documents from unresolved registrations left by the previous process.
export function updateEditors(root,epoch){
  if(!uuid(epoch))fail("Invalid editor tracking epoch");
  const dir=updateRoot(root,true),base=localPath(dir,"editors",{directory:true,create:true});
  const read=id=>{if(!uuid(id))fail("Invalid editor token");const bytes=readFile(base,id+".json",4096,true);if(!bytes)return null;const entry=JSON.parse(bytes);if(!entry||Object.keys(entry).sort().join()!=="epoch,id"||entry.id!==id||!uuid(entry.epoch))fail("Invalid editor tracking receipt");return {bytes,entry};};
  function list(){const names=fs.readdirSync(base);if(names.length>2048)fail("Too many unresolved editor registrations");return names.filter(name=>{if(/^\.guppy-update-[a-f0-9-]{36}\.tmp$/.test(name))return false;if(!/^[a-f0-9-]{36}\.json$/.test(name))fail("Invalid editor tracking path");return true;}).map(name=>read(name.slice(0,-5))?.entry).filter(Boolean).sort((a,b)=>a.id.localeCompare(b.id));}
  function register(id,existingOnly=false){const prior=read(id);if(!prior&&existingOnly)return false;if(prior?.entry.epoch===epoch)return true;
    const bytes=jsonBytes({id,epoch});replaceOwned(base,id+".json",bytes,prior?sha256(prior.bytes):null);return true;}
  function leave(id){const prior=read(id);if(prior)removeOwned(base,id+".json",sha256(prior.bytes));}
  function recovery(id){const all=list(),own=all.find(x=>x.id===id);if(!own||own.epoch!==epoch)fail("Editor not registered");return {stale:all.filter(x=>x.id!==id&&x.epoch!==epoch).map(x=>x.id),live:all.filter(x=>x.id!==id&&x.epoch===epoch).length};}
  function recover(id,stale){const current=recovery(id);if(current.live||!current.stale.length||JSON.stringify(stale)!==JSON.stringify(current.stale))fail("Editor tracking changed");for(const token of stale){const prior=read(token);if(!prior||prior.entry.epoch===epoch)fail("Editor tracking changed");removeOwned(base,token+".json",sha256(prior.bytes));}}
  return {dir,list,register,leave,recovery,recover};
}
// Compare the exact logical SQLite snapshot, not WAL/SHM file names or file
// mtimes. A new edit/config/result after backup invalidates the plan. No DB
// migrations or writes from the launcher helper.
function fingerprint(file,immutable=false){const u=pathToFileURL(file);if(immutable)u.searchParams.set("immutable","1");const db=new DatabaseSync(u.href,{readOnly:true}),hash=createHash("sha256");try{db.exec("BEGIN");if(immutable&&db.prepare("PRAGMA quick_check").get()?.quick_check!=="ok")fail("Update backup database is damaged");const tables=db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();hash.update(JSON.stringify(tables));hash.update(JSON.stringify(db.prepare("PRAGMA user_version").get()));for(const {name} of tables){const q='"'+name.replaceAll('"','""')+'"';hash.update(JSON.stringify(name));for(const row of db.prepare("SELECT * FROM "+q+" ORDER BY rowid").iterate())hash.update(JSON.stringify(row)+"\n");}db.exec("COMMIT");return hash.digest("hex");}finally{db.close();}}
function validAudioFD(a){if(!a.isFile()||a.nlink!==1n||a.size<=0n||a.size>maxWavBytes)fail("Invalid update backup WAV");}
function verifyAudioFD(a,b,c){if(!["dev","ino","birthtimeNs","size","mtimeNs","ctimeNs","nlink"].every(k=>a[k]===b[k]&&a[k]===c[k])||c.nlink!==1n)fail("Update backup WAV changed");}
function audioReceipt(root,name){const p=localPath(root,name),fd=fs.openSync(p,readFlags),hash=createHash("sha256"),buffer=Buffer.allocUnsafe(1024*1024);try{const a=fs.fstatSync(fd,{bigint:true});validAudioFD(a);let n,total=0n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0){total+=BigInt(n);if(total>a.size)fail("Update backup WAV changed");hash.update(buffer.subarray(0,n));}if(total!==a.size||!samePath(fs.realpathSync(p),p))fail("Update backup WAV changed");const b=fs.fstatSync(fd,{bigint:true}),c=fs.lstatSync(p,{bigint:true});verifyAudioFD(a,b,c);return [String(a.size),hash.digest("hex")];}finally{fs.closeSync(fd);}}
function mediaFingerprint(data,backup,snap){const u=pathToFileURL(snap);u.searchParams.set("immutable","1");const db=new DatabaseSync(u.href,{readOnly:true}),hash=createHash("sha256");try{for(const r of db.prepare("SELECT kind,id,value FROM media WHERE kind IN ('voices','takes','asr-inputs','tool-inputs','tool-outputs') ORDER BY kind,id").iterate()){if(!uuid(r.id)||JSON.parse(r.value)?.id!==r.id)fail("Invalid update backup media receipt");const name=r.kind+"/"+r.id+".wav",a=audioReceipt(data,name),b=audioReceipt(backup,name);if(a.join()!==b.join())fail("Update backup WAV mismatch");hash.update(JSON.stringify([name,...a])+"\n");}return hash.digest("hex");}finally{db.close();}}
function backupPaths(dataRoot,backup){const data=canonicalDir(dataRoot),location=canonicalDir(backup),base=path.join(data,"backups"),folder=path.basename(location);if(!samePath(path.dirname(location),base)||!/^Guppy-\d+$/.test(folder))fail("Invalid update backup location");const marker=readFile(location,"complete.txt",4096);if(Number.isNaN(Date.parse(marker.toString())))fail("Update backup incomplete");for(const suffix of ["-wal","-shm","-journal"])if(fs.lstatSync(localPath(location,"guppy.db"+suffix),{throwIfNoEntry:false}))fail("Update backup has SQLite sidecars");const snap=localPath(location,"guppy.db"),live=localPath(data,"guppy.db"),hash=fingerprint(snap,true);if(hash!==fingerprint(live))fail("Data changed after update backup; retry update");return {data,location,snap,live,hash};}
function combineBackup(paths,media){const {data,location,live,hash}=paths;if(hash!==fingerprint(live))fail("Data changed during update backup check");return {dataRoot:data,backup:location,fingerprint:sha256(Buffer.from(hash+media))};}
export function dataBackupReceipt(dataRoot,backup){const p=backupPaths(dataRoot,backup);return combineBackup(p,mediaFingerprint(p.data,p.location,p.snap));}
async function audioReceiptAsync(root,name,check){const p=localPath(root,name),fd=await fs.promises.open(p,readFlags),hash=createHash("sha256"),buffer=Buffer.allocUnsafe(1024*1024);try{const a=await fd.stat({bigint:true});validAudioFD(a);let size=0n;for(;;){check();const {bytesRead}=await fd.read(buffer,0,buffer.length,null);if(!bytesRead)break;size+=BigInt(bytesRead);if(size>a.size)fail("Update backup WAV changed");hash.update(buffer.subarray(0,bytesRead));}if(size!==a.size||!samePath(fs.realpathSync(p),p))fail("Update backup WAV changed");verifyAudioFD(a,await fd.stat({bigint:true}),await fs.promises.lstat(p,{bigint:true}));check();return [String(a.size),hash.digest("hex")];}finally{await fd.close();}}
export async function dataBackupReceiptAsync(dataRoot,backup,{check=()=>{}}={}){check();const p=backupPaths(dataRoot,backup),u=pathToFileURL(p.snap),hash=createHash("sha256");u.searchParams.set("immutable","1");const db=new DatabaseSync(u.href,{readOnly:true});try{for(const r of db.prepare("SELECT kind,id,value FROM media WHERE kind IN ('voices','takes','asr-inputs','tool-inputs','tool-outputs') ORDER BY kind,id").iterate()){check();if(!uuid(r.id)||JSON.parse(r.value)?.id!==r.id)fail("Invalid update backup media receipt");const name=r.kind+"/"+r.id+".wav",a=await audioReceiptAsync(p.data,name,check),b=await audioReceiptAsync(p.location,name,check);if(a.join()!==b.join())fail("Update backup WAV mismatch");hash.update(JSON.stringify([name,...a])+"\n");}}finally{db.close();}check();return combineBackup(p,hash.digest("hex"));}
function verifyData(receipt,dataRoot){if(!receipt||!safeHash(receipt.fingerprint)||!samePath(receipt.dataRoot,canonicalDir(dataRoot)))fail("Update data directory changed");const fresh=dataBackupReceipt(dataRoot,receipt.backup);if(fresh.fingerprint!==receipt.fingerprint)fail("Data changed after update backup; retry update");}
function validPending(p){if(!p||p.format!==1||!uuid(p.id)||!stableVersion(p.version)||p.version.startsWith("v")||!safeHash(p.sha256)||!Number.isSafeInteger(p.size)||p.size<=0||p.size>maxArchive||!p.data)fail("Invalid prepared update");return p;}
export function stageUpdate(root,lock,bytes,release,data){if(bytes.length!==release.size||sha256(bytes)!==release.sha256)fail("Official release checksum mismatch");const archive=releaseArchive(bytes,release.version);planUpdate(root,archive);if(!data||!safeHash(data.fingerprint))fail("Update backup receipt unavailable");const p={format:1,id:randomUUID(),version:release.version,sha256:release.sha256,size:release.size,data};writeExclusive(lock.dir,"stage-"+p.id+"/release.zip",bytes);writeExclusive(lock.dir,"pending.json",jsonBytes(p));return p;}
export function pendingUpdate(root){const dir=updateRoot(root);const p=dir&&readJson(dir,"pending.json",1024*1024,true);return p?validPending(p):null;}
export function cancelPreparedUpdate(root,lock){const raw=readFile(lock.dir,"pending.json",1024*1024,true);if(!raw)return false;const p=validPending(JSON.parse(raw));removeOwned(lock.dir,"pending.json",sha256(raw));try{removeOwned(lock.dir,"stage-"+p.id+"/release.zip",p.sha256);fs.rmdirSync(localPath(lock.dir,"stage-"+p.id,{directory:true}));}catch{/* Never delete unrelated/changed staging bytes. */}return true;}
function backupInstall(root,dir,old,id){const base=localPath(dir,"backup-"+id,{directory:true,create:true});for(const [name,info] of Object.entries(old.manifest.files)){const b=readFile(root,name);if(sha256(b)!==info.sha256)fail("Installed file changed before backup");writeExclusive(base,name,b);}writeExclusive(base,updateManifest,old.bytes);installedRelease(base);return base;}
function validJournal(j){if(!j||j.format!==1||!uuid(j.id)||!Array.isArray(j.planned)||j.planned.length>maxEntries*2||new Set(j.planned.map(p=>p.name.toLowerCase())).size!==j.planned.length)fail("Invalid update rollback journal");for(const p of j.planned)if(!p||p.name!==updateManifest&&!installPath(p.name)||p.before!==null&&!safeHash(p.before)||p.after!==null&&!safeHash(p.after)||p.before===p.after)fail("Invalid update rollback path");return j;}
function rollback(root,dir,journal){const j=validJournal(journal),backup=localPath(dir,"backup-"+j.id,{directory:true}),old=installedRelease(backup);if(!old)fail("Update backup unavailable; manual recovery required");
  // First establish the rollback can restore every exact old owner and will
  // not overwrite an unexpected file. Then reverse only journal-owned edits.
  for(const p of j.planned){const before=p.name===updateManifest?sha256(old.bytes):old.manifest.files[p.name]?.sha256??null;if(before!==p.before)fail("Update rollback backup mismatch");const actual=readFile(root,p.name,maxEntry,true),hash=actual?sha256(actual):null;if(hash!==p.before&&hash!==p.after)fail("Update file changed; manual recovery required");}
  for(const p of [...j.planned].reverse()){const actual=readFile(root,p.name,maxEntry,true),hash=actual?sha256(actual):null;if(hash===p.before)continue;if(p.before===null)removeOwned(root,p.name,p.after);else replaceOwned(root,p.name,readFile(backup,p.name),p.after);}
  installedRelease(root);return backup;
}
export function applyPendingUpdate(root,dataRoot=path.resolve(root,"data"),{hook=()=>{}}={}){
  root=canonicalDir(root);const dir=updateRoot(root);if(!dir)return {state:"none"};const lock=acquireUpdateLock(root);
  try{
    const pendingRaw=readFile(dir,"pending.json",1024*1024,true),journalRaw=readFile(dir,"applying.json",1024*1024,true);if(!pendingRaw&&!journalRaw)return {state:"none"};requireNoOtherServers(dir);
    if(journalRaw){const old=rollback(root,dir,JSON.parse(journalRaw));removeOwned(dir,"applying.json",sha256(journalRaw));if(pendingRaw)cancelPreparedUpdate(root,lock);return {state:"rolled-back",backup:old};}
    let p;try{p=validPending(JSON.parse(pendingRaw));}catch(e){if(!installedRelease(root))throw e;writeExclusive(dir,"rejected-"+randomUUID()+".json",pendingRaw);removeOwned(dir,"pending.json",sha256(pendingRaw));fail("Invalid prepared update cleared; previous installation retained");}
    let journal;
    try{
      verifyData(p.data,dataRoot);const bytes=readFile(dir,"stage-"+p.id+"/release.zip",maxArchive);if(bytes.length!==p.size||sha256(bytes)!==p.sha256)fail("Prepared release checksum mismatch");const next=releaseArchive(bytes,p.version),{old,planned}=planUpdate(root,next),backup=backupInstall(root,dir,old,p.id);
      journal={format:1,id:p.id,planned};const jbytes=jsonBytes(journal);writeExclusive(dir,"applying.json",jbytes);hook("journal");
      for(const entry of planned){if(entry.after===null)removeOwned(root,entry.name,entry.before);else replaceOwned(root,entry.name,next.entries.get(entry.name),entry.before);hook("file",entry.name);}
      if(installedRelease(root).manifest.version!==p.version)fail("Update installed version mismatch");verifyData(p.data,dataRoot);
      // Clear pending first, then the verified journal. A crash before the
      // journal is removed rolls the whole code plan back, even if the ZIP
      // has already been removed; only the independent old copy is needed.
      cancelPreparedUpdate(root,lock);removeOwned(dir,"applying.json",sha256(jbytes));journal=null;return {state:"applied",version:p.version,backup,dataBackup:p.data.backup};
    }catch(error){if(journal){rollback(root,dir,journal);removeOwned(dir,"applying.json",sha256(jsonBytes(journal)));}cancelPreparedUpdate(root,lock);throw error;}
  }finally{lock.release();}
}
// Called by the portable launchers BEFORE starting a Guppy server. No CLI
// arguments are used as paths. Test code calls exported functions directly.
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
  try{if(fs.existsSync(path.join(root,updateDirectory,"applying.json")))console.log("Recovering interrupted Guppy update…");else if(fs.existsSync(path.join(root,updateDirectory,"pending.json")))console.log("Verifying prepared Guppy update and data backup…");const result=applyPendingUpdate(root,path.resolve(process.env.STUDIO_DATA||path.join(root,"data")));if(result.state==="applied")console.log("Guppy updated to "+result.version+". Previous installation: "+result.backup+". Data backup: "+result.dataBackup);if(result.state==="rolled-back")console.error("Interrupted update rolled back; previous installation retained: "+result.backup);}
  catch(e){console.error("Guppy update not applied: "+e.message+". Your data and prior backup are retained. Close other Guppy instances, then use the official release instructions if needed.");process.exitCode=1;}
}
