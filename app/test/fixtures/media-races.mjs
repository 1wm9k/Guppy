// Deterministic, test-only fault injection at the real descriptor boundary.
// Targets are wholly inside the temporary test directory. No production hook.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
const root=process.env.GUPPY_TEST_MEDIA_ROOT;
const faults=JSON.parse(process.env.GUPPY_TEST_MEDIA_FAULTS||"{}");
const open=fsp.open;
fsp.open=async function(file,...args){
  const name=typeof file==="string"?path.basename(file):"";
  const fault=path.dirname(String(file))===path.join(root,"takes")?faults[name]:null;
  if(fault==="unlink")await fsp.unlink(file);
  if(fault==="replaceBefore"){
    await fsp.rename(file,file+".kept");await fsp.writeFile(file,"replacement must never be exposed");
  }
  const fh=await open.call(this,file,...args);
  if(fault==="replaceAfter"||fault==="truncateAfter"||fault==="readError"){
    const stream=fh.createReadStream.bind(fh);
    fh.createReadStream=function(options){
      if(fault==="replaceAfter"){
        fs.renameSync(file,file+".kept");fs.writeFileSync(file,"replacement must never be exposed");
      }else if(fault==="truncateAfter")fs.truncateSync(file,0);
      const readable=stream(options);
      if(fault==="readError")setImmediate(()=>readable.destroy(Error("fixture asynchronous read failure")));
      return readable;
    };
  }
  return fh;
};
