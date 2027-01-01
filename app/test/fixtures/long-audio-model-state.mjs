import {families} from "../../model-profiles.mjs";
const key="0123456789abcdef0fed";
export function manager(root,base,model,warm,store,deletions,recovery){
  return {active:()=>key,canIsolateVoice:()=>!recovery.blocked(),canSeparateSpeech:()=>!recovery.blocked(),canRestoreAudio:()=>!recovery.blocked(),canTranscribe:()=>!recovery.blocked(),canDetectSpeech:()=>!recovery.blocked(),canDiarize:()=>!recovery.blocked(),canRender:()=>false,engineId:()=>"synthetic-local",profile:()=>({task:"sep"}),init:()=>{},tick:()=>{},updateIdle:()=>!recovery.blocked(),status:async()=>({active:key,ready:!recovery.blocked(),external:false,...(process.env.GUPPY_TEST_ISOLATION_UI?{phase:"ready",target:key,family:"voice_isolator",variant:"Realtime",task:"s2s",items:[{id:key,family:"voice_isolator",variant:"Realtime",quant:"F32",name:"voice-isolator-realtime-f32.gguf"}],families,catalog:[]}:{}),generationRecovery:recovery.status()}),nativeOfflineStop:()=>false};
}
