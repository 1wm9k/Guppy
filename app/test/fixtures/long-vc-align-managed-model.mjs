import {registerHooks} from "node:module";
const server=new URL("../../server.mjs",import.meta.url).href,fixture=new URL("./long-vc-align-model-state.mjs",import.meta.url).href;
registerHooks({resolve(specifier,context,next){if(context.parentURL===server&&specifier==="./models.mjs")return {url:fixture,shortCircuit:true};return next(specifier,context);}});
const original=globalThis.fetch;globalThis.fetch=(u,o)=>{const a=typeof u==="string"?u:u.url;if(/^http:\/\/127\.0\.0\.1:\d+\//.test(a))return original(u,o);throw Error("Offline long VC/alignment fixture");};
