import assert from "node:assert/strict";
import { test } from "node:test";
import { watchAccess } from "./access.ts";

const pairing = JSON.stringify({ origin: "https://workspace.example", device: "device" });

function phone(stored: string | null, copy?: string) {
  const state = { stored, copy, broken: false, log: [] as string[] };
  const access = watchAccess(
    {
      load: async () => state.stored,
      async save(value) {
        state.log.push("vault");
        state.stored = value;
      },
    },
    {
      watch: async () => ({ enabled: state.copy !== undefined }),
      async setWatch({ pairing }) {
        if (state.broken) throw new Error("Unavailable");
        state.log.push("watch");
        state.copy = pairing;
      },
    },
    () => {},
  );
  return { state, access };
}

test("the watch copy exists only while watch access is on", async () => {
  const { state, access } = phone(pairing);
  await access.load();
  assert.equal(access.enabled(), false);
  await access.share(true);
  assert.deepEqual(JSON.parse(state.copy!), {
    url: "wss://workspace.example/client",
    device: "device",
  });
  assert.equal(access.enabled(), true);
  await access.share(false);
  assert.equal(state.copy, undefined);
  assert.equal(access.enabled(), false);
  state.broken = true;
  await assert.rejects(access.share(true), /Unavailable/);
  assert.equal(access.enabled(), false);
});

test("forgetting or losing the pairing ends watch access", async () => {
  for (const end of ["forget", "lost"]) {
    const { state, access } = phone(end === "lost" ? null : pairing, "copy");
    await access.load();
    if (end === "forget") {
      assert.equal(access.enabled(), true);
      await access.save(null);
    }
    assert.equal(state.copy, undefined, end);
    assert.equal(state.stored, null);
    assert.equal(access.enabled(), false);
    await assert.rejects(access.share(true), /Pair this phone first/);
  }
});

test("a new pairing is stored only after the watch lost the previous computer", async () => {
  const { state, access } = phone(pairing, "copy");
  await access.load();
  await access.save("next");
  assert.deepEqual(state.log, ["watch", "vault"]);
  assert.equal(state.copy, undefined);
  assert.equal(access.paired(), "next");
  state.broken = true;
  await assert.rejects(access.save("other"), /Unavailable/);
  assert.equal(state.stored, "next");
  await assert.rejects(access.save(null), /Unavailable/);
  assert.equal(state.stored, null, "forget the pairing even when the watch copy is out of reach");
});
