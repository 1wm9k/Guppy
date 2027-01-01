import fs from "node:fs";
import {createHash} from "node:crypto";
const original=globalThis.fetch,hash=b=>createHash("sha256").update(b).digest("hex"),log=process.env.GUPPY_TEST_SEPARATION_LOG;
// Test-only observation of the exact native request. Never write source audio.
globalThis.fetch=(url,options)=>{const u=typeof url==="string"?url:url.url;if(log&&/^http:\/\/127\.0\.0\.1:\d+\/v1\/tasks\/run$/.test(u)&&typeof options?.body==="string"){const parsed=JSON.parse(options.body),request=parsed.request;fs.appendFileSync(log,JSON.stringify({keys:Object.keys(request).sort(),options:request.options,sourceSha:hash(Buffer.from(request.audio_base64,"base64"))})+"\n");}return original(url,options);};
