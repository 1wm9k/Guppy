#!/usr/bin/env node
// Controlled owned-child HTTP fixture. Never reads weights, runs inference,
// downloads or touches user data. It simulates native metadata/protocol only.
import http from "node:http";
import fs from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
const port=Number(process.argv[process.argv.indexOf("--port")+1]),trace=process.env.GUPPY_TEST_DIAG_TRACE,control=process.env.GUPPY_TEST_DIAG_CONTROL;
const record=(method,url)=>fs.appendFileSync(trace,JSON.stringify({method,url})+"\n");
const settings=()=>{try{return JSON.parse(fs.readFileSync(control,"utf8"));}catch{return {};}};
let entry=null;
function inventory(c){
  if(!entry||c.mode==="absent")return [];
  if(c.mode==="unloaded")return [{...entry,loaded:false}];
  if(c.mode==="wrong-path")return [{...entry,path:"/PRIVATE_PATH_DO_NOT_EXPOSE"}];
  if(c.mode==="wrong-mode")return [{...entry,mode:entry.mode==="offline"?"streaming":"offline"}];
  if(c.mode==="duplicate")return [entry,entry];
  if(c.mode==="invalid-entry")return [{...entry,loaded:"true"}];
  return [entry];
}
function wave(){const pcm=Buffer.alloc(4800,0),b=Buffer.alloc(44);b.write("RIFF");b.writeUInt32LE(36+pcm.length,4);b.write("WAVEfmt ",8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write("data",36);b.writeUInt32LE(pcm.length,40);return Buffer.concat([b,pcm]);}
http.createServer(async(req,res)=>{
  const url=new URL(req.url,"http://127.0.0.1"),c=settings();record(req.method,req.url);
  const json=(value,status=200)=>{if(!res.destroyed){res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(value));}};
  try{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks)):{};
    if(url.pathname==="/health"){
      if(c.healthDelay)await delay(c.healthDelay);
      if(c.mode==="down")return json({error:{message:"SECRET_RAW_ERROR"}},503);
      if(c.mode==="redirect"){res.writeHead(302,{Location:c.redirect});return res.end();}
      if(c.mode==="huge")return json({status:"ok",unknown:"A".repeat(20000)});
      return json({status:"ok",version:c.mode==="private-meta"?"/PRIVATE_PATH_DO_NOT_EXPOSE":"0.9.10-preview",git:c.mode==="private-meta"?"SECRET_RAW_ERROR":"0e4a6bba",backend:"cpu",models:inventory(c).length,ui_management:true,path:"/PRIVATE_PATH_DO_NOT_EXPOSE",prompt:"SECRET_PROMPT",authorization:"SECRET_TOKEN"});
    }
    if(url.pathname==="/v1/models/load"){entry={id:body.id,family:body.family,task:body.task,mode:body.mode,path:body.path,loaded:true,params:[],session_options:{secret:"SECRET_TOKEN"}};return json(entry);}
    if(url.pathname==="/v1/models/unload"){if(entry)entry={...entry,loaded:false};return json({});}
    if(url.pathname==="/v1/models")return json({data:inventory(c),privatePrompt:"SECRET_PROMPT"});
    if(url.pathname==="/openapi.json")return json({openapi:"3.1.0"});
    if(url.pathname==="/v1/audio/speech"){
      // Optional delayed technical PCM receipt, under actual Guppy lock.
      while(settings().holdSpeech&&!res.destroyed)await delay(20);
      if(!res.destroyed){res.writeHead(200,{"Content-Type":"audio/wav"});res.end(wave());}return;
    }
    return json({},404);
  }catch{if(!res.destroyed)json({},500);}
}).listen(port,"127.0.0.1");
