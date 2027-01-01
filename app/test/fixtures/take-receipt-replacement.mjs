// Controlled fault injection only: replace this fixture's just-written WAV
// after the attempted INSERT and before failed receipt readback. A cleanup
// must preserve both the unrelated replacement and the moved owned file.
import fs from 'node:fs';import path from 'node:path';import {DatabaseSync} from 'node:sqlite';
const marker=process.env.GUPPY_TEST_TAKE_RECEIPT_SWAP,root=process.env.STUDIO_DATA;
if(marker&&root){const prepare=DatabaseSync.prototype.prepare;DatabaseSync.prototype.prepare=function(sql){const stmt=prepare.call(this,sql);if(sql==='INSERT OR REPLACE INTO media VALUES (?,?,?,?)'){const run=stmt.run;stmt.run=function(...args){const result=run.apply(this,args);if(args[0]==='takes'&&/^[a-f0-9-]{36}$/.test(args[1])&&fs.existsSync(marker)){
 const dest=path.join(root,'takes',args[1]+'.wav');fs.unlinkSync(marker);fs.renameSync(dest,dest+'.fixture-original');fs.writeFileSync(dest,'KEEP unrelated receipt replacement',{flag:'wx'});fs.writeFileSync(marker+'.id',args[1],{flag:'wx'});
 }return result;};}return stmt;};}
