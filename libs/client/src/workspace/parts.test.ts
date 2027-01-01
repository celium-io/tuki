import assert from "node:assert/strict";
import { test } from "node:test";
import type { Host } from "../host/host.ts";
import { readParts, previewQuery, type Part } from "./parts.ts";

test("preview reads follow the same revision, reject mixed replies and stop on close", async () => {
  const first: Part = {
    type: "part",
    path: "photo.png",
    version: "one",
    size: 5,
    offset: 0,
    data: btoa("abc"),
  };
  const abort = new AbortController();
  let calls = 0;
  let reply = { ...first, offset: 3, data: btoa("de") };
  const host = {
    lifetime: new AbortController(),
    platform: {
      workspace: {
        query(root: string, query: unknown) {
          calls++;
          assert.equal(root, "studio");
          assert.deepEqual(query, { type: "part", path: "photo.png", version: "one", offset: 3 });
          return Promise.resolve(reply);
        },
      },
    },
  } as unknown as Host;
  const read = () => readParts(host, "studio", first, abort.signal);
  assert.equal(new TextDecoder().decode(await read()), "abcde");
  const range = await readParts(host, "studio", first, abort.signal, undefined, 0, 4);
  assert.equal(new TextDecoder().decode(range), "abcd");
  reply = { ...reply, version: "two" };
  await assert.rejects(read, /changed/);
  abort.abort();
  await assert.rejects(read, /abort/i);
  assert.equal(calls, 3);
  assert.equal(previewQuery("archive.ZIP")?.type, "archive");
  assert.equal(previewQuery("draft.md"), undefined);
});
