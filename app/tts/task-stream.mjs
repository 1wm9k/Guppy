import { turnAudio } from "../performance.mjs";

// Guppy limits each Qwen line to 4000 characters and max_tokens to 2048.
// The pinned native text_chunk_size default is 8192 codepoints; one such
// request produces at most ~8 MiB PCM16 at 24 kHz mono. Leave bounded
// headroom for framing and native changes; never
// retain arbitrary untrusted event data or accept a clean-looking truncated
// result. The terminal task result deliberately repeats the full WAV.
const DEFAULT_AUDIO_LIMIT = 16 * 1024 * 1024;
// Entire Qwen take, not merely each native request. About 23 minutes of
// mono 24 kHz PCM16; a longer dialogue must be split into separate takes.
export const QWEN_TASK_TAKE_AUDIO_LIMIT=64*1024*1024;
export const QWEN_TASK_TAKE_LIMIT_ERROR="Task SSE take audio limit exceeded";
const DEFAULT_EVENT_LIMIT = 4096;

function decodeWav(value, maxPcmBytes) {
  const maxBytes = maxPcmBytes + 65536;
  if (typeof value !== "string" || !value.length || value.length % 4 ||
    value.length > Math.ceil(maxBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    throw Error("Invalid streaming WAV encoding");
  const wav = Buffer.from(value, "base64");
  if (wav.length > maxBytes || wav.toString("base64") !== value || wav.length < 44 ||
    wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE" ||
    wav.readUInt32LE(4) !== wav.length - 8)
    throw Error("Invalid streaming WAV container");
  // Validate the entire RIFF layout and reject duplicate fmt/data chunks.
  // turnAudio then validates PCM16 geometry, not only the RIFF magic.
  let offset = 12, fmt = 0, data = 0;
  while (offset < wav.length) {
    if (offset + 8 > wav.length) throw Error("Truncated streaming WAV chunk");
    const kind = wav.toString("ascii", offset, offset + 4), size = wav.readUInt32LE(offset + 4);
    if (kind === "fmt ") fmt++;
    if (kind === "data") data++;
    offset += 8 + size + (size & 1);
    if (offset > wav.length) throw Error("Truncated streaming WAV chunk");
  }
  if (fmt !== 1 || data !== 1) throw Error("Invalid streaming WAV chunks");
  const audio = turnAudio(wav);
  // Exact geometry proven by the pinned 0.6B Base Q8 stream. Derive and
  // verify it from each native WAV, rather than the old raw-PCM rate guess.
  if (audio.rate !== 24000 || audio.channels !== 1 || audio.pcm.length > maxPcmBytes ||
    wav.length - audio.pcm.length > 65536)
    throw Error("Unexpected Qwen streaming audio format or size");
  return { wav, ...audio };
}

function eventData(block) {
  const lines = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    if (!line.startsWith("data:")) throw Error("Invalid task SSE framing");
    lines.push(line.slice(5).replace(/^ /, ""));
  }
  return lines.length ? lines.join("\n") : null;
}

// The native task SSE path includes actual WAV geometry per event and a
// terminal WAV/metadata result followed by [DONE]. Require both, validate
// all PCM against the final result, then return the verified native WAV.
export async function readQwenTaskStream(response, {
  guard = () => {}, emit, stop, maxAudioBytes = DEFAULT_AUDIO_LIMIT, maxEvents = DEFAULT_EVENT_LIMIT, takeRemainingBytes = QWEN_TASK_TAKE_AUDIO_LIMIT,
} = {}) {
  if (!response.ok || !response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get("content-type") || ""))
    throw Error("Expected task SSE audio stream");
  if (!Number.isSafeInteger(maxAudioBytes) || maxAudioBytes < 2 || !Number.isSafeInteger(maxEvents) || maxEvents < 1 ||
    !Number.isSafeInteger(takeRemainingBytes) || takeRemainingBytes < 0)
    throw Error("Invalid task stream limits");
  const recordLimit = Math.ceil((maxAudioBytes + 65536) / 3) * 4 + 4096;
  const reader = response.body.getReader(), chunks = [], decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "", total = 0, events = 0, records = 0, terminal, done = false, succeeded = false;

  function accept(block) {
    guard();
    if (block.length > recordLimit || ++records > maxEvents + 8) throw Error("Task SSE limit exceeded");
    const data = eventData(block);
    if (data === null) return;
    if (done) throw Error("Data after task SSE completion");
    if (data === "[DONE]") {
      if (!terminal) throw Error("Task SSE ended without final WAV");
      done = true;
      return;
    }
    let message;
    try { message = JSON.parse(data); } catch { throw Error("Malformed task SSE event"); }
    if (message?.type === "error") {
      const detail = typeof message.error?.message === "string" ? message.error.message.slice(0, 350) : "Unknown native error";
      throw Error("Native streaming error: " + detail);
    }
    if (terminal) throw Error("Event after final task result");
    if (message?.type === "task.stream.event") {
      if (++events > maxEvents || !message.event || typeof message.event !== "object" || Array.isArray(message.event))
        throw Error("Invalid task SSE audio event");
      if (message.event.named_audio_outputs?.length) throw Error("Unexpected named audio in Qwen stream");
      // A metadata-only event is not audio and must not suppress autoplay.
      if (!Object.hasOwn(message.event, "audio")) return;
      const part = decodeWav(message.event.audio, maxAudioBytes - total);
      // Reject before retaining or emitting any part beyond the entire take
      // budget; earlier valid chunks may have been heard, never persisted.
      if(part.pcm.length>takeRemainingBytes-total)throw Error(QWEN_TASK_TAKE_LIMIT_ERROR);
      total += part.pcm.length;
      if (total > maxAudioBytes) throw Error("Task SSE audio limit exceeded");
      // Retain compact PCM, not a view holding the entire WAV container.
      chunks.push(Buffer.from(part.pcm));
      guard();
      emit?.({ pcm: part.pcm.toString("base64"), rate: part.rate, channels: part.channels });
      return;
    }
    if (message?.type !== "task.stream.done" || !chunks.length || !message.result || message.result.named_audio_outputs?.length)
      throw Error("Unexpected task SSE event or empty result");
    const final = decodeWav(message.result.audio, maxAudioBytes);
    if (message.result.sample_rate !== final.rate || message.result.channels !== final.channels || final.pcm.length !== total)
      throw Error("Task SSE final audio format or length mismatch");
    let offset = 0;
    for (const chunk of chunks) {
      if (!final.pcm.subarray(offset, offset + chunk.length).equals(chunk))
        throw Error("Task SSE final audio differs from emitted audio");
      offset += chunk.length;
    }
    terminal = final.wav;
  }

  function consume(text) {
    pending += text;
    for (;;) {
      const end = /\r?\n\r?\n/.exec(pending);
      if (!end) break;
      accept(pending.slice(0, end.index));
      pending = pending.slice(end.index + end[0].length);
    }
    if (pending.length > recordLimit) throw Error("Task SSE record limit exceeded");
  }
  try {
    for (;;) {
      if(!stop?.aborted)guard();
      const { value, done: eof } = await reader.read();
      if(stop?.aborted){
        // Stop-now on streaming/unverified transports cannot prove native
        // cancellation via a closed browser/socket. Consume the remaining
        // native response to its real EOF, without keeping/emitting PCM or
        // accepting any partial take. Retain the shared lock until then.
        chunks.length=0;pending="";terminal=undefined;
        if(eof){succeeded=true;return null;}continue;
      }
      guard();
      if (eof) { consume(decoder.decode()); break; }
      consume(decoder.decode(value, { stream: true }));
    }
    if (pending.trim() || !done || !terminal) throw Error("Task SSE interrupted before complete final WAV");
    guard();
    succeeded = true;
    return terminal;
  } finally {
    if (!succeeded) try { await reader.cancel(); } catch {}
    reader.releaseLock();
  }
}
