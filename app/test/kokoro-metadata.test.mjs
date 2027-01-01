import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import catalog from "../catalog.json" with {type:"json"};
import {profileFor} from "../tts/registry.mjs";
const model=catalog.find(c=>c.family==="kokoro_tts"),source=process.env.GUPPY_TEST_KOKORO_DIR;
// Inspect bounded actual GGUF metadata tables, not only the family-level spec.
// This proves every surfaced stock ID has its own nonempty embedded voice blob
// and that the small checkpoint carries the Chinese G2P dictionary.
test("Kokoro exact packaged voice inventory contains all 49 enabled IDs and five excluded Japanese IDs",{skip:!source?"provide cached authentic Kokoro package":false},async()=>{
  const file=path.join(source,model.name),fd=await fs.open(file,"r"),b=Buffer.alloc(64*1024);try{assert.equal((await fd.read(b,0,b.length,0)).bytesRead,b.length);}finally{await fd.close();}
  assert.equal((await fs.stat(file)).size,model.size);assert.equal(b.toString("ascii",0,4),"GGUF");let pos=24,names,offsets,size;
  const widths=[1,1,2,2,4,4,4,1,0,0,8,8,8];function str(){const n=Number(b.readBigUInt64LE(pos));pos+=8;assert.ok(n>=0&&n<=b.length-pos);const s=b.toString("utf8",pos,pos+n);pos+=n;return s;}
  for(let i=0;i<Number(b.readBigUInt64LE(16));i++){
    const k=str(),type=b.readUInt32LE(pos);pos+=4;if(type===8){str();continue;}
    if(type!==9){assert.ok(widths[type]);pos+=widths[type];continue;}
    const kind=b.readUInt32LE(pos),count=Number(b.readBigUInt64LE(pos+4));pos+=12;assert.ok(Number.isSafeInteger(count)&&count>=0);
    if(k==="audiocpp.embedded_files.data"){assert.equal(kind,0);size=count;break;}
    if(kind===8){assert.ok(count<2000);const values=Array.from({length:count},str);if(k==="audiocpp.embedded_files.names")names=values;}
    else{assert.ok(widths[kind]&&count*widths[kind]<=b.length-pos);if(k==="audiocpp.embedded_files.offsets"){assert.equal(kind,10);offsets=Array.from({length:count},(_,j)=>Number(b.readBigUInt64LE(pos+j*8)));}pos+=count*widths[kind];}
  }
  assert.ok(names&&offsets&&size);assert.equal(offsets.length,names.length+1);assert.equal(offsets[0],0);assert.equal(offsets.at(-1),size);assert.equal(new Set(names).size,names.length);
  const ids=Object.values(profileFor(model).speakers).map(v=>v.voiceId),actual=names.filter(s=>/^voices\/[^/]+\.bin$/.test(s)).map(s=>s.slice(7,-4));assert.equal(actual.length,54);assert.equal(ids.length,49);assert.deepEqual(actual.filter(v=>!ids.includes(v)).sort(),["jf_alpha","jf_gongitsune","jf_nezumi","jf_tebukuro","jm_kumo"]);
  for(const name of [...ids.map(v=>"voices/"+v+".bin"),"voices.json","g2p/zh.json"]){const i=names.indexOf(name);assert.ok(i>=0);assert.ok(offsets[i+1]>offsets[i]);assert.ok(offsets[i+1]<=size);}
});
