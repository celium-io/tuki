import { test } from "node:test";
import assert from "node:assert/strict";
import { join, peak, wave } from "./audio.ts";

test("recorded chunks become one WAV file that clips instead of wrapping", () => {
  const samples = join([new Float32Array([0, 0.5]), new Float32Array(), new Float32Array([-2, 2])]);
  assert.deepEqual([...samples], [0, 0.5, -2, 2]);
  assert.equal(peak(samples), 2);
  assert.equal(peak(new Float32Array()), 0);
  const file = wave(samples);
  assert.equal(file.toString("latin1", 0, 4) + file.toString("latin1", 8, 16), "RIFFWAVEfmt ");
  assert.equal(file.readUInt32LE(4), file.length - 8);
  assert.equal(file.readUInt32LE(24), 16000);
  assert.equal(file.toString("latin1", 36, 40), "data");
  assert.equal(file.readUInt32LE(40), 8);
  assert.deepEqual(
    [44, 46, 48, 50].map((offset) => file.readInt16LE(offset)),
    [0, 16384, -32767, 32767],
  );
});
