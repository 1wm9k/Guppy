import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { inspectRuntime, markInstalled, publishRuntime } from "./runtime-integrity.mjs";
import manifest from "./dependencies.json" with { type: "json" };
const run = promisify(execFile),
  join = path.join,
  win = process.platform === "win32";
const cfg = manifest[process.platform],
  exe = win ? ".exe" : "";
const lstat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const size = (p) => {
  try {
    const info=lstat(p);
    return info?.isFile() && info.nlink===1 ? info.size : 0;
  } catch {return 0;}
};
const sameFile = (a,b) => a && b && a.dev === b.dev && a.ino === b.ino;
const sameReceipt = (a,b) => sameFile(a,b) && a.size===b.size &&
  a.mtimeMs===b.mtimeMs && a.ctimeMs===b.ctimeMs;

function safePartial(p) {
  const info = lstat(p);
  if (info && (!info.isFile() || info.nlink !== 1))
    throw Error("Unsafe runtime partial file: " + p);
  return info;
}

async function openedPartial(handle, p, expected) {
  const info = await handle.stat();
  const current = safePartial(p);
  if (!info.isFile() || info.nlink !== 1 || !sameFile(info,current) ||
      (expected && !sameFile(info,expected)))
    throw Error("Runtime partial file changed: " + p);
  return info;
}

