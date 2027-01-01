import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { prepare } from "../tts/synthesis.mjs";
import { referenceInputText } from "../tts/validation.mjs";
import { profiles, profileFor } from "../tts/registry.mjs";
import { catalog } from "../download.mjs";
import {profileFor as deviceProfileFor} from "../model-profiles.mjs";
import previews from "../previews.json" with { type: "json" };

const line = (text, voice = "") => ({ text, voice });
const plan = (family, lines, body = {}, resolve = () => assert.fail("unexpected reference")) =>
  prepare({ family }, { lines, ...body }, resolve).requests;

test("catalog entries resolve to registered profiles and immutable HF artifacts", () => {
  const names = new Set(), ids = new Set();
  for (const item of catalog) {
    assert.ok(deviceProfileFor(item));
    assert.ok(!names.has(item.name) && !ids.has(item.id));
    names.add(item.name); ids.add(item.id);
    for (const part of [item, ...(item.assets ?? [])]) {
      assert.match(part.sha, /^[a-f0-9]{64}$/);
      assert.match(part.url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[a-f0-9]{40}\//);
      assert.ok(Number.isSafeInteger(part.size) && part.size > 0);
    }
  }
});

test("tiny-voca and Supertonic keep separate library IDs but send their native speaker IDs", () => {
  assert.deepEqual(plan("tiny_voca", [line("One.", "tiny_voca_F2"), line("Two.", "tiny_voca_M2")]), [
    { input: "One.", options: { voice_id: "F2", speed: 1 } },
    { input: "Two.", options: { voice_id: "M2", speed: 1 } },
  ]);
  assert.equal(plan("supertonic", [line("Two.", "M2")])[0].options.voice_id, "M2");
  assert.throws(() => plan("tiny_voca", [line("One.")], { sampling: { synthesisSpeed: 10 } }));
  for (const profile of Object.values(profiles)) for (const id of Object.keys(profile.speakers ?? {})) {
    const key = profile.family + "/" + id + ".mp3";
    if(profile.speakers[id].preview===false){assert.equal(previews[key],undefined);continue;}
    const bytes = readFileSync(new URL("../../previews/" + key, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), previews[key]);
  }
});

test("single-voice adapter ignores stale assignments and cleans cues without dropping a line", () => {
  const r = plan("soprano_tts", [line("[aside] Morning!", "former-reference"), line("Hello.")]);
  assert.deepEqual(r.map(x => x.input), ["Morning!", "Hello."]);
  for (const x of r) assert.deepEqual(x.options, { temperature: 0.3, top_p: 0.95 });
});

test("Sopro requires a recording, not its transcript; rejects unsupported language", () => {
  const ref = () => ({ path: "/ref.wav", text: "" });
  assert.throws(() => plan("sopro_tts", [line("Salut.")]), /reference/);
  assert.throws(() => plan("sopro_tts", [line("Salut.", "ref")], { sampling: { language: "ru" } }, ref));
  assert.deepEqual(plan("sopro_tts", [line("Salut.", "ref")], { sampling: { language: "fr" } }, ref), [
    { input: "Salut.", voice_ref: "/ref.wav", options: { language: "fr" } },
  ]);
  for (const family of ["fish_drama3", "fish_audio", "cosyvoice3"]) {
    assert.throws(() => plan(family, [line("Hi.", "ref")], {}, ref), /расшифровку/);
  }
  assert.throws(() => prepare({family:"qwen3_tts",variant:"0.6B-Base"}, {lines:[line("Hi.","ref")]}, ref), /расшифровку/);
});

test("Qwen CustomVoice shares nine library voices but only 1.7B accepts style instructions", () => {
  const small = profileFor({family: "qwen3_tts", variant: "0.6B-CustomVoice"});
  const large = profileFor({family: "qwen3_tts", variant: "1.7B-CustomVoice"});
  assert.equal(small.speakerGroupKey, large.speakerGroupKey);
  assert.deepEqual(Object.keys(small.speakers), Object.keys(large.speakers));
  assert.equal(Object.keys(small.speakers).length, 9);
  assert.equal(small.defaultSpeaker, "ryan");
  const request = p => prepare(p, {lines: [{text: "Hello.", voice: "aiden", instruct: "Quietly"}]}).requests[0];
  assert.equal(request(small).options.voice_id, "aiden");
  assert.ok(!Object.hasOwn(request(small).options, "instruct"));
  assert.equal(request(large).options.instruct, "Quietly");
});

test("MOSS accepts text alone, an untranscribed WAV, or a WAV with transcript", () => {
  const request = (voice, text) => plan("moss_tts_nano", [line("Доброе утро.", voice)], {},
    () => ({ path: "/ref.wav", text }))[0];
  const plain = request("");
  assert.ok(!Object.hasOwn(plain, "voice_ref"));
  const bare = request("test", "");
  assert.equal(bare.voice_ref, "/ref.wav");
  assert.ok(!Object.hasOwn(bare, "reference_text"));
  assert.equal(request("test", "Привет.").reference_text, "Привет.");
  assert.equal(plain.options.max_tokens, 300);
  const mixed = plan("moss_tts_nano", [line("First."), line("Second.", "ref")], {},
      () => ({ path: "/ref.wav", text: "" }));
  assert.equal(mixed.length, 2);
  assert.ok(!Object.hasOwn(mixed[0], "voice_ref"));
  assert.equal(mixed[1].voice_ref, "/ref.wav");
  for (const f of ["fish_drama3", "fish_audio"])
    assert.throws(() => plan(f, [line("First."), line("Second.", "ref")]), /референсами/);
});

test("NeuTTS Mini 1 dispatches preset voices and transcribed recordings separately", () => {
  const calls = [];
  const req = plan("neutts_mini", [line("Hello.", "neutts_mini_oscar"), line("Hello.", "ref")], {},
    id => (calls.push(id), {path:"/ref.wav",text:"A reference."}));
  assert.deepEqual(req, [
    {input:"Hello.", options:{voice_id:"oscar"}},
    {input:"Hello.", voice_ref:"/ref.wav", reference_text:"A reference.", options:{}},
  ]);
  assert.deepEqual(calls, ["ref"]);
  assert.throws(() => plan("neutts_mini", [line("Hello.", "ref")], {}, () => ({path:"/ref.wav",text:""})));
  assert.equal(plan("neutts_mini", [line("Hallo.", "neutts_mini_jonas")], {sampling:{language:"de"}})[0].options.language, "de");
});
test("Libra supports preset styles, not free text; default style is omitted", () => {
  const neutral = plan("libra_tts", [line("Привет.", "libra_tts_nina")])[0];
  assert.deepEqual(neutral.options, { voice_id: "nina", language: "auto", temperature:0.5 });
  assert.equal(plan("libra_tts", [line("Привет.", "libra_tts_nina")], {sampling:{style:"cheerful"}})[0].options.style,"cheerful");
  assert.throws(() => plan("libra_tts", [line("Привет.", "libra_tts_nina")], {sampling:{style:"arbitrary"}}));
});
test("VoxMel and VoxCPM1 allow unconditioned speech but require real transcripts for reference", () => {
  for (const f of ["voxcpm1","voxmel_tts"]) {
    assert.ok(!Object.hasOwn(plan(f,[line("Hello.")])[0],"voice_ref"));
    const request = plan(f,[line("Hello.","ref")],{},()=>({path:"/ref.wav",text:"Prompt"}))[0];
    assert.equal(request.reference_text,"Prompt");
    assert.equal(request.voice_ref,"/ref.wav");
    assert.throws(()=>plan(f,[line("Hello.","ref")],{},()=>({path:"/ref.wav",text:""})),/расшифровку/);
  }
});


test("PocketTTS English uses top-level Alba and audio-only clone requests without changing NeuTTS",()=>{
  const model={family:"pocket_tts",variant:"English"},p=profileFor(model);
  assert.deepEqual(p.languages,["en"]);
  assert.equal(p.streaming,undefined);assert.equal(p.transcriptOptional,true);
  const refs=[];
  const result=prepare(model,{lines:[line("First."),line("Second.","ref"),line("Third.","pocket_tts_alba")]},id=>{
    refs.push(id);return {path:"/ref.wav",text:"Ignored transcript"};
  });
  assert.deepEqual(result.requests,[
    {input:"First.",voice:"alba",options:{}},
    {input:"Second.",voice_ref:"/ref.wav",options:{}},
    {input:"Third.",voice:"alba",options:{}},
  ]);
  assert.deepEqual(refs,["ref"]);
  assert.throws(()=>profileFor({family:"pocket_tts",variant:"French"}),/Unsupported TTS profile/);
  assert.throws(()=>prepare({family:"neutts_mini"},{lines:[line("Hi.","ref")]},()=>({path:"/ref.wav",text:""})),/расшифровку/);
});


test("PocketTTS Small is a distinct 18M English stock/clone family with its own voice identity",()=>{
  const model={family:"pocket_tts_small",variant:"18M-ReFL-English"},p=profileFor(model);
  assert.deepEqual(p.languages,["en"]);assert.equal(p.defaultSpeaker,"pocket_tts_small_alba");assert.equal(p.transcriptOptional,true);
  assert.equal(p.streaming,undefined);assert.deepEqual(p.parameters,{});assert.equal(p.speakers[p.defaultSpeaker].preview,false);
  const refs=[];const rendered=prepare(model,{lines:[line("First."),line("Second.","ref"),line("Third.",p.defaultSpeaker)]},id=>{refs.push(id);return {path:"/ref.wav",text:"Ignored"};});
  assert.deepEqual(rendered.requests,[{input:"First.",voice:"alba",options:{}},{input:"Second.",voice_ref:"/ref.wav",options:{}},{input:"Third.",voice:"alba",options:{}}]);
  assert.deepEqual(refs,["ref"]);assert.equal(profileFor({family:"pocket_tts",variant:"English"}).defaultSpeaker,"pocket_tts_alba");
  assert.throws(()=>profileFor({family:"pocket_tts_small",variant:"English"}),/Unsupported TTS profile/);
  assert.throws(()=>profileFor({family:"pocket_tts_small",variant:"2M-ReFL-English"}),/Unsupported TTS profile/);
});

test("Gradium Phonon 31M English uses the prepared fixed voice and ignores stale reference assignments",()=>{
  const model={family:"gradium_phonon",variant:"31M-English"},p=profileFor(model);
  assert.deepEqual(p.languages,["en"]);
  assert.equal(p.adapter,"plain");assert.equal(p.reference,undefined);assert.equal(p.speakers,undefined);assert.equal(p.streaming,undefined);
  assert.deepEqual(prepare(model,{lines:[line("First.","stale-reference"),line("Second.")]},()=>assert.fail("fixed voice must not resolve reference")).requests,[
    {input:"First.",options:{}},{input:"Second.",options:{}},
  ]);
  assert.throws(()=>prepare(model,{lines:[line("Hi.")],description:"Different voice"}),/Voice design unavailable/);
  assert.throws(()=>profileFor({family:"gradium_phonon",variant:"40M-Multilingual"}),/Unsupported TTS profile/);
});


test("sanoTTS RU is a deterministic fixed voice with only bounded speed and an external phonemizer",()=>{
  const model={family:"sanotts",variant:"RU"},p=profileFor(model);
  assert.deepEqual(p.languages,["ru"]);assert.equal(p.adapter,"plain");assert.equal(p.dependency,"espeak");
  assert.equal(p.seedControl,false);assert.equal(p.reference,undefined);assert.equal(p.streaming,undefined);
  assert.deepEqual(prepare(model,{lines:[line("Привет.","stale-ref")],sampling:{synthesisSpeed:1.75}},()=>assert.fail("no reference")).requests,[{input:"Привет.",options:{speed:1.75}}]);
  assert.throws(()=>prepare(model,{lines:[line("Привет.")],sampling:{synthesisSpeed:2.1}}));
  assert.throws(()=>profileFor({family:"sanotts",variant:"EN"}),/Unsupported TTS profile/);
});


test("Chotu-TTS v0.3 offers only eight scoped English voices and native voice requests",()=>{
  const model={family:"chotu_tts",variant:"v0.3"},p=profileFor(model);
  const ids=["af_heart","af_bella","af_nicole","am_adam","am_fenrir","am_michael","bf_emma","bm_lewis"];
  assert.deepEqual(p.languages,["en"]);assert.equal(p.adapter,"builtin");assert.equal(p.backend,"cpu");
  assert.equal(p.dependency,"espeak");assert.equal(p.seedControl,false);assert.equal(p.streaming,undefined);
  assert.equal(p.reference,undefined);assert.equal(p.style,undefined);assert.deepEqual(p.parameters,{});
  assert.deepEqual(Object.entries(p.speakers).map(([id,v])=>[id,v.voiceId,v.language,v.preview]),ids.map(id=>["chotu_"+id,id,id.startsWith("a")?"en-US":"en-GB",false]));
  assert.deepEqual(prepare(model,{lines:ids.map(id=>line("Speak this sentence.","chotu_"+id)),sampling:{temperature:0.1,synthesisSpeed:1.75}},()=>assert.fail("stock voice must not resolve reference")).requests,ids.map(voice=>({input:"Speak this sentence.",voice,options:{}})));
  assert.deepEqual(prepare(model,{lines:[line("Speak.","stale") ]},()=>assert.fail("no reference")).requests,[{input:"Speak.",voice:"af_heart",options:{}}]);
  assert.throws(()=>prepare(model,{lines:[line("Hi.")],description:"Different voice"}),/Voice design unavailable/);
  assert.throws(()=>profileFor({family:"chotu_tts",variant:"Unknown"}),/Unsupported TTS profile/);
});


test("catalog refresh cannot expand a pinned Chotu family with unverified weights",async t=>{
  const {catalogService}=await import("../catalog.mjs"),fs=await import("node:fs/promises"),os=await import("node:os"),path=await import("node:path");
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-chotu-catalog-"));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const original=globalThis.fetch,exact=catalog.find(c=>c.family==="chotu_tts");
  const name="other-chotu-variant.gguf",row={...exact,id:"other-chotu-variant",name,url:exact.url.replace(exact.name,name)};
  globalThis.fetch=async url=>new Response(JSON.stringify(String(url).includes("raw.githubusercontent.com")?[row]:{}),{status:200});
  try{const result=await catalogService(root).refresh();assert.ok(result.updated);assert.equal(result.catalog.some(c=>c.id===row.id),false);}
  finally{globalThis.fetch=original;}
});


test("Kale-TTS Nano has ten scoped English preset IDs and only speed/seed controls",()=>{
  const model={family:"kale_tts",variant:"Nano"},p=profileFor(model);
  assert.deepEqual(p.languages,["en"]);assert.equal(p.adapter,"builtin");assert.equal(p.defaultSpeaker,"kale_kenzie");assert.equal(p.dependency,"espeak");assert.equal(p.reference,undefined);assert.equal(p.streaming,undefined);assert.equal(p.seedControl,undefined);
  const ids=["kenzie","simone","amy","frankie","darlene","owen","toby","jack","earl","magnus"];
  assert.deepEqual(Object.keys(p.speakers),ids.map(id=>"kale_"+id));
  for(const id of ids){const voice=p.speakers["kale_"+id];assert.equal(voice.voiceId,id);assert.equal(voice.language,["amy","jack"].includes(id)?"en-GB":"en-US");assert.equal(voice.preview,false);}
  const result=prepare(model,{lines:[line("First."),line("Second.","kale_jack"),line("Third.","old-reference")],sampling:{synthesisSpeed:1.5,temperature:0.1}},()=>{throw Error("No clone");});
  assert.deepEqual(result.requests,[{input:"First.",voice:"kenzie",options:{speed:1.5}},{input:"Second.",voice:"jack",options:{speed:1.5}},{input:"Third.",voice:"kenzie",options:{speed:1.5}}]);
  assert.throws(()=>prepare(model,{lines:[line("First.")],sampling:{synthesisSpeed:4.1}},()=>{}),/speed/);
  assert.throws(()=>profileFor({family:"kale_tts",variant:"Tiny"}),/Unsupported TTS profile/);
});

test("Kokoro 82M exposes only packaged non-Japanese presets and derives language from voice ID",()=>{
  const model={family:"kokoro_tts",variant:"82M"},p=profileFor(model);
  assert.deepEqual(p.languages,["en","es","fr","hi","it","pt","zh"]);assert.equal(p.defaultSpeaker,"kokoro_af_heart");assert.equal(p.dependencyGroup,"kokoro");assert.equal(p.reference,undefined);assert.equal(p.streaming,undefined);
  const voices=Object.values(p.speakers);assert.equal(voices.length,49);assert.equal(new Set(voices.map(v=>v.voiceId)).size,49);assert.ok(voices.every(v=>!v.voiceId.startsWith("j")&&v.preview===false));
  assert.deepEqual(Object.fromEntries([...new Set(voices.map(v=>v.language))].map(l=>[l,voices.filter(v=>v.language===l).length])),{"en-US":20,"en-GB":8,es:3,"fr-FR":1,hi:4,it:2,"pt-BR":3,zh:8});
  const result=prepare(model,{lines:[line("Hello."),line("Hola.","kokoro_ef_dora"),line("你好。","kokoro_zf_xiaobei")],sampling:{synthesisSpeed:1.5,language:"ja"}},()=>{throw Error("No clone");});
  assert.deepEqual(result.requests,[{input:"Hello.",voice:"af_heart",options:{speed:1.5}},{input:"Hola.",voice:"ef_dora",options:{speed:1.5}},{input:"你好。",voice:"zf_xiaobei",options:{speed:1.5}}]);
  assert.equal(prepare(model,{lines:[line("Hello.","kokoro_jf_alpha")]},()=>{}).requests[0].voice,"af_heart");
  assert.throws(()=>prepare(model,{lines:[line("First.")],sampling:{synthesisSpeed:2.1}},()=>{}),/speed/);
});


test("Kitten Mini 0.8 exposes only its eight English voice aliases, not multilingual TTS2 Mini",()=>{
  const model={family:"kitten_tts",variant:"Mini-0.8"},p=profileFor(model);
  assert.deepEqual(p.languages,["en"]);assert.equal(p.defaultSpeaker,"kitten_leo");assert.equal(p.dependency,"espeak");assert.equal(p.reference,undefined);assert.equal(p.streaming,undefined);
  const voices=Object.values(p.speakers);assert.deepEqual(voices.map(v=>v.voiceId),["Bella","Jasper","Luna","Bruno","Rosie","Hugo","Kiki","Leo"]);assert.deepEqual(voices.map(v=>v.female),[true,false,true,false,true,false,true,false]);assert.ok(voices.every(v=>v.preview===false&&v.language==="en"));
  const result=prepare(model,{lines:[line("First."),line("Second.","kitten_bella"),line("Third.","ru.anastasia")],sampling:{synthesisSpeed:1.5,language:"ru",temperature:0.1}},()=>{throw Error("No clone");});
  assert.deepEqual(result.requests,[{input:"First.",voice:"Leo",options:{speed:1.5}},{input:"Second.",voice:"Bella",options:{speed:1.5}},{input:"Third.",voice:"Leo",options:{speed:1.5}}]);
  assert.throws(()=>profileFor({family:"kitten_tts",variant:"TTS2-Mini"}),/Unsupported TTS profile/);
  assert.throws(()=>prepare(model,{lines:[line("First.")],sampling:{synthesisSpeed:2.1}},()=>{}),/speed/);
});


test("Qwen Base explicitly separates WAV-only speaker embedding and transcript ICL in both sizes",()=>{
  for(const variant of ["0.6B-Base","1.7B-Base"]){
    const model={family:"qwen3_tts",variant},p=profileFor(model),bare=()=>({path:"/ref.wav",text:""}),written=()=>({path:"/ref.wav",text:"Exact words."});
    assert.equal(p.xVectorClone,true);assert.equal(p.transcriptOptional,false);assert.equal(p.parameters.x_vector_only_mode.default,false);
    const old=prepare(model,{lines:[line("Hello.","ref")]},written);assert.equal(old.requests[0].reference_text,"Exact words.");assert.equal(old.requests[0].options.x_vector_only_mode,false);assert.equal(old.sampling.x_vector_only_mode,false);
    for(const mode of [undefined,false])for(const text of ["","   ",null])assert.throws(()=>prepare(model,{lines:[line("Hello.","ref")],sampling:mode===undefined?{}:{x_vector_only_mode:mode}},()=>({path:"/ref.wav",text})),/расшифровку/);
    const embedding=prepare(model,{lines:[line("Hello.","bare"),line("Second.","written")],sampling:{x_vector_only_mode:true}},id=>id==="bare"?bare():written());
    assert.equal(embedding.sampling.x_vector_only_mode,true);for(const r of embedding.requests){assert.equal(r.options.x_vector_only_mode,true);assert.equal(r.voice_ref,"/ref.wav");assert.ok(!Object.hasOwn(r,"reference_text"));}
    assert.throws(()=>prepare(model,{lines:[line("Hello.")],sampling:{x_vector_only_mode:true}},bare),/requires a reference/);
    for(const bad of ["true",1,null,{},[]])assert.throws(()=>prepare(model,{lines:[line("Hello.","ref")],sampling:{x_vector_only_mode:bad}},written),/Invalid clone mode/);
    assert.throws(()=>referenceInputText(p,"",{}),/Проверьте/);assert.throws(()=>referenceInputText(p,"   ",{x_vector_only_mode:false}),/Проверьте/);
    for(const text of [undefined,null,"","  \n"])assert.equal(referenceInputText(p,text,{x_vector_only_mode:true}),"");
    assert.equal(referenceInputText(p," Exact words. ",{x_vector_only_mode:true}),"Exact words.");
    for(const text of [0,false,{},[]," ".repeat(4001)])assert.throws(()=>referenceInputText(p,text,{x_vector_only_mode:true}),/Проверьте/);
    assert.throws(()=>referenceInputText(p,"Exact words.",{x_vector_only_mode:"true"}),/Invalid clone mode/);
  }
  for(const variant of ["0.6B-CustomVoice","1.7B-CustomVoice","1.7B-VoiceDesign"]){
    const p=profileFor({family:"qwen3_tts",variant});assert.equal(p.xVectorClone,undefined);assert.equal(p.parameters.x_vector_only_mode,undefined);
    const r=prepare(p,{lines:[line("Speak.","ryan")],sampling:{x_vector_only_mode:true}}).requests[0];assert.ok(!Object.hasOwn(r.options,"x_vector_only_mode"));
    assert.throws(()=>referenceInputText(p,"",{x_vector_only_mode:true}),/Проверьте/);
  }
  const ref=()=>({path:"/ref.wav",text:""});for(const family of ["fish_drama3","fish_audio","cosyvoice3","voxcpm1","voxmel_tts","neutts_mini"])
    assert.throws(()=>prepare({family},{lines:[line("Hello.","ref")],sampling:{x_vector_only_mode:true}},ref),/расшифровку/);
  for(const model of [{family:"sopro_tts"},{family:"pocket_tts",variant:"English"},{family:"moss_tts_nano"}]){const r=prepare(model,{lines:[line("Hello.","ref")],sampling:{x_vector_only_mode:true}},ref).requests[0];assert.equal(r.voice_ref,"/ref.wav");assert.ok(!Object.hasOwn(r.options,"x_vector_only_mode"));}
});


test("VoxCPM2 defaults to native reference-only, enables Ultimate Clone only explicitly, and keeps style and auto paths",()=>{
  const model={family:"voxcpm2"},p=profileFor(model),bare=()=>({path:"/ref.wav",text:""}),written=()=>({path:"/ref.wav",text:"Exact words."}),opts={num_inference_steps:10,guidance_scale:2};
  assert.equal(p.cloneModeKey,"ultimate_clone");assert.equal(p.ultimateClone,true);assert.equal(p.reference,"optional");assert.equal(p.parameters.ultimate_clone.default,false);assert.equal(p.parameters.x_vector_only_mode,undefined);
  for(const sampling of [{},{ultimate_clone:false},{x_vector_only_mode:true}])for(const resolve of [bare,written]){
    const old=prepare(model,{lines:[line("Hello.","ref")],sampling},resolve);assert.equal(old.sampling.ultimate_clone,false);assert.deepEqual(old.requests,[{input:"Hello.",voice_ref:"/ref.wav",options:opts}]);
  }
  const styled=prepare(model,{lines:[{...line("Hello.","ref"),instruct:"Cheerful tone"}]},bare);assert.deepEqual(styled.requests,[{input:"(Cheerful tone)Hello.",voice_ref:"/ref.wav",options:opts}]);
  const ultimate=prepare(model,{lines:[line("Hello.","ref"),line("Auto."),{...line("Design."),instruct:"Deep voice"}],sampling:{ultimate_clone:true,x_vector_only_mode:true}},written);
  assert.equal(ultimate.sampling.ultimate_clone,true);assert.ok(!Object.hasOwn(ultimate.sampling,"x_vector_only_mode"));assert.deepEqual(ultimate.requests,[{input:"Hello.",voice_ref:"/ref.wav",reference_text:"Exact words.",options:{ultimate_clone:true,...opts}},{input:"Auto.",options:opts},{input:"(Deep voice)Design.",options:opts}]);
  for(const text of ["","   ",null])assert.throws(()=>prepare(model,{lines:[line("Hello.","ref")],sampling:{ultimate_clone:true}},()=>({path:"/ref.wav",text})),/расшифровку/);
  for(const body of [{lines:[{...line("Hello.","ref"),instruct:"Cheerful tone"}]},{lines:[line("Hello.","ref")],description:"A warm voice"}])assert.throws(()=>prepare(model,{...body,sampling:{ultimate_clone:true}},written),/Ultimate Clone: remove style/);
  assert.deepEqual(prepare(model,{lines:[line("Hello.")],description:"A warm voice",sampling:{ultimate_clone:true}},()=>{throw Error("No ref");}).requests,[{input:"(A warm voice)Hello.",options:opts}]);
  // No style or transcript is discarded from the library, just omitted from
  // ordinary native requests. Explicit ultimate always needs exact words.
  for(const text of [undefined,null,"","  \n"])assert.equal(referenceInputText(p,text,{}),"");
  assert.equal(referenceInputText(p," Exact words. ",{ultimate_clone:false}),"Exact words.");assert.equal(referenceInputText(p," Exact words. ",{ultimate_clone:true}),"Exact words.");
  for(const text of [undefined,null,"","   "])assert.throws(()=>referenceInputText(p,text,{ultimate_clone:true}),/Проверьте/);
  for(const bad of ["true",1,null,{},[]]){assert.throws(()=>prepare(model,{lines:[line("Hello.","ref")],sampling:{ultimate_clone:bad}},written),/Invalid clone mode/);assert.throws(()=>referenceInputText(p,"Exact words.",{ultimate_clone:bad}),/Invalid clone mode/);}
  for(const text of [0,false,{},[]," ".repeat(4001)])assert.throws(()=>referenceInputText(p,text,{ultimate_clone:false}),/Проверьте/);
  // Held VoxCPM1/OmniVoice must stay transcript-only. Other families and Qwen
  // do not inherit Ultimate Clone or receive VoxCPM2's option.
  for(const family of ["voxcpm1","omnivoice","fish_drama3","fish_audio","voxmel_tts","neutts_mini"]){const m={family};assert.equal(profileFor(m).cloneModeKey,undefined);assert.throws(()=>prepare(m,{lines:[line("Hello.","ref")],sampling:{ultimate_clone:true}},bare),/расшифровку/);}
  for(const variant of ["0.6B-Base","1.7B-Base"]){const m={family:"qwen3_tts",variant};assert.equal(profileFor(m).cloneModeKey,"x_vector_only_mode");assert.throws(()=>prepare(m,{lines:[line("Hello.","ref")],sampling:{ultimate_clone:true}},bare),/расшифровку/);const q=prepare(m,{lines:[line("Hello.","ref")],sampling:{ultimate_clone:true,x_vector_only_mode:true}},bare).requests[0];assert.equal(q.options.x_vector_only_mode,true);assert.ok(!Object.hasOwn(q.options,"ultimate_clone"));}
});

test("verified streaming is narrowly scoped to Qwen3 0.6B Base Q8, old raw Drama unchanged",()=>{
  const streamed=profileFor({family:"qwen3_tts",variant:"0.6B-Base"});assert.equal(streamed.streaming,true);assert.equal(streamed.streamTransport,"task_sse");assert.equal(streamed.streamCatalogId,"qwen3-tts-12hz-0.6b-base-q8_0");
  for(const variant of ["1.7B-Base","0.6B-CustomVoice","1.7B-CustomVoice","1.7B-VoiceDesign"]) {const p=profileFor({family:"qwen3_tts",variant});assert.equal(p.streaming,undefined);assert.equal(p.streamTransport,undefined);}
  assert.equal(profileFor({family:"fish_audio"}).streamTransport,undefined);const drama=profileFor({family:"fish_drama3"});assert.equal(drama.streaming,true);assert.equal(drama.streamTransport,undefined);
});

test("CosyVoice3 explicit cross-lingual uses WAV only; default zero-shot and per-line instruct remain native-equivalent",()=>{
  const model={family:"cosyvoice3"},p=profileFor(model),bare=()=>({path:"/ref.wav",text:""}),written=()=>({path:"/ref.wav",text:"Exact words."}),opts={num_inference_steps:10,speed:1,top_k:25};
  assert.equal(p.cosyCrossClone,true);assert.equal(p.cloneModeKey,"cross_lingual");assert.equal(p.reference,"required");assert.equal(p.transcriptOptional,false);assert.equal(p.parameters.cross_lingual.default,false);assert.equal(p.streaming,undefined);
  for(const sampling of [{},{cross_lingual:false},{x_vector_only_mode:true,ultimate_clone:true},{template_name:"cross_lingual"}]){
    const old=prepare(model,{lines:[line("Hello.","ref")],sampling},written);assert.equal(old.sampling.cross_lingual,false);assert.deepEqual(old.requests,[{input:"Hello.",voice_ref:"/ref.wav",reference_text:"Exact words.",options:{template_name:"zero_shot",...opts}}]);
    assert.throws(()=>prepare(model,{lines:[line("Hello.","ref")],sampling},bare),/расшифровку/);
  }
  for(const resolve of [bare,written]){
    const cross=prepare(model,{lines:[line("Hello.","ref")],sampling:{cross_lingual:true}},resolve);assert.equal(cross.sampling.cross_lingual,true);assert.deepEqual(cross.requests,[{input:"Hello.",voice_ref:"/ref.wav",options:{template_name:"cross_lingual",...opts}}]);
  }
  // Existing style instructions use their own template, including WAV-only
  // references and regardless of the ordinary clone selector.
  for(const cross_lingual of [false,true])for(const resolve of [bare,written]){
    const styled=prepare(model,{lines:[{...line("Hello.","ref"),instruct:" Speak warmly. "}],sampling:{cross_lingual}},resolve);assert.equal(styled.sampling.cross_lingual,cross_lingual);assert.deepEqual(styled.requests,[{input:"Hello.",voice_ref:"/ref.wav",options:{template_name:"instruct",instruct:"Speak warmly.",...opts}}]);
  }
  const mixed=prepare(model,{lines:[line("Hello.","written"),line("Добрый день.","bare"),{...line("Style.","bare"),instruct:"Speak calmly."}],sampling:{cross_lingual:true,num_inference_steps:3,synthesisSpeed:1.2,top_k:15}},id=>id==="written"?written():bare());
  assert.deepEqual(mixed.requests.map(r=>r.options.template_name),["cross_lingual","cross_lingual","instruct"]);assert.ok(mixed.requests.every(r=>!Object.hasOwn(r,"reference_text")&&!Object.hasOwn(r.options,"cross_lingual")&&r.options.num_inference_steps===3&&r.options.speed===1.2&&r.options.top_k===15));
  assert.throws(()=>prepare(model,{lines:[line("Hello.","written"),line("Second.","bare")],sampling:{cross_lingual:false}},id=>id==="written"?written():bare()),/расшифровку/);
  for(const mode of [false,true])assert.throws(()=>prepare(model,{lines:[line("Hello.")],sampling:{cross_lingual:mode}},bare),/requires a reference/);
  for(const mode of [undefined,false])for(const text of ["","   ",null])assert.throws(()=>referenceInputText(p,text,mode===undefined?{}:{cross_lingual:mode}),/Проверьте/);
  for(const text of [undefined,null,"","  \n"])assert.equal(referenceInputText(p,text,{cross_lingual:true}),"");
  assert.equal(referenceInputText(p," Exact words. ",{cross_lingual:true}),"Exact words.");
  for(const bad of ["true",1,null,{},[]]){assert.throws(()=>prepare(model,{lines:[line("Hello.","ref")],sampling:{cross_lingual:bad}},written),/Invalid clone mode/);assert.throws(()=>referenceInputText(p,"Exact words.",{cross_lingual:bad}),/Invalid clone mode/);}
  for(const text of [0,false,{},[]," ".repeat(4001)])assert.throws(()=>referenceInputText(p,text,{cross_lingual:true}),/Проверьте/);
  // Other families never get the Cosy flag or a native template option.
  for(const m of [{family:"qwen3_tts",variant:"0.6B-Base"},{family:"voxcpm2"},{family:"fish_audio"},{family:"fish_drama3"},{family:"omnivoice"},{family:"voxcpm1"}]){const r=prepare(m,{lines:[line("Hello.","ref")],sampling:{cross_lingual:true}},written);assert.ok(!Object.hasOwn(r.sampling,"cross_lingual")&&!Object.hasOwn(r.requests[0].options||{},"cross_lingual")&&!Object.hasOwn(r.requests[0].options||{},"template_name"));}
});
