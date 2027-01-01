// Test only: refuse cleanup of a staged inode in the disposable studio after
// successful DB commit. Startup without this preload must finish safely.
import fs from "node:fs";
import path from "node:path";
const root=process.env.GUPPY_TEST_DELETE_ROOT,unlink=fs.unlinkSync;
if(!root)throw Error("Missing disposable fixture root");
fs.unlinkSync=function(target){
  if(typeof target==="string"&&path.dirname(target)===path.join(root,"voices")&&target.endsWith(".stage"))throw Error("fixture cleanup denied");
  return unlink.call(this,target);
};
