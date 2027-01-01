// A real process stages only generated technical PCM and a durable receipt.
// Parent kills this exact child after its receipt is committed, no model.
import {database} from "../../database.mjs";
import {privateTarget} from "../../conversion-target.mjs";
import {pcmWave} from "../../performance.mjs";
import {randomUUID} from "node:crypto";
const root=process.argv[2],store=database(root),job={id:randomUUID(),ownerPid:process.pid,ownerToken:randomUUID()};
const bytes=pcmWave(Buffer.alloc(32000,7),16000),ref=privateTarget(root,store,job,bytes);
process.on("SIGTERM",()=>process.exit(0));
console.log(JSON.stringify({file:ref.file,job}));
setInterval(()=>{},1000);
