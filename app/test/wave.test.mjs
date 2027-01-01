import test from "node:test";
import assert from "node:assert/strict";
import { pcmWave, turnAudio, waveFormat } from "../performance.mjs";

test("PCM16 mono and stereo round-trip without changing frames or channel order", () => {
  for (const channels of [1, 2]) {
    const pcm = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const wave = pcmWave(pcm, 48000, channels);
    assert.deepEqual(turnAudio(wave), { rate: 48000, channels, pcm });
    assert.equal(wave.readUInt32LE(28), 48000 * 2 * channels);
    assert.equal(wave.readUInt16LE(32), 2 * channels);
    assert.deepEqual(waveFormat(wave.subarray(0, 36)), { rate: 48000, channels });
  }
});
test("reject truncated, misaligned, and unsupported multichannel samples", () => {
  assert.throws(() => pcmWave(Buffer.alloc(2), 48000, 2));
  assert.throws(() => pcmWave(Buffer.alloc(6), 48000, 3));
  const wav = pcmWave(Buffer.alloc(8), 48000, 2);
  assert.throws(() => turnAudio(wav.subarray(0, wav.length - 1)));
  const bad = Buffer.from(wav);
  bad.writeUInt16LE(2, 32);
  assert.throws(() => waveFormat(bad));
});
