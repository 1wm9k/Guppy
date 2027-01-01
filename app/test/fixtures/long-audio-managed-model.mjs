// Test-only controlled readiness: no weights, no inference, no network
// other than the synthetic loopback native endpoint used by the test.
import {registerHooks} from "node:module";
const server=new URL("../../server.mjs",import.meta.url).href,fixture=new URL("./long-audio-model-state.mjs",import.meta.url).href;
registerHooks({resolve(specifier,context,next){if(context.parentURL===server&&specifier==="./models.mjs")return {url:fixture,shortCircuit:true};return next(specifier,context);}});
