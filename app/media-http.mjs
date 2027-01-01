import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Transform,Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".woff2": "font/woff2",
  ".png": "image/png", ".svg": "image/svg+xml",
};
const sameFile = (a,b) => a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino;

// A single valid byte range, including the suffix form used by media players.
// As before, unsupported range units or multipart requests get the full file.
// Never let an untrusted integer become an imprecise stream offset.
export function byteRange(header,size) {
  if (!header || !/^bytes=/i.test(header) || header.includes(","))
    return {start:0,end:size-1,partial:false};
  const match=/^bytes=(\d*)-(\d*)$/i.exec(header);
  if(!match||(!match[1]&&!match[2])||size===0)return null;
  const first=match[1]?Number(match[1]):null,last=match[2]?Number(match[2]):null;
  if(first!==null&&!Number.isSafeInteger(first)||last!==null&&!Number.isSafeInteger(last))return null;
  if(first===null) {
    if(last===0)return null;
    return {start:Math.max(0,size-last),end:size-1,partial:true};
  }
  if(first>=size||last!==null&&last<first)return null;
  return {start:first,end:Math.min(size-1,last??size-1),partial:true};
}

// A descriptor, not a second path-based open, owns the response. Reject
// directories, symlink files, and observed replacement before headers. For
// user media, also reject redirected voice/take directories. We do not claim
// atomic protection against arbitrary changes to every ancestor directory.
async function openRegular(file,mediaRoot) {
  let handle;
  try {
    const parent=path.dirname(file);
    async function checkParent() {
      if(!mediaRoot)return;
      const expected=path.join(await fsp.realpath(mediaRoot),path.basename(parent));
      const actual=await fsp.realpath(parent);
      if(path.relative(expected,actual)!=="")throw Error("Unsafe media directory");
    }
    await checkParent();
    const initial=await fsp.lstat(file);
    if(!initial.isFile())throw Error("Expected regular file");
    const noFollow=process.platform==="win32"?0:(fs.constants.O_NOFOLLOW||0);
    const nonblock=process.platform==="win32"?0:(fs.constants.O_NONBLOCK||0);
    handle=await fsp.open(file,fs.constants.O_RDONLY|noFollow|nonblock);
    const opened=await handle.stat();
    if(!sameFile(initial,opened)||!Number.isSafeInteger(opened.size))throw Error("File changed");
    await checkParent();
    if(!sameFile(opened,await fsp.lstat(file)))throw Error("File changed");
    return {handle,size:opened.size};
  }catch(e){if(handle)await handle.close().catch(()=>{});throw e;}
}

function exactLength(expected) {
  let remaining=expected;
  return new Transform({
    transform(chunk,encoding,done) {
      remaining-=chunk.length;
      done(remaining<0?Error("File size changed"):null,chunk);
    },
    flush(done){done(remaining===0?null:Error("File was truncated"));},
  });
}

export async function sendFile(req,res,file,{mediaRoot}={}) {
  const kind=types[path.extname(file)];
  let opened;
  try{if(kind)opened=await openRegular(file,mediaRoot);}catch{}
  if(!opened) {
    if(!res.destroyed){res.writeHead(404,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end("{}");}
    return;
  }
  const {handle,size}=opened;
  try{
    if(res.destroyed)return;
    const range=byteRange(req.headers.range,size);
    if(!range){res.writeHead(416,{"Accept-Ranges":"bytes","Content-Range":`bytes */${size}`,"Content-Length":0});res.end();return;}
    const {start,end,partial}=range,length=end-start+1;
    res.writeHead(partial?206:200,{
      "Content-Type":kind,"Accept-Ranges":"bytes","Content-Length":length,
      ...(partial?{"Content-Range":`bytes ${start}-${end}/${size}`}:{})
    });
    if(length===0){res.end();return;}
    // Pipeline attaches error handlers and cancels the read on disconnect.
    // A concurrent truncation must not be reported as a complete response.
    await pipeline(handle.createReadStream({start,end}),exactLength(length),res);
  }catch{
    // Headers may already have reached the client: never attempt a second
    // JSON response on a failed transfer. Only this connection is aborted.
    if(!res.destroyed)res.destroy();
  }finally{await handle.close().catch(()=>{});}
}

// Descriptor has already passed the task's exact registered-owner, geometry
// and full SHA-256 checks. Stream that descriptor only, never reopen a path.
// If it changes after headers, terminate rather than serve a false receipt.
export async function sendCheckedWav(req,res,opened){
  try{
    opened.check();const size=opened.item.size,range=byteRange(req.headers.range,size);
    if(!range){res.writeHead(416,{"Accept-Ranges":"bytes","Content-Range":`bytes */${size}`,"Content-Length":0});return res.end();}
    const {start,end,partial}=range;
    async function* chunks(){
      for(let off=start;off<=end;){opened.check();const buf=Buffer.allocUnsafe(Math.min(256*1024,end-off+1)),n=fs.readSync(opened.fd,buf,0,buf.length,off);if(n<=0)throw Error("Recording changed");opened.check();yield buf.subarray(0,n);off+=n;}
      opened.check();
    }
    res.writeHead(partial?206:200,{"Content-Type":"audio/wav","Cache-Control":"no-store","Accept-Ranges":"bytes","Content-Length":end-start+1,...(partial?{"Content-Range":`bytes ${start}-${end}/${size}`}:{})});
    try{await pipeline(Readable.from(chunks()),res);}catch{res.destroy();}
  }finally{opened.close();}
}
