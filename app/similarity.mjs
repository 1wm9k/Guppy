import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {recordingId as idOK,recordingHash as sha,recordingPath,readRecording} from "./asr-source.mjs";
import {uploadedWav} from "./asr.mjs";
import {normalizeVadWav} from "./tools.mjs";
import {turnAudio} from "./performance.mjs";
import {speakerProfile} from "./model-profiles.mjs";
import {fileTaskLifecycle} from "./file-task-lifecycle.mjs";

// Compare exactly two user-selected single-voice clips. No enrollment,
// identity database, threshold/identity verdict, or stored embeddings.
const kinds={inputs:"tool-inputs",results:"tool-results"},configKey="toolDraft:similarity",operation="voice-similarity";
const dim=256,rate=16000,minFrames=2000,maxFrames=480000,maxResponse=64*1024;
const fault=(message,status=400)=>Object.assign(Error(message),{status});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const slotKey=slot=>slot==="a"?"sourceAId":slot==="b"?"sourceBId":null;
function known(store,kind,id){
  if(!idOK(id))throw fault("Unknown voice comparison recording",404);
  try{const item=store.read(kind,id);if(item.id===id&&item.operation===operation)return item;}catch{}
  throw fault("Unknown voice comparison recording",404);
}
// Pinned native output is exactly one float32 L2-normalized embedding from
// the same 256-dimensional checkpoint. No raw artifact is persisted or sent
// to the UI. Validate both the bytes and documented metadata.
export function speakerVector(raw){
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||raw.text!==undefined&&raw.text!==""||["audio","words","segments","speaker_turns","named_audio_outputs","custom_schema_output"].some(k=>raw[k]!==undefined)||!Array.isArray(raw.artifacts)||raw.artifacts.length!==1)throw fault("Invalid voice comparison response");
  const artifact=raw.artifacts[0],meta=artifact?.meta,payload=artifact?.payload;
  if(artifact?.id!=="speaker_embedding"||artifact.kind!=="speaker_embedding"||!meta||meta.mime!=="application/octet-stream"||meta.extension!=="f32"||meta.source_family!=="wespeaker"||(meta.embedding_dim!==dim&&meta.embedding_dim!==String(dim))||meta.normalization!=="l2"||typeof payload!=="string"||payload.length!==Math.ceil(dim*4/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(payload))throw fault("Invalid speaker embedding");
  const bytes=Buffer.from(payload,"base64");if(bytes.length!==dim*4||bytes.toString("base64")!==payload)throw fault("Invalid speaker embedding");
  const vector=new Float32Array(dim);let sum=0;
  try{for(let i=0;i<dim;i++){const value=bytes.readFloatLE(i*4);if(!Number.isFinite(value))throw fault("Invalid speaker embedding");vector[i]=value;sum+=value*value;}if(Math.abs(Math.sqrt(sum)-1)>0.001)throw fault("Invalid speaker embedding normalization");return vector;}
  catch(error){vector.fill(0);throw error;}finally{bytes.fill(0);}
}
export function cosineSimilarity(a,b){
  if(a?.length!==dim||b?.length!==dim)throw fault("Invalid speaker embedding");
  let aa=0,bb=0,ab=0;for(let i=0;i<dim;i++){const x=a[i],y=b[i];if(!Number.isFinite(x)||!Number.isFinite(y))throw fault("Invalid speaker embedding");aa+=x*x;bb+=y*y;ab+=x*y;}
  if(!(aa>0&&bb>0))throw fault("Invalid speaker embedding normalization");
  const cosine=ab/(Math.sqrt(aa)*Math.sqrt(bb));if(!Number.isFinite(cosine)||cosine < -1-1e-9||cosine > 1+1e-9)throw fault("Invalid voice similarity");return Math.max(-1,Math.min(1,cosine));
}
async function readJson(response){
  const reader=response.body?.getReader();if(!reader)throw fault("Invalid voice comparison response");let total=0;const chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;if((total+=value.byteLength)>maxResponse){await reader.cancel();throw fault("Voice comparison response is too large");}chunks.push(value);}}
  finally{reader.releaseLock();}
  try{return JSON.parse(Buffer.concat(chunks,total).toString("utf8"));}catch{throw fault("Invalid voice comparison response");}
}
export function similarityStudio({root,store,models,base,lock,ffmpeg=()=>"ffmpeg",fetchImpl=fetch,normalize=normalizeVadWav}){
  const canonical=fs.realpathSync(root);fs.mkdirSync(path.join(canonical,kinds.inputs),{recursive:true});
  const source=id=>known(store,kinds.inputs,id),result=id=>known(store,kinds.results,id);
  const checked=(item,index)=>{try{if(!same(source(item.id),item))throw Error();return readRecording(canonical,item,kinds.inputs);}catch{throw fault("Recording "+(index===0?"A":"B")+" changed; choose the original file again");}};
  const life=fileTaskLifecycle({root:canonical,store,lock,configKey,operation,empty:()=>({operation,sourceAId:null,sourceBId:null,resultId:null,job:null}),title:"Voice comparison",saveError:"Could not save voice comparison state"});
  function status(){const snapshot=life.status(),{draft}=snapshot;return {...snapshot,sourceA:draft.sourceAId?source(draft.sourceAId):null,sourceB:draft.sourceBId?source(draft.sourceBId):null,result:draft.resultId?result(draft.resultId):null,
    recent:store.list(kinds.results,40,operation).map(x=>({id:x.id,time:x.time,sourceAName:x.sourceAName,sourceBName:x.sourceBName,similarity:x.similarity}))};}
  function upload(b){
    const prev=life.capture(b),slot=slotKey(b?.slot);if(!slot||Object.keys(b).some(k=>!["slot","name","audio","draftToken"].includes(k)))throw fault("Choose recording A or B");
    const {bytes,rate,channels,duration}=uploadedWav(b.audio);if(duration<minFrames/16000||duration>maxFrames/16000)throw fault("Voice comparison requires clips from 0.125 to 30 seconds");
    if(!turnAudio(bytes).pcm.some(byte=>byte!==0))throw fault("Choose a recording containing a voice, not silence");
    const filename=typeof b.name==="string"?b.name.replace(/[\\/\u0000-\u001f]/g,"_").slice(0,200).trim():"";
    const item={id:randomUUID(),operation,name:filename||"Recording.wav",time:Date.now(),size:bytes.length,sha:sha(bytes),rate,channels,duration};
    const fd=fs.openSync(recordingPath(canonical,item.id,kinds.inputs),"wx",0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    life.commit(prev,{[slot]:item.id,resultId:null,job:null},{rows:[[kinds.inputs,item]],guard:()=>readRecording(canonical,item,kinds.inputs)});return status();
  }
  function select(b){const prev=life.capture(b),item=result(b.id),a=source(item.sourceAId),bSource=source(item.sourceBId);life.commit(prev,{sourceAId:item.sourceAId,sourceBId:item.sourceBId,resultId:item.id,job:null},{guard:()=>{if(!same(result(item.id),item)||!same(source(a.id),a)||!same(source(bSource.id),bSource))throw fault("Recording changed; choose the original file again");}});return status();}
  const ready=key=>typeof key==="string"&&/^[a-f0-9]{20}$/.test(key)&&models.active()===key&&models.canCompareVoices();
  function start(b){
    const prev=life.capture(b);if(lock.busy||lock.queued())throw fault("Busy",409);
    if(!b||Object.keys(b).some(k=>!["modelKey","sourceAId","sourceBId","draftToken"].includes(k)))throw fault("Unsupported voice comparison option");if(!ready(b.modelKey))throw fault("Select and load a voice comparison model",409);
    if(!prev?.sourceAId||!prev.sourceBId||prev.sourceAId!==b.sourceAId||prev.sourceBId!==b.sourceBId)throw fault("Choose two recordings first");
    const inputs=[source(prev.sourceAId),source(prev.sourceBId)],bytes=inputs.map(checked);
    const job={id:randomUUID(),state:"running",time:Date.now(),sourceAId:inputs[0].id,sourceBId:inputs[1].id,modelKey:b.modelKey};const run=life.begin(prev,job,()=>{if(!ready(job.modelKey))throw fault("Voice comparison model changed",409);inputs.forEach(checked);});void finish(run,inputs,bytes);return status();
  }
  async function finish(run,inputs,bytes){
    const {job}=run,vectors=[],frames=[];
    const ensure=(checkDraft=true)=>{life.assertAttempt(run,checkDraft);if(!ready(job.modelKey))throw fault("Voice comparison model changed",409);inputs.forEach(checked);};
    try{
      for(let index=0;index<2;index++){
        ensure();const normalized=await normalize(bytes[index],ffmpeg()),wav=turnAudio(normalized.wav);
        if(wav.rate!==rate||wav.channels!==1||wav.pcm.length/2!==normalized.frames||normalized.frames<minFrames||normalized.frames>maxFrames)throw fault("Voice comparison requires clips from 0.125 to 30 seconds");
        if(!wav.pcm.some(byte=>byte!==0))throw fault("Choose a recording containing a voice, not silence");frames.push(normalized.frames);ensure();
        const response=await fetchImpl(base+"/v1/tasks/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:models.engineId(),request:{audio_base64:normalized.wav.toString("base64"),options:{}}}),signal:AbortSignal.timeout(600000)});
        const raw=await readJson(response);if(!response.ok)throw fault("Voice comparison failed");ensure();vectors.push(speakerVector(raw));
      }
      const score=cosineSimilarity(...vectors),output={id:randomUUID(),task:"spk",operation,family:speakerProfile.family,variant:speakerProfile.variant,modelKey:job.modelKey,sourceAId:inputs[0].id,sourceBId:inputs[1].id,sourceAName:inputs[0].name,sourceBName:inputs[1].name,time:Date.now(),metric:"cosine_similarity",similarity:score,embedding_dim:dim,normalization:"l2",analysis_sample_rate:rate,analysisFramesA:frames[0],analysisFramesB:frames[1]};
      life.persistAttempt(run,{resultId:output.id,job:{...job,state:"ready"}},{rows:[[kinds.results,output]],guard:()=>ensure(false)});
    }catch(error){life.fail(run,error);}
    finally{for(const vector of vectors)vector.fill(0);life.settle(run);}
  }
  function cancel(b){life.cancel(b);return status();}
  return {status,jobSnapshot:life.jobSnapshot,upload,select,start,cancel,sourceBytes:id=>readRecording(canonical,source(id),kinds.inputs)};
}
