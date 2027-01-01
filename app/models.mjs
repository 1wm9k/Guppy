import { families, profileFor, detectVariant } from "./model-profiles.mjs";
import { database } from "./database.mjs";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { defaults, validate, detect, launch } from "./performance.mjs";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { catalog, download } from "./download.mjs";
import { createEspeak, espeakPolicy, espeakChildEnv, espeakGroups } from "./espeak.mjs";
import { deletionIdentity,deletionManager } from "./deletion.mjs";
import {inspectNative,diagnosticReadiness} from "./diagnostics.mjs";
import {discoverModels,readDiscoveredModel,discoveredCompanion,validateDiscoveryRoot} from "./model-discovery.mjs";
import { assertVerifiedFiles, checkLoaded, createPackageVerifier, downloadDirectory, loadManaged, nativeDescriptor, packageFile,
  relativeName, samePath, verifiedNativePackage } from "./packages.mjs";
const win = process.platform === "win32";
const run = promisify(execFile);
const exe = win ? "audiocpp_server.exe" : "audiocpp_server";
async function browse(folder) {
  const opt = { windowsHide: true };
  if (win) {
    const cmd =
      "Add-Type -AssemblyName System.Windows.Forms; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $d=New-Object Windows.Forms." +
      (folder
        ? "FolderBrowserDialog"
        : 'OpenFileDialog; $d.Filter="GGUF|*.gguf"') +
      '; if ($d.ShowDialog() -eq "OK") { $d.' +
      (folder ? "SelectedPath" : "FileName") +
      " }";
    return (
      await run("powershell.exe", ["-NoProfile", "-STA", "-Command", cmd], opt)
    ).stdout.trim();
  }
  try {
    return (
      await run("zenity", [
        "--file-selection",
        folder ? "--directory" : "--file-filter=*.gguf",
      ])
    ).stdout.trim();
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  return (
    await run(
      "kdialog",
      folder
        ? ["--getexistingdirectory"]
        : ["--getopenfilename", ".", "*.gguf"],
    )
  ).stdout.trim();
}
export { families };

function requiredAdapterPath(value) {
  if (value === "") return "";
  if (
    typeof value !== "string" ||
    !path.isAbsolute(value) ||
    !fs.existsSync(value)
  )
    throw Error("LoRA: " + String(value));
  return fs.realpathSync(value);
}

// Read only bounded GGUF metadata. Never scan tensor data for family names.
export function identify(file) { return identifyFile(file); }
function identifyFile(file, primaryOnly=false, discovered=null) {
  const stat = discovered?.stat||fs.statSync(file);
  if (!stat.isFile() || !file.toLowerCase().endsWith(".gguf"))
    throw Error("Expected .gguf");
  const fd = discovered?undefined:fs.openSync(file, "r");
  try {
    const b = discovered?.metadata||Buffer.alloc(Math.min(stat.size, 1024 * 1024));
    if(fd!==undefined)fs.readSync(fd, b);
    if (
      b.toString("ascii", 0, 4) !== "GGUF" ||
      ![2, 3].includes(b.readUInt32LE(4)) ||
      !b.readBigUInt64LE(8)
    )
      throw Error("Invalid GGUF");
    let pos = 24,
      ggufName,
      arch,
      family;
    const metadata={};
    function string() {
      const n = Number(b.readBigUInt64LE(pos));
      pos += 8;
      if (n > b.length - pos) throw Error("Unsupported metadata");
      pos += n;
      return b.toString("utf8", pos - n, pos);
    }
    if(discovered){
      const identity=discovered.identity;
      ggufName=identity["general.name"];arch=identity["general.architecture"];family=identity["audiocpp.model_spec.family"];
      for(const key of ["sanotts.voice","sanotts.graph"])if(Object.hasOwn(identity,key))metadata[key]=identity[key];
    }else for (let i = 0; i < Math.min(512, Number(b.readBigUInt64LE(16))); i++) {
      const k = string(),
        type = b.readUInt32LE(pos);
      pos += 4;
      if (type === 8) {
        const value = string();
        if (k === "general.name") ggufName = value;
        if (k === "general.architecture") arch = value;
        if (k === "audiocpp.model_spec.family") family = value;
        if(k==="sanotts.voice"||k==="sanotts.graph")metadata[k]=value;
      } else {
        const widths=[1,1,2,2,4,4,4,1,0,0,8,8,8];
        if(type===9) {
          // Existing audiocpp/XTTS identification intentionally stops at
          // bulky arrays; Sano's compact native metadata can occur later.
          if(arch&&arch!=="sanotts")break;
          if(pos+12>b.length)break;
          const kind=b.readUInt32LE(pos),count=Number(b.readBigUInt64LE(pos+4));pos+=12;
          if(kind===8) {
            if(count>4096)break;
            try{for(let j=0;j<count;j++)string();}catch{break;}
          } else {
            const bytes=widths[kind]*count;
            if(!widths[kind]||!Number.isSafeInteger(bytes)||bytes>b.length-pos)break;
            pos+=bytes;
          }
        } else {
          const width=widths[type];if(!width||pos+width>b.length)break;pos+=width;
        }
      }
      if (arch==="audiocpp" && family) break;
    }
    let item = catalog.find((c) => c.name === path.basename(file));
    if(discovered&&item&&(family&&family!==item.family||item.ggufName&&ggufName&&item.ggufName!==ggufName))
      throw Object.assign(Error("Catalog filename conflicts with GGUF metadata"),{discoveryCode:"ambiguous"});
    const matchPinned=c=>c.ggufName===ggufName&&c.size===stat.size&&
      (c.ggufArchitecture||"audiocpp")===arch&&Object.entries(c.ggufMetadata||{}).every(([k,v])=>metadata[k]===v)&&nativeDescriptor(c);
    // Some supported community packages use their own GGUF architecture.
    // Only an exact bundled artifact may establish that non-audiocpp identity.
    const custom=catalog.filter(c=>c.pinnedArtifact===true&&typeof c.ggufArchitecture==="string"&&c.ggufArchitecture===arch);
    if(custom.length) {
      const candidate=custom.find(c=>(!family||c.family===family)&&matchPinned(c));
      if(!candidate||(item&&item.id!==candidate.id))throw Error("Unsupported "+families[custom[0].family]+" artifact");
      item=candidate;family=candidate.family;
    } else if (item?.ggufName && item.ggufName === ggufName && !family)
      family = item.family;
    else if (arch !== "audiocpp" || !Object.hasOwn(families, family))
      throw Error("Expected supported audio.cpp GGUF");
    const pinned=catalog.filter(c=>c.family===family&&c.pinnedArtifact===true);
    if(pinned.length) {
      // Bounded metadata and exact size only nominate the bundled artifact;
      // add/start verify every SHA, including renamed primary and sidecars.
      const candidate=pinned.find(matchPinned);
      if(!candidate||(item&&item.id!==candidate.id))throw Error("Unsupported "+families[family]+" artifact");
      item=candidate;
    }
    if (item?.assets && !primaryOnly) {
      for (const asset of item.assets) {
        const part = packageFile(path.dirname(file), relativeName(asset));
        const info = discovered?discoveredCompanion(part,discovered):fs.lstatSync(part, { throwIfNoEntry: false });
        if (!info?.isFile() || info.size !== asset.size)
          throw Error("Missing or incomplete " + relativeName(asset));
      }
    }
    if(item?.configIdentity&&!primaryOnly) {
      let config;
      try{const p=packageFile(path.dirname(file),"config.json");config=JSON.parse(discovered?discoveredCompanion(p,discovered,65536).toString("utf8"):fs.readFileSync(p,"utf8"));}
      catch(e){if(e.discoveryCode)throw e;throw Error("Unsupported "+families[family]+" config");}
      if(!Object.entries(item.configIdentity).every(([k,v])=>config?.[k]===v))throw Error("Unsupported "+families[family]+" config");
    }
    if (item && (item.size !== stat.size || item.family !== family))
      throw Error("Incomplete GGUF");
    const variant = detectVariant(family, b, item);
    profileFor({ family, variant });
    if (item && item.variant !== variant)
      throw Error("Unexpected model variant");
    return {
      variant,
      file,
      family,
      size: stat.size,
      name: path.basename(file),
      quant: item?.quant || "",
      catalogId: item?.id,
      ...(profileFor({family,variant}).task?{task:profileFor({family,variant}).task}:{}),
      id: createHash("sha256")
        .update(win ? file.toLowerCase() : file)
        .digest("hex")
        .slice(0, 20),
    };
  } finally {
    if(fd!==undefined)fs.closeSync(fd);
  }
}

function identifyRegistered(item,primaryOnly=false){
  return identifyFile(item.file,primaryOnly,item.discovered?readDiscoveredModel(item.file,path.dirname(item.file)):null);
}
export function manager(
  root,
  base,
  model,
  warm = () => {},
  store = database(root),
  deletions=deletionManager(root,store),
  recovery=null,
) {
  const external = !!process.env.DRAMA_URL;
  const phonemizer=createEspeak(store),verifier=createPackageVerifier();
  let loadedDependency, dependencyFailureId,loadedVerification,verificationTask,verificationSequence=0,designPreviewOwner;
  const state = {
    phase: "select",
    dir: path.resolve("models"),
    file: "",
    external,
    catalog,
    families,
    items: [],
    family: "fish_drama3",
    tuning: { ...defaults },
    auto: false,
    idle: 0,
    backend: "auto",
  };
  let child,
    job,
    diagnosticRevision=0,
    changing = false,
    managed = false,
    nativeHalfClose = false,
    signature = "",
    lastUsed = Date.now(),
    memory,
    probeTime = 0;
  const current = () => state.items.find((i) => i.file === state.file);
  function modelConfig() {
    const { file, dir, pending, pendingDirectory, tuning, items, auto, idle, backend } = state;
    return {
      version: 5,
      knownFamilies: Object.keys(families),
      file,
      dir,
      pending,
      pendingDirectory,
      tuning,
      items,
      auto,
      idle,
      backend,
    };
  }
  function save(){store.config("model",modelConfig());}
  // A SQLite trigger may ignore an INSERT without throwing. Settings must
  // not become live (or reload a ready engine) until their exact durable
  // acknowledgement commits. Patch only these settings, not a stale copy
  // of unrelated installed model metadata from another Studio instance.
  function saveSettings(patch){
    try{
      store.transaction(()=>{
        const previous=store.config("model");
        if(previous!==null&&(!previous||typeof previous!=="object"||Array.isArray(previous)))throw Error();
        // A legacy init normalization can itself have been refused by an
        // earlier SQLite fault. Once init is settled, retry that normalization
        // together with the requested setting, preserving the old schema's
        // startup semantics (versions before 4 ignore saved auto=true).
        const legacy=previous!==null&&!(previous.version>=4);
        if(legacy&&changing)throw Error();
        const source=legacy?{...previous,...modelConfig()}:previous??modelConfig();
        const next={...source,...patch};
        const exact=JSON.stringify(next);
        if(previous&&JSON.stringify(previous)===exact)return;
        store.config("model",next);
        if(JSON.stringify(store.config("model"))!==exact)throw Error();
      });
    }catch{throw Error("Could not save model settings; retry");}
    Object.assign(state,patch);
  }
  async function scanConfigured(){
    if(state.pending)throw Error("Resume or cancel the pending download");
    const before=store.config("model");
    // A settings save must be acknowledged, and no older manager snapshot
    // may replace newer paths or inventory from another instance.
    if(!before||!samePath(before.dir,state.dir)||JSON.stringify(before.items)!==JSON.stringify(state.items))throw Error("Model discovery changed; refresh and rescan");
    const names=new Set(catalog.flatMap(c=>(c.assets||[]).map(asset=>relativeName(asset).split("/").at(-1).toLowerCase())).filter(n=>n.endsWith(".gguf")));
    let found;
    try{found=await discoverModels(state.dir,state.items,(file,probe)=>identifyFile(file,false,probe),{companion:file=>names.has(path.basename(file).toLowerCase())&&!catalog.some(c=>c.name.toLowerCase()===path.basename(file).toLowerCase())});}
    catch(e){throw Error(({unsafe:"Choose a real model folder without links",missing:"Model folder unavailable",unreadable:"Model folder unavailable",changed:"Model discovery changed; refresh and rescan",scan_limit:"Model discovery limit reached; choose a smaller folder"})[e.discoveryCode]||"Could not scan model folder");}
    if(found.items.length){
      const items=[...state.items,...found.items.map(meta=>({...meta,owned:false,discovered:true,tuning:{...defaults}}))];
      try{store.transaction(()=>{
        const current=store.config("model");if(JSON.stringify(current)!==JSON.stringify(before))throw Error("Model discovery changed; refresh and rescan");
        found.verify();
        const next={...current,items};store.config("model",next);
        if(JSON.stringify(store.config("model"))!==JSON.stringify(next))throw Error("Could not save discovered models; rescan");
        found.verify();
      });}catch(e){throw Error(e.discoveryCode?"Model discovery changed; refresh and rescan":e.message==="Model discovery changed; refresh and rescan"?e.message:"Could not save discovered models; rescan");}
      state.items=items;
    }else if(JSON.stringify(store.config("model"))!==JSON.stringify(before))throw Error("Model discovery changed; refresh and rescan");
    // No add(), warm(), verifyArtifact(), selection, download or engine
    // action. Catalog identities remain unverified until explicit Verify/Load.
    return {discovery:found.report};
  }
  const artifactFor=item=>catalog.find(c=>c.id===item?.catalogId&&c.family===item.family&&c.variant===item.variant&&c.size===item.size);
  const canStream=(item,p)=>!external&&(p.task||"tts")==="tts"&&!!p.streaming&&
    (!p.streamCatalogId||artifactFor(item)?.id===p.streamCatalogId);
  function expectedArtifact(meta,previous) {
    // A formerly catalog-identified item cannot quietly downgrade to an
    // unknown custom weight if its manifest or identity is missing/changed.
    if(previous?.catalogId&&previous.catalogId!==meta.catalogId)throw Error("Catalog model identity changed");
    const artifact=artifactFor(meta);
    if(meta.catalogId&&!artifact)throw Error("Catalog manifest unavailable");
    return artifact;
  }
  async function verifyArtifact(meta,artifact,signal,{force=false,kind="load"}={}) {
    if(!artifact)return null;
    const controller=new AbortController(),combined=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
    const task={controller,token:++verificationSequence,kind,id:meta.id,name:meta.name,bytes:0,total:[artifact,...(artifact.assets||[])].reduce((n,p)=>n+p.size,0)};
    verificationTask=task;
    try {
      return await verifier.verify(artifact,meta.file,{signal:combined,force,onProgress:(bytes,total)=>{task.bytes=bytes;task.total=total;}});
    }catch(e){if(combined.aborted)throw Object.assign(Error("Verification cancelled"),{code:"VERIFY_CANCELLED"});throw e;}
    finally{if(verificationTask===task)verificationTask=undefined;}
  }
  async function add(file, owned = false, signal) {
    const meta = identify(fs.realpathSync(file));
    let item = state.items.find((i) => i.id === meta.id);
    // Every recognized immutable package (native or flat) is verified before
    // registration. A supported custom GGUF with no manifest is still allowed.
    const artifact=expectedArtifact(meta,item),verified=await verifyArtifact(meta,artifact,signal,{kind:"import"});
    assertVerifiedFiles(verified);signal?.throwIfAborted();
    if (!item) {
      item = { ...meta, owned, tuning: { ...defaults } };
      state.items.push(item);
    } else Object.assign(item, meta);
    warm(item);
    return item;
  }
  function clearLoadMethod() {
    designPreviewOwner=undefined;
    if(loadedDependency)phonemizer.clearVerified();
    loadedDependency=undefined;loadedVerification=undefined;
    delete state.loadMethod;
    delete state.packageId;
  }
  function select(item) {
    clearLoadMethod();
    delete state.failedModel;
    dependencyFailureId=undefined;
    state.file = item?.file || "";
    state.family = item?.family || "fish_drama3";
    state.tuning = item?.tuning || { ...defaults };
    state.layers = null;
  }
  function fail(e) {
    clearLoadMethod();
    // Preflight can fail before selecting the requested item. Retain the
    // failed target separately from the prior active model/workspace identity.
    const failed=state.target||(!state.pending?current()?.id:undefined);
    if(failed)state.failedModel=failed;
    else delete state.failedModel;
    dependencyFailureId=String(e.code||"").startsWith("ESPEAK_")?failed:undefined;
    state.phase = "error";
    state.error = e.message;
  }
  function snapshotFailure() {
    if(state.phase!=="error"||!state.failedModel)return null;
    return {id:state.failedModel,error:state.error,dependency:dependencyFailureId===state.failedModel};
  }
  function restoreFailure(failure) {
    if(failure&&state.items.some(i=>i.id===failure.id)) {
      state.failedModel=failure.id;state.error=failure.error;state.phase="error";
      dependencyFailureId=failure.dependency?failure.id:undefined;
    }
  }
  async function call(url, body, timeout = 4000) {
    const r = await fetch(base + url, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    const data = await r.json();
    if (!r.ok) throw Object.assign(Error(data.error?.message || "audio.cpp " + r.status), {
      status:r.status, type:data.error?.type,
    });
    return data;
  }
  async function stop() {
    const p = child;
    child = null;
    signature = "";
    managed = false;
    nativeHalfClose = false;
    clearLoadMethod();
    if (p && p.exitCode == null)
      await new Promise((resolve) => {
        p.once("exit", resolve);
        p.kill();
      });
  }
  async function spawnEngine(args, bin=path.resolve(process.env.DRAMA_BIN || "runtime/audio/" + exe), dependency, route) {
    const cwd = path.dirname(bin);
    if (!fs.existsSync(bin)) throw Error("Missing audio.cpp: " + bin);
    const port = Number(new URL(base).port);
    await new Promise((resolve, reject) => {
      const s = net.createServer();
      s.once("error", () => reject(Error("Port " + port + " is in use")));
      s.listen(port, "127.0.0.1", () => s.close(resolve));
    });
    const log = fs.openSync(path.join(root, "audio.log"), "a");
    const env=espeakChildEnv({...process.env,LD_LIBRARY_PATH:cwd+":"+(process.env.LD_LIBRARY_PATH||"")},dependency,route);
    // Chotu's validated paths are set only in this child; Sano uses explicit
    // session options. The parent environment and other models stay unchanged.
    try {
      const p = (child = spawn(
        bin,
        ["--host", "127.0.0.1", "--port", String(port), ...args],
        {
          cwd,
          windowsHide: true,
          stdio: ["ignore", log, log],
          env,
        },
      ));
      const gone = () => {
        if (child === p) {
          child = null;
          fail(Error("audio.cpp stopped · " + path.join(root, "audio.log")));
        }
      };
      p.once("exit", gone);
      p.once("error", gone);
      for (let i = 0; i < 1200 && child === p; i++) {
        const h = await call("/health", null, 1200).catch(() => null);
        if (h) return h;
        await delay(250);
      }
      throw Error("audio.cpp startup failed · audio.log");
    } finally {
      fs.closeSync(log);
    }
  }
  const engineId = () => (external ? model : "guppy-" + current()?.id);
  async function unload() {
    if (child && current()) {
      if (managed)
        await call("/v1/models/unload", { id: engineId() }, 120000).catch(
          async () => stop(),
        );
      else await stop();
    }
    clearLoadMethod();
    delete state.failedModel;
    dependencyFailureId=undefined;
    state.phase = current() ? "idle" : "select";
    state.error = "";
  }
  async function start(item) {
    if(recovery?.blocked())throw Error("Generation stop could not be confirmed; check server");
    if (!item) throw Error("Choose a model");
    const detected = identifyRegistered(item);
    if (detected.family !== item.family || detected.variant !== item.variant || detected.id!==item.id)
      throw Error("Model changed");
    const entryForFile=expectedArtifact(detected,item);
    const verified=await verifyArtifact(detected,entryForFile);
    const placement=entryForFile?await verifiedNativePackage(detected,entryForFile,undefined,verified):null;
    const native=placement?.root?placement:null;
    // Native-capable packages use native identity validation; every known
    // artifact uses its verified exact path/receipt regardless of engine age.
    const tagged=!!placement;
    const tts=profileFor(detected),task=tts.task||"tts";
    // Each family has a specific dependency transport and language data.
    const policy=tts.dependency==="espeak"?espeakPolicy(item.family):null;
    const dep=policy?phonemizer.require(policy.language):null;
    const ensure=()=>{
      assertVerifiedFiles(verified);
      if(dep&&!phonemizer.matches(dep))throw Object.assign(Error("eSpeak-ng: Dependency changed; configure and reload"),{code:"ESPEAK_CHANGED"});
    };
    ensure();Object.assign(item,detected);
    state.phase = "loading";
    state.error = "";
    const old = current();
    if (child && old) await unload();
    ensure();state.phase = "loading";
    select(item);
    save();
    const t = item.tuning,
      g = await detect();
    if (state.backend !== "auto") g.backend = state.backend;
    // CPU-only speech models must also work on machines set to CUDA/Vulkan.
    if (tts.backend === "cpu") g.backend = "cpu";
    state.gpu = g;
    const profile = tts.tuning ? launch(t, g, item.file) : null;
    state.layers = profile?.layers;
    const opts = {};
    if(dep&&policy.route==="session") {
      // espeakPolicy only permits explicitly verified family routes.
      opts[item.family+".espeak_library_path"]=dep.library;
      opts[item.family+".espeak_data_path"]=dep.data;
    }
    if (tts.loraOption && item.lora) {
      opts[tts.loraOption] = item.lora;
      opts[tts.loraOption + "_scale"] = String(item.loraScale ?? 1);
    }
    profile?.args.forEach((v, i, a) => {
      if (a[i - 1] === "--session-option") {
        const [k, val] = v.split("=");
        opts[k] = val;
      }
    });
    const mode = task!=="tts"?tts.mode:canStream(item,tts) && t.stream ? "streaming" : "offline";
    const common = ["--backend", g.backend, "--threads", String(t.threads)];
    const configuredRoot=path.resolve(state.dir);
    const modelsRoot=native?.root||(fs.existsSync(configuredRoot)?fs.realpathSync(configuredRoot):configuredRoot);
    const binary=path.resolve(process.env.DRAMA_BIN||"runtime/audio/"+exe);
    if(!fs.existsSync(binary))throw Error("Missing audio.cpp: "+binary);
    const bin=fs.realpathSync(binary),stat=fs.statSync(bin);
    const sig = JSON.stringify([common,modelsRoot,bin,stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs,policy?.route||null,dep?.signature||null]);
    if (!child || signature !== sig || !managed) {
      await stop();
      const h = await spawnEngine([
        ...common,
        "--ui",
        "--ui-management",
        "--models-root",
        modelsRoot,
        "--max-loaded-models",
        "1",
      ],bin,dep,policy?.route).catch(() => null);
      managed = !!h?.ui_management;
      // Actual pinned server enables per-request offline cancellation when
      // --ui is requested. Never infer this capability from external mode,
      // a fallback process, the UI management flag alone, or a filename.
      nativeHalfClose=managed&&h?.version==="0.9.10-preview"&&h?.git==="0e4a6bba";
      if (!managed) {
        await stop();
        ensure();
        await spawnEngine([
          ...common,
          "--model",
          item.file,
          "--model-id",
          engineId(),
          "--family",
          item.family,
          "--task",
          task,
          "--mode",
          mode,
          ...Object.entries(opts).flatMap(([k, v]) => [
            "--session-option",
            k + "=" + v,
          ]),
        ],bin,dep,policy?.route);
      }
      signature = sig;
    }
    const request={id:engineId(),family:item.family,task,path:item.file,mode,session_options:opts};
    let loaded;
    try{loaded=managed?await loadManaged(call,request,native,ensure):{method:"path"};}
    catch(e){
      if(verified)try{assertVerifiedFiles(verified);}catch(changed){await stop();throw changed;}
      if(String(e.code||"").startsWith("ESPEAK_"))throw e;
      if(dep&&/espeak|phonemiz/i.test(e.message)) {
        phonemizer.error(dep,e.message);
        throw Object.assign(Error("eSpeak-ng: "+e.message),{code:"ESPEAK_RUNTIME"});
      }
      throw e;
    }
    if(verified)try{ensure();}catch(e){await stop();throw e;}
    const entry = (await call("/v1/models?include_params=true")).data.find(
      (m) => m.id === engineId() && m.loaded,
    );
    if (!entry) throw Error("Model not ready");
    if (tts.streamTransport === "task_sse" && mode === "streaming" && entry.mode !== "streaming") {
      await stop();
      throw Error("Native model did not enter streaming mode");
    }
    if(verified)try {if(tagged)checkLoaded(entry,request);ensure();}
    catch(e){await stop();throw e;}
    loadedVerification=verified||undefined;
    loadedDependency=dep||undefined;
    state.loadMethod=loaded.method;
    if(loaded.packageId)state.packageId=loaded.packageId;
    state.params = entry.params?.map((x) => x.name);
    item.lastUsed = Date.now();
    lastUsed = Date.now();
    state.phase = "ready";
    state.error = "";
    save();
  }
  function transition(fn, markFailure = true) {
    diagnosticRevision++;changing = true;
    return Promise.resolve()
      .then(fn)
      .catch((e) => {
        if (markFailure) fail(e);
        throw e;
      })
      .finally(() => (changing = false));
  }
  function load(item) {
    clearLoadMethod();
    delete state.failedModel;
    dependencyFailureId=undefined;
    state.phase = "loading";
    state.error = "";
    state.target = item.id;
    transition(() => start(item))
      .catch(() => {})
      .finally(() => {
        delete state.target;
      });
  }
  async function init() {
    if (external) {
      state.phase = "external";
      return;
    }
    let preload;
    changing=true;
    try {
      const saved = store.config("model") || {};
      if (Object.keys(saved).length) {
        state.dir = saved.dir || state.dir;
        state.items = saved.items || [];
        state.items.filter(i=>!i.discovered).forEach(warm);
        state.pending = saved.pending;
        // v4 pending downloads were flat. Leave their existing byte offsets in
        // the original selected folder, even for newly native-tagged entries.
        state.pendingDirectory = saved.pending ? saved.pendingDirectory : undefined;
        // Older versions persisted true even when the user never opted in.
        state.auto = saved.version >= 4 && saved.auto === true;
        state.idle = saved.idle || 0;
        state.backend = saved.backend || "auto";
      }
      if (saved.file) {
        const item =
          state.items.find((i) => i.file === saved.file) || await add(saved.file);
        item.tuning = validate({ ...defaults, ...saved.tuning });
        select(item);
      }
      // Scan new families once without re-adding forgotten files.
      const known = new Set(
        saved.knownFamilies ??
          (saved.version
            ? [
                "fish_drama3",
                "fish_audio",
                "gigaedge_tts",
                ...(saved.version >= 3 ? ["qwen3_tts"] : []),
              ]
            : []),
      );
      for (const c of catalog) {
        if (known.has(c.family)) continue;
        const n=nativeDescriptor(c),files=[path.join(state.dir,c.name)];
        if(n)files.push(path.join(state.dir,n.directory,c.name));
        for(const file of files)if(fs.existsSync(file))try{await add(file);}catch{}
      }
      save();
      if (state.pending) state.phase = "paused";
      else if (current() && state.auto && (profileFor(current()).task||"tts")==="tts"&&!recovery?.blocked()) preload=current();
      else if (current()) state.phase = "idle";
    } catch (e) {
      fail(e);
    } finally {changing=false;}
    if(preload)load(preload);
  }
  function runtimeReady() {
    if(loadedVerification)try {assertVerifiedFiles(loadedVerification);}
    catch(e){fail(e);return false;}
    if(loadedDependency&&!phonemizer.matches(loadedDependency)) {
      fail(Object.assign(Error("eSpeak-ng: Dependency changed; configure and reload"),{code:"ESPEAK_CHANGED"}));
      return false;
    }
    return true;
  }
  function noteSynthesis(audio) {
    // Kale resolves its bundled lexicon first and only loads eSpeak for
    // numbers/OOV; a successful dictionary-only utterance is not a loader
    // receipt. Kokoro Chinese also bypasses eSpeak, and one locale is
    // not proof for the complete multilingual group. Keep detection honest.
    if(loadedDependency&&current()&&!espeakPolicy(current().family).lazy&&audio.pcm?.length&&audio.pcm.some(byte=>byte!==0))phonemizer.ready(loadedDependency);
  }
  function noteSynthesisError(message) {
    if(loadedDependency&&/espeak|phonemiz/i.test(message)) {
      phonemizer.error(loadedDependency,message);
      fail(Object.assign(Error("eSpeak-ng: "+message),{code:"ESPEAK_RUNTIME"}));
    }
  }
  function itemDependencyLanguage(item) {
    return item&&profileFor(item).dependency==="espeak"?espeakPolicy(item.family).language:null;
  }
  function dependencyLanguage() {
    const target=state.items.find(i=>i.id===(state.target||state.failedModel));
    return itemDependencyLanguage(target)||itemDependencyLanguage(current())||"ru";
  }
  async function status() {
    if(!external&&state.phase==="ready")runtimeReady();
    const generationRecovery=recovery?.status()??null;
    if (external&&!generationRecovery)
      state.phase = await call("/v1/models")
        .then((r) =>
          r.data.some((m) => m.id === model && m.loaded !== false)
            ? "ready"
            : "external",
        )
        .catch(() => "external");
    const espeakByLanguage=external?undefined:phonemizer.statuses(),espeakLanguage=external?undefined:dependencyLanguage();
    const previewReceipt=designPreviewReceipt();
    return {
      ...state,
      items:state.items.map(i=>({...i,integrity:i.catalogId&&!artifactFor(i)?"invalid":verifier.status(artifactFor(i),i.file)})),
      verification:verificationTask?{token:verificationTask.token,id:verificationTask.id,name:verificationTask.name,kind:verificationTask.kind,bytes:verificationTask.bytes,total:verificationTask.total}:undefined,
      espeak:external?{status:"external"}:espeakByLanguage[espeakLanguage],
      espeakByLanguage,
      espeakLanguage,
      task:profile().task||"tts",
      streamingAvailable: canStream(current(),profile()),
      active: current()?.id,
      managed,
      ...(generationRecovery?{phase:"error",error:"Generation stop could not be confirmed; check server"}:{}),
      generationRecovery,
      designPreviewReceipt:previewReceipt,
      ready: state.phase === "ready"&&!generationRecovery,
      changing,
    };
  }
  // No status() call here: its external mode would contact DRAMA_URL.
  // Read only the minimal current manager facts and use the exact owned
  // native child/selection snapshot. A concurrent reload invalidates it.
  async function diagnostics(){
    if(external)return {engine:{kind:"external",probe:"external"},selected:null};
    const process=child,item=current(),phase=state.phase,revision=diagnosticRevision,sig=signature,verification=loadedVerification,dependency=loadedDependency,
      oldJob=job,oldChanging=changing,target=state.target,tuning=state.tuning;
    const alive=()=>!!process&&process.exitCode===null&&process.signalCode===null;
    const stable=()=>child===process&&current()===item&&state.phase===phase&&diagnosticRevision===revision&&signature===sig&&
      loadedVerification===verification&&loadedDependency===dependency&&job===oldJob&&changing===oldChanging&&state.target===target&&state.tuning===tuning&&(!process||alive());
    let profile;try{if(item&&/^[a-f0-9]{20}$/.test(item.id))profile=profileFor(item);}catch{}
    const task=profile?.task||"tts",mode=task!=="tts"?profile?.mode:profile&&canStream(item,profile)&&tuning.stream?"streaming":"offline";
    const expected=profile?{id:"guppy-"+item.id,family:profile.family,task,mode,path:item.file}:null;
    const native=await inspectNative({external:false,base,owns:alive(),transitioning:oldChanging||!!oldJob||phase==="loading"||!!target,expected,stable});
    if(!stable())return {engine:{kind:child?"owned":"stopped",probe:"transitioning"},selected:null};
    if(!expected)return {engine:native.engine,selected:null};
    const artifact=artifactFor(item);let integrity=item.catalogId&&!artifact?"invalid":artifact?verifier.status(artifact,item.file):"unknown";
    // No hashing weights, dependency execution, repair or state transition.
    // Verify only the existing per-load file receipt and dependency identity.
    if(verification)try{assertVerifiedFiles(verification);integrity=artifact?"verified":"unknown";}catch{integrity="invalid";}
    let dependencyValid=true;
    if(profile.dependency==="espeak")try{dependencyValid=!!dependency&&phonemizer.matches(dependency);}catch{dependencyValid=false;}
    const verified=!!artifact&&!!verification&&integrity==="verified",needsReceipt=!!item.catalogId||task!=="tts";
    const readiness=diagnosticReadiness(native,{phase,changing:oldChanging,working:!!oldJob,dependencyValid,needsReceipt,verified});
    return {engine:native.engine,selected:{key:item.id,...(native.nativeRegistration==="registered"?{nativeId:expected.id}:{}),name:profile.name,family:profile.family,variant:profile.variant||"",task,
      phase:["select","idle","paused","download","loading","ready","error"].includes(phase)?phase:"unknown",integrity,nativeRegistration:native.nativeRegistration,nativeLoaded:native.nativeLoaded,
      ...(native.sessionMode?{sessionMode:native.sessionMode}:{}),...readiness}};
  }
  // Quick voice import only resolves an already registered immutable TinyASR
  // package. No selection/load/transition, native server request or GPU work.
  const quickAsrArtifact=catalog.find(c=>c.id==="tinyasr-en-ru-uk-q4_0");
  function quickAsrCandidate(){
    if(external)return {available:false,reason:"external-runtime"};
    if(changing||job||verificationTask||state.target)return {available:false,reason:"busy"};
    if(!quickAsrArtifact)return {available:false,reason:"tinyasr-missing"};
    const candidates=state.items.filter(i=>artifactFor(i)===quickAsrArtifact&&i.family==="tinyasr"&&i.variant==="EN-RU-UK"&&typeof i.id==="string"&&/^[a-f0-9]{20}$/.test(i.id)&&typeof i.file==="string").map(item=>({item,integrity:verifier.status(quickAsrArtifact,item.file)}));
    if(!candidates.length)return {available:false,reason:"tinyasr-missing"};
    const eligible=candidates.filter(c=>c.integrity!=="invalid").sort((a,b)=>Number(b.item===current())-Number(a.item===current())||Number(b.integrity==="verified")-Number(a.integrity==="verified")||a.item.id.localeCompare(b.item.id));
    return eligible.length?{available:true,item:eligible[0].item}:{available:false,reason:"tinyasr-invalid"};
  }
  function quickAsrStatus(){const {item,...status}=quickAsrCandidate();return status;}
  async function verifyQuickAsr(signal){
    const found=quickAsrCandidate();if(!found.available)throw Error("Quick transcript model unavailable");
    const item=found.item,meta=identifyRegistered(item);
    if(meta.id!==item.id||meta.family!==item.family||meta.variant!==item.variant||expectedArtifact(meta,item)!==quickAsrArtifact)throw Error("Quick transcript model changed");
    const verified=await verifier.verify(quickAsrArtifact,meta.file,{signal});
    const identity=i=>JSON.stringify([i?.id,i?.file,i?.catalogId,i?.family,i?.variant,i?.size]),expected=identity(item);
    const ensure=()=>{
      signal?.throwIfAborted();
      if(external||changing||job||verificationTask||state.target||!state.items.includes(item)||identity(item)!==expected||!store.config("model")?.items?.some(i=>identity(i)===expected))throw Error("Quick transcript model changed");
      assertVerifiedFiles(verified);
    };
    ensure();return {file:meta.file,sha:quickAsrArtifact.sha,size:quickAsrArtifact.size,ensure};
  }
  async function resources() {
    if (!memory || Date.now() - probeTime > 2500) {
      probeTime = Date.now();
      memory = detect().then((g) => ({
        gpu: g,
        total: os.totalmem(),
        free: os.freemem(),
      }));
    }
    return memory;
  }
  async function action(b, busy, planVoices) {
    if (external) throw Error("DRAMA_URL");
    if (b.action === "startup") {
      if (typeof b.auto !== "boolean") throw Error("Invalid settings");
      saveSettings({auto:b.auto});
      return {};
    }
    if (b.action === "browse") {
      try {
        return { path: await browse(b.folder) };
      } catch (e) {
        if (e.code === 1) return {};
        throw Error("Enter path manually");
      }
    }
    if (b.action === "pause") {
      job?.abort();
      return {};
    }
    if(b.action==="cancel-verify") {
      if(job)job.abort();else verificationTask?.controller.abort();return {};
    }
    if (changing || busy || job) throw Error("Busy");
    if(recovery?.blocked())throw Error("Generation stop could not be confirmed; check server");
    if(["espeak-detect","espeak-settings"].includes(b.action)&&b.language!==undefined&&!espeakGroups.includes(b.language))
      throw Error("Invalid settings");
    if(b.action==="espeak-detect")return {espeak:phonemizer.detect(b.language??dependencyLanguage())};
    if(b.action==="espeak-settings")return transition(async()=>{
      const language=b.language??dependencyLanguage();
      const failure=snapshotFailure(),result=phonemizer.configure(b.library,b.data,language);
      // Saving paths never executes the library. It resolves only the matching
      // dependency failure, not a bad artifact or an unrelated model's error.
      const failedLanguage=itemDependencyLanguage(state.items.find(i=>i.id===failure?.id));
      const resolved=!!(failure?.dependency&&failedLanguage&&(language===failedLanguage||result.changed)&&["detected","ready"].includes(phonemizer.status(failedLanguage).status));
      const activeDependencyChanged=loadedDependency&&!phonemizer.matches(loadedDependency);
      if((result.changed||activeDependencyChanged)&&current()&&profileFor(current()).dependency==="espeak") {
        await unload();
        if(!resolved)restoreFailure(failure);
      } else if(resolved) {
        delete state.failedModel;dependencyFailureId=undefined;state.error="";
        state.phase=current()?"idle":"select";clearLoadMethod();
      }
      return {espeak:phonemizer.status(language)};
    },false);
    const item = state.items.find((i) => i.id === b.id);
    if (
      state.pending &&
      ["load", "use", "tune", "download"].includes(b.action) &&
      !(
        b.action === "download" &&
        state.pending === b.id &&
        typeof b.path==="string" && samePath(state.dir,path.resolve(b.path))
      )
    )
      throw Error("Resume or cancel the pending download");
    if (b.action === "cancel") {
      state.pending = null;
      delete state.pendingDirectory;
      state.error = "";
      await transition(unload);
      save();
      return {};
    }
    if(b.action==="scan"){
      if(!b||Object.keys(b).some(k=>!["action","expectedDir"].includes(k)))throw Error("Invalid model scan request");
      if(b.expectedDir!==undefined&&!samePath(state.dir,b.expectedDir))throw Error("Model discovery changed; refresh and rescan");
      return transition(scanConfigured,false);
    }
    if (b.action === "settings") {
      // Models' folder chooser patches only the durable directory. Other
      // settings, selected model and an already loaded engine stay intact.
      if(Object.keys(b).length===2&&Object.hasOwn(b,"dir")){
        if(state.pending)throw Error("Resume or cancel the pending download");
        if(typeof b.dir!=="string"||!path.isAbsolute(b.dir))throw Error("Invalid settings");
        const dir=path.resolve(b.dir);
        try{validateDiscoveryRoot(dir);}catch(e){throw Error(e.discoveryCode==="unsafe"?"Choose a real model folder without links":"Model folder unavailable");}
        saveSettings({dir});return {dir};
      }
      if (state.pending && !samePath(state.dir,b.dir)) throw Error("Download pending");
      if (
        ![0, 5, 15, 30, 60].includes(b.idle) ||
        !["auto", "cpu", "cuda", "vulkan"].includes(b.backend) ||
        !path.isAbsolute(b.dir)
      )
        throw Error("Invalid settings");
      const restart = state.backend !== b.backend && state.phase === "ready";
      saveSettings({
        auto: !!b.auto,
        idle: b.idle,
        backend: b.backend,
        dir: path.resolve(b.dir),
      });
      if (restart) load(current());
      return {};
    }
    if (b.action === "unload") {
      await transition(unload);
      return {};
    }
    if (b.action === "load" && item) {
      if (item === current() && state.phase === "ready") return {};
      load(item);
      return {};
    }
    if (b.action === "use" && b.path) {
      const added = await transition(()=>add(path.resolve(b.path)),false);
      save();
      load(added);
      return {};
    }
    if (b.action === "tune") {
      if (b.id && b.id !== current()?.id) throw Error("Model changed");
      const next = validate(b.tuning);
      if (!current()) throw Error("Choose a model");
      if (profile().streamTransport === "task_sse" && next.stream && !canStream(current(),profile()))
        throw Error("Streaming is not verified for this model artifact");
      if (profile().loraOption && b.lora !== undefined) {
        const adapter = requiredAdapterPath(b.lora);
        if (!Number.isFinite(b.loraScale)) throw Error("Invalid LoRA scale");
        current().lora = adapter;
        current().loraScale = b.loraScale;
      }
      state.tuning = current().tuning = next;
      save();
      load(current());
      return {};
    }
    if (b.action === "folder" && item) {
      const folder = path.dirname(item.file);
      if (!fs.existsSync(folder)) throw Error("Missing folder");
      const cmd = win
        ? "explorer.exe"
        : process.platform === "darwin"
          ? "open"
          : "xdg-open";
      await run(cmd, [folder], { windowsHide: true, timeout: 6000 }).catch(
        (e) => {
          if (!win || e.code !== 1) throw e;
        },
      );
      return {};
    }
    if ((b.action === "forget" || b.action === "delete") && item) {
      if (state.pending) throw Error("Resume or cancel the pending download");
      const erase = b.action === "delete";
      const checkFile = () => {
        if (
          b.confirm !== item.name ||
          (!item.owned && b.confirmPath !== item.file) ||
          path.basename(item.file) !== item.name ||
          !fs.lstatSync(item.file).isFile() ||
          fs.realpathSync(item.file) !== item.file
        )
          throw Error("Protected file");
        const expected=deletionIdentity(item.file),artifact=catalog.find(c=>c.id===item.catalogId);
        // Explicit deletion confirms only this registered primary GGUF, not
        // its companions. A missing/broken pinned sidecar must not trap the
        // user with an undeletable primary.
        const primaryOnly=artifact?.pinnedArtifact===true;
        const meta=identifyRegistered(item,primaryOnly);
        if ((primaryOnly&&meta.catalogId!==item.catalogId)||meta.size!==item.size||meta.family!==item.family||
            meta.variant!==item.variant||meta.id!==item.id||JSON.stringify(deletionIdentity(item.file))!==JSON.stringify(expected))
          throw Error("Model changed");
        return expected;
      };
      if(deletions.pending())throw Error("Deletion recovery pending");
      const expected=erase?checkFile():null;
      if(!planVoices&&b.voiceIds?.length)throw Error("Invalid voices");
      const plan=planVoices?.(item,b.voiceIds)||{ids:[],targets:[],validate:()=>{},commit:()=>{}};
      return transition(async () => {
        const active=current()===item, failure=snapshotFailure(),previous=state.items,oldParams=state.params;
        const oldConfig=JSON.stringify(modelConfig());
        try {
          if(active)await unload();
          const targets=[...(erase?[{kind:"model",id:item.id,source:item.file,expected}]:[]),...plan.targets];
          let result;
          try {
            result=deletions.run(targets,{
              validate(){
                // Protect against another Guppy instance changing the DB after
                // this request's confirmation or during engine unload.
                if(JSON.stringify(store.config("model"))!==oldConfig)throw Error("Model state changed");
                if(erase&&JSON.stringify(checkFile())!==JSON.stringify(expected))throw Error("Model changed");
                plan.validate();
              },
              commit(){
                state.items=previous.filter(i=>i!==item);
                if(active){select(null);state.phase="select";state.params=[];}
                const saved=JSON.stringify(modelConfig());save();plan.commit();
                if(JSON.stringify(store.config("model"))!==saved)throw Error("Model state changed");
              },
            });
          }catch(e){
            // Durable metadata and journal are rolled back together. The
            // previously active engine may have been unloaded, so remain idle.
            state.items=previous;
            if(active){select(item);state.phase="idle";state.params=oldParams;}
            throw e;
          }
          verifier.forget(item.file);
          if(failure?.id===item.id) {
            delete state.failedModel;dependencyFailureId=undefined;state.error="";
            state.phase=current()?"idle":"select";clearLoadMethod();
          } else restoreFailure(failure);
          return {removedVoices:plan.ids,removedModel:item.id,...(result.warnings.length?{recovery:result.warnings}:{})};
        }catch(e){restoreFailure(failure);throw e;}
      },false);
    }
    if (b.action === "verify" && item && item.catalogId) {
      const c = artifactFor(item);
      if (!c) throw Error("Catalog manifest unavailable");
      return transition(async()=>{
        const meta=identifyRegistered(item);
        if(meta.id!==item.id||meta.family!==item.family||meta.variant!==item.variant||expectedArtifact(meta,item)!==c)throw Error("Catalog model identity changed");
        const verified=await verifyArtifact(meta,c,undefined,{force:true,kind:"check"});
        assertVerifiedFiles(verified);return {verified:true};
      },false);
    }
    if (b.action !== "download") throw Error("Choose a model");
    const c = catalog.find((i) => i.id === b.id);
    if (!c || !path.isAbsolute(b.path)) throw Error("Choose folder");
    const chosen=downloadDirectory(c,path.resolve(b.path),{
      resuming:state.pending===c.id,pendingDirectory:state.pendingDirectory,
    });
    const dir=chosen.dir;
    const owned=!fs.lstatSync(packageFile(dir,c.name),{throwIfNoEntry:false});
    delete state.failedModel;
    dependencyFailureId=undefined;
    Object.assign(state, {
      dir:chosen.root,
      pending: c.id,
      pendingDirectory:dir,
      bytes: 0,
      rate: 0,
      phase: "download",
      error: "",
    });
    save();
    job = new AbortController();
    download(c, dir, state, job.signal)
      .then(async (file) => {
        const added = await add(file, owned, job.signal);
        state.pending = null;
        delete state.pendingDirectory;
        save();
        load(added);
      })
      .catch((e) => {
        if (job.signal.aborted) state.phase = "paused";
        else fail(e);
      })
      .finally(() => (job = null));
    return {};
  }
  function tick(busy) {
    if(recovery?.blocked())return;
    if (busy) lastUsed = Date.now();
    if (
      !external &&
      !busy &&
      !changing &&
      !job &&
      state.phase === "ready" &&
      state.idle &&
      Date.now() - lastUsed > state.idle * 60000
    )
      transition(unload).catch(() => {});
  }
  const profile = () => profileFor(current() || { family: state.family });
  const canRender=()=>!recovery?.blocked()&&!changing&&!job&&(profile().task||"tts")==="tts"&&(external||(state.phase==="ready"&&runtimeReady()));
  function requireRenderable(id) {
    if(id&&current()?.id!==id)throw Error("Model changed");
    if(!canRender())throw Error(state.error||"Model not ready");
  }
  // An opaque, process-local receipt ties a design preview to the actual
  // selected ready model/load epoch. It is not a permission or model path.
  // A reload, transition, dependency/owner change or process restart makes
  // the old receipt unusable, even if the same model ID becomes ready again.
  function designPreviewReceipt(){
    const item=current(),p=profile();
    if(state.phase!=="ready"||(p.task||"tts")!=="tts"||!p.design||(!external&&(!item||!child||child.exitCode!==null))||!canRender()){
      designPreviewOwner=undefined;return;
    }
    if(!designPreviewOwner||designPreviewOwner.revision!==diagnosticRevision||designPreviewOwner.item!==item||designPreviewOwner.child!==child||designPreviewOwner.verification!==loadedVerification||designPreviewOwner.dependency!==loadedDependency||designPreviewOwner.signature!==signature){
      designPreviewOwner={receipt:randomUUID(),revision:diagnosticRevision,item,child,verification:loadedVerification,dependency:loadedDependency,signature};
    }
    return designPreviewOwner.receipt;
  }
  function requireDesignPreviewReady(id,receipt){
    const currentReceipt=designPreviewReceipt();
    if(!currentReceipt||receipt!==currentReceipt||(external?id!=null:id!==current()?.id))throw Object.assign(Error("Design preview model readiness changed; load the model and retry"),{status:409});
  }
  process.on("exit", () => child?.kill());
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(sig, () => process.exit());
  return {
    init,
    status,
    updateIdle:()=>!changing&&!job&&!verificationTask&&!state.pending&&!state.target,
    diagnostics,
    resources,
    quickAsrStatus,
    verifyQuickAsr,
    action,
    tick,
    engineId,
    profile,
    active: () => current()?.id,
    variant: () => current()?.variant,
    quant: () => current()?.quant,
    family: () => state.family,
    streaming: () => !external && canStream(current(),profile()) && state.tuning.stream,
    streamingTransport: () => !external && canStream(current(),profile()) && state.tuning.stream ? profile().streamTransport || "raw" : undefined,
    noteSynthesis,
    noteSynthesisError,
    canRender,
    requireRenderable,
    requireDesignPreviewReady,
    nativeOfflineStop:()=>!external&&managed&&nativeHalfClose&&!!child&&child.exitCode===null&&child.signalCode===null&&canRender()&&!(canStream(current(),profile())&&state.tuning.stream),

    canTranscribe: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().task==="asr"&&!!loadedVerification&&runtimeReady(),
    canDetectSpeech: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().task==="vad"&&!!loadedVerification&&runtimeReady(),
    canIsolateVoice: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().family==="voice_isolator"&&profile().task==="s2s"&&!!loadedVerification&&runtimeReady(),
    canDiarize: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().family==="nemotron_3_diar"&&profile().task==="diar"&&!!loadedVerification&&runtimeReady(),
    canAlignText: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().family==="qwen3_forced_aligner"&&profile().variant==="0.6B"&&profile().task==="align"&&!!loadedVerification&&runtimeReady(),
    canRestoreAudio: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().family==="overtone"&&profile().variant==="Small"&&profile().task==="s2s"&&!!loadedVerification&&runtimeReady(),
    canSeparateSpeech: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().family==="mossformer2"&&profile().task==="sep"&&!!loadedVerification&&runtimeReady(),
    canConvertVoice: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().family==="meanvc2"&&profile().task==="vc"&&!!loadedVerification&&runtimeReady(),
    canCompareVoices: () => !recovery?.blocked()&&!external&&!changing&&!job&&state.phase==="ready"&&profile().family==="wespeaker"&&profile().task==="spk"&&!!loadedVerification&&runtimeReady(),
  };
}
