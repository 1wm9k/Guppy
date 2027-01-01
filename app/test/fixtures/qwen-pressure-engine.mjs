#!/usr/bin/env node
// Explicit synthetic native protocol fixture. Authentic cached GGUF is
// verified by Guppy; this fake engine never loads weights or infers audio.
import http from "node:http";
import fs from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
const port=Number(process.argv[process.argv.indexOf("--port")+1]),trace=process.env.GUPPY_TEST_PRESSURE_TRACE;
const record=x=>fs.appendFileSync(trace,JSON.stringify(x)+"\n");
let entry;
function wave(pcm){const b=Buffer.alloc(44);b.write("RIFF");b.writeUInt32LE(36+pcm.length,4);b.write("WAVEfmt ",8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write("data",36);b.writeUInt32LE(pcm.length,40);return Buffer.concat([b,pcm]).toString("base64");}
function frame(o){return `data: ${typeof o==="string"?o:JSON.stringify(o)}\n\n`;}
async function write(res,o){
  if(res.destroyed)return false;
  if(res.write(frame(o)))return true;
  return new Promise(resolve=>{const done=ok=>{res.off("drain",drain);res.off("close",closed);resolve(ok);};const drain=()=>done(true),closed=()=>done(false);res.once("drain",drain);res.once("close",closed);if(res.destroyed)closed();});
}
http.createServer(async(req,res)=>{
  const url=new URL(req.url,"http://127.0.0.1"),chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks)):{};
  const json=(value,status=200)=>{res.writeHead(status,{"Content-Type":"application/json"});res.end(JSON.stringify(value));};
  if(url.pathname==="/health")return json({ui_management:true,build:"explicit-synthetic-qwen-pressure-fixture"});
  if(url.pathname==="/v1/models/load"){entry={...body,loaded:true};return json(entry);}
  if(url.pathname==="/v1/models/unload"){entry=null;return json({});}
  if(url.pathname==="/v1/models")return json({data:entry?[entry]:[]});
  if(url.pathname!=="/v1/tasks/stream"||entry?.mode!=="streaming"||body.stream_format!=="sse")return json({error:{message:"Unexpected fixture route or mode"}},400);
  const text=body.request.text,kind=text.startsWith("aggregate")?"aggregate":text;
  const size=kind==="disconnect"?7680:kind==="aggregate"?15*1024*1024:16*1024*1024;
  const step=kind==="disconnect"?3840:kind==="aggregate"?1024*1024:512*1024;
  const pcm=Buffer.alloc(size,7);let sent=0,terminal=false;
  record({kind,phase:"started",size});
  res.on("close",()=>record({kind,phase:"closed",sent,terminal}));res.on("error",()=>{});
  res.writeHead(200,{"Content-Type":"text/event-stream; charset=utf-8"});res.flushHeaders();
  try{
    for(let i=0;i<pcm.length;i+=step){if(!await write(res,{type:"task.stream.event",event:{audio:wave(pcm.subarray(i,i+step))}}))return;sent=Math.min(i+step,pcm.length);if(kind==="disconnect")await delay(600);else await delay(1);}
    if(!await write(res,{type:"task.stream.done",result:{audio:wave(pcm),sample_rate:24000,channels:1}}))return;
    if(!await write(res,"[DONE]"))return;terminal=true;res.end();record({kind,phase:"completed",sent,terminal});
  }catch{if(!res.destroyed)res.destroy();}
}).listen(port,"127.0.0.1");
