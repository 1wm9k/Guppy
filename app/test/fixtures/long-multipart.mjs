import assert from "node:assert/strict";
import {createHash} from "node:crypto";
export async function multipart(req){
  const type=req.headers["content-type"],boundary=/^multipart\/form-data; boundary=(.+)$/.exec(type)?.[1];assert.ok(boundary);const closing=Buffer.from("\r\n--"+boundary+"--\r\n"),total=Number(req.headers["content-length"]),hash=createHash("sha256");
  let head=Buffer.alloc(0),remaining,tail=Buffer.alloc(0),audioHeader=Buffer.alloc(0),audioSize=0;
  for await(const part of req){let c=part;
    if(remaining===undefined){head=Buffer.concat([head,c]);assert.ok(head.length<=512*1024);const at=head.indexOf('Content-Type: audio/wav\r\n\r\n');if(at<0)continue;const end=at+Buffer.byteLength('Content-Type: audio/wav\r\n\r\n');c=head.subarray(end);head=head.subarray(0,end);remaining=total-head.length-closing.length;assert.ok(remaining>44);}
    const n=Math.min(remaining,c.length);if(n){const data=c.subarray(0,n);if(audioHeader.length<44)audioHeader=Buffer.concat([audioHeader,data.subarray(0,44-audioHeader.length)]);hash.update(data);audioSize+=n;remaining-=n;}if(n<c.length){tail=Buffer.concat([tail,c.subarray(n)]);assert.ok(tail.length<=closing.length);}
  }
  assert.equal(remaining,0);assert.deepEqual(tail,closing);assert.match(head.toString(),/name="model"\r\n\r\nsynthetic-local/);assert.match(head.toString(),/name="language"\r\n\r\nru/);assert.match(head.toString(),/name="options"\r\n\r\n\{"return_timestamps":true\}/);assert.match(head.toString(),/name="file"; filename="input.wav"/);
  assert.equal(audioHeader.toString("ascii",0,4),"RIFF");assert.equal(audioHeader.readUInt32LE(4)+8,audioSize);const rate=audioHeader.readUInt32LE(24),channels=audioHeader.readUInt16LE(22);
  return {sha:hash.digest("hex"),size:audioSize,rate,channels,frames:(audioSize-44)/(2*channels)};
}
