import fs from "node:fs";
import path from "node:path";

// A portable release contains these files, not full npm package directories.
// Keep the two pre-Node launcher checks and pack.py aligned with these routes.
export const frontendAssets=Object.freeze({
  "/icons.js":"app/node_modules/lucide/dist/umd/lucide.min.js",
  "/latin.woff2":"app/node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2",
  "/cyrillic.woff2":"app/node_modules/@fontsource-variable/manrope/files/manrope-cyrillic-wght-normal.woff2",
});
export function missingFrontendAssets(root){
  return Object.values(frontendAssets).filter(relative=>{
    const file=path.join(root,relative);
    try{
      const info=fs.statSync(file);
      if(!info.isFile()||info.size===0)return true;
      fs.accessSync(file,fs.constants.R_OK);
      return false;
    }catch{return true;}
  });
}
export function frontendAssetsError(missing){
  return [
    "Guppy: required frontend assets are missing, empty or unreadable:",
    ...missing.map(file=>"  "+file),
    "Use the complete Guppy-x64.zip release, or for a source checkout install Node.js 24.9.0 with npm.",
    "From the extracted project's app directory run: npm ci",
    "Then run: npm start",
    "No frontend dependencies are downloaded automatically. Offline: npm ci --offline requires the locked packages in the npm cache.",
  ].join("\n");
}
