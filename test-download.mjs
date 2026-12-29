import { download } from "./download.mjs";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
const dir = fs.mkdtempSync(os.tmpdir() + "/drama-");
const data = Buffer.alloc(50000, 7);
let request;
const server = createServer((req, res) => {
  request = req.headers.range;
  const start = Number(request.match(/\d+/)[0]);
  res.writeHead(206, { "Content-Range": "bytes " + start + "-49999/50000" });
  res.end(data.subarray(start));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const item = {
  url: "http://127.0.0.1:" + server.address().port,
  name: "test.gguf",
  size: data.length,
  sha: createHash("sha256").update(data).digest("hex"),
};
try {
  fs.writeFileSync(dir + "/test.gguf.partial", data.subarray(0, 1234));
  const file = await download(item, dir, {}, new AbortController().signal);
  assert.equal(request, "bytes=1234-49999");
  assert.deepEqual(fs.readFileSync(file), data);
  await assert.rejects(
    download({ ...item, sha: "bad" }, dir, {}, new AbortController().signal),
    /SHA-256/,
  );
  assert.deepEqual(fs.readFileSync(file), data);
  console.log("Resume, checksum and existing file OK");
} finally {
  server.close();
  fs.rmSync(dir, { recursive: true });
}
