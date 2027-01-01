// Explicit synthetic job metadata + technical test signals for UI fixtures.
// No historical job inference, native model weights or personal recording.
import path from "node:path";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {mediaFixture} from "./media-library-state.mjs";
const key="1234567890abcdef1234",started=1715000000000;
export function seedJobs(root,n=104){
  const media=mediaFixture(root,0),{store,files,results}=media;
  const project=store.bootstrap({ru:false}).items[0],jobIds=[];
  function save(fields){
    const row={id:randomUUID(),workspace:project.id,workspaceName:"Fixture workspace",dest:"result",total:3,results:[],state:"stopped",body:{modelKey:key,lines:[{text:"PRIVATE_PROMPT_DO_NOT_EXPOSE"}]},...fields};
    store.saveJob(row);jobIds.push(row.id);return row;
  }
  for(let i=0;i<n;i++)save({workspaceName:"Retained submission "+i,state:i%2?"stopped":"error",error:i%2?undefined:"Native error /private/RAW_ERROR_DO_NOT_EXPOSE"});
  const cursor=store.record(project.id,{take:files.take.id,dest:"result",ids:[files.take.id]});
  const done=save({workspaceName:"Completed fixture",state:"done",total:1,results:[{id:files.take.id,cursor}]});
  const partialCursor=store.record(project.id,{take:files.legacy.id,dest:"result",ids:[files.legacy.id]});
  const failed=save({workspaceName:"Partial fixture",state:"error",results:[{id:files.legacy.id,cursor:partialCursor}],error:"Package file changed: /private/RAW_ERROR_DO_NOT_EXPOSE"});
  const jobs={};
  for(const [task,config,name,state,op] of [
    ["asr","asrDraft","asr","ready",null],
    ["vad","toolDraft:vad","vad","ready","speech-detection"],
    ["s2s","toolDraft:isolation","iso","error","voice-isolation"],
    ["diar","toolDraft:diar","diar","running","speaker-diarization"],
    ["spk","toolDraft:similarity","simA","cancelled","voice-similarity"],
  ]){
    const id=randomUUID(),result=store.read(task==="asr"?"transcripts":"tool-results",results[task]),job={id,state,time:started,modelKey:result.modelKey,...(task==="spk"?{sourceAId:files.simA.id,sourceBId:files.simB.id}:{sourceId:files[name].id}),...(task==="asr"?{language:"ru"}:{}),...(state==="error"?{error:"/private/RAW_ERROR_DO_NOT_EXPOSE"}:{})};
    jobs[task]=id;
    const draft={job,resultId:results[task],...(task==="spk"?{sourceAId:job.sourceAId,sourceBId:job.sourceBId}:{sourceId:job.sourceId}),...(task==="asr"?{language:"ru"}:{operation:op})};
    store.config(config,draft);
  }
  return {...media,workspace:project.id,done:done.id,failed:failed.id,jobIds,jobs};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const {workspace,done,failed,jobIds,jobs,files}=seedJobs(path.resolve(process.argv[2]),Number(process.argv[3]||104));
  console.log(JSON.stringify({workspace,done,failed,jobIds,jobs,files}));
}
