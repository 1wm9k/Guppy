// Original synthetic PCM and controlled native-shaped results. No model,
// inference, copyrighted material or hidden network request is involved.
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {database} from "../../database.mjs";
import {asrStudio} from "../../asr.mjs";
import {isolationStudio} from "../../isolation.mjs";
import {pcmWave} from "../../performance.mjs";
const key="1234567890abcdef1234";
const wave=(rate,channels=1)=>pcmWave(Buffer.alloc(rate*channels*2*3),rate,channels);
export const sentence1="Привет & hello <world>!",sentence2="Second line\n\nТочная реплика.";
export const native=(rate)=>({text:sentence1+" "+sentence2,language:"en",sample_rate:rate,words:[{word:"Привет",start_sample:rate/8,end_sample:rate/4}],segments:[{text:sentence1,start_sample:rate/8,end_sample:rate/2},{text:sentence2,start_sample:rate,end_sample:rate*3/2}]});
export const srtExpected="1\n00:00:00,125 --> 00:00:00,500\nПривет & hello <world>!\n\n2\n00:00:01,000 --> 00:00:01,500\nSecond line\nТочная реплика.\n\n";
export const vttExpected="WEBVTT\n\n00:00:00.125 --> 00:00:00.500\nПривет &amp; hello &lt;world&gt;!\n\n00:00:01.000 --> 00:00:01.500\nSecond line\nТочная реплика.\n\n";
export async function subtitleFixture(root){
  const store=database(root),lock={busy:false,queued:()=>false};let calls=0,recognitionRate=24000;
  const models={active:()=>key,canTranscribe:()=>true,canIsolateVoice:()=>true,engineId:()=>"technical-fixture"};
  const asr=asrStudio({root,store,models,base:"http://127.0.0.1:12345",lock,fetchImpl:async(url,request)=>{
    calls++;if(!url.endsWith("/v1/audio/transcriptions/details")||request.method!=="POST"||JSON.parse(request.body.get("options")).return_timestamps!==true)throw Error("Unexpected ASR fixture request");
    return Response.json(native(recognitionRate));
  }});
  async function settled(){for(let i=0;i<200&&lock.busy;i++)await delay(5);if(lock.busy)throw Error("Fixture still running");}
  const inputBytes=wave(24000,2),ordinary=asr.upload({name:"Русская запись.wav",audio:inputBytes.toString("base64")}).source;
  asr.start({modelKey:key,sourceId:ordinary.id,language:"en"});await settled();const result=asr.status().result;if(!result?.subtitleSource)throw Error("Missing bound recognition receipt");
  asr.edit({id:result.id,text:"Saved edit · not timed"});
  const freshResult=asr.status().result;
  const {subtitleSource,...legacyTemplate}=freshResult,legacy={...legacyTemplate,id:randomUUID(),time:result.time-1};delete legacy.sourceKind;store.save("transcripts",legacy);
  const silent={...freshResult,id:randomUUID(),time:result.time-2,text:"",segments:[],words:[],editedText:undefined};store.save("transcripts",silent);
  const malformed={...freshResult,id:randomUUID(),time:result.time-3,segments:[{text:"bad interval",start_sample:0,end_sample:999999999}]};store.save("transcripts",malformed);
  // Actual service lineage for one distinct cleaned physical owner at 48k.
  const cleanedBytes=wave(48000),isolation=isolationStudio({root,store,models,base:"http://127.0.0.1:12345",lock,fetchImpl:async()=>{
    calls++;return Response.json({audio:cleanedBytes.toString("base64"),sample_rate:48000,channels:1});
  }});
  const original=isolation.upload({name:"Clean source.wav",audio:wave(16000).toString("base64")}).source;
  isolation.start({modelKey:key,sourceId:original.id});await settled();const iso=isolation.status().result;
  if(!iso?.output)throw Error("Missing isolation fixture");
  asr.useIsolated({outputId:iso.id,sha:iso.output.sha,size:iso.output.size,selectionToken:asr.selection().token});recognitionRate=48000;
  asr.start({modelKey:key,sourceKind:"tool-outputs",sourceId:iso.id,language:"en"});await settled();const cleaned=asr.status().result;
  if(!cleaned?.sourceReceipt)throw Error("Missing cleaned receipt");
  asr.select({id:freshResult.id});
  return {store,asr,inputBytes,cleanedBytes,ordinary,result:freshResult,legacy,silent,malformed,cleaned,iso,original,calls:()=>calls};
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const {ordinary,result,legacy,silent,malformed,cleaned,iso,original}=await subtitleFixture(process.argv[2]);
  console.log(JSON.stringify({ordinary,result,legacy,silent,malformed,cleaned,iso,original,srtExpected,vttExpected}));
}
