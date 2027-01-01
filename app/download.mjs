import fs from "node:fs";
import {open,statfs,link,unlink} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import bundled from "./catalog.json" with { type: "json" };
import {packageParts,relativeName,packageFile,verifyFile,verifyHandle,sameRevision} from "./packages.mjs";
export const catalog=[...bundled];

const win=process.platform==="win32";
const lstat=file=>fs.lstatSync(file,{throwIfNoEntry:false});
const sameFile=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino;
function partialInfo(file) {
  const info=lstat(file);
  if(info&&(!info.isFile()||info.nlink!==1||info.isSymbolicLink()))throw Error("Unsafe model partial file: "+file);
  return info;
}
async function openedPartial(handle,file,expected) {
  const info=await handle.stat(),current=partialInfo(file);
  if(!info.isFile()||info.nlink!==1||!sameRevision(info,current)||
    (expected&&!sameFile(info,expected)))throw Error("Model partial file changed: "+file);
  return info;
}

export async function download(item,dir,state,signal) {
  // Native companion files are verified/published first. Discovery of the
  // primary GGUF must never reveal an incomplete required sidecar package.
  let offset=0,file;
  for(const part of packageParts(item)) {
    signal.throwIfAborted();
    state.phase="download";
    file=await downloadFile(part,dir,state,signal,offset);
    offset+=part.size;
  }
  return file;
}

async function downloadFile(item,dir,state,signal,base) {
  const dest=packageFile(dir,relativeName(item),true),part=dest+".partial";
  const existing=lstat(dest);
  if(existing) {
    state.bytes=base+Math.min(existing.size,item.size);
    state.phase="verify";
    const verified=await verifyFile(dest,item,signal);
    // Recover a crash between atomic link(part,dest) and unlink(part). Both
    // names can then refer to the same verified inode. Remove only that exact
    // redundant staging name, never a separate/incomplete user-owned file.
    if(!sameRevision(verified,lstat(dest)))throw Error("Package file changed: "+dest);
    const staging=lstat(part);
    if(staging?.isFile()&&!staging.isSymbolicLink()&&sameRevision(staging,verified)) {
      signal.throwIfAborted();
      if(sameRevision(verified,lstat(dest))&&sameRevision(verified,lstat(part)))
        await unlink(part);
      const final=lstat(dest);
      if(!final?.isFile()||!sameFile(final,verified)||final.size!==verified.size||final.mtimeMs!==verified.mtimeMs)
        throw Error("Package file changed: "+dest);
    }
    return dest;
  }
  const initial=partialInfo(part);
  let pos=initial?.size||0;
  if(pos>item.size)throw Error("Unexpected size: "+part);
  const disk=await statfs(dir);
  if(disk.bavail*disk.bsize<item.size-pos)throw Error("Insufficient disk space");
  const start=Date.now(),offset=pos;
  state.bytes=base+pos;
  const flags=fs.constants;
  const handle=await open(part,flags.O_RDWR|(initial?0:flags.O_CREAT|flags.O_EXCL)|(win?0:flags.O_NOFOLLOW||0),0o600);
  let verified;
  try {
    const opened=await openedPartial(handle,part,initial);
    if(opened.size!==pos)throw Error("Model partial file changed: "+part);
    let failures=0;
    while(pos<item.size) {
      signal.throwIfAborted();
      const end=Math.min(pos+32*1024*1024,item.size)-1;
      const ctrl=new AbortController();
      try {
        const r=await fetch(item.url,{
          headers:{Range:"bytes="+pos+"-"+end},
          signal:AbortSignal.any([signal,ctrl.signal,AbortSignal.timeout(180000)]),
        });
        if(r.status!==206||r.headers.get("content-range")!=="bytes "+pos+"-"+end+"/"+item.size)
          throw Error("HTTP "+r.status+" (range)");
        for await(const buf of r.body) {
          signal.throwIfAborted();
          const info=await openedPartial(handle,part,opened);
          if(info.size!==pos)throw Error("Model partial file changed: "+part);
          if(pos+buf.length>end+1)throw Error("Invalid response");
          let n=0;
          while(n<buf.length) {
            const {bytesWritten}=await handle.write(buf,n,buf.length-n,pos);
            if(!bytesWritten)throw Error("Write failed");
            n+=bytesWritten;pos+=bytesWritten;
          }
          state.bytes=base+pos;
          state.rate=((pos-offset)*1000)/(Date.now()-start+1);
        }
        if(pos!==end+1)throw Error("Incomplete response");
        failures=0;
      } catch(e) {
        ctrl.abort();signal.throwIfAborted();
        // Retry transport errors, never unsafe/replaced local partials.
        const info=await openedPartial(handle,part,opened);
        if(info.size!==pos)throw Error("Model partial file changed: "+part);
        if(++failures>4||e.code==="ENOSPC")throw e;
        await delay(1000*failures,null,{signal});
      }
    }
    await handle.sync();
    const complete=await openedPartial(handle,part,opened);
    state.phase="verify";
    // Keep an invalid partial for inspection/retry; never delete an existing
    // file merely because verification fails.
    try {verified=await verifyHandle(handle,part,item.size,item.sha,signal,complete);}
    catch(e){
      if(e.message.startsWith("SHA-256 mismatch: "))throw Error(e.message+" (partial retained; move it before retrying)");
      throw e;
    }
    if(!sameRevision(verified,partialInfo(part)))throw Error("Model partial file changed: "+part);
    signal.throwIfAborted();
    try {
      // Atomic no-overwrite publication. Filesystems without hard-link support
      // cannot promise that a rename won't replace another process's file;
      // leave the complete verified partial intact rather than clobber it.
      await link(part,dest);
    } catch(e) {
      if(["EPERM","ENOTSUP","EOPNOTSUPP"].includes(e.code))throw Error("Model folder does not support safe publication: "+dir);
      throw e;
    }
    const published=lstat(dest),source=lstat(part);
    if(!published?.isFile()||!sameFile(published,verified)||!sameFile(source,published)||published.size!==item.size||published.mtimeMs!==verified.mtimeMs)
      throw Error("Published package file changed: "+dest);
    // Only the exact verified inode was published. Remove its staging name,
    // never a different/unrelated file that has appeared at .partial.
    if(sameFile(lstat(part),verified))await unlink(part);
  } finally {await handle.close();}
  return dest;
}
