// Task-specific profiles are separate from synthesis adapters. A model's
// exact pinned profile determines its task, not the current workspace tab.
import {families as ttsFamilies,languages as ttsLanguages,profiles as ttsProfiles,profileFor as ttsProfileFor,detectVariant as detectTtsVariant} from "./tts/registry.mjs";
export const tinyAsrProfile=Object.freeze({family:"tinyasr",variant:"EN-RU-UK",key:"tinyasr:EN-RU-UK",name:"TinyASR",task:"asr",mode:"offline",languages:["ru","en","uk"],backend:"cpu",parameters:{}});
export const pulseVadProfile=Object.freeze({family:"pulsevad",variant:"81K",key:"pulsevad:81K",name:"PulseVAD",task:"vad",mode:"offline",languages:[],languageAgnostic:true,backend:"cpu",parameters:{}});
export const isolatorProfile=Object.freeze({family:"voice_isolator",variant:"Realtime",key:"voice_isolator:Realtime",name:"Voice Isolator v1",task:"s2s",mode:"offline",languages:[],languageAgnostic:true,backend:"cpu",parameters:{}});
export const diarProfile=Object.freeze({family:"nemotron_3_diar",variant:"8-speaker",key:"nemotron_3_diar:8-speaker",name:"Nemotron 3 Diarization",task:"diar",mode:"offline",languages:[],languageAgnostic:true,backend:"cpu",parameters:{}});
export const speakerProfile=Object.freeze({family:"wespeaker",variant:"ResNet34-LM",key:"wespeaker:ResNet34-LM",name:"WeSpeaker",task:"spk",mode:"offline",languages:[],languageAgnostic:true,backend:"cpu",parameters:{}});
export const conversionProfile=Object.freeze({family:"meanvc2",variant:"120ms-40ms",key:"meanvc2:120ms-40ms",name:"MeanVC2",task:"vc",mode:"offline",languages:[],languageAgnostic:true,backend:"cpu",parameters:{}});
export const separationProfile=Object.freeze({family:"mossformer2",variant:"SS-16K",key:"mossformer2:SS-16K",name:"MossFormer2",task:"sep",mode:"offline",languages:[],languageAgnostic:true,backend:"cpu",parameters:{}});
export const restorationProfile=Object.freeze({family:"overtone",variant:"Small",key:"overtone:Small",name:"Overtone",task:"s2s",workspaceTask:"restore",mode:"offline",languages:[],languageAgnostic:true,backend:"cpu",parameters:{}});
export const alignmentProfile=Object.freeze({family:"qwen3_forced_aligner",variant:"0.6B",key:"qwen3_forced_aligner:0.6B",name:"Qwen3 Forced Aligner",task:"align",mode:"offline",languages:["ru","en"],backend:"cpu",parameters:{}});
const tasks={qwen3_forced_aligner:alignmentProfile,overtone:restorationProfile,mossformer2:separationProfile,meanvc2:conversionProfile,tinyasr:tinyAsrProfile,pulsevad:pulseVadProfile,voice_isolator:isolatorProfile,nemotron_3_diar:diarProfile,wespeaker:speakerProfile};
export const families={...ttsFamilies,qwen3_forced_aligner:alignmentProfile.name,overtone:restorationProfile.name,mossformer2:separationProfile.name,meanvc2:conversionProfile.name,tinyasr:tinyAsrProfile.name,pulsevad:pulseVadProfile.name,voice_isolator:isolatorProfile.name,nemotron_3_diar:diarProfile.name,wespeaker:speakerProfile.name};
export const languages={...ttsLanguages,qwen3_forced_aligner:alignmentProfile.languages,overtone:restorationProfile.languages,mossformer2:separationProfile.languages,meanvc2:conversionProfile.languages,tinyasr:tinyAsrProfile.languages,pulsevad:pulseVadProfile.languages,voice_isolator:isolatorProfile.languages,nemotron_3_diar:diarProfile.languages,wespeaker:speakerProfile.languages};
export const profiles={...ttsProfiles,[alignmentProfile.key]:alignmentProfile,[restorationProfile.key]:restorationProfile,[separationProfile.key]:separationProfile,[conversionProfile.key]:conversionProfile,[tinyAsrProfile.key]:tinyAsrProfile,[pulseVadProfile.key]:pulseVadProfile,[isolatorProfile.key]:isolatorProfile,[diarProfile.key]:diarProfile,[speakerProfile.key]:speakerProfile};
export function profileFor(item){
  const profile=Object.hasOwn(tasks,item?.family)?tasks[item.family]:null;
  if(!profile)return ttsProfileFor(item);
  if(item.variant!==profile.variant)throw Error(item.family==="tinyasr"?"Unsupported TinyASR language pack":"Unsupported "+profile.name+" variant");
  return profile;
}
export function detectVariant(family,metadata,artifact){
  const profile=Object.hasOwn(tasks,family)?tasks[family]:null;
  if(!profile)return detectTtsVariant(family,metadata,artifact);
  if(artifact?.pinnedArtifact&&artifact.family===family&&artifact.variant===profile.variant)return artifact.variant;
  throw Error("Unsupported "+profile.name+" artifact");
}
