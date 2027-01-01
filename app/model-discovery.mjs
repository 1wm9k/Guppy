import fs from "node:fs";
import path from "node:path";
import {samePath,sameRevision} from "./packages.mjs";

const MiB=1024*1024;
export const discoveryLimits=Object.freeze({depth:16,entries:10000,files:512,bytes:128*MiB,header:8*MiB,ops:500000});
const widths=[1,1,2,2,4,4,4,1,0,0,8,8,8];
// Standard GGML on-disk type code → [weights per block, encoded bytes].
// Numeric format facts from upstream gguf-py GGMLQuantizationType and
// GGML_QUANT_SIZES (https://github.com/ggml-org/llama.cpp/blob/master/gguf-py/gguf/constants.py).
// This is an extent check, never a claim that the pinned engine implements
// every quant. Unknown/future layouts require manual import.
const tensorBlocks=new Map([
  [0,[1,4]],[1,[1,2]],[2,[32,18]],[3,[32,20]],[6,[32,22]],[7,[32,24]],[8,[32,34]],[9,[32,36]],
  [10,[256,84]],[11,[256,110]],[12,[256,144]],[13,[256,176]],[14,[256,210]],[15,[256,292]],
  [16,[256,66]],[17,[256,74]],[18,[256,98]],[19,[256,50]],[20,[32,18]],[21,[256,110]],[22,[256,82]],[23,[256,136]],
  [24,[1,1]],[25,[1,2]],[26,[1,4]],[27,[1,8]],[28,[1,8]],[29,[256,56]],[30,[1,2]],
  [34,[256,54]],[35,[256,66]],[39,[32,17]],[40,[64,36]],[41,[128,18]],[42,[64,18]],[43,[1,1]],[143,[128,28]],
]);
const fail=(code)=>Object.assign(Error(code),{discoveryCode:code});
const win=process.platform==="win32";
const within=(root,file)=>{const r=path.relative(root,file);return r===""||!path.isAbsolute(r)&&r!==".."&&!r.startsWith(".."+path.sep);};
const sameDir=(a,b)=>a?.dev===b?.dev&&a?.ino===b?.ino&&a?.isDirectory()&&b?.isDirectory();
const physical=stat=>stat.ino>0?String(stat.dev)+"/"+String(stat.ino):null;
const readFlags=fs.constants.O_RDONLY|(win?0:(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
function canonicalReal(file,root=file,{directory=false}={}){
  if(typeof file!=="string"||!path.isAbsolute(file)||!within(root,file))throw fail("unsafe");
  let st,canonical;
  try{canonical=fs.realpathSync(file);}catch(e){throw fail(e.code==="EACCES"||e.code==="EPERM"?"unreadable":"missing");}
  if(!samePath(canonical,file)||!within(root,canonical))throw fail("unsafe");
  try{st=fs.lstatSync(file);}catch(e){throw fail(e.code==="EACCES"||e.code==="EPERM"?"unreadable":"missing");}
  if(st.isSymbolicLink()||(directory?!st.isDirectory():!st.isFile()))throw fail("unsafe");
  return st;
}
// Folder-only selection must not replace the configured root with an
// unavailable path before discovery. Validate the existing real directory
// without an inventory read, creation, or traversal.
export function validateDiscoveryRoot(root){
  canonicalReal(root,root,{directory:true});let handle;
  try{handle=fs.opendirSync(root);}catch(e){throw fail(e.code==="EACCES"||e.code==="EPERM"?"unreadable":"missing");}
  finally{try{handle?.closeSync();}catch{}}
  return root;
}
function budget(){let bytes=0,ops=0;return {
  read(n){if((bytes+=n)>discoveryLimits.bytes)throw fail("scan_limit");},
  step(){if(++ops>discoveryLimits.ops)throw fail("scan_limit");},
};}

// This is structural discovery, not full tensor/package integrity checking.
// All reads are capped; a valid model too large for this metadata budget is
// reported as requiring manual import rather than guessed from its filename.
function structure(fd,st,budget){
  const size=st.size,max=Math.min(size,discoveryLimits.header);let pos=0;
  const need=n=>{
    if(!Number.isSafeInteger(n)||n<0||pos+n>size)throw fail("invalid");
    if(pos+n>max)throw fail("metadata_limit");
  };
  function readAt(offset,n){
    budget.read(n);const b=Buffer.alloc(n);let got=0;
    while(got<n){const part=fs.readSync(fd,b,got,n-got,offset+got);if(!part)throw fail("invalid");got+=part;}
    return b;
  }
  function take(n){
    budget.step();need(n);const at=pos;pos+=n;
    // Exact positional fields, no read-ahead past the tensor table into
    // payload. Large irrelevant metadata values are skipped by position.
    return readAt(at,n);
  }
  function skip(n){budget.step();need(n);pos+=n;}
  function u32(){return take(4).readUInt32LE(0);}
  function u64(){const n=take(8).readBigUInt64LE(0);if(n>BigInt(Number.MAX_SAFE_INTEGER))throw fail("invalid");return Number(n);}
  const utf8=new TextDecoder("utf-8",{fatal:true});
  function name(){const n=u64();if(!n||n>65536)throw fail("invalid");try{return utf8.decode(take(n));}catch(e){if(e.discoveryCode)throw e;throw fail("invalid");}}
  function skipString(){skip(u64());}
  // Validate encoded value sizes; no tensor payload is read/decoded, and
  // large arrays can be skipped positionally without allocating their data.
  function value(type){
    if(type===8){skipString();return;}
    if(type===9){
      const kind=u32(),count=u64();if(kind===9||kind>=widths.length)throw fail("invalid");
      if(kind===8){if(count>250000)throw fail("metadata_limit");for(let i=0;i<count;i++)skipString();}
      else {const w=widths[kind];if(!w||!Number.isSafeInteger(w*count))throw fail("invalid");skip(w*count);}
      return;
    }
    const w=widths[type];if(!w)throw fail("invalid");skip(w);
  }
  if(size<24||take(4).toString("ascii")!=="GGUF"||![2,3].includes(u32()))throw fail("invalid");
  const tensors=u64(),keys=u64();if(!tensors)throw fail("invalid");if(tensors>100000||keys>65536)throw fail("metadata_limit");
  const seen=new Set(),identity=Object.create(null);let alignment=32;
  for(let i=0;i<keys;i++){
    const key=name(),type=u32();if(seen.has(key))throw fail("invalid");seen.add(key);
    if(key==="general.alignment"){
      if(type!==4)throw fail("invalid");alignment=u32();if(alignment<1||alignment>65536||(alignment&(alignment-1)))throw fail("invalid");
    }else if(type===8&&["general.name","general.architecture","audiocpp.model_spec.family","sanotts.voice","sanotts.graph"].includes(key)){
      const n=u64();if(n>65536)throw fail("metadata_limit");
      try{identity[key]=utf8.decode(take(n));}catch(e){if(e.discoveryCode)throw e;throw fail("invalid");}
    }else value(type);
  }
  // Existing identifier needs only its original <=1 MiB metadata window,
  // not any tensor bytes which happen to follow it.
  const metadataEnd=pos,tensorNames=new Set(),offsets=[];
  for(let i=0;i<tensors;i++){
    const tensor=name(),dims=u32();if(tensorNames.has(tensor)||dims<1||dims>4)throw fail("invalid");tensorNames.add(tensor);
    let elements=1n,rowLength;
    for(let j=0;j<dims;j++){const n=u64();if(!n)throw fail("invalid");if(j===0)rowLength=n;elements*=BigInt(n);if(elements>BigInt(Number.MAX_SAFE_INTEGER))throw fail("invalid");}
    const type=u32(),offset=u64(),layout=tensorBlocks.get(type);if(offset%alignment)throw fail("invalid");
    if(!layout)throw fail("tensor_type");
    const [block,width]=layout;if(rowLength%block)throw fail("invalid");
    offsets.push({offset,minimum:elements/BigInt(block)*BigInt(width)});
  }
  const dataStart=Math.ceil(pos/alignment)*alignment,dataBytes=size-dataStart;
  if(dataBytes<=0)throw fail("invalid");
  offsets.sort((a,b)=>a.offset-b.offset);
  for(let i=0;i<offsets.length;i++){
    const {offset,minimum}=offsets[i],end=offsets[i+1]?.offset??dataBytes;
    if(offset>=dataBytes||end<=offset||end>dataBytes||BigInt(end-offset)<minimum)throw fail("invalid");
  }
  return {metadata:readAt(0,Math.min(metadataEnd,MiB)),identity};
}
export function readDiscoveredModel(file,root=file,b=budget()){
  const st=canonicalReal(file,root);
  if(!Number.isSafeInteger(st.size)||st.size<24)throw fail("invalid");
  let fd;
  try{
    fd=fs.openSync(file,readFlags);
    if(!sameRevision(st,fs.fstatSync(fd)))throw fail("changed");
    const structureInfo=structure(fd,st,b);
    if(!sameRevision(st,fs.fstatSync(fd))||!sameRevision(st,canonicalReal(file,root)))throw fail("changed");
    return {stat:st,...structureInfo,root,budget:b,companions:new Map()};
  }catch(e){if(e.discoveryCode)throw e;throw fail(e.code==="EACCES"||e.code==="EPERM"?"unreadable":"invalid");}
  finally{if(fd!==undefined)fs.closeSync(fd);}
}

export function discoveredCompanion(file,probe,maxBytes){
  const st=canonicalReal(file,probe.root);
  if(st.dev!==probe.stat.dev)throw fail("unsafe");
  // Asset-size probing and an optional later JSON read belong to the same
  // package observation. A replacement between either read is not a new
  // valid receipt, even if its length happens to match the manifest.
  const previous=probe.companions.get(file);
  if(previous&&!sameRevision(previous,st))throw fail("changed");
  if(maxBytes===undefined){probe.companions.set(file,st);return st;}
  if(!Number.isSafeInteger(st.size)||st.size>maxBytes)throw fail("metadata_limit");
  const fd=fs.openSync(file,readFlags);
  try{
    if(!sameRevision(st,fs.fstatSync(fd)))throw fail("changed");
    probe.budget.read(st.size);const bytes=fs.readFileSync(fd);
    if(bytes.length!==st.size||!sameRevision(st,fs.fstatSync(fd))||!sameRevision(st,canonicalReal(file,probe.root)))throw fail("changed");
    probe.companions.set(file,st);return bytes;
  }finally{fs.closeSync(fd);}
}

export async function discoverModels(root,existing,identify,{companion=()=>false}={}){
  const rootStat=canonicalReal(root,root,{directory:true}),b=budget();
  if(!Array.isArray(existing)||existing.length>10000||existing.some(i=>typeof i?.file!=="string"))throw fail("scan_limit");
  const knownPaths=new Set(existing.map(i=>win?path.normalize(i.file).toLowerCase():path.normalize(i.file))),knownFiles=new Set(),rows=[],items=[],checks=[];
  const pathKey=file=>win?path.normalize(file).toLowerCase():path.normalize(file);
  // Existing registrations outside the selected root are compared by their
  // persisted path strings only; never inspect files elsewhere during scan.
  for(const entry of existing)if(within(root,entry.file))try{const st=canonicalReal(entry.file,root);const key=physical(st);if(key)knownFiles.add(key);}catch{}
  let entries=0,files=0,limited=false,halt=false;
  const add=(relative,status,reason,detail)=>{if(rows.length<discoveryLimits.files*2){const row={path:relative,status,reason,...(detail||{})};rows.push(row);return row;}limited=halt=true;return null;};
  const category=e=>e.discoveryCode||(["EACCES","EPERM"].includes(e.code)?"unreadable":/Missing or incomplete|Incomplete GGUF/.test(e.message)?"incomplete":/Unsupported.*(?:artifact|variant|config)|Expected supported audio.cpp/.test(e.message)?"unsupported":/Unexpected model variant|Catalog model identity changed/.test(e.message)?"ambiguous":/Unsafe|Expected regular file/.test(e.message)?"unsafe":"invalid");
  async function directory(dir,depth,expected){
    if(halt)return;
    const relative=path.relative(root,dir)||".";
    if(depth>discoveryLimits.depth){limited=true;add(relative,"skipped","depth");return;}
    let dh;
    try{
      const current=canonicalReal(dir,root,{directory:true});if(!sameDir(current,expected))throw fail("changed");if(current.dev!==rootStat.dev)throw fail("unsafe");
      dh=fs.opendirSync(dir);
      // Recheck identity before processing any returned name. Reject links
      // (including junctions) and non-canonical descendants before opening.
      if(!sameDir(current,canonicalReal(dir,root,{directory:true})))throw fail("changed");
      for(;;){
        if(halt)break;
        const entry=dh.readSync();if(!entry)break;
        if(++entries>discoveryLimits.entries){limited=halt=true;break;}
        if(entries%64===0)await new Promise(setImmediate);
        const child=path.join(dir,entry.name),rel=path.relative(root,child),gguf=/\.gguf$/i.test(entry.name);
        if(!sameDir(current,canonicalReal(dir,root,{directory:true})))throw fail("changed");
        if(entry.isSymbolicLink()){add(rel,"skipped","unsafe");continue;}
        if(entry.isDirectory()){
          try{const st=canonicalReal(child,root,{directory:true});await directory(child,depth+1,st);}catch(e){add(rel,"skipped",category(e));}
          continue;
        }
        if(!gguf)continue;
        if(++files>discoveryLimits.files){limited=halt=true;break;}
        try{
          const st=canonicalReal(child,root),key=physical(st);if(st.dev!==rootStat.dev)throw fail("unsafe");
          if(companion(child)){add(rel,"skipped","companion");continue;}
          if(knownPaths.has(pathKey(child))||key&&knownFiles.has(key)){add(rel,"skipped","duplicate");continue;}
          const probe=readDiscoveredModel(child,root,b);
          if(!sameRevision(st,probe.stat))throw fail("changed");
          const meta=identify(child,probe);
          if(!sameRevision(probe.stat,canonicalReal(child,root)))throw fail("changed");
          // Two distinct physical files may intentionally be separate
          // copies. Never infer equality from a family/filename alone.
          knownPaths.add(pathKey(child));if(key)knownFiles.add(key);
          const row=add(rel,"added","found",{family:meta.family,variant:meta.variant,verification:meta.catalogId?"pending":"unknown"});
          if(row){items.push(meta);checks.push({file:child,stat:probe.stat,companions:probe.companions,row,meta});}
        }catch(e){
          const reason=category(e);add(rel,"skipped",reason);if(reason==="scan_limit")limited=halt=true;
        }
      }
      if(!sameDir(current,canonicalReal(dir,root,{directory:true})))throw fail("changed");
    }catch(e){add(relative,"skipped",category(e));}finally{try{dh?.closeSync();}catch{}}
  }
  await directory(root,0,rootStat);
  function verifyRoot(){try{if(!sameDir(rootStat,canonicalReal(root,root,{directory:true})))throw Error();}catch{throw fail("changed");}}
  function verifyEntry({file,stat,companions}){
    try{
      if(!sameRevision(stat,canonicalReal(file,root)))throw Error();
      for(const [part,partStat] of companions){if(!sameRevision(partStat,canonicalReal(part,root)))throw Error();}
    }catch{throw fail("changed");}
  }
  // The yielded enumeration can race ordinary user moves/edits. Exclude
  // the changed candidate (including required companions) before reporting
  // any additions; stable siblings can still be registered. After that,
  // both transaction guards must check the same exact accepted set, so a
  // later change rolls back the entire pending write instead of claiming
  // an already-invalid package was added.
  verifyRoot();
  for(let i=checks.length-1;i>=0;i--){try{verifyEntry(checks[i]);}catch{
    const {row}=checks[i];row.status="skipped";row.reason="changed";delete row.family;delete row.variant;delete row.verification;
    items.splice(i,1);checks.splice(i,1);
  }}
  const acceptedCatalog=new Set(existing.map(i=>i.catalogId).filter(Boolean));
  for(const {meta,row} of checks){row.reason=meta.catalogId&&acceptedCatalog.has(meta.catalogId)?"alternate":"found";if(meta.catalogId)acceptedCatalog.add(meta.catalogId);}
  function verify(){verifyRoot();for(const entry of checks)verifyEntry(entry);}
  verify();
  rows.sort((a,b)=>(a.status==="added"?0:1)-(b.status==="added"?0:1)||a.path.localeCompare(b.path,undefined,{numeric:true}));
  return {items,verify,report:{root,visited:Math.min(entries,discoveryLimits.entries),files:Math.min(files,discoveryLimits.files),added:items.length,skipped:rows.filter(r=>r.status==="skipped").length,limited,rows}};
}
