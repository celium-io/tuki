import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { SpeechSettings } from "../platform/platform";
import { watchSpeechSettings } from "./dictation.ts";

test("speech progress waits for each read and drops late results after closing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reads: ((settings: SpeechSettings) => void)[] = [];
  const seen: number[] = [];
  const stop = watchSpeechSettings(
    () => new Promise((resolve) => reads.push(resolve)),
    (value) => {
      seen.push(value!.download!.percent);
      return 350;
    },
    350,
  );
  t.mock.timers.tick(349);
  assert.equal(reads.length, 0);
  t.mock.timers.tick(2000);
  assert.equal(reads.length, 1);
  const progress = (percent: number): SpeechSettings => ({
    selected: "windows",
    language: "auto",
    models: [],
    download: { id: "parakeet", percent },
  });
  reads[0]!(progress(42));
  await setImmediate();
  t.mock.timers.tick(350);
  assert.equal(reads.length, 2);
  stop();
  reads[1]!(progress(80));
  await setImmediate();
  t.mock.timers.tick(2000);
  assert.deepEqual(seen, [42]);
  assert.equal(reads.length, 2);
});
