import test from "node:test";
import assert from "node:assert/strict";
import { embeddedConfig } from "../tts/gguf-config.mjs";
import { detectVariant, profileFor } from "../tts/registry.mjs";
import { prepare } from "../tts/synthesis.mjs";

const u32 = n => {const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64 = n => {const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const str = s => Buffer.concat([u64(Buffer.byteLength(s)),Buffer.from(s)]);
const array = (key,type,values) => Buffer.concat([str(key),u32(9),u32(type),u64(values.length),
  ...(type===8 ? values.map(str) : type===10 ? values.map(u64) : [Buffer.from(values)])]);
const text = (key,value) => Buffer.concat([str(key),u32(8),str(value)]);

function metadata(variant, offsets, duplicate) {
  const unrelated = Buffer.from('{"variant":"voice_clone"}');
  const config = Buffer.from(JSON.stringify({variant}));
  const fields = [
    text("general.architecture","audiocpp"),
    text("general.name","Misleading VoiceClone name"),
    text("audiocpp.model_spec.family","m5_tts"),
    array("audiocpp.embedded_files.names",8,["README.md","config.json"]),
    array("audiocpp.embedded_files.offsets",10,offsets ?? [0,unrelated.length,unrelated.length+config.length]),
    array("audiocpp.embedded_files.data",0,Buffer.concat([unrelated,config])),
  ];
  if (duplicate==="names") fields.splice(3,0,fields[3]);
  if (duplicate==="offsets") fields.splice(4,0,fields[4]);
  return Buffer.concat([Buffer.from("GGUF"),u32(3),u64(1),u64(fields.length),...fields]);
}
test("M5 variant uses the embedded config, not unrelated strings or filename", () => {
  const stock=metadata("custom_voice");
  assert.deepEqual(embeddedConfig(stock),{variant:"custom_voice"});
  assert.equal(detectVariant("m5_tts",stock),"CustomVoice");
  assert.equal(detectVariant("m5_tts",metadata("voice_clone")),"VoiceClone");
  assert.throws(()=>detectVariant("m5_tts",metadata("unreleased")));
  assert.throws(()=>detectVariant("m5_tts",stock.subarray(0,stock.length-10)));
  assert.equal(embeddedConfig(metadata("custom_voice",[0,9,1])),undefined);
  assert.throws(()=>detectVariant("m5_tts",metadata("custom_voice",undefined,"names")));
  assert.throws(()=>detectVariant("m5_tts",metadata("custom_voice",undefined,"offsets")));
});
test("M5 checkpoints retain independent synthesis requirements", () => {
  const stock=profileFor({family:"m5_tts",variant:"CustomVoice"});
  const cloned=profileFor({family:"m5_tts",variant:"VoiceClone"});
  const lines=[{text:"Hello."}];
  const a=prepare(stock,{lines:[{...lines[0],voice:"stale-reference"}]});
  assert.equal(a.lines[0].voice,"");
  assert.ok(!Object.hasOwn(a.requests[0],"voice_ref"));
  assert.throws(()=>prepare(cloned,{lines}),/reference/);
  const c=prepare(cloned,{lines:[{...lines[0],voice:"ref"}]},
    ()=>({path:"/ref.wav",text:"A reference."}));
  assert.equal(c.requests[0].voice_ref,"/ref.wav");
  assert.equal(c.requests[0].reference_text,"A reference.");
});
