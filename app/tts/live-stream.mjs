// Task-SSE only: a slow browser must never accumulate an unbounded Node
// writable queue of decoded audio. A queue listener is observational, so
// detach it instead of blocking or cancelling another client's synthesis.
export const TASK_SSE_PENDING_LIMIT=8*1024*1024;
export const TASK_SSE_LIVE_LIMIT=4;
// HTTP/1.1 chunk size, CRLF and final framing; headers are flushed separately.
export const TASK_SSE_FRAME_OVERHEAD=64;
export function taskSseFrame(part) {
  const text=JSON.stringify(part)+"\n";
  return {text,bytes:Buffer.byteLength(text,"utf8")};
}
export function detachTaskSse(res) {
  if(!res.destroyed)try{res.destroy();}catch{}
}
export function writeTaskSse(res,frame,limit=TASK_SSE_PENDING_LIMIT) {
  if(res.destroyed||res.writableEnded)return false;
  const pending=res.writableLength??0;
  if(!Number.isSafeInteger(pending)||pending<0||frame.bytes+TASK_SSE_FRAME_OVERHEAD>limit-pending) {
    detachTaskSse(res);return false;
  }
  try {
    res.write(frame.text);
    if(res.destroyed||(res.writableLength??0)>limit){detachTaskSse(res);return false;}
    return true;
  }catch{detachTaskSse(res);return false;}
}
