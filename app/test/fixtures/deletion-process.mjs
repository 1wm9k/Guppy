// Test-only subprocess exits at exact deletion boundaries or holds a SQLite
// write transaction. Every path comes from its disposable fixture root.
import fs from "node:fs";
import path from "node:path";
import {database} from "../../database.mjs";
import {deletionManager} from "../../deletion.mjs";
const root=process.env.GUPPY_TEST_DELETE_ROOT,mode=process.env.GUPPY_TEST_DELETE_MODE,id=process.env.GUPPY_TEST_DELETE_VOICE;
if(!root||!id)throw Error("Missing disposable deletion fixture");
const store=database(root),journal=deletionManager(root,store),source=path.join(root,"voices",id+".wav");
if(mode==="recover"){
  fs.writeFileSync(path.join(root,"recover-started"),"started");
  const warnings=journal.recover();console.log(JSON.stringify(warnings));process.exit(warnings.length?2:0);
}
const link=fs.linkSync,unlink=fs.unlinkSync;
if(mode==="linked")fs.linkSync=function(src,dest){const r=link.call(this,src,dest);if(src===source&&dest.endsWith(".stage"))process.exit(18);return r;};
if(mode==="committed"||mode==="cleaned")fs.unlinkSync=function(target){
  if(target.endsWith(".stage")&&mode==="committed")process.exit(19);
  const r=unlink.call(this,target);if(target.endsWith(".stage")&&mode==="cleaned")process.exit(20);return r;
};
const result=journal.run([{kind:"voice",id,source}],{commit(){
  if(mode==="staged")process.exit(17); // SQLite transaction rolls back on exit
  if(mode==="hold"){
    fs.writeFileSync(path.join(root,"stage-held"),"staged");const start=Date.now(),wait=new Int32Array(new SharedArrayBuffer(4));
    while(!fs.existsSync(path.join(root,"release"))){if(Date.now()-start>10000)throw Error("Test hold timed out");Atomics.wait(wait,0,0,20);}
  }
  store.removeVoice(id);
}});
console.log(JSON.stringify(result.warnings));process.exit(result.warnings.length?2:0);