export async function receive(item, p, signal, progress) {
  const initial = safePartial(p);
  let offset = initial?.size || 0;
  if (offset > item.size) throw Error("Unexpected partial size: " + p);
  progress(offset);
  let response;
  if (offset < item.size) {
    response = await fetch(item.url, {
      signal,
      headers: offset ? { Range: "bytes=" + offset + "-" } : {},
    });
    if (response.status !== 200 &&
        (response.status !== 206 || response.headers.get("content-range") !==
         "bytes " + offset + "-" + (item.size - 1) + "/" + item.size))
      throw Error("HTTP " + response.status + " / Range");
  }
  signal.throwIfAborted();
  const flags = fs.constants;
  // Never open with O_TRUNC. Check the opened regular inode first, including
  // on a 200 response that restarts a Range transfer. On POSIX, O_NOFOLLOW
  // rejects replacement symlinks during open; lstat/fstat also guard Windows.
  const mode = (response ? flags.O_RDWR : flags.O_RDONLY) |
    (initial ? 0 : flags.O_CREAT | flags.O_EXCL) |
    (win ? 0 : flags.O_NOFOLLOW || 0);
  const handle = await fs.promises.open(p, mode, 0o600);
  try {
    let info = await openedPartial(handle,p,initial);
    if (info.size !== offset) throw Error("Runtime partial size changed: " + p);
    if (response) {
      if (response.status === 200) {
        await handle.truncate(0);
        offset = 0;
        progress(0);
      }
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        info = await openedPartial(handle,p,initial);
        if (info.size !== offset || offset + chunk.length > item.size)
          throw Error("Unexpected partial size: " + p);
        let written = 0;
        while (written < chunk.length) {
          const { bytesWritten } = await handle.write(chunk,written,chunk.length-written,offset);
          if (!bytesWritten) throw Error("Short write: " + p);
          written += bytesWritten;
          offset += bytesWritten;
        }
        progress(offset);
      }
      await handle.sync();
    }
    info = await openedPartial(handle,p,initial);
    if (info.size !== item.size) throw Error("Incomplete download");
    const before=info;
    const hash = createHash("sha256"), buffer=Buffer.alloc(1024*1024);
    let pos=0;
    while (pos < item.size) {
      signal.throwIfAborted();
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,item.size-pos),pos);
      if (!bytesRead) throw Error("Incomplete download");
      hash.update(buffer.subarray(0,bytesRead));
      pos+=bytesRead;
    }
    info = await openedPartial(handle,p,initial);
    if (!sameReceipt(before,info) || info.size !== item.size || hash.digest("hex") !== item.sha256)
      throw Error("SHA-256 mismatch: " + p + " (partial retained; move it before retrying)");
    return {dev:info.dev,ino:info.ino,size:info.size,mtimeMs:info.mtimeMs,ctimeMs:info.ctimeMs};
  } finally {
    await handle.close();
  }
}
export function checkSpace(available, required) {
  if (available < required)
    throw Error("Not enough disk space / Недостаточно места");
}
export async function unpack(file, dir, signal) {
  const opts = { signal, windowsHide: true, maxBuffer: 16000000 };
  const { stdout } = await run("tar", ["-tf", file], opts);
  for (const name of stdout.split(/\r?\n/)) {
    if (/^[\\/]|:|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(name))
      throw Error("Unsafe archive path");
  }
  await run("tar", ["-xf", file, "-C", dir], opts);
}
export async function installer(root, models, store, installed, {
  config=cfg, legacyRoot=path.resolve("runtime"),
}={}) {
  const cfg=config;
  const state = {
    dir: path.resolve("runtime"),
    backend: cfg.backend,
    ready: false,
    busy: false,
    checking:false,
    items: [],
    error: "",
  };
  state.dir = store.config("runtime")?.dir || state.dir;
  const groups = [
    ["ffmpeg"],
    Object.keys(cfg.components).filter((k) => k !== "ffmpeg"),
  ];
  const legacy=legacyRoot;
  const receiptKey="runtime-receipts-v2";
  const receipts=()=>{
    const value=store.config(receiptKey);
    return Array.isArray(value)?value:[];
  };
  const external = !!(process.env.DRAMA_URL || process.env.DRAMA_BIN);
  function options(keys,old=false) {
    const audio=keys[0]==="audio";
    return {
      required:keys.flatMap(k=>cfg.components[k].files.map(file=>
        old && k==="ffmpeg" ? path.basename(file) : file)),
      archives:keys.map(k=>[k,cfg.components[k].sha256]),
      executable:(audio?"audiocpp_server":old?"ffmpeg":"package/ffmpeg")+exe,
      kind:audio?"audio":"ffmpeg",
      marker:old?".guppy-"+keys[0]+"-legacy-runtime-v1.json":".guppy-runtime-v2.json",
      legacy:old,
    };
  }
  async function group(dir,keys,signal) {
    const stamp = keys.map(k=>cfg.components[k].sha256.slice(0,12)).join("-");
    const target = join(dir, keys[0]+"-"+stamp);
    const status=await inspectRuntime(target,options(keys),receipts(),signal);
    // Legacy files are left untouched. A verified installation gets a fresh
    // versioned directory, even if the old runtime previously worked.
    const oldTarget=keys[0]==="ffmpeg"?legacy:join(legacy,"audio");
    const old=status.present?{present:false}:await inspectRuntime(oldTarget,options(keys,true),[],signal);
    return {keys,target,root:status.root,valid:status.valid,
      repair:(status.present&&!status.valid)||old.present,
      error:status.error||old.error};
  }
  async function inspect(dir,signal) {
    const info=[];
    for(const keys of groups)info.push(await group(dir,keys,signal));
    return info;
  }
  function activate(info) {
    const [ff,a]=info;
    state.ready=false;
    if (!ff.valid||!a.valid) return;
    process.env.DRAMA_BIN=join(a.root,"audiocpp_server"+exe);
    state.ffmpeg=join(ff.root,"package","ffmpeg"+exe);
    state.ready=true;
  }
  // Only an installer-owned, exact verified audio archive may supply the
  // optional local CLI. The caller override flag is captured before activate
  // sets DRAMA_BIN internally; never probe/execute an external override.
  const cliName="audiocpp_cli"+exe;
  function cliTarget(){const keys=groups[1],stamp=keys.map(k=>cfg.components[k].sha256.slice(0,12)).join("-");return join(state.dir,keys[0]+"-"+stamp);}
  function quickCliStatus(){
    if(external)return {available:false,reason:"external-runtime"};
    if(!state.ready||state.busy)return {available:false,reason:"runtime-required"};
    try{const item=lstat(join(cliTarget(),cliName));if(!item?.isFile()||item.isSymbolicLink()||!item.size||!win&&!(item.mode&0o111))return {available:false,reason:"runtime-required"};}
    catch{return {available:false,reason:"runtime-required"};}
    return {available:true};
  }
  async function verifyQuickCli(signal){
    if(!quickCliStatus().available)throw Error("Quick transcript runtime unavailable");
    const target=cliTarget(),opts=options(groups[1]);
    opts.required=[...opts.required,cliName];opts.executable=cliName;opts.captureFingerprints=true;
    const checked=await inspectRuntime(target,opts,receipts(),signal);
    const sha=checked.fingerprints?.get(cliName)?.content?.sha256;
    if(!checked.valid||! /^[a-f0-9]{64}$/.test(sha||""))throw Error("Quick transcript runtime unavailable");
    const ensure=async signal=>{
      if(!quickCliStatus().available||cliTarget()!==target)throw Error("Quick transcript runtime changed");
      const now=await inspectRuntime(target,{...opts,verifiedFingerprints:checked.fingerprints},receipts(),signal);
      if(!now.valid||now.root!==checked.root||now.markerSha256!==checked.markerSha256)throw Error("Quick transcript runtime changed");
    };
    return {cli:join(checked.root,cliName),sha,ensure};
  }
  let controller;
  function plan(dir,info,report=true) {
    const missing=info.filter(g=>!g.valid);
    state.repair=missing.some(g=>g.repair);
    state.items = missing.flatMap(g=>g.keys.map(key=>({
      key,size:cfg.components[key].size,
      done:Math.min(size(join(dir,cfg.components[key].sha256+".part")),cfg.components[key].size),
    })));
    state.required=state.items.reduce((s,i)=>s+i.size*5-i.done,64000000);
    if(report)
      state.error=missing.filter(g=>g.repair).map(g=>g.error).filter(Boolean).join("; ");
    return missing;
  }
  if (external) {
    state.ready=true;
    const local=join(legacy,"ffmpeg"+exe);
    if(lstat(local)?.isFile())state.ffmpeg=local;
    state.required=0;
  } else {
    const info=await inspect(state.dir);
    activate(info);
    plan(state.dir,info);
  }
  async function install(dir, missing, signal) {
    fs.mkdirSync(dir, { recursive: true });
    const stat = fs.statfsSync(dir);
    checkSpace(stat.bavail * stat.bsize, state.required);
    const part = (k) => join(dir, cfg.components[k].sha256 + ".part");
    const downloads=new Map();
    const jobs = state.items.map(async (item) => {
      try {
        const receipt=await receive(
          cfg.components[item.key],
          part(item.key),
          signal,
          (n) => (item.done = n),
        );
        downloads.set(item.key,receipt);
        item.verified = true;
      } catch (e) {
        if (!signal.aborted) controller.abort(e);
        throw e;
      }
    });
    await Promise.allSettled(jobs);
    signal.throwIfAborted();
    for (const g of missing) {
      const tmp = fs.mkdtempSync(join(dir, ".guppy-"));
      try {
        for(const key of g.keys) {
          const receipt=downloads.get(key);
          const verify=()=>{
            const info=safePartial(part(key));
            if(!sameReceipt(info,receipt))
              throw Error("Verified runtime archive changed: "+part(key));
          };
          verify();
          await unpack(part(key),tmp,signal);
          verify();
        }
        const bin=join(tmp,options(g.keys).executable);
        const executable=lstat(bin);
        if(!win&&executable?.isFile()&&executable.nlink===1)fs.chmodSync(bin,0o755);
        signal.throwIfAborted();
        const runtimeOptions=options(g.keys);
        const markerSha256=await markInstalled(tmp,runtimeOptions,signal);
        signal.throwIfAborted();
        publishRuntime(tmp,g.target);
        const receipt={root:fs.realpathSync(g.target),archives:runtimeOptions.archives,markerSha256};
        // Only a successful explicit verified installation writes a receipt.
        // Store it separately from user-selectable package directories.
        store.config(receiptKey,[...receipts().filter(r=>r?.root!==receipt.root).slice(-63),receipt]);
        for(const key of g.keys) {
          // Remove only the same successfully used verified archive. A
          // replaced, linked or unexpected file is left untouched.
          try {
            const info=safePartial(part(key)), receipt=downloads.get(key);
            if(sameReceipt(info,receipt))fs.unlinkSync(part(key));
          } catch {}
        }
      } finally {
        await fs.promises.rm(tmp, { recursive: true, force: true });
      }
    }
    const verified=await inspect(dir,signal);
    signal.throwIfAborted();
    activate(verified);
    if (!state.ready) throw Error("Incomplete installation");
    store.config("runtime", { dir });
    state.repair=false;
    await models.init();
    installed?.();
  }
  return {
    state,
    quickCliStatus,
    verifyQuickCli,
    action(b) {
      if (state.ready) return state;
      if (b.action === "cancel")
        controller?.abort(Error("Cancelled / Отменено"));
      else if (!state.busy) {
        if (
          typeof b.dir !== "string" ||
          !path.isAbsolute(b.dir) ||
          b.backend !== cfg.backend
        )
          throw Error("Check path and backend");
        if(!["plan","install"].includes(b.action))throw Error("Unknown install action");
        const dir=state.dir=path.resolve(b.dir), installing=b.action==="install";
        controller=new AbortController();
        const signal=controller.signal;
        state.busy=true;
        state.checking=true;
        state.items=[];
        state.error="";
        (async()=>{
          const info=await inspect(dir,signal);
          signal.throwIfAborted();
          const missing=plan(dir,info,!installing);
          state.checking=false;
          if(installing)await install(dir,missing,signal);
        })().catch(e=>{state.error=e.message;})
          .finally(()=>{state.busy=false;state.checking=false;});
      }
      return state;
    },
  };
}
