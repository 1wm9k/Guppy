// Opt in with an audio.cpp v0.9.10-preview executable and existing model files.
// Never downloads anything, uses no personal studio state, and exercises the
// same Guppy HTTP routes as the studio. See app/tts/README.md.
import test from "node:test";
import { turnAudio } from "../performance.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
const { GUPPY_TEST_ENGINE: engine, GUPPY_TEST_WEIGHTS: weights } = process.env;
async function availablePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}
test("Guppy imports, loads and renders all thirteen new GGUF packages", {
  skip: !engine || !weights ? "set GUPPY_TEST_ENGINE and GUPPY_TEST_WEIGHTS for native inference" : false,
  timeout: 600_000,
}, async t => {
  const port = await availablePort();
  let backendPort;
  do backendPort = await availablePort(); while (port === backendPort);
  const local = await mkdtemp(path.join(os.tmpdir(), "guppy-native-"));
  const app = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
    env: { ...process.env, STUDIO_DATA: local, PORT: String(port), GUPPY_ENGINE_PORT: String(backendPort),
      DRAMA_URL: "", DRAMA_BIN: path.resolve(engine), DRAMA_BACKEND: "cpu" },
    stdio: "ignore",
  });
  const closed = once(app, "exit");
  t.after(async () => { app.kill(); await closed; await rm(local, { recursive: true, force: true }); });
  const req = async (endpoint, body) => {
    const r = await fetch("http://127.0.0.1:" + port + endpoint, body === undefined ? {} :
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw Error(await r.text());
    return r.headers.get("content-type")?.startsWith("audio/") ? Buffer.from(await r.arrayBuffer()) : r.json();
  };
  let online = false;
  for (let i=0; i<100 && !online; i++) {
    online = await req("/api/install").then(x => x.ready, () => false);
    if (!online) await delay(50);
  }
  assert.ok(online, "Guppy did not start");
  const load = async name => {
    await req("/api/model", { action: "use", path: path.resolve(weights, name) });
    for (let i=0; i<500; i++) {
      const s = await req("/api/status");
      if (s.phase === "error") throw Error(s.error);
      if (s.ready && !s.changing) return;
      await delay(120);
    }
    assert.fail("Timed out loading " + name);
  };
  const render = async (text, voice, rate, sampling = {}) => {
    const take = await req("/api/render", { lines: [{text, voice}], sampling, seed: 347 });
    const wav = await req("/takes/" + take.id + ".wav");
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.readUInt32LE(24), rate);
    const start = wav.indexOf("data", 36);
    assert.ok(start >= 0);
    assert.ok(wav.length > start + 8 + rate / 4);
    assert.ok(wav.subarray(start + 8).some(b => b !== 0), "silent output");
    return { take, wav };
  };
  await load("tiny-voca-orig.gguf");
  const sample = "Clouds are drifting past the window. We can see four yellow boats beside the old wooden pier.";
  const a = await render(sample, "tiny_voca_M2", 24000);
  const b = await render(sample, "tiny_voca_F2", 24000);
  assert.ok(!a.wav.equals(b.wav), "tiny-voca speakers produced identical audio");
  await load("soprano-1.1-80m-q8_0.gguf");
  await render("The little boat crossed the river.", "", 32000);
  await load("soprano-1.1-80m-bf16.gguf");
  await render("The little boat crossed the river.", "", 32000);
  await load("sopro-v2-turbo-f16.gguf");
  const ref = await req("/api/voice", { name: "Synthetic canary", text: "", take: b.take.id });
  await render("The little boat crossed the river.", ref.id, 24000);
  const updated = await req("/api/manage", { id: ref.id, text: sample });
  assert.equal(updated.text, sample);
  await assert.rejects(req("/api/manage", { id: ref.id, text: "overwrite" }));
  await load("qwen3-tts-12hz-0.6b-customvoice-q8_0.gguf");
  const q = await render("A small blue boat.", "ryan", 24000, {max_tokens: 48});
  const other = await render("A small blue boat.", "aiden", 24000, {max_tokens: 48});
  assert.ok(!q.wav.equals(other.wav), "Qwen speakers produced identical audio");
  for (const quant of ["q8_0", "bf16"]) {
    await load("moss-tts-nano-100m-" + quant + ".gguf");
    const plain = await render("Доброе утро.", "", 48000);
    assert.equal(turnAudio(plain.wav).channels, 2);
    const bare = await req("/api/voice", { name: "Synthetic canary, audio only", take: b.take.id });
    await render("Привет.", bare.id, 48000, {max_tokens: 80});
    const duo = await req("/api/render", {lines: [
      {text:"Доброе утро.", voice:""}, {text:"Как дела?", voice:ref.id},
    ], sampling: {max_tokens: 80}, seed: 347});
    const stereo = turnAudio(await req("/takes/" + duo.id + ".wav"));
    assert.deepEqual([stereo.channels, stereo.rate], [2,48000]);
    assert.equal(duo.metrics.duration, stereo.pcm.length / (48000 * 2 * 2));
    const mixed = turnAudio(await req("/api/export", { parts: [
      {id:a.take.id, gap:100}, {id:duo.id, gap:0},
    ], speed:1, format:"wav" }));
    assert.deepEqual([mixed.channels, mixed.rate], [2,48000]);
    const mono = turnAudio(a.wav);
    const paddedFrames = mono.pcm.length / 2 * 48000 / mono.rate + 4800 + stereo.pcm.length / 4;
    assert.equal(mixed.pcm.length / 4, paddedFrames, "mixed export preserves both lengths and 100 ms gap");
  }
  await load("voxcpm-0.5b-q8_0-audiovae-f16.gguf");
  await render("Hello there.", "", 16000);
  await render("Hello there.", ref.id, 16000);
  await load("voxmel-tts-0.6b-q8_0.gguf");
  await render("A small boat.", "", 24000);
  await render("A small boat.", ref.id, 24000);
  await load("libra-tts-q8_0.gguf");
  const nina = await render("Доброе утро.", "libra_tts_nina", 24000, {language:"ru"});
  const omar = await render("Доброе утро.", "libra_tts_omar", 24000, {language:"ru",style:"cheerful"});
  assert.ok(!nina.wav.equals(omar.wav));
  await load("neutts-mini-1-q8_0.gguf");
  const neutts = await req("/api/render", {lines: [
    {text:"Good morning.", voice:"neutts_mini_amelia"},
    {text:"A small boat.", voice:ref.id},
  ], seed: 347});
  assert.equal(turnAudio(await req("/takes/" + neutts.id + ".wav")).rate, 24000);
  await render("Guten Morgen.", "neutts_mini_jonas", 24000);
  await load("m5-tts-50m-customvoice-q8_0.gguf");
  const stock = await render("Hello there.", "", 24000, {max_tokens:60});
  assert.equal(stock.take.variant,"CustomVoice");
  await load("m5-tts-50m-voiceclone-q8_0.gguf");
  await assert.rejects(req("/api/render", {lines:[{text:"Hello.",voice:""}]}),/reference/);
  const clone = await render("Hello there.", ref.id, 24000, {max_tokens:60});
  assert.equal(clone.take.variant,"VoiceClone");

});
