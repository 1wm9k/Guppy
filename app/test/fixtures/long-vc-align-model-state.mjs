import {families} from "../../model-profiles.mjs";
import catalog from "../../catalog.json" with {type:"json"};
import {defaults} from "../../performance.mjs";
const key="0123456789abcdef0fed",task=process.env.GUPPY_TEST_VC_ALIGN_TASK,artifact=catalog.find(c=>c.family===(task==="vc"?"meanvc2":"qwen3_forced_aligner"));
export function manager(root,base,model,warm,store,deletions,recovery){
  const tuning={...defaults},item={id:key,family:artifact.family,variant:artifact.variant,quant:artifact.quant,name:artifact.name,file:"Synthetic local model",catalogId:artifact.id,size:artifact.size,tuning,integrity:"verified"};
  return {active:()=>key,canConvertVoice:()=>task==="vc"&&!recovery.blocked(),canAlignText:()=>task==="align"&&!recovery.blocked(),canRender:()=>false,engineId:()=>"synthetic-local",profile:()=>({task}),init:()=>{},tick:()=>{},updateIdle:()=>!recovery.blocked(),status:async()=>({active:key,ready:!recovery.blocked(),phase:recovery.blocked()?"error":"ready",external:false,family:item.family,variant:item.variant,task,items:[item],catalog,families,tuning,generationRecovery:recovery.status()}),nativeOfflineStop:()=>false};
}
