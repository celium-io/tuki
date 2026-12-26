import { test } from "node:test";
import assert from "node:assert/strict";
import { livePreview } from "./live-preview.ts";

// One tenth of a second each, like the recorder sends them.
const loud = () => new Float32Array(1600).fill(0.4);
const silent = () => new Float32Array(1600);
const settled = () => new Promise(setImmediate);

function start() {
  const reads: { seconds: number; answer: (text: string) => Promise<void>; fail(): void }[] = [];
  const shown: string[] = [];
  let ready = true;
  let asked = 0;
  const hear = livePreview(
    (samples) => {
      asked++;
      if (!ready) return;
      const { promise, resolve, reject } = Promise.withResolvers<string>();
      reads.push({
        seconds: samples.length / 16000,
        answer: async (text) => {
          resolve(text);
          await settled();
        },
        fail: () => reject(new Error("The model stopped.")),
      });
      return promise;
    },
    (text) => shown.push(text),
  );
  const say = (count: number, chunk = loud) => {
    for (let i = 0; i < count; i++) hear(chunk());
  };
  return { reads, shown, say, asked: () => asked, load: (value: boolean) => (ready = value) };
}

test("words appear while speaking and a pause keeps the sentence", async () => {
  const { reads, shown, say } = start();
  say(20, silent);
  assert.equal(reads.length, 0, "silence has nothing to read");
  say(5);
  assert.equal(reads.length, 1);
  assert.ok(reads[0]!.seconds < 1, "the silence before the first word is dropped");
  say(75);
  assert.equal(reads.length, 1, "one reading at a time");
  await reads[0]!.answer(" Check ");
  say(1);
  assert.ok(reads[1]!.seconds > 8, "the sentence is read again from its start");
  await reads[1]!.answer("Check");
  say(8, silent);
  // The next sentence starts while the pause is still being read.
  say(3);
  await reads[2]!.answer("Check the tests.");
  // The pause settled the first sentence. Only the second one is read from here.
  say(5);
  assert.equal(reads[3]?.seconds, 0.8, "words spoken during a reading must not be lost");
  await reads[3]!.answer("Then merge.");
  assert.deepEqual(shown, ["Check", "Check", "Check the tests.", "Check the tests. Then merge."]);
});

test("a short pause keeps the words around it together", async () => {
  const { reads, shown, say } = start();
  say(8);
  await reads[0]!.answer("The other");
  say(8, silent);
  await reads[1]!.answer("The other");
  say(8);
  assert.equal(reads[2]!.seconds, 2.4, "a model guesses badly without the words before");
  await reads[2]!.answer("The other local beer");
  assert.equal(shown.at(-1), "The other local beer");
});

test("a long sentence without a pause is split so reading keeps up", async () => {
  const { reads, shown, say } = start();
  for (let i = 0; i < 40; i++) {
    say(8);
    await reads.at(-1)!.answer("words");
  }
  assert.ok(reads.every(({ seconds }) => seconds < 27));
  assert.equal(shown.at(-1), "words words");
});

test("a model that is loading or fails only delays the preview", async () => {
  const { reads, shown, say, load, asked } = start();
  load(false);
  say(20);
  assert.equal(asked(), 2, "waiting for a model must not copy the recording with every sound");
  load(true);
  say(8);
  assert.ok(reads[0]!.seconds >= 2, "nothing said while loading is lost");
  reads[0]!.fail();
  await settled();
  assert.deepEqual(shown, []);
  say(8);
  await reads[1]!.answer("Still here");
  assert.deepEqual(shown, ["Still here"]);
  // A pause normally settles the sentence. After a failure it is read again.
  say(70);
  await reads[2]!.answer("Still here");
  say(8, silent);
  await reads[3]!.answer("Still here");
  say(1, silent);
  reads[4]!.fail();
  await settled();
  say(8);
  assert.ok(reads[5]!.seconds > 8, "a failed reading must not lose the sentence");
});
