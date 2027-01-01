// Some installer/native tests build a disposable app tree without copying
// node_modules wholesale. Copy the actual three browser files, as the
// portable release does, so they exercise the ordinary startup preflight.
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {frontendAssets} from "../../frontend-assets.mjs";
const source=fileURLToPath(new URL("../../../",import.meta.url));
export async function copyFixtureFrontendAssets(target){
  for(const name of Object.values(frontendAssets)){
    const dest=path.join(target,name);
    await fs.mkdir(path.dirname(dest),{recursive:true});
    await fs.copyFile(path.join(source,name),dest);
  }
}
