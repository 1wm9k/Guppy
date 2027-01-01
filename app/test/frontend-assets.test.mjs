import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {frontendAssets,missingFrontendAssets,frontendAssetsError} from "../frontend-assets.mjs";

test("frontend preflight names exact missing, empty, non-file or unreadable assets, not merely installed directories",async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"guppy-front-preflight-"));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const names=Object.values(frontendAssets);
  assert.deepEqual(Object.keys(frontendAssets),["/icons.js","/latin.woff2","/cyrillic.woff2"]);
  assert.deepEqual(missingFrontendAssets(root),names);
  const error=frontendAssetsError(names);
  for(const name of names)assert.ok(error.includes(name));
  assert.match(error,/Guppy-x64\.zip[\s\S]*npm ci[\s\S]*npm start[\s\S]*npm ci --offline/);
  const [icons,latin,cyrillic]=names.map(n=>path.join(root,n));
  for(const file of [icons,latin,cyrillic])await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(icons,"fixture");await fs.writeFile(latin,"");await fs.mkdir(cyrillic);
  assert.deepEqual(missingFrontendAssets(root),names.slice(1));
  await fs.writeFile(latin,"fixture");await fs.rmdir(cyrillic);await fs.writeFile(cyrillic,"fixture");
  assert.deepEqual(missingFrontendAssets(root),[]);
  if(process.platform!=="win32"&&process.getuid?.()!==0){
    await fs.chmod(latin,0);assert.deepEqual(missingFrontendAssets(root),[names[1]]);
    await fs.chmod(latin,0o600);
  }
  // Release needs only the actual browser files, not package.json or npm.
  assert.deepEqual(missingFrontendAssets(root),[]);
});
test("pre-Node Linux and Windows launcher guards cover the same browser files before their runtime checks",async()=>{
  const shell=await fs.readFile(new URL("../../start.sh",import.meta.url),"utf8"),powershell=await fs.readFile(new URL("../bootstrap.ps1",import.meta.url),"utf8");
  for(const name of Object.values(frontendAssets)){
    assert.ok(shell.includes(name));assert.ok(powershell.includes(name.slice(4)));
  }
  assert.ok(shell.indexOf("required frontend assets")<shell.indexOf("mkdir -p runtime"));
  assert.ok(powershell.indexOf("required frontend assets")<powershell.indexOf("if (Test-Path runtime/node.exe)"));
});
